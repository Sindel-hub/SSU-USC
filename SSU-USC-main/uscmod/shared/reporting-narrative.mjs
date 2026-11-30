import { attendanceStatistics, complaintMetrics, complaintBreakdown, ratio, percentage } from "./reporting-model.mjs";

const number = value => Number(value).toLocaleString("en-PH");
const countLabel = (count, singular, plural = singular + "s") =>
  `${number(count)} ${count === 1 ? singular : plural}`;
const labels = {
  college: "Department", program: "Program", year: "Year level", yearLevel: "Year level",
  section: "Section", status: "Status", search: "Search", category: "Category",
  academicYear: "Academic year", semester: "Semester", officer: "Officer",
  activityType: "Activity type", module: "Module", recordId: "Record",
  from: "From", until: "Until", to: "Until", resolvedFrom: "Resolved from", resolvedUntil: "Resolved until",
};
export const reportTitle = type => ({
  attendance: "Attendance", complaints: "Complaints and Feedback",
  activities: "Student Council Activities", students: "Student Website Activity",
})[type];

export function describeReportFilters(filters = {}) {
  const entries = Object.entries(filters).filter(([key, value]) => labels[key] && value);
  return entries.length ? entries.map(([key, value]) =>
    `${labels[key]}: ${value === "__missing__" ? "Not recorded" : value}`).join(" · ") : "All available records in scope";
}

export function reportTimestamp(atMs) {
  return new Intl.DateTimeFormat("en-PH", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila",
  }).format(new Date(atMs));
}

function grouped(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const value = (typeof key === "function" ? key(row) : row[key]) || "Not recorded";
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return [...groups];
}

function extremes(groups, unit) {
  if (groups.length < 2) return "";
  const top = Math.max(...groups.map(group => group.count));
  const bottom = Math.min(...groups.map(group => group.count));
  if (top === bottom) return `All ${number(groups.length)} groups recorded ${number(top)} ${unit} each.`;
  const names = value => {
    const matches = groups.filter(group => group.count === value);
    const list = matches.slice(0, 3).map(group => group.label).join(", ");
    return matches.length > 3 ? `${list} and ${number(matches.length - 3)} others` : list;
  };
  return `${names(top)} recorded the highest count (${number(top)} ${unit}), while ${names(bottom)} recorded the lowest (${number(bottom)}).`;
}

function comparisons(groups, format) {
  if (!groups.length) return "No groups matched the reporting scope.";
  const ordered = [...groups].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const summary = ordered.slice(0, 8).map(format).join("; ");
  return `${summary}.${ordered.length > 8 ? ` The Excel breakdown includes all ${number(ordered.length)} groups.` : ""}`;
}

function attendanceNarrative({ rows, closed, filters = {}, activityAttendance }) {
  const stats = attendanceStatistics(rows, { complete: false, closed });
  const rate = percentage(ratio(stats.completed, stats.registered));
  const scope = [
    ...(!filters.college ? [["college", "Departments"]] : []),
    ...(filters.college && !filters.program ? [["program", "Programs"]] : []),
    ...(!filters.yearLevel && !filters.year ? [["yearLevel", "Year levels"]] : []),
    ...((filters.yearLevel || filters.year) && !filters.section ? [["section", "Sections"]] : []),
  ];
  const scopeLabel = key => key === "section" && !filters.program
    ? row => [row.college, row.program, row.section || "Not recorded"].filter(Boolean).join(" / ")
    : key;
  const compare = key => grouped(rows, scopeLabel(key)).map(([label, items]) => {
    const s = attendanceStatistics(items, { complete: false, closed });
    return { label, count: s.registered, completed: s.completed };
  }).filter(group => group.count);
  const breakdown = scope.map(([key, heading]) =>
    `${heading}: ${comparisons(compare(key), group => `${group.label} completed ${number(group.completed)} of ${number(group.count)} registrations (${percentage(ratio(group.completed, group.count))})`)}`);
  const counts = `${number(stats.completed)} of ${countLabel(stats.registered, "registration")} completed attendance (${rate}). The records show ${countLabel(stats.incomplete, "incomplete attendance", "incomplete attendances")} and ${countLabel(stats.absent, "absence")}.`;
  const pending = closed ? "The attendance window has closed." : `This report is preliminary. The records show ${countLabel(stats.checkedIn, "check-in")} and ${countLabel(stats.counts.Registered, "registration")} awaiting attendance. Pending records are not counted as absent.`;
  const dateGroups = !activityAttendance ? compare("eventDate").filter(group => group.label !== "Not recorded").sort((a, b) => a.label.localeCompare(b.label)) : [];
  const trend = dateGroups.length > 1
    ? ` Completion rates for the earliest and latest recorded activity dates were ${percentage(ratio(dateGroups[0].completed, dateGroups[0].count))} and ${percentage(ratio(dateGroups.at(-1).completed, dateGroups.at(-1).count))}, respectively.` : "";
  return [counts, breakdown.join(" ") || "The selected section is the most detailed academic scope.", `${scope.length ? extremes(compare(scope[0][0]), "registrations") : ""}${trend} ${pending}`.trim(), "Attendance completion uses verified time-in and time-out records. Percentages use registrations in the selected scope."];
}

function complaintNarrative({ rows, atMs }) {
  const s = complaintMetrics(rows, atMs);
  const pending = s.counts.Submitted + s.counts["Under Review"] + s.counts["In Progress"];
  const groups = complaintBreakdown(rows, "college");
  const verified = percentage(s.resolutionRate);
  return [
    `The scope contains ${countLabel(s.total, "complaint")}. ${number(s.resolved)} ${s.resolved === 1 ? "has" : "have"} a verified resolution (${verified}), and ${number(pending)} are pending (${percentage(ratio(pending, s.total))}).`,
    `${Object.entries(s.counts).map(([label, count]) => `${label}: ${number(count)}`).join("; ")}. ${comparisons(groups, group => `${group.label} accounted for ${number(group.count)} complaints (${percentage(group.percentage)})`)}`,
    [extremes(groups, "complaints"), s.averageResolutionMs == null ? "There are no valid timestamp pairs for calculating average resolution time." : `The average resolution time was ${(s.averageResolutionMs / 3600000).toFixed(1)} hours, based on ${number(s.resolutionSamples)} dated resolutions.`].filter(Boolean).join(" "),
    "Closed complaints contribute to the verified resolution rate only when the case records a resolved outcome. The report uses authorized complaint records and excludes complainant identities.",
  ];
}

function activityNarrative({ rows }) {
  const modules = grouped(rows, "module").map(([label, items]) => ({ label, count: items.length }));
  const actions = grouped(rows, "action").map(([label, items]) => ({ label, count: items.length }));
  const statuses = grouped(rows, "status").map(([label, items]) => ({ label, count: items.length }));
  return [
    `The report contains ${number(rows.length)} recorded activities across ${number(modules.length)} module groups.`,
    `By module: ${comparisons(modules, group => `${group.label} recorded ${number(group.count)} entries`)} By action: ${comparisons(actions, group => `${group.label} (${number(group.count)})`)}`,
    `${extremes(modules, "entries")} Recorded statuses: ${comparisons(statuses, group => `${group.label} (${number(group.count)})`)}`.trim(),
    "Counts describe activity log entries within the authorized scope. Outcomes that were not recorded cannot be inferred from those entries.",
  ];
}

function studentNarrative({ rows, studentSummary, filters = {} }) {
  const summary = studentSummary;
  const key = !filters.college ? "college" : !filters.program ? "program" : !filters.yearLevel ? "yearLevel" : "section";
  const groups = grouped(rows, key).map(([label, items]) => ({
    label, count: items.filter(item => item.signInCount > 0).length,
    sessions: items.reduce((sum, item) => sum + item.signInCount, 0),
  }));
  return [
    `The scope includes ${countLabel(summary.knownAccounts, "known account")}. ${countLabel(summary.uniqueStudents, "distinct student")} signed in, with ${countLabel(summary.sessions, "recorded lifetime sign-in")} from these accounts. ${number(summary.activeToday)} last signed in today.`,
    comparisons(groups, group => `${group.label}: ${number(group.count)} signed-in students and ${number(group.sessions)} sign-ins`),
    `${extremes(groups, "signed-in students")} Repeat sign-ins increase the session count without increasing the number of distinct students.`.trim(),
    "These figures describe website activity. Date filters select accounts by their recorded last sign-in, as individual session dates are unavailable.",
  ];
}

export function buildReportNarrative(report) {
  const build = { attendance: attendanceNarrative, complaints: complaintNarrative, activities: activityNarrative, students: studentNarrative }[report.type];
  const title = `${reportTitle(report.type)} Narrative Report`;
  const content = build(report);
  return {
    title, context: report.context, filters: describeReportFilters(report.filters),
    prepared: `Generated ${reportTimestamp(report.atMs)} (Manila time) · ${report.actor || "Authorized officer"}`,
    sections: [
      ["Introduction", `This report summarizes ${reportTitle(report.type).toLowerCase()} within the selected reporting scope.`],
      ...["Statistical overview", "Detailed breakdown", "Significant observations", "Conclusion"].map((heading, index) => [heading, content[index]]),
    ],
  };
}
