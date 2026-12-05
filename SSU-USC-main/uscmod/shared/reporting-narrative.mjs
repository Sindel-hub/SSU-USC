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

function groupNames(groups) {
  return new Intl.ListFormat("en", { style: "long", type: "conjunction" })
    .format(groups.map(group => group.label));
}

function ranking(groups, compare, metric, format, highest = true) {
  if (!groups.length) return "";
  const ranked = [...groups].sort((a, b) => highest ? compare(b, a) : compare(a, b));
  const rank = highest ? "highest" : "lowest";
  if (ranked.length === 1) {
    return `${ranked[0].label} was the only recorded group for this comparison, with ${format(ranked[0])}.`;
  }
  const tied = ranked.filter(group => compare(group, ranked[0]) === 0);
  if (tied.length === ranked.length) return `All recorded groups had the same ${metric}, at ${format(ranked[0])}.`;
  return `${groupNames(tied)} ${tied.length === 1 ? "recorded" : "tied for"} the ${rank} ${metric}, at ${format(ranked[0])}.`;
}

function academicValue(value) {
  const label = String(value ?? "").trim();
  return /^(?:__missing__|not recorded|unknown|unclassified|unspecified(?: department)?|n\/a)$/i.test(label) ? "" : label;
}

function formatActivityDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return "";
  const date = new Date(value + "T12:00:00+08:00");
  return date.toJSON()?.slice(0, 10) !== value ? "" : new Intl.DateTimeFormat("en-PH", {
    dateStyle: "long", timeZone: "Asia/Manila",
  }).format(date);
}

function attendanceIdentity(report) {
  const events = report.reportEvents || [];
  if (events.length > 1) {
    const dates = [...new Set(events.map(event => event.eventDate || event.archivedEventDate).filter(Boolean))].sort();
    return { name: `${countLabel(events.length, "selected activity", "selected activities")}`,
      date: dates.length > 1 ? `${formatActivityDate(dates[0])} to ${formatActivityDate(dates.at(-1))}` : formatActivityDate(dates[0]),
      venue: [...new Set(events.map(event => event.venue).filter(Boolean))].join(", "),
      multiple: true,
    };
  }
  const event = events[0] || {};
  const row = report.rows[0] || {};
  return {
    name: event.title || row.eventTitle || "Selected activity",
    date: formatActivityDate(event.eventDate || event.archivedEventDate || row.eventDate),
    venue: event.venue || row.eventVenue || "",
    multiple: false,
  };
}

function participationGroups(rows, field, label = value => value) {
  return grouped(rows.map(row => ({ ...row, [field]: academicValue(row[field]) })), field)
    .map(([value, items]) => ({
      label: label(value), missing: value === "Not recorded",
      count: items.length, completed: items.filter(row => row.status === "Completed").length,
    })).sort((a, b) => Number(a.missing) - Number(b.missing) || a.label.localeCompare(b.label));
}

function participationFindings(groups, level) {
  const known = groups.filter(group => !group.missing);
  if (!known.length) return `The available records do not support a ${level} comparison.`;
  if (!known.some(group => group.completed)) return `No verified attendance completions were recorded for the classified groups. An attendance leader cannot be identified from these records.`;
  if (known.length === 1) {
    return `${known[0].label} was the only recorded group for this comparison. Its attendance completion rate was ${percentage(ratio(known[0].completed, known[0].count))}.`;
  }
  return [
    ranking(known, (a, b) => a.completed - b.completed, "number of verified attendees",
      group => countLabel(group.completed, "student")),
    ranking(known, (a, b) => a.completed * b.count - b.completed * a.count, "attendance completion rate",
      group => percentage(ratio(group.completed, group.count))),
  ].join(" ");
}

function attendanceNarrative(report, activity) {
  const { closed } = report;
  const rows = [...new Map(report.rows.filter(row => row.registered)
    .map(row => [JSON.stringify([row.source, row.eventId, row.uid]), row])).values()];
  const stats = attendanceStatistics(rows, { complete: false, closed });
  const rate = percentage(ratio(stats.completed, stats.registered));
  const registrationLabel = count => countLabel(count, activity.multiple ? "registration" : "registered student");
  const qualifier = activity.multiple
    ? "Across multiple activities, counts represent student-activity registrations. A student may appear once for each activity registered for." : "";
  const location = activity.venue ? ` at ${activity.venue}` : "";
  const scheduling = activity.date
    ? `, ${closed && stats.attended > 0 ? "held" : "scheduled"} on ${activity.date}${location}`
    : location;
  const subject = activity.multiple ? `the ${activity.name}` : activity.name;
  const introduction = `In line with the University Student Council's commitment to monitoring student engagement and participation, this report presents a comprehensive assessment of student attendance during the conduct of ${subject}${scheduling}. The report provides a detailed analysis of student registration and verified attendance across departments, academic programs, and year levels.`;
  const overview = stats.registered
    ? `Based on the recorded participation data, a total of ${number(stats.registered)} ${activity.multiple ? "student-activity registrations were recorded" : `${stats.registered === 1 ? "student" : "students"} successfully registered for the activity`}. Of this number, ${number(stats.completed)} fulfilled the required attendance verification procedures, resulting in an overall Completed Attendance Rate of ${rate}.`
    : "No student registrations were recorded within the selected report scope. An attendance percentage cannot be calculated without registered participants.";
  const outcome = closed
    ? `Furthermore, the records show ${countLabel(stats.absent, "absence")} and ${countLabel(stats.incomplete, "incomplete attendance record")}. These figures provide an overview of actual student participation relative to the total number of registered participants.`
    : `This report is preliminary because at least one attendance window remains open. The records show ${countLabel(stats.checkedIn, "open check-in")} and ${countLabel(stats.counts.Registered, "registration")} awaiting attendance. Finalized records account for ${countLabel(stats.absent, "absence")} and ${countLabel(stats.incomplete, "incomplete attendance record")}. Pending records do not contribute to either finalized count.`;
  const departments = participationGroups(rows, "college");
  const knownDepartments = departments.filter(group => !group.missing);
  const deptParagraphs = departments.map(group => group.missing
    ? `The academic department was not recorded for ${countLabel(group.count, "registration")}. Of these, ${number(group.completed)} successfully completed attendance (${percentage(ratio(group.completed, group.count))}).`
    : `The ${group.label} recorded a total of ${registrationLabel(group.count)}, of whom ${number(group.completed)} successfully completed attendance, resulting in a Completed Attendance Rate of ${percentage(ratio(group.completed, group.count))}.`);
  const programs = grouped(rows, row => academicValue(row.college)).flatMap(([college, items]) =>
    participationGroups(items, "program").map(group => {
      const where = college === "Not recorded" ? "Among records without a department" : `Under the ${college}`;
      const program = group.missing ? "the group without a recorded academic program" : `the ${group.label}`;
      return `${where}, ${program} recorded ${countLabel(group.count, "registration")} and ${countLabel(group.completed, "verified attendee")}, equivalent to a Completed Attendance Rate of ${percentage(ratio(group.completed, group.count))}.`;
    }));
  const years = participationGroups(rows, "yearLevel");
  const differences = [departments, participationGroups(rows, "program"), years].some(groups => {
    const known = groups.filter(group => !group.missing);
    return new Set(known.map(group => `${group.count}/${group.completed}`)).size > 1;
  });
  const yearsParagraphs = years.map(group => {
    const label = group.missing ? "Records without a recorded year level" : `Students belonging to ${group.label}`;
    return `${label} accounted for ${countLabel(group.count, "registration")}, with ${number(group.completed)} successfully completing attendance, resulting in a Completed Attendance Rate of ${percentage(ratio(group.completed, group.count))}.`;
  });
  return [
    ["I. Introduction", [introduction, "The findings presented in this report serve as a reference for documentation, evaluation, and decision-making in the planning and implementation of future Student Council activities.", qualifier]],
    ["II. General Participation Overview", [overview, `The Check-in Attendance Rate was ${percentage(stats.attendanceRate)}.`, outcome]],
    ["III. Departmental Participation Analysis", [
      knownDepartments.length ? `Student participation was recorded across ${countLabel(knownDepartments.length, "academic department")} of Samar State University.` : "No participation records in this scope identify an academic department.",
      ...deptParagraphs, participationFindings(departments, "departmental"),
      "These findings describe participation volume and attendance completion across the recorded academic departments.",
    ]],
    ["IV. Academic Program Participation Analysis", [
      "A more detailed assessment of student participation was conducted according to the academic programs under each department.",
      ...(programs.length ? programs : ["No registrations were available for analysis by academic program."]),
      "The academic program breakdown provides a more specific representation of student participation and allows the Student Council to review attendance among academic groups within each department.",
    ]],
    ["V. Year-Level Participation Analysis", [
      "Student participation was further classified according to year level to determine the distribution of registered and attended students across different academic stages.",
      ...yearsParagraphs, participationFindings(years, "year-level"),
    ]],
    ["VI. Summary of Findings", [
      stats.registered ? `The recorded data indicates that ${number(stats.completed)} out of ${registrationLabel(stats.registered)} successfully completed attendance, resulting in an overall Completed Attendance Rate of ${rate}.` : "The available records do not establish an attendance rate within the selected report scope.",
      differences
        ? "Differences in participation volume or attendance completion were observed across the recorded academic groups. These statistical findings provide the University Student Council with measurable information regarding student participation in the activity."
        : "The available classifications do not show differences in participation volume or attendance completion within comparable groups. The recorded totals remain the basis for documenting participation.",
      closed ? "" : "The final assessment should be reviewed after all applicable attendance windows have closed.",
    ]],
    ["VII. Conclusion and Recommendations", [
      `The participation records gathered for ${subject} provide a structured basis for evaluating student attendance and maintaining accurate documentation of Student Council activities.`,
      "The University Student Council may utilize the findings of this report to review participation patterns, identify academic groups that may benefit from additional engagement initiatives, and improve the planning and implementation of future activities.",
      "Detailed individual attendance records are maintained separately through the system's Excel reporting functionality to support verification, documentation, and further analysis.",
    ]],
  ];
}

function countGroups(rows, field) {
  return grouped(rows, field).map(([label, items]) => ({ label, count: items.length }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

function complaintNarrative({ rows, atMs }) {
  const s = complaintMetrics(rows, atMs);
  const pending = s.counts.Submitted + s.counts["Under Review"] + s.counts["In Progress"];
  const groups = complaintBreakdown(rows, "college");
  const counts = Object.entries(s.counts);
  const other = s.total - counts.reduce((sum, [, count]) => sum + count, 0);
  if (other) counts.push(["Other recorded statuses", other]);
  return [
    ["I. Introduction", [
      "In line with the University Student Council's responsibility to monitor concerns and feedback, this report assesses the complaints recorded within the selected reporting scope. The analysis examines the progress of cases, the distribution of submissions by academic department, and the records supporting verified resolutions.",
      "The findings support documentation, review of outstanding cases, and planning for complaint management. The report excludes complainant identities.",
    ]],
    ["II. General Complaint Overview", [
      `The scope contains ${countLabel(s.total, "complaint")}. ${number(s.resolved)} ${s.resolved === 1 ? "has" : "have"} a verified resolution (${percentage(s.resolutionRate)}), and ${number(pending)} remain pending (${percentage(ratio(pending, s.total))}). Pending cases comprise submitted, under-review, and in-progress records.`,
      `${countLabel(s.assigned, "case")} had an assigned officer recorded. ${countLabel(s.unassigned, "case")} lacked a recorded assignment.`,
    ]],
    ["III. Complaint Status Analysis", counts.map(([status, count]) => `The reporting scope records ${countLabel(count, "case")} under ${status}, representing ${percentage(ratio(count, s.total))} of the complaints in scope.`)],
    ["IV. Departmental Complaint Analysis", groups.length ? [
      ...groups.map(group => `${group.label === "Not recorded" ? "Records with an unrecorded department" : group.label} accounted for ${countLabel(group.count, "complaint")}, or ${percentage(group.percentage)} of the recorded cases.`),
      ranking(groups.filter(group => group.label !== "Not recorded"), (a, b) => a.count - b.count, "complaint volume", group => countLabel(group.count, "complaint")),
    ] : ["No departmental comparison is available within this scope."]],
    ["V. Summary of Findings", [
      s.averageResolutionMs == null ? "No valid submission and resolution timestamp pairs are available to establish an average resolution time." : `The average resolution time was ${(s.averageResolutionMs / 3600000).toFixed(1)} hours, based on ${countLabel(s.resolutionSamples, "dated resolution")}. Records without a valid timestamp pair were excluded from this calculation.`,
      "Closed complaints contribute to the verified resolution rate only when the case records a resolved outcome.",
    ]],
    ["VI. Conclusion and Recommendations", [
      "The recorded distribution gives the University Student Council a basis for reviewing complaint progress and outstanding cases. Officers may use the available data to follow up on unresolved records and improve the completeness of departmental, assignment, and resolution information.",
      "Further review should be conducted through the authorized complaint records and the corresponding Excel report.",
    ]],
  ];
}

function activityNarrative({ rows }) {
  const modules = countGroups(rows, "module");
  const actions = countGroups(rows, "action");
  const statuses = countGroups(rows, "status");
  return [
    ["I. Introduction", [
      "This report documents the Student Council activities recorded within the selected reporting scope. The analysis considers the offices or modules in which records were created, the actions performed, and their documented status.",
      "The findings support institutional documentation, evaluation of recorded work, and planning. They reflect the activity entries the requesting officer is authorized to review.",
    ]],
    ["II. General Activity Overview", [
      `The report contains ${countLabel(rows.length, "recorded activity", "recorded activities")} across ${countLabel(modules.filter(group => group.label !== "Not recorded").length, "module group")}. An activity count represents a recorded log entry. Separate entries can document successive actions on the same underlying activity.`,
    ]],
    ["III. Module and Action Analysis", [
      ...modules.map(group => `${group.label === "Not recorded" ? "Records without an identified module" : group.label} accounted for ${countLabel(group.count, "activity entry", "activity entries")} (${percentage(ratio(group.count, rows.length))}).`),
      ...actions.map(group => `The action recorded as ${group.label} appeared in ${countLabel(group.count, "entry", "entries")}.`),
      modules.length ? "" : "No module or action comparison is available in this scope.",
    ]],
    ["IV. Recorded Status and Summary of Findings", [
      ...statuses.map(group => `The recorded status ${group.label} accounted for ${countLabel(group.count, "entry", "entries")}.`),
      ranking(modules.filter(group => group.label !== "Not recorded"), (a, b) => a.count - b.count, "recorded activity volume", group => countLabel(group.count, "entry", "entries")),
      "Log volumes describe the distribution of recorded work. Outcomes or accomplishments require supporting records before they can be reported as verified.",
    ]],
    ["V. Conclusion and Recommendations", [
      "The activity records provide a structured basis for reviewing documented Student Council work. Officers may consult the detailed Excel records to follow the sequence of actions and check the supporting evidence for any reported outcome.",
    ]],
  ];
}

function studentNarrative({ rows, studentSummary }) {
  const summary = studentSummary;
  function academicBreakdown(field, label, parent = "") {
    return grouped(rows, row => parent
      ? JSON.stringify([academicValue(row[parent]) || "Not recorded", academicValue(row[field]) || "Not recorded"])
      : academicValue(row[field])).map(([key, items]) => {
      const [context, value] = parent ? JSON.parse(key) : ["", key];
      const named = value === "Not recorded" ? `The group without a recorded ${label}` : value;
      const prefix = context === "Not recorded" ? "Among records without a department, " : context ? `Within ${context}, ` : "";
      const signedIn = items.filter(item => item.signInCount > 0).length;
      const sessions = items.reduce((sum, item) => sum + item.signInCount, 0);
      return `${prefix}${named} accounted for ${countLabel(items.length, "known account")}. ${countLabel(signedIn, "distinct student")} signed in, with ${countLabel(sessions, "recorded lifetime sign-in")} from these accounts.`;
    });
  }
  const departments = summary.departments.map(group => ({ label: group.department, count: group.uniqueStudents }))
    .filter(group => academicValue(group.label));
  return [
    ["I. Introduction", [
      "In line with the University Student Council's commitment to monitoring use of the student portal, this report assesses recorded website sign-in activity within the selected reporting scope. The analysis distinguishes the number of student accounts from the number of recorded sign-in sessions.",
      "The findings support review of portal reach and data completeness. Website activity is measured independently of verified event and program attendance.",
    ]],
    ["II. General Website Activity Overview", [
      `The scope includes ${countLabel(summary.knownAccounts, "known account")}. ${countLabel(summary.uniqueStudents, "distinct student")} signed in, with ${countLabel(summary.sessions, "recorded lifetime sign-in")} from these accounts. ${countLabel(summary.activeToday, "student")} last signed in on the report date.`,
      `The recorded sign-in share was ${percentage(ratio(summary.uniqueStudents, summary.knownAccounts))} of known accounts. Repeat sign-ins increase the session count without increasing the number of distinct students.`,
    ]],
    ["III. Departmental Website Activity Analysis", [
      ...academicBreakdown("college", "department"),
      departments.some(group => group.count) ? ranking(departments, (a, b) => a.count - b.count, "number of distinct signed-in students", group => countLabel(group.count, "student"))
        : "The scope contains no recorded sign-ins attributable to a named department.",
    ]],
    ["IV. Academic Program and Year-Level Analysis", [
      ...academicBreakdown("program", "academic program", "college"), ...academicBreakdown("yearLevel", "year level"),
      rows.length ? "Academic classifications are shown where recorded. Records without a classification remain included in the overall account and sign-in counts." : "No account records matched the selected scope.",
    ]],
    ["V. Summary of Findings", [
      "The data describes documented website activity within the report scope. The known account total provides the basis for the recorded sign-in share, while the lifetime session total describes repeated use of the portal.",
      "Date filters use the recorded last sign-in. Individual sign-in dates are unavailable, so the lifetime session count cannot be attributed to a selected reporting period.",
    ]],
    ["VI. Conclusion and Recommendations", [
      "The University Student Council may use the findings to review portal reach across academic groups and identify gaps in the available classifications. Individual account information and detailed records remain subject to the requesting officer's permissions.",
    ]],
  ];
}

export function narrativeFilters({ section, ...filters } = {}) {
  return filters;
}

export function buildReportNarrative(report) {
  const filters = describeReportFilters(narrativeFilters(report.filters));
  const activity = report.type === "attendance" ? attendanceIdentity(report) : null;
  const build = { attendance: attendanceNarrative, complaints: complaintNarrative, activities: activityNarrative, students: studentNarrative }[report.type];
  return {
    title: activity ? "EVENT AND PROGRAM PARTICIPATION NARRATIVE REPORT" : `${reportTitle(report.type)} Narrative Report`,
    metadata: activity ? [
      ["Activity", activity.name], ["Date", activity.date || "Not recorded"], ["Venue", activity.venue || "Not recorded"],
      ["Report Scope", filters === "All available records in scope" ? "University-wide" : filters],
    ] : [["Report Scope", filters], ...(report.context ? [["Record Set", report.context]] : [])],
    filters,
    preparedBy: report.actor || "Not recorded",
    position: report.actorPosition || "Not recorded",
    generated: `${reportTimestamp(report.atMs)} (Manila time)`,
    sections: build(report, activity).map(([heading, paragraphs]) => [heading, paragraphs.filter(Boolean)]),
  };
}
