import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRuntime } from "./runtime.mjs";
import { assets, loginPage } from "./local-assets.mjs";
import { applyRecordChange, blankCsv, editRecordNotes, parseRecords, writeRecords } from "./github.mjs";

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

function updatePreview(applyChange) {
  const write = queue.then(async () => {
    const records = parseRecords(await readPreviewSheet());
    if (!applyChange(records)) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const pending = new URL("preview-pending.csv", directory);
    await writeFile(pending, writeRecords(records), { mode: 0o600 });
    await rename(pending, previewCsv);
  });
  queue = write.catch(() => {});
  return write;
}

const demoStore = {
  async activity(previousTag) {
    const csv = await readPreviewSheet();
    const etag = '"' + createHash("sha256").update(csv).digest("hex") + '"';
    return previousTag === etag ? { notModified: true, etag } : { records: parseRecords(csv), etag };
  },
  async list() {
    return { records: parseRecords(await readPreviewSheet()), spreadsheetUrl: null };
  },
  async append(record) {
    let existing;
    await updatePreview((records) => {
      existing = records.find((row) => row.id === record.id);
      if (existing) return false;
      records.push(record);
      return true;
    });
    return existing || record;
  },
  async updateNotes(id, notes, previousNotes) {
    await updatePreview((records) => editRecordNotes(records, id, notes, previousNotes));
    return { id, notes };
  },
  async changeRecord(id, change) {
    let result;
    await updatePreview((records) => {
      result = applyRecordChange(records, id, change);
      return result.changed;
    });
    return result.record;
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
