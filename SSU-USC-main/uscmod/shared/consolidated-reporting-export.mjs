import { analyticsWorkbook } from "./report-workbook.mjs";
import { manilaDate, REPORT_LABELS } from "./consolidated-reporting-model.mjs";

const period = report => ({ overall: "Overall", activities: "Selected completed activities" })[report.filters?.period] || `${manilaDate(report.start)} to ${manilaDate(report.end - 1)}`;
export const count = value => value == null ? "Unavailable" : String(value);
export const percent = value => value == null ? "No records" : value.toFixed(2) + "%";
const timestamp = value => new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short",
}).format(value);
const dateCell = value => value == null ? null : new Date(value + 8 * 3600000);
const rateCell = value => value == null ? "No records" : value / 100;
const rateNames = { checkInRate: "Check-in Attendance Rate", rate: "Completed Attendance Rate" };

export function consolidatedNarrative({ report, metadata }) {
  const title = REPORT_LABELS[report.filters.type];
  const participation = report.participation?.totals, complaints = report.complaints?.totals, council = report.council?.totals;
  const sections = [["I. Executive Summary", [
    `This ${metadata.status.toLowerCase()} report covers ${period(report)} (Asia/Manila). Counts come from authorized operational records available at the cutoff.`,
  ]]];
  if (participation) {
    sections.push(["II. Events and Student Participation", [
      `The council recorded ${participation.events} events and ${participation.programs} programs conducted.${Object.hasOwn(participation, "awaitingCompletion") || Object.hasOwn(participation, "scheduleCompleted") ? " Awaiting officer confirmation: " + count(participation.awaitingCompletion ?? participation.scheduleCompleted) + "." : ""} The report includes ${participation.registered} valid registrations, ${count(participation.checkIns)} check-ins, ${participation.completed} completed attendances, ${participation.absent} absences and ${participation.incomplete} incomplete attendances. Check-in Attendance Rate: ${percent(participation.checkInRate)}. Completed Attendance Rate: ${percent(participation.rate)}.`,
      `There were ${count(participation.uniqueRegistered)} unique registered students and ${count(participation.uniqueAttending)} unique students with ${Object.hasOwn(participation, "checkIns") ? "check-in" : "completed"} attendance.`,
      ...report.participation.groups.college.map(row => `${row.label}: ${row.completed} of ${row.registered} registrations completed attendance (${percent(row.rate)}).`),
    ]]);
  }
  if (complaints) sections.push(["III. Complaints and Feedback", [
    ...(!report.complaints.snapshotOnly ? [`Beginning unresolved: ${count(complaints.opening)}. New complaints received: ${complaints.received}. Resolved during the period: ${count(complaints.resolved)}. Closed: ${count(complaints.closed)}. Reopened: ${count(complaints.reopened)}. Ending unresolved: ${count(complaints.ending)}.`] : []),
    ...(report.complaints.currentSummary ? [`The current complaint snapshot includes ${report.complaints.currentSummary.total} cases, with a verified resolution rate of ${percent(report.complaints.currentSummary.verifiedResolutionRate)}.`] : []),
    ...(report.complaints.cutoffSummary ? [`Cases submitted by the cutoff: ${report.complaints.cutoffSummary.total}. Verified resolution rate: ${report.complaints.cutoffSummary.verifiedResolutionRate == null ? "Unavailable" : percent(report.complaints.cutoffSummary.verifiedResolutionRate)}.`] : []),
    ...(report.complaints.snapshotOnly ? [
      Object.entries(report.complaints.counts).map(([status, total]) => `${status}: ${count(total)}`).join("; ") + ".",
    ] : []),
    ...(!report.complaints.snapshotOnly ? ["Submissions and transitions are reported by their respective dates. Resolution and closure may occur on the same complaint."] : []),
  ]]);
  if (council) sections.push(["IV. Student Council Activities", [
    `${report.council.regularOnly ? "Regular Council Meetings with approved attendance" : "Official meetings with approved attendance"}: ${count(council.meetings)}. ${report.council.analyticsVersion ? "Expected officer attendances" : "Required officer attendance records"}: ${count(council.attendance?.required)}. ${report.council.analyticsVersion ? "Attended" : "Recorded officer attendances"}: ${count(council.attendance?.attended)}. ${report.council.regularOnly ? "Regular Council Meeting Attendance rate" : "Officer attendance rate"}: ${council.attendance ? percent(council.attendance.rate) : "Unavailable"}.`,
    `Council accomplishments: ${count(council.council)}. ${Object.hasOwn(council, "officer") ? `Officer contributions: ${count(council.officer)}. ` : ""}Published announcements: ${count(council.announcements)}. Needs Assessment activities: ${count(council.surveys)}. Governance documents: ${count(council.documents)}.`,
  ]]);
  sections.push(["V. Summary of Findings", ["Counts for different categories describe distinct kinds of records. A related event, announcement and council accomplishment may describe the same underlying activity."]],
    ["VI. Follow-up Considerations", [
      participation?.incomplete ? "Review incomplete attendance records in Events & Programs before relying on the Completed Attendance Rate for planning." : "Compare the same filters and authorized scope when reviewing prior periods.",
      complaints?.ending > 0 ? "Review the unresolved workload in Complaints Management." : "Use the limitations to identify any incomplete source records before drawing conclusions.",
    ]],
    ["VII. Report Information", [...report.limits, "Reviewed by: ____________________"]]);
  return { title, sections, departmentChart: report.participation?.groups.college || [],
    metadata: [["Organization", report.organization], ["Period", period(report)], ["Academic year", report.academicYear || "Not recorded"],
      ["Council term", report.councilTerm], ["Status", metadata.status], ["Version", String(metadata.version)],
      ["Cutoff (Asia/Manila)", timestamp(report.cutoff)], ["Filters", filterText(report.filters)], ["Revision reason", metadata.reason || "Not applicable"]],
    preparedBy: report.generatedBy || "Not recorded", position: report.role, generated: timestamp(metadata.generatedAt),
    generatedAt: metadata.generatedAt };
}

function filterText(filters) {
  return Object.entries(filters).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`).join(", ");
}

export function consolidatedWorkbook(ExcelJS, { report, metadata }) {
  if (report.workbookVersion === 2) return analyticsWorkbook(ExcelJS, { report, metadata });
  // Keep archived snapshots on their original schema and worksheet layout.
  const book = new ExcelJS.Workbook();
  book.creator = "Samar State University · University Student Council";
  book.created = new Date(metadata.generatedAt);
  book.modified = book.created;
  function sheet(name, headers, rows, dates = [], rates = []) {
    const page = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    page.columns = headers.map((header, i) => ({ header, width: i === 0 ? 30 : 23 }));
    page.addRows(rows);
    page.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, page.rowCount), column: headers.length } };
    page.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    page.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF153D70" } };
    for (const column of dates) page.getColumn(column).numFmt = "yyyy-mm-dd hh:mm";
    for (const column of rates) page.getColumn(column).numFmt = "0.00%";
    return page;
  }
  const main = [], p = report.participation, c = report.complaints, g = report.council;
  const collective = (scope, values, rates = {}) => Object.entries(values).forEach(([metric, value]) => {
    const rateLabel = rates[metric];
    if (value == null || typeof value === "number") main.push([scope, rateLabel || metric, rateLabel ? percent(value) : value]);
  });
  if (p) collective("Events & Participation", p.totals, rateNames);
  if (c) collective("Complaints & Feedback", c.totals);
  if (g) { collective("Student Council Activities", g.totals); if (g.totals.attendance) collective(g.regularOnly ? "Regular Council Meeting Attendance" : "Officer Attendance", g.totals.attendance, { rate: "Officer attendance rate" }); }
  sheet("General Summary", ["Area", "Metric", "Value"], main);
  if (p) {
    sheet("Events and Programs", ["Title", "Type", "Associated date", "Completion date", "Status", "Status basis"], p.catalog.map(row =>
      [row.title, row.source, dateCell(row.date), row.completion ? dateCell(row.completion) : null, row.status, row.basis]), [3,4]);
    for (const [key, label] of [["college", "Department Analytics"], ["program", "Program Analytics"], ["yearLevel", "Year Analytics"], ["section", "Section Analytics"]]) {
      sheet(label, ["Group", "Registered", "Check-ins", "Completed", "Absent", "Incomplete", rateNames.checkInRate, rateNames.rate],
        p.groups[key].map(row => [row.label, row.registered, row.checkIns ?? null, row.completed, row.absent, row.incomplete,
          rateCell(row.checkInRate), rateCell(row.rate)]), [], [7,8]);
    }
    if (p.details.length) sheet("Student Attendance", ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"],
      p.details.map(row => [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration,
        dateCell(row.timeIn), dateCell(row.timeOut), row.status]), [9,10]);
    if (p.trend.length) sheet("Monthly Participation", ["Month", "Events", "Programs", "Registrations", "Check-ins", "Completed", rateNames.checkInRate, rateNames.rate],
      p.trend.map(row => [row.month, row.events, row.programs, row.registered, row.checkIns ?? null, row.completed,
        rateCell(row.checkInRate), rateCell(row.rate)]), [], [7,8]);
  }
  if (c) {
    sheet("Complaint Summary", ["Metric", "Value"], [...Object.entries(c.totals), ...Object.entries(c.counts)]);
    if (c.currentSummary) sheet("Current Complaint Snapshot", ["Metric", "Value"], [
      ["Total complaints", c.currentSummary.total], ["Verified resolution rate", percent(c.currentSummary.verifiedResolutionRate)],
    ]);
    if (c.cutoffSummary) sheet("Complaints at Cutoff", ["Metric", "Value"], [
      ["Total complaints", c.cutoffSummary.total],
      ["Verified resolution rate", c.cutoffSummary.verifiedResolutionRate == null ? "Unavailable" : percent(c.cutoffSummary.verifiedResolutionRate)],
    ]);
    sheet("Complaint Departments", ["Department", "Status", "Count"], c.departments.map(row => [row.department, row.status, row.count]));
    if (c.unverifiable?.length) sheet("Incomplete Complaint History", ["Reference ID", "College Department", "Date Submitted"],
      c.unverifiable.map(row => [row.reference || "Not Recorded", row.department, row.received ? dateCell(row.received) : null]), [3]);
    if (c.details.length) sheet("Authorized Complaint Records", ["Reference ID", "Subject", "College Department", "Date Submitted", "Status"],
      c.details.map(row => [row.reference || "Not Recorded", row.subject || "—", row.department, dateCell(row.received), row.status]), [4]);
  }
  if (g) {
    if (g.totals.meetings != null) {
      sheet("Council Meetings", ["Title", "Date", "Term", g.analyticsVersion ? "Expected" : "Required", "Attended", "Notified absences", "Unnotified absences", g.analyticsVersion ? "Attendance Rate" : "Rate"],
        g.meetings.map(row => [row.title, dateCell(row.date), row.term, row.required, row.attended, row.notified, row.unnotified, rateCell(row.rate)]), [2], [8]);
      sheet("Officer Attendance", ["Officer", "Position", "Term", g.analyticsVersion ? "Expected" : "Required", "Attended", "Notified absences", "Unnotified absences", g.analyticsVersion ? "Attendance Rate" : "Rate"],
        g.officers.map(row => [row.name, row.position, row.term, row.required, row.attended, row.notified, row.unnotified, rateCell(row.rate)]), [], [8]);
    }
    if (g.publications?.length) sheet("Published Officer Attendance", ["Month", "Version", g.analyticsVersion ? "Expected" : "Required", "Attended", g.analyticsVersion ? "Attendance Rate" : "Rate"],
      g.publications.map(row => [row.month, row.version, row.required, row.attended, rateCell(row.rate)]), [], [5]);
    if (g.own?.length) sheet("Own Meeting Attendance", ["Title", "Date", "Status"],
      g.own.map(row => [row.title, dateCell(row.date), row.status]), [2]);
    for (const [kind, label] of [["council","Council Accomplishments"], ...(!g.analyticsVersion ? [["officer","Officer Accomplishments"]] : []), ["document","Governance Documents"]]) {
      const rows = g.records.filter(row => row.kind === kind);
      if (rows.length) {
        const historicalColumns = Object.hasOwn(g.totals, "officer") ? ["Officer", "Position"] : [];
        sheet(label, ["Title", "Date", "Date basis", "Category", "Status", "Reference", "Description", "Related activity", "Outcome", ...historicalColumns],
          rows.map(row => [row.title, dateCell(row.date), row.basis, row.category, row.status, row.reference, row.description, row.related, row.outcome,
            ...(historicalColumns.length ? [row.officer, row.position] : [])]), [2]);
      }
    }
    if (g.totals.announcements != null) sheet("Published Announcements", ["Title", "Category", "Published"],
      g.announcements.map(row => [row.title, row.category, dateCell(row.date)]), [3]);
    if (g.totals.surveys != null) sheet("Needs Assessment Summary", ["Title", "Close", "Date basis", "Responses"],
      g.surveys.map(row => [row.title, dateCell(row.date), row.basis, row.responses]), [2]);
  }
  const info = sheet("Report Information", ["Field", "Value"], [...consolidatedNarrative({ report, metadata }).metadata,
    ["Generated by", report.generatedBy], ["Generated (Asia/Manila)", timestamp(metadata.generatedAt)],
    ["Revision reason", metadata.reason], ...report.limits.map(limit => ["Limitation", limit])]);
  info.getColumn(2).width = 75;
  return book;
}
