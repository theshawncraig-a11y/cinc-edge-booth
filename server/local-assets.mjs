import { readFile } from "node:fs/promises";

const publicDirectory = new URL("../public/", import.meta.url);
const read = (file, encoding) => readFile(new URL(file, publicDirectory), encoding);

export const loginPage = () => read("login.html", "utf8");

export async function assets(preview = false) {
  const index = await read("index.html", "utf8");
  return {
    "/": { type: "text/html; charset=utf-8", body: preview ? index.replace('<html lang="en">', '<html lang="en" data-preview="local">') : index },
    "/booth.css": { type: "text/css; charset=utf-8", body: await read("booth.css", "utf8") },
    "/booth.js": { type: "text/javascript; charset=utf-8", body: await read("booth.js", "utf8") },
    "/activity.js": { type: "text/javascript; charset=utf-8", body: await read("activity.js", "utf8") },
    "/record-editor.js": { type: "text/javascript; charset=utf-8", body: await read("record-editor.js", "utf8") },
    "/records.js": { type: "text/javascript; charset=utf-8", body: await read("records.js", "utf8") },
    "/booth.webmanifest": { type: "application/manifest+json", body: await read("booth.webmanifest", "utf8") },
    "/cinc.png": { type: "image/png", body: await read("cinc.png") },
    "/booth-icon.png": { type: "image/png", body: await read("booth-icon.png") },
    "/booth-icon-192.png": { type: "image/png", body: await read("booth-icon-192.png") },
    "/lato-regular.woff2": { type: "font/woff2", body: await read("lato-regular.woff2") },
    "/lato-bold.woff2": { type: "font/woff2", body: await read("lato-bold.woff2") },
    "/lato-black.woff2": { type: "font/woff2", body: await read("lato-black.woff2") }
  };
}
