import { createServer } from "node:http";
import { Readable } from "node:stream";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRuntime } from "./runtime.mjs";
import { assets, loginPage } from "./local-assets.mjs";
import { blankCsv, parseRecords, recordLine } from "./github.mjs";

const preview = process.argv.includes("--preview");
const port = Number(process.env.PORT || 4180);
const directory = new URL("../private/", import.meta.url);
const database = new URL("attendees.json", directory);
const previewCsv = new URL("preview-appointments-and-leads.csv", directory);
const localAssets = await assets(preview);
let loaded;
let queue = Promise.resolve();

async function readPreviewSheet() {
  return readFile(previewCsv, "utf-8").catch((error) => {
    if (error.code === "ENOENT") return blankCsv;
    throw error;
  });
}

const demoStore = {
  async list() {
    return { records: parseRecords(await readPreviewSheet()), spreadsheetUrl: null };
  },
  append(record) {
    const write = queue.then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const current = await readPreviewSheet();
      if (current.split(/\r?\n/u).some((row) => row.startsWith(record.id + ","))) return;
      const pending = new URL("preview-pending.csv", directory);
      await writeFile(pending, current + recordLine(record), { mode: 0o600 });
      await rename(pending, previewCsv);
    });
    queue = write.catch(() => {});
    return write;
  }
};
const app = createRuntime({
  assets: localAssets,
  loginPage: await loginPage(),
  loadAttendees: () => loaded ||= readFile(database, "utf-8").then(JSON.parse).catch((error) => {
    loaded = undefined;
    throw error;
  }),
  ...(preview ? { makeStore: () => demoStore } : {})
});

const server = createServer(async (incoming, outgoing) => {
  try {
    const method = incoming.method;
    const request = new Request(`http://127.0.0.1:${port}${incoming.url}`, {
      method,
      headers: incoming.headers,
      ...(["GET", "HEAD"].includes(method) ? {} : { body: Readable.toWeb(incoming), duplex: "half" })
    });
    const response = await app(request, process.env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch {
    outgoing.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    outgoing.end("The booth site could not complete the request.");
  }
});

server.listen(port, "127.0.0.1", () => console.log(`Local booth site: http://127.0.0.1:${port}`));
