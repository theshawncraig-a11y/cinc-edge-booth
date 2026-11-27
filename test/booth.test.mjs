import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, findAttendees, makeRecord } from "../server/app.mjs";
import { blankCsv, createGitHubStore } from "../server/github.mjs";

const attendee = {
  id: "A0001", firstName: "Renée", lastName: "de León",
  email: "renee@example.test", phone: "+14155550123", alternatePhone: "4155550124",
  team: "North Coast Realty"
};
const id = "11111111-1111-4111-8111-111111111111";
const booking = {
  id, kind: "appointment", bookedBy: "JB",
  date: "2026-12-08", time: "14:10", zone: "America/New_York"
};

test("lookup searches the workbook's contacts by name, email, both numbers, and team", () => {
  for (const [field, query] of [
    ["firstName", "Renee de"], ["lastName", "de Leon"], ["email", "renee@"],
    ["phone", "(415) 555-0124"], ["team", "north coast"]
  ]) {
    assert.equal(findAttendees([attendee], field, query)[0].id, "A0001");
  }
});

test("an appointment accepts empty contacts and preserves the selected local minute", () => {
  const record = makeRecord(booking, new Date("2026-12-01T18:00:00Z"));
  assert.equal(record.firstName, "");
  assert.equal(record.email, "");
  assert.equal(record.date, "2026-12-08");
  assert.equal(record.time, "14:10");
  assert.equal(record.zone, "America/New_York");
  assert.equal(record.status, "Invite pending");
});

test("a lead accepts empty contacts without scheduling details", () => {
  const record = makeRecord({ id, kind: "lead" }, new Date("2026-12-01T18:00:00Z"));
  assert.equal(record.status, "Follow-up pending");
  assert.equal(record.date, "");
  assert.equal(record.zone, "");
});

test("invalid date, time, rep or zone is rejected", () => {
  for (const entry of [
    { date: "2026-02-29" }, { time: "24:00" }, { bookedBy: "Other" }, { zone: "Mars/Olympus" }
  ]) assert.throws(() => makeRecord({ ...booking, ...entry }), { status: 400 });
});

test("attendee lookup requires staff access and POST keeps search terms out of URLs", async () => {
  const app = createApp({ assets: {}, loadAttendees: async () => [attendee], makeStore: () => null });
  const query = new Request("https://booth.example/api/attendees/search", {
    method: "POST", headers: { origin: "https://booth.example", "content-type": "application/json" },
    body: JSON.stringify({ field: "email", query: "renee@" })
  });
  assert.equal((await app(query.clone(), {}, false)).status, 401);
  const response = await app(query, {}, true);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal((await response.json()).matches[0].firstName, "Renée");
});

test("a failed spreadsheet write does not produce a save confirmation", async () => {
  const app = createApp({ assets: {}, makeStore: () => ({ append: async () => { throw new Error("offline"); } }) });
  const response = await app(new Request("https://booth.example/api/records", {
    method: "POST", headers: { origin: "https://booth.example", "content-type": "application/json" },
    body: JSON.stringify(booking)
  }), {}, true);
  assert.equal(response.status, 503);
});

test("GitHub appends both records after concurrent edits and suppresses duplicate retries", async () => {
  let csv = blankCsv;
  let revision = 0;
  const encode = (value) => Buffer.from(value).toString("base64");
  const reply = (value, status = 200) => Response.json(value, { status });
  const fetchGitHub = async (url, request) => {
    assert.equal(request.redirect, "manual");
    const path = new URL(url).pathname;
    if (path === "/repos/example/booth") return reply({ private: true, default_branch: "main" });
    if (request.method === "GET") return reply({ type: "file", sha: String(revision), content: encode(csv) });
    const change = JSON.parse(request.body);
    assert.equal(change.branch, "main");
    if (change.sha !== String(revision)) return reply({}, 409);
    revision++;
    csv = Buffer.from(change.content, "base64").toString();
    return reply({ commit: { sha: String(revision) } });
  };
  const store = createGitHubStore({ repo: "example/booth", token: "fixture", request: fetchGitHub, pause: async () => {} });
  const records = [
    makeRecord({ ...booking, phone: "+14155550123" }),
    makeRecord({ id: "22222222-2222-4222-8222-222222222222", kind: "lead", team: '=HYPERLINK("x")' })
  ];
  await Promise.all(records.map((record) => store.append(record)));
  await store.append(records[0]);
  assert.equal(revision, 2);
  assert.match(csv, /Invite pending/);
  assert.match(csv, /Follow-up pending/);
  assert.ok(csv.includes("'=HYPERLINK"));
  assert.ok(csv.includes("'+14155550123"));
});

test("a public GitHub repository is refused before any CSV request", async () => {
  let calls = 0;
  const store = createGitHubStore({
    repo: "example/booth", token: "fixture",
    request: async () => { calls++; return Response.json({ private: false }); }
  });
  await assert.rejects(store.append(makeRecord(booking)), /private/);
  assert.equal(calls, 1);
});
