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
export async function showParticipationHistory(studentUid, source) {
  const dialog = document.createElement("dialog");
  dialog.className = "participation-dialog student-participation-history";
  dialog.innerHTML = `<button type="button" class="participation-close" aria-label="Close participation history">×</button><h2>Events and Programs Participation</h2><p role="status">Loading participation…</p><div class="participation-controls">
  <label>Activity type<select data-type><option value="">All</option><option value="events">Events</option><option value="programs">Programs</option></select></label>
  <label>Sort by<select data-sort><option value="newest">Newest to oldest</option><option value="oldest">Oldest to newest</option><option value="status">Participation status</option></select></label>
  <label>Search activities<input type="search" data-search></label><label>Status<select data-status><option value="">All statuses</option><option>Registered</option><option>Attended</option><option>Incomplete Attendance</option><option>Absent</option></select></label>
  <label>From<input type="date" data-from></label><label>Until<input type="date" data-until></label></div>
  <div class="participation-scroll"><table class="participation-table"><thead><tr><th>Event or Program Title</th><th>Activity Type</th><th>Activity Date</th><th>Registration Date</th><th>Participation Status</th><th>Attendance Time-In</th><th>Attendance Time-Out</th><th>Details</th></tr></thead><tbody></tbody></table></div>`;
  styleParticipationDialog(dialog);
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".participation-close").onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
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
              `<tr><td>${text(r.eventSnapshot?.title || r.eventId)}</td><td>${r.source === "events" ? "Event" : "Program"}</td><td>${text(r.eventSnapshot?.eventDate || "—")}</td><td>${text(manilaTime(r.registeredAtMs || r.registeredAt))}</td><td><span class="participation-badge">${studentStatus(r)}</span></td><td>${text(manilaTime(r.timeInAtMs))}</td><td>${text(manilaTime(r.timeOutAtMs))}</td><td><button type="button" data-details="${text(r.id)}">View Details</button></td></tr>`,
          )
          .join("")
      : '<tr><td colspan="8">No participation records found.</td></tr>';
    dialog.querySelector('[role="status"]').textContent =
      `${selected.length} participation records. Attendance is verified by an authorized officer. Incomplete Attendance includes a time-in awaiting the required time-out.`;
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
    child.innerHTML = `<button type="button" class="participation-close" aria-label="Close activity details">×</button><h2>${text(row.eventSnapshot?.title || row.eventId)}</h2><p>${row.source === "events" ? "Event" : "Program"} · ${text(row.eventSnapshot?.eventDate || "Date unavailable")}</p><p>Venue: ${text(row.eventSnapshot?.venue || "Not recorded")}</p><p>Status: ${studentStatus(row)}</p><p>Time-in: ${text(manilaTime(row.timeInAtMs))}</p><p>Time-out: ${text(manilaTime(row.timeOutAtMs))}</p>`;
    styleParticipationDialog(child);
    document.body.append(child);
    child.showModal();
    child.querySelector("button").onclick = () => child.close();
    child.onclose = () => {
      child.remove();
      button.focus();
    };
  };
  try {
    rows = await loadStudentParticipation(call, studentUid);
    if (dialog.open) render();
  } catch (error) {
    dialog.querySelector('[role="status"]').textContent = error.message;
  }
}
