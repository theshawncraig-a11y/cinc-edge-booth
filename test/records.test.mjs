import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, makeRecord } from "../server/app.mjs";
import { blankCsv, createGitHubStore, parseRecords, recordLine } from "../server/github.mjs";

const appointment = makeRecord({
  id: "11111111-1111-4111-8111-111111111111", kind: "appointment",
  firstName: "Renée", team: 'The "Coast", Inc.', phone: "+14155550123",
  date: "2026-12-08", time: "14:10", zone: "America/New_York", bookedBy: "JB"
});
const lead = makeRecord({
  id: "22222222-2222-4222-8222-222222222222", kind: "lead", firstName: "=2+2"
});
const csv = blankCsv + recordLine(appointment) + recordLine(lead);
const spreadsheetUrl = "https://github.com/example/follow-up/blob/main/edge-booth-follow-up.csv";

test("records decode quoted cells, multiline values and spreadsheet-safe phone numbers", () => {
  const edited = csv.replace('The ""Coast"", Inc.', 'The ""Coast"",\r\nInc.');
  const records = parseRecords(edited);
  assert.equal(records[0].team, 'The "Coast",\r\nInc.');
  assert.equal(records[0].phone, "+14155550123");
  assert.equal(records[1].firstName, "=2+2");
  assert.deepEqual(parseRecords(blankCsv), []);
  assert.throws(() => parseRecords("Name,Phone\nTest,123"), /columns/);
});

test("GitHub Records uses the same private file and returns its browser link", async () => {
  const request = async (url) => new URL(url).pathname === "/repos/example/follow-up"
    ? Response.json({ private: true, default_branch: "main" })
    : Response.json({ type: "file", sha: "abc", content: Buffer.from(csv).toString("base64") });
  const store = createGitHubStore({ repo: "example/follow-up", token: "fixture", request });
  const rows = await store.list();
  assert.equal(rows.spreadsheetUrl, spreadsheetUrl);
  assert.deepEqual(rows.records, [appointment, lead]);
});

test("view and separate exports require booth authentication", async () => {
  const app = createApp({
    assets: {},
    makeStore: () => ({ list: async () => ({ records: [appointment, lead], spreadsheetUrl }) })
  });
  const origin = "https://booth.example";
  for (const path of ["/api/records", "/api/records/export?type=lead"]) {
    assert.equal((await app(new Request(origin + path), {}, false)).status, 401);
  }
  const list = await app(new Request(origin + "/api/records"), {}, true);
  assert.equal(list.headers.get("cache-control"), "private, no-store");
  assert.deepEqual((await list.json()).records, [appointment, lead]);
  const exportLead = await app(new Request(origin + "/api/records/export?type=lead"), {}, true);
  assert.match(exportLead.headers.get("content-disposition"), /edge-leads\.csv/);
  const exported = (await exportLead.text()).replace(/^\uFEFF/u, "");
  assert.match(exported, /'=2\+2/);
  assert.deepEqual(parseRecords(exported), [lead]);
  const exportAppointment = await app(new Request(origin + "/api/records/export?type=appointment"), {}, true);
  assert.match(exportAppointment.headers.get("content-disposition"), /edge-appointments\.csv/);
  assert.deepEqual(parseRecords(await exportAppointment.text()), [appointment]);
  assert.equal((await app(new Request(origin + "/api/records/export?type=other"), {}, true)).status, 400);
});
