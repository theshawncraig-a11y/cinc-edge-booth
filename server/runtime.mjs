import { createApp } from "./app.mjs";
import { createBoothAuth } from "./auth.mjs";
import { createGitHubStore } from "./github.mjs";

const publicAssets = new Set([
  "/booth.css", "/booth.webmanifest", "/cinc.png", "/booth-icon.png", "/booth-icon-192.png",
  "/lato-regular.woff2", "/lato-bold.woff2", "/lato-black.woff2"
]);

const htmlHeaders = {
  "cache-control": "private, no-store",
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff"
};
const loginMessages = {
  401: "That password didn’t match. Try again.",
  403: "Open the booth website directly and try again.",
  429: "Too many attempts. Wait a few minutes and try again.",
  503: "Sign-in is unavailable. Ask your booth lead for help."
};

export function githubFromEnv(env) {
  return createGitHubStore({
    repo: env.GITHUB_REPO, token: env.GITHUB_TOKEN, branch: env.GITHUB_BRANCH,
    path: env.GITHUB_CSV
  });
}

export function createRuntime({ assets, loginPage, loadAttendees, importAttendees, makeStore = githubFromEnv }) {
  const auth = createBoothAuth();
  const app = createApp({ assets, loadAttendees, importAttendees, makeStore });
  const showLogin = (status = 200) => {
    const message = loginMessages[status];
    const body = loginPage.replace("<!--SIGN_IN_STATUS-->", message ? `<p class="error" role="alert">${message}</p>` : "");
    return new Response(body, { status, headers: htmlHeaders });
  };

  return async (request, env) => {
    const path = new URL(request.url).pathname;
    if (path === "/login" && request.method === "POST") {
      const result = await auth.login(request, env);
      return result.status === 303 ? result : showLogin(result.status);
    }
    if (path === "/logout" && request.method === "POST") return auth.signOut(request, env);
    if (publicAssets.has(path)) {
      return app(request, env, true);
    }
    if (path === "/api/admin/attendees") return app(request, env);
    const signedIn = await auth.authorized(request, env);
    if ((path === "/" || path === "/login") && request.method === "GET" && !signedIn) {
      return showLogin();
    }
    if (path === "/login" && request.method === "GET") {
      return new Response(null, { status: 303, headers: { location: "/", "cache-control": "private, no-store" } });
    }
    return app(request, env, signedIn);
  };
}
