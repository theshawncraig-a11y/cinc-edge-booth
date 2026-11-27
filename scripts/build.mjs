import { mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { assets, loginPage } from "../server/local-assets.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const virtualAssets = await assets();
const encodedAssets = Object.fromEntries(Object.entries(virtualAssets).map(([path, asset]) => [
  path,
  typeof asset.body === "string" ? asset : { ...asset, body: asset.body.toString("base64"), binary: true }
]));
const code = `
  export const assets = ${JSON.stringify(encodedAssets)};
  for (const asset of Object.values(assets)) {
    if (asset.binary) asset.body = Uint8Array.from(atob(asset.body), byte => byte.charCodeAt(0));
  }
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
