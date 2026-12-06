import { departmentStyle } from "./department-styles.mjs";
import {
  academicSnapshot,
  participationStatus,
  milliseconds,
} from "./event-participation-model.mjs";
export const COMPLAINT_DEPARTMENTS = ["CAS", "CIT", "COED", "COENG", "CONHS"];
export const UNKNOWN_COMPLAINT_DEPARTMENT = "Not Recorded";

export function complaintDepartment(record = {}) {
  // Prefer the College Department saved by the student submission form.
  // Older records can be recovered from an explicit, recognized college field.
  for (const value of [record.studentDepartment, record.collegeDepartment, record.studentCollege, record.college, record.department]) {
    const style = departmentStyle(value);
    if (COMPLAINT_DEPARTMENTS.includes(style.abbreviation)) return style.abbreviation;
  }
  return UNKNOWN_COMPLAINT_DEPARTMENT;
}

export function complaintTimestamp(value, now = Date.now()) {
  const time = milliseconds(value);
  return Number.isFinite(time) && time >= Date.UTC(2000, 0, 1) && time <= now ? time : null;
}

export function complaintDepartmentSummary(groups, { verifiedOnly = false } = {}) {
  const counts = new Map(COMPLAINT_DEPARTMENTS.map(department =>
    [department, { department, total: 0, counts: Object.fromEntries(COMPLAINT_STATUSES.map(status => [status, 0])) }]));
  for (const group of groups) {
    const department = complaintDepartment(group);
    if (verifiedOnly && department === UNKNOWN_COMPLAINT_DEPARTMENT) continue;
    if (!counts.has(department)) counts.set(department, {
      department, total: 0, counts: Object.fromEntries(COMPLAINT_STATUSES.map(status => [status, 0])),
    });
    const row = counts.get(department);
    const status = complaintStatusKey(group.status);
    row.total += group.count;
    if (status !== "Other") row.counts[status] += group.count;
  }
  const total = { department: verifiedOnly ? "Verified department total" : "Grand total", total: 0, counts: Object.fromEntries(COMPLAINT_STATUSES.map(status => [status, 0])) };
  for (const row of counts.values()) {
    total.total += row.total;
    for (const status of COMPLAINT_STATUSES) total.counts[status] += row.counts[status];
  }
  return { rows: [...counts.values()], total };
}

export function complaintActivity(rows, now) {
  const normalized = rows.map(row => {
    const createdAtMs = complaintTimestamp(row.createdAtMs, now);
    const resolvedAtMs = complaintTimestamp(row.resolvedAtMs, now);
    return { ...row, createdAtMs, resolvedAtMs: createdAtMs && resolvedAtMs >= createdAtMs ? resolvedAtMs : null };
  });
  const submitted = new Map(monthlyTrend(normalized, "createdAtMs").map(row => [row.label, row.count]));
  const resolved = new Map(monthlyTrend(normalized.filter(complaintResolved), "resolvedAtMs").map(row => [row.label, row.count]));
  const months = [...submitted.keys(), ...resolved.keys()].sort();
  const first = months[0];
  if (!first) return [];
  const cursor = new Date(first + "-01T00:00:00Z");
  const current = day(now).slice(0, 7);
  const previousMonth = new Date(current + "-01T00:00:00Z");
  previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
  const end = [months.at(-1), previousMonth.toISOString().slice(0, 7)].sort().at(-1);
  const result = [];
  while (cursor.toISOString().slice(0, 7) <= end) {
    const month = cursor.toISOString().slice(0, 7);
    result.push({ month, submitted: submitted.get(month) || 0, resolved: resolved.get(month) || 0 });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return result;
}

export const REPORT_LEVELS = ["college", "program", "yearLevel", "section"];
export const COMPLAINT_STATUSES = [
  "Submitted",
  "Under Review",
  "In Progress",
  "Resolved",
  "Closed",
];
export const COMPLAINT_STATUS_COLORS = {
  Submitted: "#2769aa",
  "Under Review": "#7851a9",
  "In Progress": "#a56314",
  Resolved: "#227d61",
  Closed: "#596d84",
  Other: "#a24c74",
};
export function complaintStatusKey(status) {
  if (status === "In Review") return "Under Review";
  return COMPLAINT_STATUSES.includes(status) ? status : "Other";
}
export function ratio(numerator, denominator) {
  return denominator > 0 ? (numerator / denominator) * 100 : null;
}
export function percentage(value) {
  return value == null ? "N/A" : `${value.toFixed(2)}%`;
}
export function day(value) {
  const ms = milliseconds(value);
  return ms && Number.isFinite(new Date(ms).getTime())
    ? new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Manila",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(ms))
    : "";
}
export function matchesScope(row, filters = {}) {
  return REPORT_LEVELS.every(
    (key) =>
      !filters[key] ||
      (filters[key] === "__missing__" ? !row[key] : row[key] === filters[key]),
  );
}
export function eventMatches(event, filters = {}) {
  const date = event.eventDate || event.archivedEventDate || "";
  return (
    (!filters.academicYear || event.academicYear === filters.academicYear) &&
    (!filters.semester || event.semester === filters.semester) &&
    (!filters.from || date >= filters.from) &&
    (!filters.until || (date && date <= filters.until))
  );
}
export function attendanceRows(
  event,
  population,
  registrations,
  now = Date.now(),
  complete = true,
) {
  const saved = new Map();
  for (const row of registrations) {
    const uid = row.studentUid || row.uid;
    const previous = saved.get(uid);
    const canonical = record => record.canonicalIdentity ?? record.id === uid;
    if (uid && (!previous || (canonical(row) && !canonical(previous)))) saved.set(uid, row);
  }
  const eligible = new Map();
  for (const row of population) {
    if (row.uid && !eligible.has(row.uid)) eligible.set(row.uid, row);
  }
  if (complete && [...saved.keys()].some((uid) => !eligible.has(uid)))
    throw Error(
      "Eligibility history is incomplete for registered students. This report cannot be finalized.",
    );
  const entries = complete
    ? [...eligible.values()]
    : [...saved].map(([uid, row]) => ({
        uid,
        ...(row.academicSnapshot || academicSnapshot(row)),
      }));
  return entries.map((profile) => {
    const record = saved.get(profile.uid);
    const academic = complete
      ? academicSnapshot(profile)
      : record?.academicSnapshot || academicSnapshot(record);
    return {
      uid: profile.uid,
      eventId: event.id,
      source: event.source,
      eventTitle: event.title,
      eventDate: event.eventDate || event.archivedEventDate,
      eventVenue: event.venue || record?.eventSnapshot?.venue || "",
      ...academic,
      registered: Boolean(record),
      identityVerified: record?.identityVerified !== false,
      registeredAtMs:
        record?.registeredAtMs || milliseconds(record?.registeredAt),
      timeInAtMs: record?.timeInAtMs ?? null,
      timeOutAtMs: record?.timeOutAtMs ?? null,
      durationMs:
        record?.timeInAtMs != null && record?.timeOutAtMs != null
          ? record.timeOutAtMs - record.timeInAtMs
          : null,
      timeInOfficerUid: record?.timeInOfficerUid || "",
      timeOutOfficerUid: record?.timeOutOfficerUid || "",
      status: record?.timeOutAtMs != null && record.timeInAtMs == null
        ? "Incomplete" : participationStatus(record, event, now),
      eligible: complete ? true : null,
    };
  });
}
export function attendanceStatistics(
  rows,
  { complete = true, closed = false } = {},
) {
  const unique = [
    ...new Map(
      rows.map((row) => [
        `${row.source || ""}/${row.eventId || ""}/${row.uid}`,
        row,
      ]),
    ).values(),
  ];
  const registrations = unique.filter(row => row.registered);
  const attendees = registrations.filter(row => row.timeInAtMs != null);
  const completedRecords = attendees.filter(row => row.status === "Completed" && row.timeOutAtMs != null);
  const unknown = row => !row.uid || row.identityVerified === false;
  const eligible = complete ? unique.length : null,
    registered = registrations.length,
    attended = attendees.length,
    completed = unique.filter((r) => r.status === "Completed").length;
  const counts = Object.fromEntries(
    [
      "Not Registered",
      "Registered",
      "Checked In",
      "Completed",
      "Incomplete",
      "Absent",
    ].map((status) => [
      status,
      unique.filter((r) => r.status === status).length,
    ]),
  );
  return {
    eligible,
    registered,
    unregistered: complete ? eligible - registered : null,
    attended,
    completed,
    checkedIn: counts["Checked In"],
    incomplete: counts.Incomplete,
    absent: counts.Absent,
    participationRate: eligible == null ? null : ratio(attended, eligible),
    registrationRate: eligible == null ? null : ratio(registered, eligible),
    attendanceRate: ratio(attended, registered),
    completedAttendanceRate: ratio(completedRecords.length, registered),
    completionRate: ratio(completed, attended),
    absenceRate: closed ? ratio(counts.Absent, registered) : null,
    incompleteRate: closed ? ratio(counts.Incomplete, attended) : null,
    counts,
    uniqueRegistered: registrations.some(unknown) ? null : new Set(registrations.map(row => row.uid)).size,
    uniqueAttendees: attendees.some(unknown) ? null : new Set(attendees.map(row => row.uid)).size,
    uniqueCompleted: completedRecords.some(unknown) ? null : new Set(completedRecords.map(row => row.uid)).size,
    unverifiedIdentities: registrations.filter(unknown).length,
    studentEventRegistrations: registered,
    studentEventAttendances: attended,
    eligibleStudentEventOpportunities: eligible,
  };
}
export function attendanceView(rows, filters = {}, options = {}) {
  const cohort = rows.filter((row) => matchesScope(row, filters));
  const selected = cohort.filter(
    (row) =>
      (!filters.status || row.status === filters.status) &&
      (!filters.search ||
        `${row.studentId} ${row.fullName}`
          .toLowerCase()
          .includes(filters.search.toLowerCase())),
  );
  return {
    rows: selected,
    statistics: attendanceStatistics(selected, options),
  };
}
export function attendanceBreakdown(rows, key, options = {}) {
  const groups = new Map();
  for (const row of rows) {
    const value = row[key] || "__missing__";
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(row);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([value, records]) => ({
      value,
      label: value === "__missing__" ? "Not recorded" : value,
      ...attendanceStatistics(records, options),
    }));
}
export function complaintResolved(row) {
  return (
    row.status === "Resolved" ||
    (row.status === "Closed" && row.resolutionOutcome === "resolved")
  );
}
export function complaintMetrics(rows, now = Date.now()) {
  const counts = Object.fromEntries(
    COMPLAINT_STATUSES.map((status) => [
      status,
      rows.filter((r) => complaintStatusKey(r.status) === status).length,
    ]),
  );
  const resolved = rows.filter(complaintResolved),
    durations = resolved
      .filter((r) => r.createdAtMs > 0 && r.resolvedAtMs >= r.createdAtMs)
      .map((r) => r.resolvedAtMs - r.createdAtMs);
  const ages = rows
    .filter((r) => r.createdAtMs > 0 && r.createdAtMs <= now)
    .map((r) => now - r.createdAtMs);
  return {
    total: rows.length,
    counts,
    resolved: resolved.length,
    resolutionRate: ratio(resolved.length, rows.length),
    averageResolutionMs: durations.length
      ? durations.reduce((a, b) => a + b, 0) / durations.length
      : null,
    resolutionSamples: durations.length,
    averageAgeMs: ages.length
      ? ages.reduce((a, b) => a + b, 0) / ages.length
      : null,
    assigned: rows.filter((r) => r.assigned).length,
    unassigned: rows.filter((r) => !r.assigned).length,
  };
}
export function complaintMatches(row, filters = {}) {
  const created = day(row.createdAtMs),
    resolved = day(row.resolvedAtMs);
  return (
    (!filters.status || complaintStatusKey(row.status) === filters.status) &&
    (!filters.college ||
      (filters.college === "__missing__"
        ? !row.college
        : row.college === filters.college)) &&
    (!filters.category || (row.category || "__missing__") === filters.category) &&
    (!filters.officer || row.assignedOfficer === filters.officer) &&
    (!filters.search ||
      `${row.reference || ""} ${row.subject || ""}`
        .toLowerCase()
        .includes(filters.search.toLowerCase())) &&
    (!filters.from || created >= filters.from) &&
    (!filters.until || (created && created <= filters.until)) &&
    (!filters.resolvedFrom || (resolved && resolved >= filters.resolvedFrom)) &&
    (!filters.resolvedUntil || (resolved && resolved <= filters.resolvedUntil))
  );
}
export function complaintBreakdown(rows, key, denominator = rows.length) {
  const groups = new Map();
  for (const row of rows) {
    const value = row[key] || "__missing__";
    groups.set(value, (groups.get(value) || 0) + 1);
  }
  return [...groups]
    .map(([value, count]) => ({
      value,
      label: value === "__missing__" ? "Not recorded" : value,
      count,
      percentage: ratio(count, denominator),
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
export function monthlyTrend(rows, dateKey) {
  const map = new Map();
  for (const row of rows) {
    const month = day(row[dateKey]).slice(0, 7);
    if (month) map.set(month, (map.get(month) || 0) + 1);
  }
  return [...map]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, count]) => ({ label, count }));
}

export function complaintAnalytics(records, filters, now) {
  const statusRows = records.filter(row => complaintMatches(row, { ...filters, college: "" }));
  const rows = statusRows.filter(row => matchesScope(row, { college: filters.college }));
  const activity = complaintActivity(rows, now);
  const groups = new Map();
  for (const row of rows) {
    const department = complaintDepartment(row);
    const status = complaintStatusKey(row.status);
    const key = department + "/" + status;
    const group = groups.get(key) || { department, status, count: 0 };
    group.count++;
    groups.set(key, group);
  }
  return {
    metrics: complaintMetrics(rows, now),
    denominator: statusRows.length,
    departments: complaintBreakdown(statusRows, "college"),
    categories: complaintBreakdown(rows, "category"),
    availableCategories: [...new Set(records.map(row => row.category || "__missing__"))],
    breakdown: complaintBreakdown(rows, "college", statusRows.length),
    departmentRows: [...groups.values()],
    submitted: activity.map(row => ({ label: row.month, count: row.submitted })),
    resolved: activity.map(row => ({ label: row.month, count: row.resolved })),
  };
}

export function activityTypeMatches(row, type = "") {
  if (!type) return true;
  if (type === "kind:attendance")
    return ["Time-in recorded", "Time-out recorded"].includes(row.action);
  if (type.startsWith("module:")) return row.module === type.slice(7);
  return row.action === (type.startsWith("action:") ? type.slice(7) : type);
}
const eventKey = (row) =>
  `${row.source || (row.module === "Events" ? "events" : row.module === "Programs" ? "programs" : "")}/${row.eventId || row.recordId || row.id}`;
const complaintKey = (row) => row.reportKey || row.id;
const activityComplaintKey = (row) => row.reportKey || row.recordId;
const withinDates = (value, f) =>
  (!f.from || day(value) >= f.from) &&
  (!f.until || (Boolean(day(value)) && day(value) <= f.until));
const termsMatch = (row, f) =>
  (!f.academicYear || row.academicYear === f.academicYear) &&
  (!f.semester || row.semester === f.semester);
// One scope drives the dashboard and all activity-workbook sheets. Missing metadata
// never inherits a student's current academic year or an invented semester.
export function councilActivityView(
  { events = [], attendance = [], complaints = [], activities = [] },
  filters = {},
  { restrictEvents = false } = {},
) {
  const attendanceByEvent = new Map(),
    auditByEvent = new Map(),
    auditByComplaint = new Map();
  for (const row of attendance) {
    const key = eventKey(row);
    if (!attendanceByEvent.has(key)) attendanceByEvent.set(key, []);
    attendanceByEvent.get(key).push(row);
  }
  const baseAudits = activities.filter(
    (r) =>
      withinDates(r.createdAtMs, filters) &&
      (!filters.officer || r.officerUid === filters.officer),
  );
  for (const row of baseAudits) {
    const map = ["Events", "Programs"].includes(row.module)
      ? auditByEvent
      : row.module === "Complaints"
        ? auditByComplaint
        : null;
    if (!map) continue;
    const key =
      map === auditByEvent ? eventKey(row) : activityComplaintKey(row);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  const type = filters.activityType || "",
    isAction =
      Boolean(type) &&
      !type.startsWith("module:") &&
      type !== "kind:attendance";
  const selectedEvents = events.filter((e) => {
    if (!eventMatches(e, filters)) return false;
    const key = eventKey(e),
      records = (attendanceByEvent.get(key) || []).filter((r) =>
        matchesScope(r, filters),
      ),
      audits = auditByEvent.get(key) || [];
    if (filters.college && !records.length) return false;
    if (
      filters.officer &&
      !audits.length &&
      !records.some(
        (r) =>
          r.timeInOfficerUid === filters.officer ||
          r.timeOutOfficerUid === filters.officer,
      )
    )
      return false;
    if (type === "kind:attendance")
      return (
        records.some((r) => r.timeInAtMs != null) ||
        audits.some((r) => activityTypeMatches(r, type))
      );
    if (type.startsWith("module:"))
      return (
        type === `module:${e.source === "programs" ? "Programs" : "Events"}`
      );
    return !isAction || audits.some((r) => activityTypeMatches(r, type));
  });
  const keys = new Set(selectedEvents.map(eventKey));
  const selectedAttendance = attendance.filter(
    (r) => keys.has(eventKey(r)) && matchesScope(r, filters),
  );
  const selectedComplaints = complaints.filter((r) => {
    if (
      restrictEvents ||
      !complaintMatches(r, {
        college: filters.college,
        from: filters.from,
        until: filters.until,
      }) ||
      !termsMatch(r, filters)
    )
      return false;
    const audits = auditByComplaint.get(complaintKey(r)) || [];
    if (
      filters.officer &&
      r.assignedOfficer !== filters.officer &&
      !audits.length
    )
      return false;
    if (type.startsWith("module:")) return type === "module:Complaints";
    if (type === "kind:attendance") return false;
    return !isAction || audits.some((r) => activityTypeMatches(r, type));
  });
  const complaintKeys = new Set(selectedComplaints.map(complaintKey)),
    eventCatalog = new Map(events.map((e) => [eventKey(e), e])),
    caseCatalog = new Map(complaints.map((r) => [complaintKey(r), r]));
  const hasClassFilters = Boolean(
    filters.academicYear || filters.semester || filters.college,
  );
  const rows = baseAudits.filter((r) => {
    if (!activityTypeMatches(r, type)) return false;
    if (["Events", "Programs"].includes(r.module))
      return (
        keys.has(eventKey(r)) ||
        (!restrictEvents && !hasClassFilters && !eventCatalog.has(eventKey(r)))
      );
    if (r.module === "Complaints")
      return (
        !restrictEvents &&
        (complaintKeys.has(activityComplaintKey(r)) ||
          (!hasClassFilters && !caseCatalog.has(activityComplaintKey(r))))
      );
    return (
      !restrictEvents &&
      termsMatch(
        { ...r, academicYear: r.academicYear || r.administration },
        filters,
      ) &&
      matchesScope(r, { college: filters.college })
    );
  });
  return {
    events: selectedEvents,
    attendance: selectedAttendance,
    complaints: selectedComplaints,
    activities: rows,
  };
}
