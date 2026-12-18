import { milliseconds } from "./event-participation-model.mjs";
import { attendanceStatistics, attendanceBreakdown, ratio, COMPLAINT_STATUSES, complaintStatusKey } from "./reporting-model.mjs";

export const MANILA_OFFSET = 8 * 3600000;
export const DAY = 86400000;
export const REPORT_TYPES = ["general", "participation", "complaints", "council"];
export const REPORT_LABELS = { general: "General Consolidated Report", participation: "Events/Programs & Participation", complaints: "Complaints & Feedback", council: "Student Council Activities" };
export const ACADEMIC_LEVELS = ["college", "program", "yearLevel", "section"];
export const manilaDate = time => new Date(time + MANILA_OFFSET).toISOString().slice(0, 10);
export function midnight(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(value + "T00:00:00+08:00");
  return Number.isFinite(parsed) && manilaDate(parsed) === value ? parsed : null;
}
export function completedActivity(row, cutoff) {
  const status = typeof row?.status === "string" ? row.status.trim().toLowerCase() : "";
  if (!["published", "archived", "completed"].includes(status)) return null;
  const recorded = milliseconds(row.completedAtMs || row.completedAt);
  const date = recorded || (status === "completed" && midnight(row.eventDate || row.archivedEventDate));
  return date && date <= cutoff ? { date, recorded: recorded || 0 } : null;
}
export function monthPeriod(month) {
  const start = midnight(month + "-01");
  if (start === null) return null;
  const date = new Date(start + MANILA_OFFSET);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return { start, end: date.getTime() - MANILA_OFFSET };
}
export function monthsBetween(start, end) {
  const list = [];
  for (let month = manilaDate(start).slice(0, 7);;) {
    const period = monthPeriod(month);
    list.push({ month, start: Math.max(period.start, start), end: Math.min(period.end, end) });
    if (period.end >= end) return list;
    month = manilaDate(period.end).slice(0, 7);
  }
}
export function participationTotals(rows) {
  const metrics = attendanceStatistics(rows, { complete: false });
  return {
    registered: metrics.registered, checkIns: metrics.attended, completed: metrics.completed,
    absent: metrics.absent, incomplete: metrics.incomplete, checkedIn: metrics.checkedIn,
    pending: metrics.counts.Registered,
    checkInRate: metrics.attendanceRate,
    rate: ratio(metrics.completed, metrics.registered),
    uniqueRegistered: metrics.uniqueRegistered,
    uniqueAttending: metrics.uniqueAttendees,
    uniqueCompleted: metrics.uniqueCompleted,
    unverifiedIdentities: metrics.unverifiedIdentities,
  };
}
export function participationGroups(rows, field) {
  return attendanceBreakdown(rows, field, { complete: false }).map(group => ({
    label: group.label, registered: group.registered, checkIns: group.attended,
    completed: group.completed, absent: group.absent,
    incomplete: group.incomplete, checkedIn: group.checkedIn,
    checkInRate: group.attendanceRate, rate: ratio(group.completed, group.registered),
  }));
}
// Preserve the full academic path even for aggregate-only access. Identical
// section names in different programs must never collapse into one section.
export function participationSections(rows) {
  const sections = new Map();
  for (const row of rows) {
    const path = ACADEMIC_LEVELS.map(key => String(row[key] || "").trim() || "Not Recorded");
    const key = JSON.stringify(path);
    if (!sections.has(key)) sections.set(key, { path, records: [] });
    sections.get(key).records.push(row);
  }
  return Array.from(sections.values(), ({ path, records }) => {
    const { registered, checkIns, completed, incomplete, absent } = participationTotals(records);
    return { path, registered, checkIns, completed, incomplete, absent };
  });
}
const unresolved = status => ["Submitted", "Under Review", "In Progress"].includes(status);
export function complaintBalance(complaints, transitions, { start, end, cutoff, historyComplete = true }) {
  const byCase = new Map();
  for (const entry of transitions) {
    if (!byCase.has(entry.id)) byCase.set(entry.id, []);
    byCase.get(entry.id).push(entry);
  }
  const totals = { opening: 0, received: 0, resolved: 0, closed: 0, closedWithoutResolution: 0, reopened: 0, ending: 0, unknownHistory: 0 };
  const counts = Object.fromEntries(COMPLAINT_STATUSES.map(status => [status, 0]));
  const rows = [], unverifiable = [];
  for (const complaint of complaints) {
    if (complaint.created >= end) continue;
    if (complaint.created >= start) totals.received++;
    const observations = (byCase.get(complaint.id) || []).filter(item => item.at <= cutoff)
      .sort((a, b) => a.at - b.at);
    const history = [...new Map(observations.map(item =>
      [JSON.stringify([item.at, item.from, item.to]), item])).values()];
    let observed = "Submitted", status = observed, opening = observed;
    let unknown = !historyComplete || !complaint.created ||
      (!history.length && complaint.updated > complaint.created &&
        !(complaint.statusUnchangedSinceSubmission && complaint.status === "Submitted" && !complaint.statusUpdated));
    let resolutionVerified = false;
    let resolved = 0, closed = 0, without = 0, reopened = 0;
    for (const transition of history) {
      const to = complaintStatusKey(transition.to);
      if (transition.at < complaint.created || to === "Other" ||
          (transition.from && complaintStatusKey(transition.from) !== observed)) unknown = true;
      if (transition.at < start) opening = to;
      if (transition.at >= start && transition.at < end) {
        if (unresolved(observed) && to === "Resolved") resolved++;
        if (observed !== "Closed" && to === "Closed") closed++;
        if (unresolved(observed) && to === "Closed") without++;
        if (!unresolved(observed) && unresolved(to)) reopened++;
      }
      if (transition.at < end) {
        status = to;
        if (to !== "Closed") resolutionVerified = to === "Resolved";
      }
      observed = to;
    }
    // Validate the full observed audit chain against the current record, but
    // use only transitions before the report boundary for historical totals.
    if (observed !== complaintStatusKey(complaint.status) ||
        (complaint.statusUpdated && complaint.statusUpdated > (history.at(-1)?.at ?? complaint.created))) unknown = true;
    if (unknown) {
      totals.unknownHistory++;
      unverifiable.push({ id: complaint.id, department: complaint.department, received: complaint.created });
      continue;
    }
    if (complaint.created < start && unresolved(opening)) totals.opening++;
    if (unresolved(status)) totals.ending++;
    counts[status]++;
    totals.resolved += resolved;
    totals.closed += closed;
    totals.closedWithoutResolution += without;
    totals.reopened += reopened;
    rows.push({ id: complaint.id, department: complaint.department, status, resolutionVerified, received: complaint.created });
  }
  // With missing histories, received is still evidenced. Balances and transition totals are unknown.
  if (totals.unknownHistory || !historyComplete) {
    for (const field of ["opening", "resolved", "closed", "closedWithoutResolution", "reopened", "ending"]) totals[field] = null;
    for (const status of COMPLAINT_STATUSES) counts[status] = null;
  }
  return { totals, counts, rows, unverifiable };
}

// Check each dataset independently before finalization and again on download.
// Detail rows may be permission-filtered, so use the authorized aggregates.
export function workbookIssues({ participation: p, complaints: c, council: g }) {
  const issues = [];
  const sum = (rows, field) => rows.reduce((total, row) => total + row[field], 0);
  if (p) {
    const activities = p.catalog.map(row => row.counts);
    const valid = t => t.registered === t.checkIns + t.absent && t.checkIns === t.completed + t.incomplete;
    if (p.catalog.some(row => row.status !== "Completed") ||
        new Set(p.catalog.map(row => row.source + "/" + row.id)).size !== p.catalog.length ||
        p.totals.events + p.totals.programs !== activities.length ||
        [activities, p.sections].filter(Boolean).some(rows => !rows.every(valid) ||
          ["registered", "checkIns", "completed", "incomplete", "absent"].some(key => sum(rows, key) !== p.totals[key]))) {
      issues.push("Participation counts do not reconcile. Check attendance finalization.");
    }
  }
  if (c) {
    const total = c.currentSummary?.total ?? c.cutoffSummary?.total;
    if (c.verified == null || c.verified > total || sum(c.departments, "count") !== total ||
        sum(c.categories, "count") !== total || Object.values(c.counts).some(value => value == null) ||
        Object.values(c.counts).reduce((a, b) => a + b, 0) !== total) {
      issues.push("Complaint counts do not reconcile. Check the status history.");
    }
  }
  if (g) {
    const t = g.totals;
    if ((t.meetings != null && (g.meetings.length !== t.meetings ||
        [g.meetings, g.officers].some(rows => ["required", "attended"].some(key => sum(rows, key) !== t.attendance[key])))) ||
        (t.announcements != null && g.announcements.length !== t.announcements) ||
        (t.council != null && g.records.filter(row => row.kind === "council").length !== t.council) ||
        (t.documents != null && g.records.filter(row => row.kind === "document").length !== t.documents)) {
      issues.push("Council records do not match the activity totals.");
    }
  }
  return issues;
}
