import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, makeRecord } from "../server/app.mjs";
import { createGitHubStore, parseRecords } from "../server/github.mjs";

const legacy = "ID,Type,Status,First name,Last name,Phone,Team name,Email,Appointment date,Appointment time,Time zone,Booked by,Attendee ID,Saved at (UTC)\r\n";
const id = "11111111-1111-4111-8111-111111111111";
const secondId = "22222222-2222-4222-8222-222222222222";
const previous = legacy + `${id},Lead,Follow-up pending,Jamie,,,,,,,,Shawn,,2026-11-28T15:30:00.000Z\r\n`;
const note = 'Discussed a demo, Thursday.\nAsked for the "team" plan.';
const origin = "https://booth.example";

test("legacy records gain an empty Notes field and upgrades preserve old rows", async () => {
  assert.equal(parseRecords(previous)[0].notes, "");
  let stored = previous;
  const fixture = async (url, options) => {
    if (url.endsWith("/booth")) return Response.json({ private: true, default_branch: "main" });
    if (options.method === "GET") return Response.json({ type: "file", sha: "1", content: Buffer.from(stored).toString("base64") });
    stored = Buffer.from(JSON.parse(options.body).content, "base64").toString();
    return Response.json({ ok: true });
  };
  const store = createGitHubStore({ repo: "example/booth", token: "fixture", request: fixture });
  await store.append(makeRecord({ kind: "lead", id: secondId, notes: note }));
  assert.match(stored, /Saved at \(UTC\),Notes/);
  const rows = parseRecords(stored);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].firstName, "Jamie");
  assert.equal(rows[1].notes, note);
  await store.updateNotes(id, "Call on Friday", "");
  assert.equal(parseRecords(stored)[0].notes, "Call on Friday");
  assert.equal(parseRecords(stored)[1].notes, note);
  await store.updateNotes(id, "Call on Friday", "");
  await assert.rejects(() => store.updateNotes(id, "Call today", ""), { status: 409 });
});

test("the activity endpoint is staff-only, newest first, and responds to conditional requests", async () => {
  const early = makeRecord({ id, kind: "lead", phone: "+14155550123", notes: "Private note" }, new Date("2026-11-28T15:30:00Z"));
  const later = makeRecord({
    id: secondId, kind: "appointment", date: "2026-12-04", time: "14:00",
    zone: "America/Los_Angeles", bookedBy: "Alvaro"
  }, new Date("2026-11-28T15:31:00Z"));
  const app = createApp({
    assets: {}, makeStore: () => ({
      activity: async (tag) => tag === '"feed-1"'
        ? { notModified: true, etag: tag }
        : { records: [early, later], etag: '"feed-1"' }
    })
  });
  assert.equal((await app(new Request(origin + "/api/activity"), {}, false)).status, 401);
  const first = await app(new Request(origin + "/api/activity"), {}, true);
  assert.equal(first.headers.get("etag"), '"feed-1"');
  assert.match(first.headers.get("cache-control"), /private, no-store/);
  const rows = (await first.json()).activity;
  assert.deepEqual(rows.map((row) => row.id), [secondId, id]);
  assert.equal(Object.hasOwn(rows[1], "notes"), false);
  assert.equal(Object.hasOwn(rows[1], "phone"), false);
  const next = await app(new Request(origin + "/api/activity", { headers: { "if-none-match": '"feed-1"' } }), {}, true);
  assert.equal(next.status, 304);
});

test("post-save note edits require staff authentication and the same origin", async () => {
  const saved = [];
  const app = createApp({ assets: {}, makeStore: () => ({
    updateNotes: async (...args) => { saved.push(args); return { id, notes: args[1] }; }
  }) });
  const request = (from = origin) => new Request(origin + "/api/records/notes", {
    method: "POST", headers: { origin: from, "content-type": "application/json" },
    body: JSON.stringify({ id, notes: note, previousNotes: "" })
  });
  assert.equal((await app(request(), {}, false)).status, 401);
  assert.equal((await app(request("https://other.example"), {}, true)).status, 403);
  const updated = await app(request(), {}, true);
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).record.notes, note);
  assert.deepEqual(saved, [[id, note, ""]]);
});
