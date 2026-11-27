const columns = [
  ["ID", "id"], ["Type", "type"], ["Status", "status"], ["First name", "firstName"],
  ["Last name", "lastName"], ["Phone", "phone"], ["Team name", "team"], ["Email", "email"],
  ["Appointment date", "date"], ["Appointment time", "time"], ["Time zone", "zone"],
  ["Booked by", "bookedBy"], ["Attendee ID", "attendeeId"], ["Saved at (UTC)", "savedAt"]
];

const header = columns.map(([name]) => name).join(",");
export const blankCsv = header + "\r\n";

function csvCell(value) {
  const safe = /^[\s\uFEFF]*[=+@-]/u.test(value) ? "'" + value : value;
  return /[",\n\r]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function recordLine(record) {
  return columns.map(([, key]) => csvCell(record[key])).join(",") + "\r\n";
}

export function parseRecords(csv) {
  const [firstLine] = csv.split(/\r?\n/u, 1);
  if (firstLine.replace(/^\uFEFF/u, "") !== header) throw new Error("Follow-up CSV columns do not match");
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
    if (cells.length !== columns.length) throw new Error("Follow-up CSV row has unexpected columns");
    records.push(Object.fromEntries(columns.map(([, key], index) => [key, cells[index]])));
  }
  return records;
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
        method: "GET", ...options, headers, redirect: "manual", signal: controller.signal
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

  async function readSheet(ref) {
    const response = await call(`${fileUrl}?ref=${encodeURIComponent(ref)}`);
    if (response.status === 404) return { csv: blankCsv };
    if (!response.ok) throw new Error(`GitHub read HTTP ${response.status}`);
    const file = await response.json();
    if (file.type !== "file" || typeof file.content !== "string" || !file.sha) {
      throw new Error("Follow-up CSV could not be read");
    }
    return { csv: fromBase64(file.content), sha: file.sha };
  }

  return {
    async list() {
      const ref = await privateBranch();
      const { csv } = await readSheet(ref);
      return {
        records: parseRecords(csv),
        spreadsheetUrl: `https://github.com/${repo}/blob/${encodeURIComponent(ref)}/${segments.map(encodeURIComponent).join("/")}`
      };
    },
    async append(record) {
      const ref = await privateBranch();
      for (let attempt = 0; attempt < 4; attempt++) {
        const { csv, sha } = await readSheet(ref);
        if (parseRecords(csv).some((row) => row.id === record.id)) return;

        const separator = csv.endsWith("\n") ? "" : "\r\n";
        const updated = csv + separator + recordLine(record);
        if (new TextEncoder().encode(updated).length >= 950_000) throw new Error("Follow-up CSV is full");

        const write = await call(fileUrl, {
          method: "PUT",
          body: JSON.stringify({
            branch: ref,
            message: "Append EDGE booth follow-up",
            content: toBase64(updated),
            sha
          })
        });
        if (write.ok) return;
        if (![409, 422].includes(write.status) || attempt === 3) {
          throw new Error(`GitHub write HTTP ${write.status}`);
        }
        await pause(140 * (attempt + 1) + Math.random() * 100);
      }
    }
  };
}
