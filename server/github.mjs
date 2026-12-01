const legacyColumns = [
  ["ID", "id"], ["Type", "type"], ["Status", "status"], ["First name", "firstName"],
  ["Last name", "lastName"], ["Phone", "phone"], ["Team name", "team"], ["Email", "email"],
  ["Appointment date", "date"], ["Appointment time", "time"], ["Time zone", "zone"],
  ["Booked by", "bookedBy"], ["Attendee ID", "attendeeId"], ["Saved at (UTC)", "savedAt"]
];

const columns = [...legacyColumns, ["Notes", "notes"]];
const legacyHeader = legacyColumns.map(([name]) => name).join(",");
const header = columns.map(([name]) => name).join(",");
export const blankCsv = header + "\r\n";

function csvCell(value) {
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" + value : value;
  return /[",\n\r]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function recordLine(record) {
  return columns.map(([, key]) => csvCell(record[key] ?? "")).join(",") + "\r\n";
}

export function writeRecords(records) {
  return blankCsv + records.map(recordLine).join("");
}

export function parseRecords(csv) {
  const [firstLine] = csv.split(/\r?\n/u, 1);
  const sourceHeader = firstLine.replace(/^\uFEFF/u, "");
  if (sourceHeader !== header && sourceHeader !== legacyHeader) throw new Error("Follow-up CSV columns do not match");
  const columnCount = sourceHeader === header ? columns.length : legacyColumns.length;
  const cellPattern = /"(?:[^"]|"")*"|[^,"\r\n]*/y;
  const records = [];
  let offset = firstLine.length + (csv[firstLine.length] === "\r" ? 2 : 1);
  while (offset < csv.length) {
    const cells = [];
    for (;;) {
      cellPattern.lastIndex = offset;
      const [cell] = cellPattern.exec(csv);
      offset = cellPattern.lastIndex;
      const value = cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell;
      cells.push(value.replace(/^'(?=[\s\uFEFF]*[=+@-])/u, ""));
      const separator = csv[offset++];
      if (separator === ",") continue;
      if (separator === "\r" && csv[offset] === "\n") offset++;
      if (separator === "\n" || separator === "\r" || separator === undefined) break;
      throw new Error("Follow-up CSV contains a malformed cell");
    }
    if (cells.length === 1 && cells[0] === "") continue;
    if (cells.length !== columnCount) throw new Error("Follow-up CSV row has unexpected columns");
    records.push(Object.fromEntries(columns.map(([, key], index) => [key, cells[index] ?? ""])));
  }
  return records;
}

export class RecordChangeError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function applyRecordChange(records, id, change) {
  const index = records.findIndex((entry) => entry.id.toLowerCase() === id);
  const original = records[index];
  const record = change(original);
  if (record === original) return { changed: false, record };
  if (record) records[index] = record;
  else records.splice(index, 1);
  return { changed: true, record };
}

export function editRecordNotes(records, id, notes, previousNotes) {
  const record = records.find((entry) => entry.id.toLowerCase() === id);
  if (!record) throw new RecordChangeError("This record could not be found.", 404);
  if (record.notes === notes) return false;
  if (record.notes !== previousNotes) {
    throw new RecordChangeError("This note changed on another device. Reopen Records to see the latest version.", 409);
  }
  record.notes = notes;
  return true;
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let start = 0; start < bytes.length; start += 8192) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
  }
  return btoa(binary);
}

function fromBase64(value) {
  return new TextDecoder().decode(Uint8Array.from(atob(value), (char) => char.charCodeAt(0)));
}

export function createGitHubStore({
  repo, token, branch, path = "edge-booth-follow-up.csv",
  request = (url, options) => globalThis.fetch(url, options),
  pause = (delay) => new Promise((resolve) => setTimeout(resolve, delay))
}) {
  if (!/^[a-z\d_.-]+\/[a-z\d_.-]+$/i.test(repo || "") || !token) {
    throw new Error("GitHub is not configured");
  }
  const segments = path.split("/");
  if (!path.toLowerCase().endsWith(".csv") || segments.some((part) => !part || part === "." || part === "..")) {
    throw new Error("GitHub CSV path is invalid");
  }
  const repoUrl = `https://api.github.com/repos/${repo.split("/").map(encodeURIComponent).join("/")}`;
  const fileUrl = `${repoUrl}/contents/${segments.map(encodeURIComponent).join("/")}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "user-agent": "CINC-EDGE-Booth",
    "x-github-api-version": "2022-11-28"
  };
  async function call(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      return await request(url, {
        method: "GET", ...options, headers: { ...headers, ...options.headers }, redirect: "manual", signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function privateBranch() {
    const response = await call(repoUrl);
    if (!response.ok) throw new Error(`GitHub repository HTTP ${response.status}`);
    const repository = await response.json();
    if (repository.private !== true) throw new Error("GitHub repository must be private");
    const ref = branch || repository.default_branch;
    if (!ref) throw new Error("GitHub branch is missing");
    return ref;
  }

  async function readSheet(ref, etag) {
    const response = await call(`${fileUrl}?ref=${encodeURIComponent(ref)}`, {
      headers: etag ? { "if-none-match": etag } : {}
    });
    if (response.status === 304) return { notModified: true, etag };
    if (response.status === 404) return { csv: blankCsv };
    if (!response.ok) throw new Error(`GitHub read HTTP ${response.status}`);
    const file = await response.json();
    if (file.type !== "file" || typeof file.content !== "string" || !file.sha) {
      throw new Error("Follow-up CSV could not be read");
    }
    return { csv: fromBase64(file.content), sha: file.sha, etag: response.headers.get("etag") };
  }

  async function mutate(message, applyChange) {
    const ref = await privateBranch();
    for (let attempt = 0; attempt < 4; attempt++) {
      const { csv, sha } = await readSheet(ref);
      const records = parseRecords(csv);
      if (!applyChange(records)) return;
      const updated = writeRecords(records);
      if (new TextEncoder().encode(updated).length >= 950_000) throw new Error("Follow-up CSV is full");

      const write = await call(fileUrl, {
        method: "PUT",
        body: JSON.stringify({ branch: ref, message, content: toBase64(updated), sha })
      });
      if (write.ok) return;
      if (![409, 422].includes(write.status) || attempt === 3) {
        throw new Error(`GitHub write HTTP ${write.status}`);
      }
      await pause(140 * (attempt + 1) + Math.random() * 100);
    }
  }

  return {
    async activity(etag) {
      const sheet = await readSheet(await privateBranch(), etag);
      if (sheet.notModified) return sheet;
      return { records: parseRecords(sheet.csv), etag: sheet.etag };
    },
    async list() {
      const ref = await privateBranch();
      const { csv } = await readSheet(ref);
      return {
        records: parseRecords(csv),
        spreadsheetUrl: `https://github.com/${repo}/blob/${encodeURIComponent(ref)}/${segments.map(encodeURIComponent).join("/")}`
      };
    },
    async append(record) {
      let existing;
      await mutate("Append EDGE booth follow-up", (records) => {
        existing = records.find((row) => row.id.toLowerCase() === record.id);
        if (existing) return false;
        records.push(record);
        return true;
      });
      return existing || record;
    },
    async updateNotes(id, notes, previousNotes) {
      await mutate("Update EDGE booth conversation notes", (records) => editRecordNotes(records, id, notes, previousNotes));
      return { id, notes };
    },
    async changeRecord(id, change, message) {
      let result;
      await mutate(message, (records) => {
        result = applyRecordChange(records, id, change);
        return result.changed;
      });
      return result.record;
    }
  };
}
