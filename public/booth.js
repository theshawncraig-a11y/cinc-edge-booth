const select = (query) => document.querySelector(query);
const all = (query) => [...document.querySelectorAll(query)];
const contact = select("#contact-form");
const schedule = select("#schedule-form");
const date = schedule.elements.date;
const time = schedule.elements.time;
const zone = schedule.elements.zone;
const matches = select("[data-matches]");
const lookupStatus = select("[data-lookup-status]");
const timeButtons = all("[data-time]");
const scheduleError = select("[data-schedule-error]");
const contactError = select("[data-contact-error]");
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
const dates = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const fullDates = new Intl.DateTimeFormat("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const months = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", timeZone: "UTC" });
const times = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
const isLocalPreview = document.documentElement.dataset.preview === "local";
let kind;
let id;
let attendeeId;
let weekStart;
let activeScreen = "home";
let lookupTimer;
let lookupRequest;
let isSaving = false;

select("[data-preview]").hidden = !isLocalPreview;

function formatZone(value) {
  return zoneNames.get(value) || value.replaceAll("_", " ").replaceAll("/", " / ");
}

const commonZones = document.createElement("optgroup");
commonZones.label = "Common time zones";
for (const [value, label] of zoneNames) commonZones.append(new Option(label, value));
zone.append(commonZones);
const otherZones = document.createElement("optgroup");
otherZones.label = "More time zones";
const availableZones = new Set([localZone, ...(Intl.supportedValuesOf?.("timeZone") || [])]);
for (const value of [...availableZones].sort()) {
  if (!zoneNames.has(value)) otherZones.append(new Option(formatZone(value), value));
}
if (otherZones.children.length) zone.append(otherZones);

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
  clearLookup();
  all("[data-screen]").forEach((page) => { page.hidden = page.dataset.screen !== screen; });
  activeScreen = screen;
  window.scrollTo(0, 0);
  const heading = select(`[data-screen="${screen}"] h2`);
  heading?.focus({ preventScroll: true });
}

function clearError(container) {
  container.textContent = "";
  container.hidden = true;
}

function displayError(container, message) {
  container.hidden = false;
  container.textContent = message;
}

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

function renderDates(keepFocus = false) {
  const dateGrid = select(".dates");
  dateGrid.replaceChildren();
  for (let offset = 0; offset < 5; offset++) {
    const day = shiftDate(weekStart, offset);
    const value = dateString(day);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "choice day";
    button.dataset.date = value;
    button.setAttribute("aria-label", fullDates.format(day));
    const selected = date.value === value;
    button.setAttribute("aria-pressed", selected);
    const weekday = document.createElement("span");
    weekday.textContent = dayNames.format(day);
    const number = document.createElement("strong");
    number.textContent = day.getUTCDate();
    button.append(weekday, number);
    button.addEventListener("click", () => {
      date.value = value;
      renderDates(true);
      renderSummary();
    });
    dateGrid.append(button);
    if (keepFocus && selected) button.focus();
  }
  select("[data-month]").textContent = months.format(calendarDate(date.value));
}

function renderSummary() {
  timeButtons.forEach((button) => button.setAttribute("aria-pressed", button.dataset.time === time.value));
  time.dataset.custom = String(Boolean(time.value) && !timeButtons.some((button) => button.dataset.time === time.value));
  const selectedDate = calendarDate(date.value);
  const selectedTime = new Date(`2000-01-01T${time.value}:00Z`);
  const showDate = !Number.isNaN(selectedDate.getTime());
  const showTime = !Number.isNaN(selectedTime.getTime());
  select("[data-summary]").textContent = showDate && showTime
    ? `${dates.format(selectedDate)} · ${times.format(selectedTime)} ${formatZone(zone.value)}`
    : "Choose a date and time";
}

function start(flow) {
  kind = flow;
  id = crypto.randomUUID();
  attendeeId = "";
  contact.reset();
  schedule.reset();
  clearError(contactError);
  clearError(scheduleError);
  select(".calendar").open = false;
  select("[data-contact-kind]").textContent = kind === "lead" ? "Add a Lead" : "Book Appointment";
  select("[data-contact-next]").textContent = kind === "lead" ? "Save Lead" : "Choose a time";
  weekStart = todayString();
  date.value = dateString(shiftDate(weekStart, 1));
  time.value = "";
  zone.value = localZone;
  schedule.elements.bookedBy.value = savedRep();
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
  if (!contactKeys.includes(input.name)) return;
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

function handleDateChange() {
  if (!date.validity.valid || !/^\d{4}-\d{2}-\d{2}$/u.test(date.value)) return;
  if (!all("[data-date]").some((button) => button.dataset.date === date.value)) {
    weekStart = date.value;
  }
  select(".calendar").open = false;
  renderDates();
  renderSummary();
}

date.addEventListener("change", handleDateChange);
time.addEventListener("input", renderSummary);
zone.addEventListener("change", renderSummary);
schedule.addEventListener("change", (event) => {
  if (event.target.name === "bookedBy") rememberRep(event.target.value);
});
timeButtons.forEach((button) => button.addEventListener("click", () => {
  time.value = button.dataset.time;
  renderSummary();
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
    if (result.status !== "saved") throw new Error("Couldn’t confirm the save. Please try again.");
    select("#done-title").textContent = appointment ? "Appointment saved" : "Lead saved";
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
  if (!date.validity.valid || !/^\d{4}-\d{2}-\d{2}$/u.test(date.value)) {
    select(".calendar").open = true;
    date.focus();
    displayError(scheduleError, "Choose an appointment date.");
    return;
  }
  if (!time.validity.valid) {
    time.focus();
    displayError(scheduleError, "Choose or enter an appointment time.");
    return;
  }
  if (!schedule.elements.bookedBy.value) {
    schedule.querySelector("input[name=bookedBy]").focus();
    displayError(scheduleError, "Choose who booked the appointment.");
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
