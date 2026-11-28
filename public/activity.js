const refreshInterval = 5_000;
const eventDay = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const appointmentDay = new Intl.DateTimeFormat("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC"
});

function element(tag, value, className) {
  const node = document.createElement(tag);
  if (value) node.textContent = value;
  if (className) node.className = className;
  return node;
}

export function setupActivity({ show, formatZone, formatTime }) {
  const list = document.querySelector("[data-activity-list]");
  const connection = document.querySelector("[data-activity-connection]");
  const message = document.querySelector("[data-activity-message]");
  let active = false;
  let expired = false;
  let timer;
  let request;
  let etag;
  let lastActivity;
  let failures = 0;

  function setConnection(state, text) {
    connection.dataset.state = state;
    if (connection.textContent !== text) connection.textContent = text;
  }

  function setMessage(text, state = "empty") {
    message.dataset.state = state;
    message.textContent = text;
    message.hidden = !text;
  }

  function render(activity) {
    const snapshot = JSON.stringify(activity);
    if (snapshot === lastActivity) return;
    lastActivity = snapshot;
    list.replaceChildren();
    setMessage(activity.length ? "" : "New appointments and leads will appear here.");
    const today = eventDay.format(new Date());
    let currentDay;
    let group;
    for (const record of activity) {
      const saved = new Date(record.savedAt);
      if (Number.isNaN(saved.getTime())) continue;
      const day = eventDay.format(saved);
      if (day !== currentDay) {
        currentDay = day;
        list.append(element("h3", day === today ? "Today" : day, "activity-day"));
        group = element("ol", "", "activity-items");
        list.append(group);
      }

      const appointment = record.type === "Appointment";
      const entry = element("li", "", "activity-entry");
      entry.dataset.kind = appointment ? "appointment" : "lead";
      const head = element("div", "", "activity-entry-head");
      head.append(element("strong", appointment ? "Appointment booked" : "Lead added", "activity-kind"));
      const savedTime = element("time", clock.format(saved));
      savedTime.dateTime = record.savedAt;
      savedTime.setAttribute("aria-label", "Recorded at " + clock.format(saved));
      head.append(savedTime);

      const name = [record.firstName, record.lastName].filter(Boolean).join(" ");
      const displayName = name ? [name, record.team].filter(Boolean).join(" · ") : record.team || "Name not provided";
      entry.append(head, element("p", displayName, "activity-person"));
      if (appointment) {
        const date = new Date(record.date + "T00:00:00Z");
        const time = [formatTime(record.time), formatZone(record.zone)].filter(Boolean).join(" ");
        const details = [Number.isNaN(date.getTime()) ? "" : appointmentDay.format(date), time].filter(Boolean).join(" · ");
        if (details) entry.append(element("p", details, "activity-meta"));
      }
      if (record.bookedBy) entry.append(element("p", "By " + record.bookedBy, "activity-meta"));
      group.append(entry);
    }
  }

  async function refresh() {
    if (!active || expired || document.hidden || request) return;
    const pending = new AbortController();
    request = pending;
    const timeout = setTimeout(() => pending.abort(), 18_000);
    try {
      const response = await fetch("/api/activity", {
        cache: "no-store", signal: pending.signal, headers: etag ? { "if-none-match": etag } : {}
      });
      if (request !== pending) return;
      if (response.status === 401) {
        expired = true;
        setConnection("error", "Session expired");
        setMessage("Sign in again to see the latest activity.", "error");
        return;
      }
      if (response.status !== 304) {
        if (!response.ok) throw new Error("Activity unavailable");
        const data = await response.json();
        if (request !== pending) return;
        etag = response.headers.get("etag");
        render(data.activity);
      }
      failures = 0;
      setConnection("live", "Live");
    } catch {
      if (request !== pending) return;
      failures++;
      setConnection("error", "Reconnecting…");
      if (!lastActivity) setMessage("Couldn’t load activity. Retrying automatically.", "error");
    } finally {
      clearTimeout(timeout);
      if (request === pending) {
        request = undefined;
        if (active && !expired && !document.hidden) {
          timer = setTimeout(refresh, Math.min(30_000, refreshInterval * 2 ** failures));
        }
      }
    }
  }

  function pause() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
    else if (active) refresh();
  });
  document.querySelectorAll("[data-open-activity]").forEach((button) => button.addEventListener("click", () => {
    active = true;
    expired = false;
    setConnection("loading", "Connecting…");
    setMessage("Loading activity…", "loading");
    show("activity");
    refresh();
  }));

  return () => {
    active = false;
    pause();
    etag = undefined;
    lastActivity = undefined;
    failures = 0;
    list.replaceChildren();
  };
}
