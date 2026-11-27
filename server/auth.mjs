const encoder = new TextEncoder();
const sessionSeconds = 12 * 60 * 60;
const windowMs = 10 * 60 * 1000;
const signaturePattern = /^([0-9]{10,12})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/u;
const noStore = "private, no-store";

function ready(env) {
  return Boolean(env.BOOTH_PASSWORD && env.BOOTH_SESSION_SECRET?.length >= 32);
}

function origin(request, env) {
  return env.PUBLIC_ORIGIN || new URL(request.url).origin;
}

function secureRequest(request, env) {
  return origin(request, env).startsWith("https://");
}

function sameOrigin(request, env) {
  const supplied = request.headers.get("origin");
  return supplied === origin(request, env) ||
    (supplied === "null" && request.headers.get("sec-fetch-site") === "same-origin");
}

function cookieName(request, env) {
  return secureRequest(request, env) ? "__Host-edge-session" : "edge-session";
}

async function hmacKey(env, usage) {
  return crypto.subtle.importKey(
    "raw", encoder.encode(env.BOOTH_SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, [usage]
  );
}

async function sign(env, value) {
  const key = await hmacKey(env, "sign");
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

async function verify(env, value, signature) {
  const key = await hmacKey(env, "verify");
  return crypto.subtle.verify("HMAC", key, signature, encoder.encode(value));
}

const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const unhex = (value) => Uint8Array.from(value.match(/../gu), (part) => Number.parseInt(part, 16));
const sessionData = (env, payload) => `session:${payload}:${env.BOOTH_PASSWORD}`;

function redirectWithCookie(request, env, value, age) {
  const cookie = `${cookieName(request, env)}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict${secureRequest(request, env) ? "; Secure" : ""}`;
  return new Response(null, {
    status: 303, headers: { location: "/", "set-cookie": cookie, "cache-control": noStore }
  });
}

async function passwordFrom(request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded") return "";
  const reader = request.body?.getReader();
  if (!reader) return "";
  let size = 0;
  let body = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new URLSearchParams(body + decoder.decode()).get("password") || "";
    size += value.byteLength;
    if (size > 512) {
      await reader.cancel();
      return "";
    }
    body += decoder.decode(value, { stream: true });
  }
}

export function createBoothAuth() {
  const failures = new Map();

  return {
    async authorized(request, env) {
      if (!ready(env)) return false;
      const prefix = cookieName(request, env) + "=";
      const cookie = request.headers.get("cookie")?.split(";").map((entry) => entry.trim())
        .find((entry) => entry.startsWith(prefix));
      const parsed = cookie?.slice(prefix.length).match(signaturePattern);
      if (!parsed) return false;
      const [, expiration, nonce, signature] = parsed;
      const now = Math.floor(Date.now() / 1000);
      if (+expiration <= now || +expiration > now + sessionSeconds) return false;
      return verify(env, sessionData(env, expiration + "." + nonce), unhex(signature));
    },

    async login(request, env) {
      if (!ready(env)) return new Response(null, { status: 503 });
      if (!sameOrigin(request, env)) return new Response(null, { status: 403 });
      const client = request.headers.get("cf-connecting-ip") || "local";
      const now = Date.now();
      for (const [address, entry] of failures) {
        if (entry.expires <= now) failures.delete(address);
      }
      const entry = failures.get(client) || { count: 0, expires: now + windowMs };
      if (entry.count >= 10) return new Response(null, { status: 429 });
      const supplied = await passwordFrom(request);
      const signature = await sign(env, "password:" + env.BOOTH_PASSWORD);
      if (!supplied || !await verify(env, "password:" + supplied, signature)) {
        entry.count++;
        if (failures.size < 4096 || failures.has(client)) failures.set(client, entry);
        return new Response(null, { status: 401 });
      }
      failures.delete(client);
      const expiration = Math.floor(now / 1000) + sessionSeconds;
      const payload = expiration + "." + crypto.randomUUID();
      const signed = hex(await sign(env, sessionData(env, payload)));
      return redirectWithCookie(request, env, payload + "." + signed, sessionSeconds);
    },

    signOut(request, env) {
      if (!sameOrigin(request, env)) return new Response(null, { status: 403 });
      return redirectWithCookie(request, env, "", 0);
    }
  };
}
