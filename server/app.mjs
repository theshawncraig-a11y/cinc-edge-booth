import { blankCsv, recordLine } from "./github.mjs";

export const contactFields = ["firstName", "lastName", "phone", "team", "email"];
const staff = ["Alvaro", "JB", "Shawn"];
const attendeeColumns = ["id", ...contactFields, "alternatePhone"];

class InputError extends Error {
  status = 400;
}

const plain = (value, max = 180) => typeof value === "string"
  ? value.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim().slice(0, max)
  : "";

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
      || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(input.id)) {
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
    date, time, zone, bookedBy, attendeeId: plain(input.attendeeId, 40), savedAt: now.toISOString()
  };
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
  const csv = blankCsv + records.filter((record) => record.type === selection.type).map(recordLine).join("");
  return new Response("\uFEFF" + csv, {
    headers: {
      ...baseHeaders,
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${selection.filename}"`
    }
  });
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

    const recordsRoute = path === "/api/records" || path === "/api/records/export";
    try {
      if (request.method === "GET" && recordsRoute) {
        if (path === "/api/records") return json(await makeStore(env).list());
        const type = url.searchParams.get("type");
        if (!Object.hasOwn(exportTypes, type)) return json({ error: "Choose Appointments or Leads." }, 400);
        return exportRecords((await makeStore(env).list()).records, exportTypes[type]);
      }
      if (request.method !== "POST" || path === "/api/records/export") return json({ error: "Method not allowed." }, 405);
      if (request.headers.get("origin") !== (env.PUBLIC_ORIGIN || url.origin)) {
        return json({ error: "Open the booth website directly to continue." }, 403);
      }
      const input = await readJson(request);
      if (path === "/api/attendees/search") {
        return json({ matches: findAttendees(await loadAttendees(env), input?.field, input?.query) });
      }
      if (path === "/api/records") {
        const record = makeRecord(input);
        await makeStore(env).append(record);
        return json({ status: "saved" }, 201);
      }
      return json({ error: "Page not found." }, 404);
    } catch (error) {
      if (error instanceof InputError) return json({ error: error.message }, 400);
      const reason = String(error.message || error.name).replace(/(?:github_pat_|gh[oprsu]_)[\w_]+/gu, "[redacted]").slice(0, 180);
      console.error(recordsRoute ? "Follow-up spreadsheet unavailable" : "Attendee lookup unavailable", reason);
      const message = recordsRoute
        ? request.method === "POST" ? "Couldn’t save to the follow-up sheet. Check your connection and try again."
          : "Couldn’t load the follow-up sheet. Try again."
        : "Attendee lookup is unavailable. You can enter the details manually.";
      return json({ error: message }, 503);
    }
  };
}
