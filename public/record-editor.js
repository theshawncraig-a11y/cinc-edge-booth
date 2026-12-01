const editDialog = document.querySelector('[data-dialog="record-edit"]');
const editForm = editDialog.querySelector("form");
const editFields = editForm.querySelector("[data-edit-fields]");
const editSchedule = editForm.querySelector("[data-edit-schedule]");
const deleteDialog = document.querySelector('[data-dialog="appointment-delete"]');
const deleteForm = deleteDialog.querySelector("form");
const appointmentDate = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC"
});
const deletionFields = ["firstName", "lastName", "date", "time", "zone"];

function values(form) {
  return Object.fromEntries(new FormData(form));
}

function errorText(box, message = "") {
  box.textContent = message;
  box.hidden = !message;
}

async function withSaveFeedback(form, errorBox, label, save) {
  if (form.getAttribute("aria-busy") === "true") return;
  errorText(errorBox);
  const submit = form.querySelector('[type="submit"]');
  const originalLabel = submit.textContent;
  const buttons = [...form.querySelectorAll("button")];
  const fields = form.querySelector("[data-edit-fields]");
  form.setAttribute("aria-busy", "true");
  for (const button of buttons) button.disabled = true;
  if (fields) fields.disabled = true;
  submit.textContent = label;
  try {
    await save();
  } catch (error) {
    errorText(errorBox, error.message);
  } finally {
    form.removeAttribute("aria-busy");
    for (const button of buttons) button.disabled = false;
    if (fields) fields.disabled = false;
    submit.textContent = originalLabel;
  }
}

export function setupRecordEditor({ openDialog, post, formatTime, formatZone, commonZones, availableZones }) {
  const editError = editForm.querySelector("[data-edit-error]");
  const deleteError = deleteForm.querySelector("[data-delete-error]");
  let editing;
  let deleting;

  function openEditor(record, saved) {
    const appointment = record.type === "Appointment";
    editDialog.querySelector("h2").textContent = appointment ? "Edit appointment" : "Edit lead";
    editSchedule.hidden = !appointment;
    editSchedule.disabled = !appointment;
    editForm.elements.bookedBy.required = appointment;
    editForm.querySelector("[data-editor-rep-label]").textContent = appointment ? "Booked by" : "Staff member";
    const zones = editForm.elements.zone;
    const ordered = [...new Set([record.zone, ...commonZones, ...availableZones])].filter(Boolean);
    zones.replaceChildren(...ordered.map((zone) => new Option(formatZone(zone), zone)));
    for (const field of Object.keys(values(editForm))) editForm.elements[field].value = record[field] || "";
    editing = { record, original: values(editForm), saved };
    errorText(editError);
    openDialog(editDialog);
  }

  editForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const draft = values(editForm);
    const changed = Object.keys(draft).filter((field) => draft[field] !== editing.original[field]);
    if (!changed.length) {
      if (editForm.getAttribute("aria-busy") !== "true") editDialog.close();
      return;
    }
    const { record, saved } = editing;
    const changes = Object.fromEntries(changed.map((field) => [field, draft[field]]));
    const previous = Object.fromEntries(changed.map((field) => [field, record[field] || ""]));
    withSaveFeedback(editForm, editError, "Saving…", async () => {
      const result = await post("/api/records/edit", { id: record.id, changes, previous }, AbortSignal.timeout(55_000));
      if (result.status !== "saved" || !result.record) throw new Error("Couldn’t confirm the record was saved.");
      editDialog.close();
      saved(result.record);
    });
  });

  function confirmDelete(record, name, deleted) {
    deleting = { record, deleted };
    deleteDialog.querySelector("[data-delete-name]").textContent = name;
    const day = new Date(record.date + "T00:00:00Z");
    const formattedDay = Number.isNaN(day.getTime()) ? "" : appointmentDate.format(day);
    deleteDialog.querySelector("[data-delete-time]").textContent = [
      formattedDay, [formatTime(record.time), formatZone(record.zone)].filter(Boolean).join(" ")
    ].filter(Boolean).join(" · ");
    errorText(deleteError);
    openDialog(deleteDialog);
  }

  deleteForm.querySelector("[data-keep-appointment]").addEventListener("click", () => deleteDialog.close());
  deleteForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const { record, deleted } = deleting;
    const previous = Object.fromEntries(deletionFields.map((field) => [field, record[field] || ""]));
    withSaveFeedback(deleteForm, deleteError, "Deleting…", async () => {
      const result = await post("/api/records/delete", { id: record.id, previous }, AbortSignal.timeout(55_000));
      if (result.status !== "deleted") throw new Error("Couldn’t confirm the appointment was deleted.");
      deleteDialog.close();
      deleted();
    });
  });

  return { openEditor, confirmDelete };
}
