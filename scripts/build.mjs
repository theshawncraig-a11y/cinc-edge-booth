import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { assets, loginPage } from "../server/local-assets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const virtualAssets = await assets();
const modules = {
  text: Object.fromEntries(Object.entries(virtualAssets).filter(([path]) => path !== "/cinc.png")),
  logo: virtualAssets["/cinc.png"].body.toString("base64")
};
const code = `
  export const assets = {
    ...${JSON.stringify(modules.text)},
    "/cinc.png": { type: "image/png", body: Uint8Array.from(atob(${JSON.stringify(modules.logo)}), byte => byte.charCodeAt(0)) }
  };
  export const loginPage = ${JSON.stringify(await loginPage())};
`;
await build({
  absWorkingDir: root,
  entryPoints: ["server/worker.mjs"],
  outfile: "dist/server/index.js",
  bundle: true,
  format: "esm",
  target: "es2022",
  plugins: [{
    name: "booth-static-assets",
    setup(plugin) {
      plugin.onResolve({ filter: /^booth:assets$/ }, () => ({ path: "assets", namespace: "booth" }));
      plugin.onLoad({ filter: /^assets$/, namespace: "booth" }, () => ({ contents: code, loader: "js" }));
    }
  }]
});
await mkdir(new URL("../dist/.openai/", import.meta.url), { recursive: true });
await copyFile(new URL("../.openai/hosting.json", import.meta.url), new URL("../dist/.openai/hosting.json", import.meta.url));
