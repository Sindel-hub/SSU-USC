import { act, button, dateLabel, dialog, el, empty, field, metric, read, run, status, table, timeLabel } from "./governance-controls.js";

const months = new Intl.DateTimeFormat("en-PH", { month: "long", year: "numeric", timeZone: "Asia/Manila" });
export const monthLabel = month => months.format(new Date(month + "-01T00:00:00+08:00"));
export const attendanceRate = rate => rate == null ? "No Records" :
  rate.toLocaleString("en-PH", { maximumFractionDigits: 2 }) + "%";
export const publicationLabel = state => ({
  "no-meetings": "No Meetings Recorded",
  "in-progress": "In Progress",
  "pending-approvals": "Pending Meeting Approvals",
  ready: "Ready for Publication",
  published: "Published",
  "revision-required": "Revision Required",
})[state] || "Unpublished";

export function attendanceMetrics(report, rateLabel, leading = []) {
  return el("div", "gov-metrics",
    ...leading, metric(report.required, "Required attendance records"), metric(report.attended, "Attended"),
    metric(report.unclassified ? "—" : report.notified, "Notified absences"),
    metric(report.unclassified ? "—" : report.unnotified, "Unnotified absences"),
    metric(attendanceRate(report.rate), rateLabel));
}

export function publicAttendanceReport(report) {
  const section = el("section", "gov-disclosure-list gov-attendance-report",
    el("h3", "", report.month ? "Monthly Officer Attendance" : "Overall Officer Attendance"));
  if (report.cutoff) section.append(empty("Reporting cutoff " + dateLabel(report.cutoff) + "."));
  section.append(el("div", "gov-metrics",
    metric(report.publishedMeetings, "Published Meetings"), metric(report.officers.length, "Officers Included"),
    metric(report.attended, "Recorded Attendances"), metric(attendanceRate(report.rate), "Overall Attendance Rate")));
  if (report.officers.length) section.append(el("h4", "", "Individual Officer Attendance"),
    table(["Officer Name", "Position", "Attended", "Attendance Rate"],
      report.officers.map(row => [row.name, row.position, row.attended, attendanceRate(row.rate)])));
  else section.append(empty("No published attendance for this reporting period."));
  const wrap = section.querySelector(".gov-table-wrap");
  if (wrap) wrap.tabIndex = 0;
  return section;
}

export function attendanceReport(report, { published = false, conducted = report.meetings.length } = {}) {
  const heading = report.regularOnly ? (report.month ? "Monthly Regular Council Meeting Attendance" : "Regular Council Meeting Attendance")
    : report.month ? "Monthly Officer Attendance Report" : "Overall Attendance";
  const section = el("section", "gov-disclosure-list gov-attendance-report", el("h3", "", heading),
    empty([report.month ? monthLabel(report.month) : null, report.term ? "Council term · " + report.term : null,
      /^\d{4}\s*[-–—]\s*\d{4}$/.test(report.term) ? "Academic year · " + report.term : null].filter(Boolean).join(" · ")));
  if (report.cutoff && published) section.append(empty("Based on published attendance records through " + dateLabel(report.cutoff) + "."));
  if (published && !report.meetings.length) {
    section.append(empty("No published attendance for this reporting period."));
    return section;
  }
  section.append(attendanceMetrics(report, report.month ? "Monthly attendance rate" : "Overall attendance rate", [
    metric(conducted, report.month ? "Meetings conducted" : "Published meetings"),
    metric(report.officers.length, "Officers included"),
  ]));
  if (report.legacy) section.append(empty("Some earlier individual publications recorded absences without a classification."));
  if (report.officers.length) section.append(el("h4", "", "Individual officer attendance"),
    table(["Officer name", "Position", "Required meetings", "Attended", "Notified absences", "Unnotified absences", "Attendance rate"],
      report.officers.map(row => [row.name, row.position, row.required, row.attended,
        row.unclassified ? "—" : row.notified, row.unclassified ? "—" : row.unnotified, attendanceRate(row.rate)])));
  if (report.meetings.length) section.append(el("h4", "", "Included meeting records"),
    table(["Meeting", "Type", "Date", "Required officers", "Attended", "Attendance rate"], report.meetings.map(row =>
      [row.title, row.meetingType, dateLabel(row.date), row.required, row.attended, attendanceRate(row.rate)])));
  for (const wrap of section.querySelectorAll(".gov-table-wrap")) {
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", wrap.previousElementSibling.textContent);
  }
  return section;
}

async function openPreview(row, refresh) {
  const { panel, body } = dialog("Monthly attendance preview");
  const message = status();
  message.textContent = "Loading approved attendance…";
  body.append(message);
  try {
    const result = await read("attendance-preview", { month: row.month });
    message.textContent = "";
    body.append(el("span", "gov-badge", publicationLabel(result.state)), attendanceReport(result.report, { conducted: result.conducted }));
    if (result.canPublish) {
      body.append(el("div", "gov-actions", button(result.version ? "Republish monthly attendance" : "Publish monthly attendance",
        event => run(event.currentTarget, message, async () => {
          await act("monthlyAttendancePublish", { month: row.month, previewToken: result.previewToken });
          panel.close();
          document.dispatchEvent(new Event("governance-published"));
          await refresh();
        }), "gov-primary")));
    }
  } catch (error) {
    message.textContent = error.message;
  }
}

async function showPublicationHistory(row) {
  const { body } = dialog("Publication History · " + monthLabel(row.month));
  const message = status();
  message.textContent = "Loading publication history…";
  const summary = el("div", "gov-disclosure-list");
  body.append(message, summary);
  try {
    const { versions } = await read("attendance-publications", { month: row.month });
    message.textContent = "";
    body.insertBefore(table(["Revision", "Published", "Required records", "Attended", "Rate", "Report"],
      versions.map(version => [version.version, timeLabel(version.publishedAtMs), version.required, version.attended,
        attendanceRate(version.rate), button("View revision " + version.version, event => run(event.currentTarget, message, async () => {
          const result = await read("attendance-publications", { month: row.month, version: version.version });
          summary.replaceChildren(attendanceReport(result.report, { published: true }));
        }))])), summary);
  } catch (error) {
    message.textContent = error.message;
  }
}

export function publishedAttendanceHistory(cards) {
  const published = cards.filter(row => row.version);
  if (!published.length) return null;
  return el("section", "gov-workspace-card", el("h3", "", "Attendance Publication History"),
    ...published.map(row => {
      const title = monthLabel(row.month);
      return el("article", "gov-row", el("div", "", el("h4", "", title),
        empty("Revision " + row.version + " · " + timeLabel(row.publishedAtMs))),
      button("View " + title + " publication history", () => showPublicationHistory(row)));
    }));
}

export function monthlyReports(cards, refresh, canPublish) {
  const section = el("section", "gov-workspace-card", el("h3", "", "Monthly Attendance Publication"));
  const list = el("div", "gov-workspace-list");
  for (const row of cards) {
    const actions = el("div", "gov-actions");
    if (row.state !== "no-meetings") actions.append(button("Preview monthly attendance", () => openPreview(row, refresh)));
    if (canPublish && ["ready", "revision-required"].includes(row.state))
      actions.append(button(row.version ? "Republish monthly attendance" : "Publish monthly attendance",
        () => openPreview(row, refresh), "gov-primary"));
    list.append(el("article", "gov-workspace-card gov-publication-month",
      el("div", "gov-bar", el("h4", "", monthLabel(row.month)), el("span", "gov-badge", publicationLabel(row.state))),
      row.state === "no-meetings" ? null : el("div", "gov-metrics", metric(row.conducted, "Meetings Conducted"),
        metric(row.required, "Expected Attendances"), metric(row.attended, "Recorded Attendances"),
        metric(attendanceRate(row.rate), "Attendance Rate")), actions));
  }
  section.append(list);
  return el("div", "gov-workspace-panel", section, publishedAttendanceHistory(cards));
}
