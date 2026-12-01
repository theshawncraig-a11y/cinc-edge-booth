import { RecordChangeError, writeRecords } from "./github.mjs";

export const contactFields = ["firstName", "lastName", "phone", "team", "email"];
const staff = ["Alvaro", "JB", "Shawn"];
const attendeeColumns = ["id", ...contactFields, "alternatePhone"];
const recordId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
const activityFields = ["id", "type", "firstName", "lastName", "team", "date", "time", "zone", "bookedBy", "savedAt"];
const appointmentFields = ["date", "time", "zone"];
const deleteSnapshotFields = ["firstName", "lastName", ...appointmentFields];

class InputError extends Error {
  status = 400;
}

const plain = (value, max = 180) => typeof value === "string"
  ? value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim().slice(0, max)
  : "";

function cleanNotes(value) {
  if (typeof value !== "string") return "";
  return value.replace(/\r\n?/gu, "\n").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/gu, " ").trim().slice(0, 2000);
}

function searchText(value) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/gu, " ");
}

export function findAttendees(attendees, field, query) {
  if (!contactFields.includes(field)) return [];
  const normalize = field === "phone"
    ? (value) => value.replace(/\D/gu, "")
    : searchText;
  const needle = normalize(plain(query));
  if (needle.length < (field === "phone" ? 3 : 2)) return [];
  const matches = [];
  for (const attendee of attendees) {
    const values = [attendee[field]];
    if (field === "firstName" || field === "lastName") {
      values.push(`${attendee.firstName} ${attendee.lastName}`);
    }
    if (field === "phone") values.push(attendee.alternatePhone);
    const scores = values.map((value) => {
      const normalized = normalize(value || "");
      if (normalized === needle) return 0;
      if (normalized.startsWith(needle)) return 1;
      return normalized.includes(needle) ? 2 : 3;
    });
    const score = Math.min(...scores);
    if (score < 3) matches.push({ attendee, score });
  }
  return matches.sort((a, b) => a.score - b.score).slice(0, 6).map(({ attendee }) => (
    Object.fromEntries(["id", ...contactFields].map((fieldName) => [fieldName, attendee[fieldName] || ""]))
  ));
}

function validZone(zone) {
  if (!/^(?:[a-z_-]+(?:\/[a-z\d_+.-]+)+|UTC)$/iu.test(zone)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function makeRecord(input, now = new Date()) {
  if (!input || !["appointment", "lead"].includes(input.kind)
      || typeof input.id !== "string"
      || !recordId.test(input.id)) {
    throw new InputError("This request could not be saved. Return to the home screen and try again.");
  }
  const appointment = input.kind === "appointment";
  const date = appointment ? plain(input.date, 10) : "";
  const time = appointment ? plain(input.time, 5) : "";
  const zone = appointment ? plain(input.zone, 80) : "";
  const bookedBy = staff.includes(input.bookedBy) ? input.bookedBy : "";
  if (appointment) {
    const parsedDate = new Date(date + "T00:00:00Z");
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.date)
        || Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date
        || !/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(input.time) || !validZone(zone) || !bookedBy) {
      throw new InputError("Choose a valid date, time, time zone, and staff member.");
    }
  }
  return {
    id: input.id.toLowerCase(), type: appointment ? "Appointment" : "Lead",
    status: appointment ? "Invite pending" : "Follow-up pending",
    ...Object.fromEntries(contactFields.map((field) => [field, plain(input[field], field === "phone" ? 60 : 254)])),
    date, time, zone, bookedBy, attendeeId: plain(input.attendeeId, 40), savedAt: now.toISOString(),
    notes: cleanNotes(input.notes)
  };
}

function revisedRecord(record, changes, previous) {
  if (!record) throw new RecordChangeError("This record could not be found.", 404);
  const isAppointment = record.type === "Appointment";
  const allowed = [...contactFields, "notes", "bookedBy", ...(isAppointment ? appointmentFields : [])];
  const fields = Object.keys(changes);
  if (fields.some((field) => !allowed.includes(field)
      || typeof changes[field] !== "string" || !Object.hasOwn(previous, field) || typeof previous[field] !== "string")) {
    throw new InputError("Choose valid fields to edit.");
  }
  if (!fields.length) return record;
  const validated = makeRecord({ ...record, ...changes, kind: isAppointment ? "appointment" : "lead" });
  const changed = fields.filter((field) => validated[field] !== record[field]);
  if (changed.some((field) => record[field] !== previous[field])) {
    throw new RecordChangeError("This record changed on another device. Reopen Records to see the latest version.", 409);
  }
  if (!changed.length) return record;
  return { ...record, ...Object.fromEntries(changed.map((field) => [field, validated[field]])) };
}

function confirmedAppointmentDelete(record, previous) {
  if (!record) return;
  if (record.type !== "Appointment") throw new InputError("Only appointments can be deleted here.");
  if (deleteSnapshotFields.some((field) => record[field] !== previous[field])) {
    throw new RecordChangeError("This appointment changed on another device. Reopen Records before deleting it.", 409);
  }
}

function isFieldMap(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const baseHeaders = {
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff"
};

function json(value, status = 200) {
  return Response.json(value, { status, headers: baseHeaders });
}

const exportTypes = {
  appointment: { type: "Appointment", filename: "edge-appointments.csv" },
  lead: { type: "Lead", filename: "edge-leads.csv" }
};

function exportRecords(records, selection) {
  const csv = writeRecords(records.filter((record) => record.type === selection.type));
  return new Response("\uFEFF" + csv, {
    headers: {
      ...baseHeaders,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${selection.filename}"`
    }
  });
}

async function getActivity(request, store) {
  const supplied = request.headers.get("if-none-match") || "";
  const etag = /^(?:W\/)?"[a-z\d_-]{1,120}"$/iu.test(supplied) ? supplied : undefined;
  const result = await store.activity(etag);
  const headers = { ...baseHeaders, ...(result.etag ? { etag: result.etag } : {}) };
  if (result.notModified) return new Response(null, { status: 304, headers });
  const activity = result.records.filter((row) => row.type === "Appointment" || row.type === "Lead")
    .sort((left, right) => right.savedAt.localeCompare(left.savedAt))
    .slice(0, 50)
    .map((row) => Object.fromEntries(activityFields.map((field) => [field, row[field]])));
  return Response.json({ activity }, { headers });
}

async function readJson(request, limit = 8192) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    throw new InputError("Expected a JSON request.");
  }
  const reader = request.body?.getReader();
  if (!reader) throw new InputError("Missing request.");
  let size = 0;
  let data = "";
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new InputError("This request is too large.");
      }
      data += decoder.decode(value, { stream: true });
    }
    return JSON.parse(data + decoder.decode());
  } catch (error) {
    if (error instanceof InputError) throw error;
    throw new InputError("The request could not be read.");
  }
}

export function createApp({ assets, makeStore, loadAttendees, importAttendees }) {
  return async (request, env, authorized = false) => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/api/admin/attendees" && request.method === "PUT" && importAttendees) {
      if (!env.ATTENDEE_IMPORT_TOKEN || request.headers.get("authorization") !== `Bearer ${env.ATTENDEE_IMPORT_TOKEN}`) {
        return json({ error: "Staff access required." }, 401);
      }
      try {
        const data = await readJson(request, 1_000_000);
        if (!Array.isArray(data) || !data.length || data.length > 5000
            || data.some((row) => !row?.id || attendeeColumns.some((field) => typeof row[field] !== "string"))) {
          throw new InputError("Invalid attendee data.");
        }
        await importAttendees(env, data.map((row) => (
          Object.fromEntries(attendeeColumns.map((field) => [field, plain(row[field], 254)]))
        )));
        return json({ count: data.length });
      } catch (error) {
        return json({ error: error instanceof InputError ? error.message : "The attendee list could not be imported." }, error.status || 503);
      }
    }
    if (!authorized) return json({ error: "Staff access required." }, 401);

    if (!path.startsWith("/api/")) {
      const asset = Object.hasOwn(assets, path) ? assets[path] : undefined;
      if (!asset || !["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 404, headers: baseHeaders });
      return new Response(request.method === "HEAD" ? null : asset.body, {
        headers: { ...baseHeaders, "content-type": asset.type }
      });
    }

    const recordsRoute = path === "/api/records" || path.startsWith("/api/records/");
    try {
      if (request.method === "GET" && path === "/api/activity") return await getActivity(request, makeStore(env));
      if (request.method === "GET" && (path === "/api/records" || path === "/api/records/export")) {
        if (path === "/api/records") return json(await makeStore(env).list());
        const type = url.searchParams.get("type");
        if (!Object.hasOwn(exportTypes, type)) return json({ error: "Choose Appointments or Leads." }, 400);
        return exportRecords((await makeStore(env).list()).records, exportTypes[type]);
      }
      if (request.method !== "POST" || path === "/api/records/export" || path === "/api/activity") return json({ error: "Method not allowed." }, 405);
      if (request.headers.get("origin") !== (env.PUBLIC_ORIGIN || url.origin)) {
        return json({ error: "Open the booth website directly to continue." }, 403);
      }
      const input = await readJson(request, recordsRoute ? 32_768 : undefined);
      if (path === "/api/attendees/search") {
        return json({ matches: findAttendees(await loadAttendees(env), input?.field, input?.query) });
      }
      if (path === "/api/records") {
        const record = makeRecord(input);
        const saved = await makeStore(env).append(record);
        return json({ status: "saved", record: { id: record.id, notes: saved?.notes ?? record.notes } }, 201);
      }
      if (path === "/api/records/notes") {
        if (typeof input?.id !== "string" || !recordId.test(input.id)
            || typeof input.notes !== "string" || typeof input.previousNotes !== "string") {
          throw new InputError("Choose a record and enter conversation notes.");
        }
        const record = await makeStore(env).updateNotes(input.id.toLowerCase(), cleanNotes(input.notes), input.previousNotes);
        return json({ status: "saved", record });
      }
      if (path === "/api/records/edit" || path === "/api/records/delete") {
        if (typeof input?.id !== "string" || !recordId.test(input.id) || !isFieldMap(input.previous)) {
          throw new InputError("Choose a saved record first.");
        }
        const id = input.id.toLowerCase();
        if (path === "/api/records/delete") {
          if (deleteSnapshotFields.some((field) => typeof input.previous[field] !== "string")) {
            throw new InputError("Confirm the appointment details before deleting.");
          }
          await makeStore(env).changeRecord(id, (current) => confirmedAppointmentDelete(current, input.previous),
            "Delete EDGE booth appointment");
          return json({ status: "deleted", id });
        }
        if (!isFieldMap(input.changes)) throw new InputError("Choose fields to edit.");
        const record = await makeStore(env).changeRecord(id, (current) => revisedRecord(current, input.changes, input.previous),
          "Edit EDGE booth record");
        return json({ status: "saved", record });
      }
      return json({ error: "Page not found." }, 404);
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message }, 400);
      if (error instanceof RecordChangeError) return json({ error: error.message }, error.status);
      const reason = String(error.message || error.name).replace(/(?:github_pat_|gh[oprsu]_)[\w_]+/gu, "[redacted]").slice(0, 180);
      console.error(recordsRoute || path === "/api/activity" ? "Follow-up spreadsheet unavailable" : "Attendee lookup unavailable", reason);
      const message = path === "/api/records/delete" ? "Couldn’t delete the appointment. Try again."
        : recordsRoute
          ? request.method === "POST" ? "Couldn’t save to the follow-up sheet. Check your connection and try again."
          : "Couldn’t load the follow-up sheet. Try again."
        : path === "/api/activity" ? "Couldn’t refresh activity."
          : "Attendee lookup is unavailable. You can enter the details manually.";
      return json({ error: message }, 503);
    }
  };
}
