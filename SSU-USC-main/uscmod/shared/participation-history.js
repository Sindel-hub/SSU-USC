import { listenAttendanceChanges } from "./attendance-updates.js";
import { styleParticipationDialog } from "./participation-ui.js";
import { hostedManagementCall as call } from "./hosted-management-client.js";
import { manilaTime } from "./event-participation-model.mjs";
const text = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
import {
  loadStudentParticipation,
  participationRows,
  studentStatus,
} from "./student-participation.mjs";
export function participationSummary(rows, includeIncomplete = false) {
  const registered = rows.filter(row => row.status !== "Not Registered");
  const attended = registered.filter(row => row.status === "Completed").length;
  const missed = registered.filter(row => row.status === "Absent").length;
  const rate = registered.length ? Math.round(attended / registered.length * 100) + "%" : "—";
  return [
    ["Registered", registered.length],
    ["Attended", attended],
    ["Missed", missed],
    ...(includeIncomplete ? [["Incomplete", registered.filter(row => row.status === "Incomplete").length]] : []),
    ["Participation Rate", rate],
  ];
}

export function participationStatCards(rows, includeIncomplete) {
  return participationSummary(rows, includeIncomplete).map(([label, count]) =>
    `<div class="track-participation-stat"><strong>${count}</strong><span>${label}</span></div>`
  ).join("");
}

function academicDetails(snapshot = {}) {
  return `<dl class="track-participation-academic">${Object.entries({
    "Student ID": snapshot.studentId,
    "Student name": snapshot.fullName,
    College: snapshot.college,
    Program: snapshot.program,
    "Year level": snapshot.yearLevel,
    Section: snapshot.section,
  }).filter(([, value]) => value).map(([label, value]) =>
    `<div><dt>${label}</dt><dd>${text(value)}</dd></div>`).join("")}</dl>`;
}

export async function showParticipationHistory(studentUid, source, { tracklist = false } = {}) {
  const dialog = document.createElement("dialog");
  dialog.className = "participation-dialog student-participation-history";
  dialog.innerHTML = `<button type="button" class="participation-close" aria-label="Close participation history">×</button><h2>Events and Programs Participation</h2><p role="status">Loading participation…</p><div class="participation-controls">
  <label>Activity type<select data-type><option value="">All</option><option value="events">Events</option><option value="programs">Programs</option></select></label>
  <label>Sort by<select data-sort><option value="newest">Newest to oldest</option><option value="oldest">Oldest to newest</option><option value="status">Participation status</option></select></label>
  <label>Search activities<input type="search" data-search></label><label>Status<select data-status><option value="">All statuses</option><option>Registered</option><option>Checked In</option><option>Attended</option><option>Incomplete Attendance</option><option>Absent</option></select></label>
  <label>From<input type="date" data-from></label><label>Until<input type="date" data-until></label></div>
  <div class="participation-scroll"><table class="participation-table"><thead><tr><th>Event or Program Title</th><th>Activity Type</th><th>Activity Date</th><th>Registration Date</th><th>Participation Status</th><th class="participation-time">Time In</th><th class="participation-time">Time Out</th><th class="participation-action">Details</th></tr></thead><tbody></tbody></table></div>`;
  styleParticipationDialog(dialog);
  if (tracklist) {
    dialog.classList.add("track-participation-history");
    const title = dialog.querySelector("h2");
    title.id = "trackParticipationHistoryTitle";
    title.insertAdjacentHTML("afterbegin", '<i class="fa-regular fa-calendar-check" aria-hidden="true"></i> ');
    dialog.setAttribute("aria-labelledby", "trackParticipationHistoryTitle");
  }
  const scroll = dialog.querySelector(".participation-scroll");
  scroll.tabIndex = 0;
  scroll.setAttribute("aria-label", "Participation records");
  dialog.querySelectorAll("th").forEach(cell => { cell.scope = "col"; });
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".participation-close").onclick = () => dialog.close();
  dialog.onclose = () => { clearInterval(timer); stopListening(); dialog.remove(); };
  let rows = [];
  const field = (key) => dialog.querySelector(`[data-${key}]`);
  field("type").value = source || "";
  function render() {
    const selected = participationRows(rows, {
      type: field("type").value,
      sort: field("sort").value,
      term: field("search").value,
      status: field("status").value,
      from: field("from").value,
      until: field("until").value,
    });
    dialog.querySelector("tbody").innerHTML = selected.length
      ? selected
          .map(
            (r) =>
              `<tr><td>${text(r.eventSnapshot?.title || r.eventId)}</td><td>${r.source === "events" ? "Event" : "Program"}</td><td>${text(r.eventSnapshot?.eventDate || "—")}</td><td>${text(manilaTime(r.registeredAtMs || r.registeredAt))}</td><td><span class="participation-badge">${studentStatus(r)}</span></td><td class="participation-time">${text(manilaTime(r.timeInAtMs))}</td><td class="participation-time">${text(manilaTime(r.timeOutAtMs))}</td><td class="participation-action"><button type="button" data-details="${text(r.id)}">View Details</button></td></tr>`,
          )
          .join("")
      : '<tr><td colspan="8">No participation records found.</td></tr>';
    const labels = [...dialog.querySelectorAll("th")].map(cell => cell.textContent);
    dialog.querySelectorAll("tbody tr").forEach(row => {
      if (row.cells.length === labels.length)
        [...row.cells].forEach((cell, index) => { cell.dataset.label = labels[index]; });
    });
    dialog.querySelector('[role="status"]').textContent =
      `${selected.length} participation records. Attendance is verified by an authorized officer. Checked In means time-out has not been recorded.`;
  }
  dialog
    .querySelectorAll("input,select")
    .forEach((el) => el.addEventListener("input", render));
  dialog.querySelector("tbody").onclick = (event) => {
    const button = event.target.closest("[data-details]");
    const row = rows.find((r) => r.id === button?.dataset.details);
    if (!row) return;
    const child = document.createElement("dialog");
    child.className = "participation-dialog";
    child.innerHTML = `<button type="button" class="participation-close" aria-label="Close activity details">×</button><h2>${text(row.eventSnapshot?.title || row.eventId)}</h2><p>${row.source === "events" ? "Event" : "Program"} · ${text(row.eventSnapshot?.eventDate || "Date unavailable")}</p><p>Venue: ${text(row.eventSnapshot?.venue || "Not recorded")}</p><p>Status: ${studentStatus(row)}</p><p>Time-in: ${text(manilaTime(row.timeInAtMs))}</p><p>Time-out: ${text(manilaTime(row.timeOutAtMs))}</p>${academicDetails(row.academicSnapshot)}`;
    styleParticipationDialog(child);
    document.body.append(child);
    child.showModal();
    child.querySelector("button").onclick = () => child.close();
    child.onclose = () => {
      child.remove();
      button.focus();
    };
  };
  let fetching = false;
  let loaded = false;
  async function refresh() {
    if (document.hidden || !dialog.open || fetching) return;
    fetching = true;
    try {
      const updated = await loadStudentParticipation(call, studentUid);
      if (dialog.open && (!loaded || JSON.stringify(rows) !== JSON.stringify(updated))) {
        loaded = true;
        rows = updated;
        render();
      }
    } catch (error) {
      if (dialog.open) dialog.querySelector('[role="status"]').textContent = error.message;
    } finally {
      fetching = false;
    }
  }
  const stopListening = listenAttendanceChanges(event => {
    if (!source || event?.source === source) void refresh();
  });
  const timer = setInterval(refresh, 30000);
  await refresh();
}
