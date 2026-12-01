import { setupRecords } from "./records.js";
import { setupActivity } from "./activity.js";
import { setupRecordEditor } from "./record-editor.js";

const select = (query) => document.querySelector(query);
const all = (query) => [...document.querySelectorAll(query)];
const contact = select("#contact-form");
const schedule = select("#schedule-form");
const date = schedule.elements.date;
const time = schedule.elements.time;
const zone = schedule.elements.zone;
const bookedBy = schedule.elements.bookedBy;
const matches = select("[data-matches]");
const lookupStatus = select("[data-lookup-status]");
const timeButtons = all("[data-time]");
const scheduleError = select("[data-schedule-error]");
const contactError = select("[data-contact-error]");
const notesDialog = select('[data-dialog="notes"]');
const notesForm = select("[data-notes-form]");
const zoneNames = new Map([
  ["America/Los_Angeles", "Pacific"], ["America/Denver", "Mountain"],
  ["America/Phoenix", "Arizona"], ["America/Chicago", "Central"],
  ["America/New_York", "Eastern"], ["America/Anchorage", "Alaska"],
  ["Pacific/Honolulu", "Hawaii"], ["America/Halifax", "Atlantic"],
  ["America/St_Johns", "Newfoundland"], ["UTC", "UTC"]
]);
const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const contactKeys = ["firstName", "lastName", "phone", "team", "email"];
const staff = ["Alvaro", "JB", "Shawn"];
const dayNames = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const fullWeekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" });
const dayOfMonth = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dates = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const fullDates = new Intl.DateTimeFormat("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const months = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
const times = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const isLocalPreview = document.documentElement.dataset.preview === "local";
let kind;
let id;
let attendeeId;
let weekStart;
let openMonth;
let activeScreen = "home";
let lookupTimer;
let lookupRequest;
let isSaving = false;
let lastSavedRecord;
let noteEdit;

select(".preview-note").hidden = !isLocalPreview;

const visualViewport = window.visualViewport;
if (visualViewport) {
  const updateKeyboard = () => {
    const editingContact = contact.contains(document.activeElement) && document.activeElement.matches("input, textarea");
    document.body.toggleAttribute("data-keyboard", editingContact && window.innerHeight - visualViewport.height > 120);
  };
  visualViewport.addEventListener("resize", updateKeyboard);
  contact.addEventListener("focusin", updateKeyboard);
  contact.addEventListener("focusout", () => requestAnimationFrame(updateKeyboard));
}

function formatZone(value) {
  return zoneNames.get(value) || (value || "").replaceAll("_", " ").replaceAll("/", " / ");
}

const commonZones = [...zoneNames.keys()];
const availableZones = [...new Set([localZone, ...commonZones, ...(Intl.supportedValuesOf?.("timeZone") || [])])];
const calendarDialog = select('[data-dialog="calendar"]');
const timeForm = select("[data-time-form]");
const zoneSearch = select("[data-zone-search]");
const datesGrid = select(".dates");

function openDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}

function savedRep() {
  try {
    const rep = localStorage.getItem("edge-booked-by");
    return staff.includes(rep) ? rep : "";
  } catch {
    return "";
  }
}

function rememberRep(rep) {
  try { localStorage.setItem("edge-booked-by", rep); } catch { /* Device preference only. */ }
}

function clearLookup() {
  clearTimeout(lookupTimer);
  lookupRequest?.abort();
  matches.replaceChildren();
  matches.hidden = true;
  lookupStatus.textContent = "";
}

function show(screen) {
  if (activeScreen === "records" && screen !== "records") clearRecords();
  if (activeScreen === "activity" && screen !== "activity") clearActivity();
  clearLookup();
  all("[data-screen]").forEach((page) => { page.hidden = page.dataset.screen !== screen; });
  activeScreen = screen;
  document.body.dataset.view = screen;
  window.scrollTo(0, 0);
  const heading = select(`[data-screen="${screen}"] [tabindex="-1"]`);
  heading?.focus({ preventScroll: true });
}

const recordEditor = setupRecordEditor({ openDialog, post, formatTime, formatZone, commonZones, availableZones });
const clearRecords = setupRecords({ show, openDialog, openNotes, formatTime, formatZone, ...recordEditor });
const clearActivity = setupActivity({ show, formatTime, formatZone });

function clearError(container) {
  container.textContent = "";
  container.hidden = true;
}

function displayError(container, message) {
  container.hidden = false;
  container.textContent = message;
}

function openNotes(record, saved) {
  noteEdit = { id: record.id, previousNotes: record.notes || "", saved };
  notesForm.elements.notes.value = noteEdit.previousNotes;
  const name = [record.firstName, record.lastName].filter(Boolean).join(" ");
  const label = select("[data-note-name]");
  label.textContent = name;
  label.hidden = !name;
  clearError(select("[data-note-error]"));
  openDialog(notesDialog);
}

function showSavedNotes() {
  const note = select("[data-done-notes]");
  note.textContent = lastSavedRecord.notes;
  note.hidden = !lastSavedRecord.notes;
  select("[data-edit-last-note]").textContent = lastSavedRecord.notes ? "Edit notes" : "Add notes";
}

select("[data-edit-last-note]").addEventListener("click", () => {
  openNotes(lastSavedRecord, (record) => {
    lastSavedRecord.notes = record.notes;
    showSavedNotes();
  });
});

notesForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (notesForm.getAttribute("aria-busy") === "true") return;
  const edit = noteEdit;
  const input = notesForm.elements.notes;
  const errorBox = select("[data-note-error]");
  const submit = notesForm.querySelector('button[type="submit"]');
  const close = notesForm.querySelector("[data-close]");
  const notes = input.value;
  clearError(errorBox);
  notesForm.setAttribute("aria-busy", "true");
  input.disabled = true;
  close.disabled = true;
  submit.disabled = true;
  submit.textContent = "Saving…";
  try {
    const result = await post("/api/records/notes", {
      id: edit.id, notes, previousNotes: edit.previousNotes
    }, AbortSignal.timeout(55_000));
    if (!result.record || result.status !== "saved") throw new Error("Couldn’t confirm the note was saved.");
    edit.saved(result.record);
    notesDialog.close();
  } catch (error) {
    displayError(errorBox, error.message);
  } finally {
    notesForm.removeAttribute("aria-busy");
    input.disabled = false;
    close.disabled = false;
    submit.disabled = false;
    submit.textContent = "Save notes";
  }
});

function calendarDate(value) {
  return new Date(value + "T00:00:00Z");
}

function dateString(value) {
  return value.toISOString().slice(0, 10);
}

function todayString() {
  const now = new Date();
  const utc = new Date(0);
  utc.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  return dateString(utc);
}

function shiftDate(value, days) {
  const day = calendarDate(value);
  day.setUTCDate(day.getUTCDate() + days);
  return day;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = calendarDate(value);
  return !Number.isNaN(parsed.getTime()) && dateString(parsed) === value;
}

function chooseDate(value, keepFocus = false) {
  if (!validDate(value)) return;
  date.value = value;
  if (!datesGrid.querySelector(`[data-date="${value}"]`)) {
    weekStart = dateString(shiftDate(value, -calendarDate(value).getUTCDay()));
  }
  renderDates(keepFocus);
  renderSummary();
}

function renderDates(keepFocus = false) {
  datesGrid.replaceChildren();
  for (let offset = 0; offset < 7; offset++) {
    const day = shiftDate(weekStart, offset);
    const value = dateString(day);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "day";
    button.dataset.date = value;
    button.setAttribute("aria-label", fullDates.format(day));
    const selected = date.value === value;
    button.setAttribute("aria-pressed", selected);
    const weekday = document.createElement("span");
    weekday.textContent = dayNames.format(day);
    const number = document.createElement("strong");
    number.textContent = day.getUTCDate();
    button.append(weekday, number);
    button.addEventListener("click", () => chooseDate(value, true));
    datesGrid.append(button);
    if (keepFocus && selected) button.focus();
  }
  const first = calendarDate(weekStart);
  const last = shiftDate(weekStart, 6);
  select("[data-week-label]").textContent = first.getUTCMonth() === last.getUTCMonth()
    ? months.format(first)
    : `${dayOfMonth.format(first)} – ${dayOfMonth.format(last)}`;
}

function shiftWeek(direction) {
  const first = dateString(shiftDate(weekStart, direction * 7));
  if (!validDate(first) || !validDate(dateString(shiftDate(first, 6)))) return;
  weekStart = first;
  renderDates();
}

function formatTime(value) {
  const selected = new Date(`2000-01-01T${value}:00Z`);
  return Number.isNaN(selected.getTime()) ? "" : times.format(selected);
}

function chooseTime(value) {
  time.value = value;
  clearError(scheduleError);
  renderSummary();
}

function renderSummary() {
  timeButtons.forEach((button) => button.setAttribute("aria-pressed", button.dataset.time === time.value));
  const selectedDate = calendarDate(date.value);
  const selectedTime = formatTime(time.value);
  const hasCustomTime = selectedTime && !timeButtons.some((button) => button.dataset.time === time.value);
  select("[data-weekday]").textContent = fullWeekday.format(selectedDate);
  select("[data-selected-date]").textContent = dayOfMonth.format(selectedDate);
  select("[data-zone-label]").textContent = formatZone(zone.value);
  select("[data-custom-label]").textContent = hasCustomTime ? selectedTime : "";
  select('[data-picker="time"]').dataset.active = String(Boolean(hasCustomTime));
  select("[data-rep-label]").textContent = bookedBy.value || "Choose staff";
  select("[data-rep-change]").hidden = !bookedBy.value;
  select("[data-summary]").textContent = selectedTime
    ? `${dates.format(selectedDate)} · ${selectedTime} ${formatZone(zone.value)}`
    : `${dates.format(selectedDate)} · Choose a time`;
}

function start(flow) {
  kind = flow;
  id = crypto.randomUUID();
  attendeeId = "";
  contact.reset();
  select("[data-capture-notes]").open = false;
  schedule.reset();
  clearError(contactError);
  clearError(scheduleError);
  select("[data-contact-kind]").textContent = kind === "lead" ? "Add a Lead" : "Book Appointment";
  select("[data-contact-next]").textContent = kind === "lead" ? "Save Lead" : "Choose a time";
  weekStart = todayString();
  date.value = dateString(shiftDate(weekStart, 1));
  time.value = "";
  zone.value = localZone;
  bookedBy.value = savedRep();
  renderDates();
  renderSummary();
  show("contact");
}

async function post(path, data, signal) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
    signal
  });
  const result = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("Your booth session expired. Sign in again to continue.");
  if (!response.ok) throw new Error(result.error || "Couldn’t connect. Please try again.");
  return result;
}

function fillContact(match) {
  for (const key of contactKeys) {
    contact.elements[key].value = match[key] || "";
  }
  attendeeId = match.id;
  clearLookup();
  lookupStatus.textContent = "Attendee details filled in. You can edit any field.";
  select("[data-contact-next]").focus({ preventScroll: true });
}

function drawMatches(records, input) {
  input.closest("[data-field-group]").after(matches);
  matches.replaceChildren();
  for (const attendee of records) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "match";
    const name = document.createElement("strong");
    name.textContent = [attendee.firstName, attendee.lastName].filter(Boolean).join(" ");
    const extra = document.createElement("small");
    extra.textContent = [attendee.team, attendee.email || attendee.phone].filter(Boolean).join(" · ");
    button.append(name, extra);
    button.addEventListener("click", () => fillContact(attendee));
    matches.append(button);
  }
  matches.hidden = !records.length;
  lookupStatus.textContent = records.length === 0 ? "No attendee match. You can enter the details manually." : "";
}

contact.addEventListener("input", (event) => {
  const input = event.target;
  if (!contactKeys.includes(input.name)) {
    if (input.name === "notes") clearLookup();
    return;
  }
  clearLookup();
  const query = input.value.trim();
  if (input.name === "phone" ? query.replace(/\D/gu, "").length < 3 : query.length < 2) return;
  lookupTimer = setTimeout(async () => {
    const request = new AbortController();
    lookupRequest = request;
    try {
      const result = await post("/api/attendees/search", { field: input.name, query }, request.signal);
      if (request === lookupRequest && !request.signal.aborted && activeScreen === "contact") {
        drawMatches(result.matches, input);
      }
    } catch (error) {
      if (error.name !== "AbortError" && request === lookupRequest) lookupStatus.textContent = error.message;
    }
  }, 160);
});

contact.addEventListener("keydown", (event) => {
  if (event.key === "Escape") clearLookup();
  if (event.key === "ArrowDown" && !matches.hidden && contactKeys.includes(event.target.name)) {
    event.preventDefault();
    matches.querySelector("button")?.focus();
  }
});

function renderMonth() {
  const grid = select("[data-calendar-days]");
  grid.replaceChildren();
  select("[data-calendar-month]").textContent = months.format(openMonth);
  const month = openMonth.getUTCMonth();
  for (let offset = 0; offset < openMonth.getUTCDay(); offset++) grid.append(document.createElement("span"));
  for (let day = new Date(openMonth); day.getUTCMonth() === month; day.setUTCDate(day.getUTCDate() + 1)) {
    const value = dateString(day);
    const button = document.createElement("button");
    button.className = "month-day";
    button.type = "button";
    button.textContent = day.getUTCDate();
    button.setAttribute("aria-label", fullDates.format(day));
    button.setAttribute("aria-pressed", String(value === date.value));
    button.addEventListener("click", () => {
      chooseDate(value);
      calendarDialog.close();
    });
    grid.append(button);
  }
}

function renderZones() {
  const query = zoneSearch.value.trim().toLowerCase().replace(/[^a-z0-9]+/gu, " ").trim();
  const values = query ? availableZones.filter((value) => (
    `${formatZone(value)} ${value}`.toLowerCase().replace(/[^a-z0-9]+/gu, " ").includes(query)
  )) : [...new Set([zone.value, ...commonZones])];
  const list = select("[data-zone-list]");
  list.replaceChildren();
  for (const value of values) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "zone-option";
    option.textContent = formatZone(value);
    option.setAttribute("aria-pressed", String(zone.value === value));
    option.addEventListener("click", () => {
      zone.value = value;
      renderSummary();
      select('[data-dialog="zone"]').close();
    });
    list.append(option);
  }
  if (!values.length) {
    const message = document.createElement("p");
    message.className = "muted";
    message.textContent = "No matching time zones.";
    list.append(message);
  }
  list.scrollTop = 0;
}

const pickerSetup = {
  calendar() {
    openMonth = calendarDate(date.value);
    openMonth.setUTCDate(1);
    select("[data-jump-form]").elements.jumpDate.value = date.value;
    renderMonth();
  },
  time() {
    timeForm.elements.customTime.value = time.value;
  },
  zone() {
    zoneSearch.value = "";
    renderZones();
  },
  staff() {
    all("[data-rep]").forEach((button) => button.setAttribute("aria-pressed", String(bookedBy.value === button.dataset.rep)));
  }
};

function openPicker(name) {
  pickerSetup[name]();
  openDialog(select(`[data-dialog="${name}"]`));
}

all("[data-picker]").forEach((button) => button.addEventListener("click", () => openPicker(button.dataset.picker)));
all(".picker").forEach((dialog) => {
  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !dialog.querySelector('[aria-busy="true"]')) dialog.close();
  });
  dialog.addEventListener("cancel", (event) => {
    if (dialog.querySelector('[aria-busy="true"]')) event.preventDefault();
  });
});
all("[data-week-step]").forEach((button) => button.addEventListener("click", () => shiftWeek(Number(button.dataset.weekStep))));
let touchStart;
datesGrid.addEventListener("touchstart", (event) => {
  const touch = event.touches[0];
  touchStart = event.touches.length === 1 ? [touch.clientX, touch.clientY] : undefined;
}, { passive: true });
datesGrid.addEventListener("touchend", (event) => {
  if (!touchStart) return;
  const touch = event.changedTouches[0];
  const horizontal = touch.clientX - touchStart[0];
  const vertical = touch.clientY - touchStart[1];
  touchStart = undefined;
  if (Math.abs(horizontal) > 48 && Math.abs(horizontal) > Math.abs(vertical) * 1.4) {
    shiftWeek(horizontal < 0 ? 1 : -1);
  }
}, { passive: true });
datesGrid.addEventListener("touchcancel", () => { touchStart = undefined; });
all("[data-month-step]").forEach((button) => button.addEventListener("click", () => {
  const next = new Date(openMonth);
  next.setUTCMonth(next.getUTCMonth() + Number(button.dataset.monthStep));
  if (next.getUTCFullYear() < 1 || next.getUTCFullYear() > 9999) return;
  openMonth = next;
  renderMonth();
}));
select("[data-jump-form]").addEventListener("submit", (event) => {
  event.preventDefault();
  const jumpDate = event.currentTarget.elements.jumpDate;
  if (!validDate(jumpDate.value)) return;
  chooseDate(jumpDate.value);
  calendarDialog.close();
});
timeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const customTime = timeForm.elements.customTime.value;
  if (!formatTime(customTime)) return;
  chooseTime(customTime);
  select('[data-dialog="time"]').close();
});
zoneSearch.addEventListener("input", renderZones);
all("[data-rep]").forEach((button) => button.addEventListener("click", () => {
  bookedBy.value = button.dataset.rep;
  rememberRep(bookedBy.value);
  renderSummary();
  select('[data-dialog="staff"]').close();
}));
timeButtons.forEach((button) => button.addEventListener("click", () => {
  chooseTime(button.dataset.time);
}));

async function save(form, errorBox) {
  if (isSaving) return;
  clearLookup();
  clearError(errorBox);
  const appointment = kind === "appointment";
  const button = form.querySelector("button[type=submit]");
  const originalLabel = button.textContent;
  const fields = Object.fromEntries(new FormData(contact));
  const scheduleFields = appointment ? Object.fromEntries(new FormData(schedule)) : { bookedBy: savedRep() };
  const selectedDateTime = appointment ? select("[data-summary]").textContent : "";
  const backButton = select(`[data-screen="${activeScreen}"] [data-back]`);
  isSaving = true;
  button.disabled = true;
  backButton.disabled = true;
  button.textContent = "Saving…";
  form.setAttribute("aria-busy", "true");
  try {
    const result = await post("/api/records", { ...fields, ...scheduleFields, id, kind, attendeeId }, AbortSignal.timeout(55_000));
    if (result.status !== "saved" || !result.record) throw new Error("Couldn’t confirm the save. Please try again.");
    select("#done-title").textContent = appointment ? "Appointment saved" : "Lead saved";
    lastSavedRecord = { firstName: fields.firstName, lastName: fields.lastName, ...result.record };
    showSavedNotes();
    const repeat = select("[data-repeat]");
    repeat.dataset.start = kind;
    repeat.textContent = appointment ? "Book another appointment" : "Add another lead";
    select("[data-saved-time]").textContent = selectedDateTime;
    select("[data-saved-time]").hidden = !appointment;
    select("[data-saved-detail]").textContent = isLocalPreview
      ? "Saved to this device’s preview sheet."
      : appointment && fields.email.trim()
        ? "Our team will send your calendar invite."
        : "Saved for team follow-up.";
    contact.reset();
    show("done");
  } catch (error) {
    displayError(errorBox, error.name === "TimeoutError"
      ? "The save is taking longer than expected. Try again to confirm it."
      : error.message);
  } finally {
    button.textContent = originalLabel;
    button.disabled = false;
    backButton.disabled = false;
    form.removeAttribute("aria-busy");
    isSaving = false;
  }
}

contact.addEventListener("submit", (event) => {
  event.preventDefault();
  if (kind === "lead") {
    save(contact, contactError);
    return;
  }
  const name = [contact.elements.firstName.value, contact.elements.lastName.value].filter(Boolean).join(" ").trim();
  select("[data-attendee-name]").textContent = name;
  select("[data-attendee-name]").hidden = !name;
  show("schedule");
});

schedule.addEventListener("submit", (event) => {
  event.preventDefault();
  clearError(scheduleError);
  if (!validDate(date.value)) {
    displayError(scheduleError, "Choose an appointment date.");
    return;
  }
  if (!formatTime(time.value)) {
    timeButtons[0].focus();
    displayError(scheduleError, "Choose or enter an appointment time.");
    return;
  }
  if (!bookedBy.value) {
    openPicker("staff");
    return;
  }
  save(schedule, scheduleError);
});

all("[data-start]").forEach((button) => button.addEventListener("click", () => start(button.dataset.start)));
all("[data-back]").forEach((button) => button.addEventListener("click", () => {
  if (!isSaving) {
    if (button.dataset.back === "home") contact.reset();
    show(button.dataset.back);
  }
}));
