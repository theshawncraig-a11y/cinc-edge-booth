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

  return {
    async append(record) {
      const repoResponse = await call(repoUrl);
      if (!repoResponse.ok) throw new Error(`GitHub repository HTTP ${repoResponse.status}`);
      const repository = await repoResponse.json();
      if (repository.private !== true) throw new Error("GitHub repository must be private");
      const ref = branch || repository.default_branch;
      if (!ref) throw new Error("GitHub branch is missing");

      for (let attempt = 0; attempt < 4; attempt++) {
        const read = await call(`${fileUrl}?ref=${encodeURIComponent(ref)}`);
        let sha;
        let csv = blankCsv;
        if (read.ok) {
          const file = await read.json();
          if (file.type !== "file" || typeof file.content !== "string" || !file.sha) {
            throw new Error("Follow-up CSV could not be read");
          }
          sha = file.sha;
          csv = fromBase64(file.content);
          if (csv.split(/\r?\n/u, 1)[0] !== header) throw new Error("Follow-up CSV columns do not match");
          if (csv.split(/\r?\n/u).some((line) => line.startsWith(record.id + ","))) return;
        } else if (read.status !== 404) {
          throw new Error(`GitHub read HTTP ${read.status}`);
        }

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
