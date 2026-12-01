import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp, makeRecord } from "../server/app.mjs";
import { applyRecordChange } from "../server/github.mjs";

const origin = "https://booth.example";
const appointmentId = "11111111-1111-4111-8111-111111111111";
const leadId = "22222222-2222-4222-8222-222222222222";

function fixture() {
  const when = new Date("2026-12-01T17:30:00Z");
  const records = [
    makeRecord({ kind: "appointment", id: appointmentId, firstName: "Cam", date: "2026-12-08",
      time: "14:00", zone: "America/Los_Angeles", bookedBy: "JB", notes: "Current note", attendeeId: "123" }, when),
    makeRecord({ kind: "lead", id: leadId, firstName: "Alex", notes: "Call Monday" }, when)
  ];
  const app = createApp({ assets: {}, makeStore: () => ({
    changeRecord: async (id, change) => applyRecordChange(records, id, change).record,
    list: async () => ({ records })
  }) });
  const post = (path, data, authorized = true, sender = origin) => app(new Request(origin + path, {
    method: "POST", headers: { origin: sender, "content-type": "application/json" }, body: JSON.stringify(data)
  }), {}, authorized);
  return { records, post };
}

test("edits a lead and reschedules an appointment without overwriting unrelated fields", async () => {
  const { records, post } = fixture();
  const appointment = await post("/api/records/edit", {
    id: appointmentId,
    changes: { firstName: "", date: "2026-12-09", time: "15:20", zone: "America/New_York" },
    previous: { firstName: "Cam", date: "2026-12-08", time: "14:00", zone: "America/Los_Angeles" }
  });
  assert.equal(appointment.status, 200);
  assert.equal((await appointment.json()).record.time, "15:20");
  assert.equal(records[0].firstName, "");
  assert.equal(records[0].date, "2026-12-09");
  assert.equal(records[0].zone, "America/New_York");
  assert.equal(records[0].notes, "Current note");
  assert.equal(records[0].attendeeId, "123");
  assert.equal(records[0].savedAt, "2026-12-01T17:30:00.000Z");
  const lead = await post("/api/records/edit", {
    id: leadId, changes: { team: "North team", notes: "Call Tuesday" },
    previous: { team: "", notes: "Call Monday" }
  });
  assert.equal(lead.status, 200);
  assert.equal(records[1].team, "North team");
  assert.equal(records[1].notes, "Call Tuesday");
});

test("changes require sign-in and same origin, and reject stale or invalid edits", async () => {
  const { records, post } = fixture();
  const edit = { id: appointmentId, changes: { firstName: "New" }, previous: { firstName: "Stale" } };
  assert.equal((await post("/api/records/edit", edit, false)).status, 401);
  assert.equal((await post("/api/records/edit", edit, true, "https://other.example")).status, 403);
  assert.equal((await post("/api/records/edit", edit)).status, 409);
  assert.equal((await post("/api/records/edit", {
    id: appointmentId, changes: { time: "99:00" }, previous: { time: "14:00" }
  })).status, 400);
  assert.equal((await post("/api/records/edit", {
    id: leadId, changes: { type: "Appointment" }, previous: { type: "Lead" }
  })).status, 400);
  assert.equal(records[0].firstName, "Cam");
});

test("delete is appointment-only, rejects a stale confirmation, and can be retried", async () => {
  const { records, post } = fixture();
  const body = { id: appointmentId, previous: {
    firstName: "Cam", lastName: "", date: "2026-12-08", time: "14:00", zone: "America/Los_Angeles"
  } };
  assert.equal((await post("/api/records/delete", body, false)).status, 401);
  assert.equal((await post("/api/records/delete", { ...body, id: leadId })).status, 400);
  assert.equal((await post("/api/records/delete", {
    ...body, previous: { ...body.previous, time: "12:00" }
  })).status, 409);
  assert.equal((await post("/api/records/delete", body)).status, 200);
  assert.equal((await post("/api/records/delete", body)).status, 200);
  assert.deepEqual(records.map((record) => record.id), [leadId]);
});
