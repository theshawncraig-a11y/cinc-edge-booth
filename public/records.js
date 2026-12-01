const displayDates = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "long", day: "numeric", year: "numeric", timeZone: "UTC"
});
const displaySaved = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const groups = { appointment: "Appointment", lead: "Lead" };

function element(tag, value, className) {
  const item = document.createElement(tag);
  if (value) item.textContent = value;
  if (className) item.className = className;
  return item;
}

function searchable(value) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function appointmentDate(value) {
  const date = new Date(value + "T00:00:00Z");
  return Number.isNaN(date.getTime()) ? "Date unavailable" : displayDates.format(date);
}

function savedDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : displaySaved.format(date);
}

export function setupRecords({ show, openDialog, openNotes, formatTime, formatZone, openEditor, confirmDelete }) {
  const view = document.querySelector(".records");
  const find = (query) => view.querySelector(query);
  const list = find("[data-record-list]");
  const search = find("[data-record-search]");
  const message = find("[data-records-message]");
  const state = find("[data-records-state]");
  const retry = find("[data-records-retry]");
  const feedback = find("[data-record-feedback]");
  const download = find("[data-export]");
  const share = find("[data-share]");
  const tabButtons = [...view.querySelectorAll("[data-record-type]")];
  const shareDialog = document.querySelector('[data-dialog="share"]');
  const shareValue = shareDialog.querySelector("[data-share-url]");
  const shareStatus = shareDialog.querySelector("[data-share-status]");
  let activeType = "appointment";
  let records;
  let spreadsheetUrl;
  let pending;

  function setMessage(text, mode = "empty") {
    message.textContent = text;
    state.dataset.state = mode;
    state.hidden = !text;
  }

  function recordCard(record) {
    const row = element("article", undefined, "record-row");
    const heading = element("div", undefined, "record-heading");
    const name = [record.firstName, record.lastName].filter(Boolean).join(" ") || "Name not provided";
    heading.append(element("h3", name));
    if (record.status) heading.append(element("span", record.status, "record-status"));
    row.append(heading);
    if (record.team) row.append(element("p", record.team, "record-team"));
    const details = record.type === "Appointment"
      ? [formatTime(record.time), formatZone(record.zone)].filter(Boolean).join(" ")
      : savedDate(record.savedAt);
    const metadata = [details, record.bookedBy ? `Booked by ${record.bookedBy}` : ""].filter(Boolean).join(" · ");
    if (metadata) row.append(element("p", metadata, "record-meta"));
    if (record.email || record.phone) {
      const contacts = element("p", undefined, "record-contacts");
      if (record.email) contacts.append(element("span", record.email));
      if (record.phone) contacts.append(element("span", record.phone));
      row.append(contacts);
    }
    const note = element("p", "", "note-text");
    const edit = element("button", "", "text-action");
    edit.type = "button";
    const renderNote = () => {
      note.textContent = record.notes || "";
      note.hidden = !record.notes;
      edit.textContent = record.notes ? "Edit notes" : "Add notes";
      edit.setAttribute("aria-label", `${edit.textContent} for ${name}`);
    };
    renderNote();
    edit.addEventListener("click", () => {
      openNotes(record, (saved) => {
        record.notes = saved.notes;
        renderNote();
      });
    });
    const actions = element("div", "", "record-row-actions");
    const editRecord = element("button", "Edit record", "text-action");
    editRecord.type = "button";
    editRecord.dataset.editRecord = record.id;
    editRecord.setAttribute("aria-label", `Edit ${record.type.toLowerCase()} for ${name}`);
    editRecord.addEventListener("click", () => openEditor(record, (saved) => {
      records = records.map((entry) => entry.id === saved.id ? saved : entry);
      render();
      feedback.textContent = "Changes saved.";
      const target = list.querySelector(`[data-edit-record="${CSS.escape(saved.id)}"]`) || find("h2");
      target.focus({ preventScroll: true });
    }));
    actions.append(editRecord, edit);
    if (record.type === "Appointment") {
      const remove = element("button", "Delete", "text-action text-danger");
      remove.type = "button";
      remove.setAttribute("aria-label", `Delete appointment for ${name}`);
      remove.addEventListener("click", () => confirmDelete(record, name, () => {
        records = records.filter((entry) => entry.id !== record.id);
        render();
        feedback.textContent = "Appointment deleted.";
        find("h2").focus({ preventScroll: true });
      }));
      actions.append(remove);
    }
    row.append(note, actions);
    return row;
  }

  function render() {
    download.href = `/api/records/export?type=${activeType}`;
    if (!records) return;
    for (const [key, type] of Object.entries(groups)) {
      const count = find(`[data-record-count="${key}"]`);
      count.textContent = records.filter((record) => record.type === type).length;
      count.hidden = false;
    }
    const query = searchable(search.value.trim());
    const typed = records.filter((record) => record.type === groups[activeType]);
    const filtered = typed.filter((record) => {
      const searchFields = [record.firstName, record.lastName, record.team, record.email, record.phone];
      return searchable(searchFields.join(" ")).includes(query);
    });
    const appointment = activeType === "appointment";
    list.replaceChildren();
    if (!filtered.length) {
      setMessage(typed.length
        ? "No records match your search."
        : appointment ? "No appointments recorded yet." : "No leads recorded yet.");
      return;
    }
    setMessage("");
    filtered.sort((left, right) => appointment
      ? (left.date + left.time).localeCompare(right.date + right.time)
      : right.savedAt.localeCompare(left.savedAt));
    let previousDate;
    for (const record of filtered) {
      if (appointment && record.date !== previousDate) {
        previousDate = record.date;
        list.append(element("h3", appointmentDate(record.date), "record-day"));
      }
      list.append(recordCard(record));
    }
  }

  async function load() {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    records = undefined;
    feedback.textContent = "";
    spreadsheetUrl = undefined;
    list.replaceChildren();
    setMessage("Loading records…", "loading");
    retry.hidden = true;
    share.hidden = true;
    download.hidden = true;
    for (const count of view.querySelectorAll("[data-record-count]")) count.hidden = true;
    try {
      const result = await fetch("/api/records", { cache: "no-store", signal: request.signal });
      if (result.status === 401) throw new Error("Your booth session expired. Return to the sign-in page.");
      if (!result.ok) throw new Error("Couldn’t load the follow-up sheet. Try again.");
      const data = await result.json();
      if (request.signal.aborted) return;
      records = data.records;
      spreadsheetUrl = data.spreadsheetUrl;
      share.hidden = !spreadsheetUrl;
      download.hidden = false;
      render();
    } catch (error) {
      if (request.signal.aborted) return;
      setMessage(error.message, "error");
      retry.hidden = false;
    }
  }

  search.addEventListener("input", render);
  retry.addEventListener("click", load);
  for (const tab of tabButtons) {
    tab.addEventListener("click", () => {
      activeType = tab.dataset.recordType;
      feedback.textContent = "";
      tabButtons.forEach((button) => button.setAttribute("aria-pressed", String(tab === button)));
      render();
    });
  }

  share.addEventListener("click", () => {
    shareValue.value = spreadsheetUrl;
    shareDialog.querySelector("[data-github-link]").href = spreadsheetUrl;
    shareStatus.textContent = "";
    openDialog(shareDialog);
  });
  shareDialog.querySelector("[data-copy-link]").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(spreadsheetUrl);
      shareStatus.textContent = "Spreadsheet link copied.";
    } catch {
      shareValue.focus();
      shareValue.select();
      shareStatus.textContent = "The link is selected and ready to copy.";
    }
  });
  const nativeShare = shareDialog.querySelector("[data-native-share]");
  nativeShare.hidden = typeof navigator.share !== "function";
  nativeShare.addEventListener("click", async () => {
    try {
      await navigator.share({ title: "CINC EDGE follow-up spreadsheet", url: spreadsheetUrl });
    } catch (error) {
      if (error.name !== "AbortError") shareStatus.textContent = "Use Copy link to share the spreadsheet.";
    }
  });

  document.querySelectorAll("[data-open-records]").forEach((button) => button.addEventListener("click", () => {
    search.value = "";
    show("records");
    load();
  }));

  return () => {
    pending?.abort();
    records = undefined;
    spreadsheetUrl = undefined;
    list.replaceChildren();
    shareValue.value = "";
    shareDialog.querySelector("[data-github-link]").removeAttribute("href");
  };
}
