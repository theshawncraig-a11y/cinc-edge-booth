import { test } from "node:test";
import assert from "node:assert/strict";
import { createBoothAuth } from "../server/auth.mjs";

const env = { BOOTH_PASSWORD: "test-password", BOOTH_SESSION_SECRET: "a".repeat(40) };
const origin = "https://booth.example";
const login = (password) => new Request(origin + "/login", {
  method: "POST",
  headers: { origin, "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ password })
});

test("the booth app requires the password and grants a signed, secure session", async () => {
  const auth = createBoothAuth();
  assert.equal(await auth.authorized(new Request(origin), env), false);
  assert.equal((await auth.login(login("wrong"), env)).status, 401);

  const grant = await auth.login(login("test-password"), env);
  assert.equal(grant.status, 303);
  const cookie = grant.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/u);
  const session = new Request(origin, { headers: { cookie: cookie.split(";")[0] } });
  assert.equal(await auth.authorized(session, env), true);
  assert.equal(await auth.authorized(session, { ...env, BOOTH_PASSWORD: "new-password" }), false);
  const modified = new Request(origin, { headers: { cookie: cookie.split(";")[0] + "a" } });
  assert.equal(await auth.authorized(modified, env), false);
});

test("repeated login failures are throttled", async () => {
  const auth = createBoothAuth();
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal((await auth.login(login("wrong"), env)).status, 401);
  }
  assert.equal((await auth.login(login("test-password"), env)).status, 429);
});
