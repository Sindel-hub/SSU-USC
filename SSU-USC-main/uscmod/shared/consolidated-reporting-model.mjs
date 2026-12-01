import { attendanceStatistics, attendanceBreakdown, ratio, COMPLAINT_STATUSES } from "./reporting-model.mjs";

export const MANILA_OFFSET = 8 * 3600000;
export const DAY = 86400000;
export const REPORT_TYPES = ["general", "participation", "complaints", "council"];
export const REPORT_LABELS = { general: "General Consolidated Report", participation: "Events & Participation", complaints: "Complaints & Feedback", council: "Student Council Activities" };
export const ACADEMIC_LEVELS = ["college", "program", "yearLevel", "section"];
export const manilaDate = time => new Date(time + MANILA_OFFSET).toISOString().slice(0, 10);
export function midnight(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = Date.parse(value + "T00:00:00+08:00");
  return Number.isFinite(parsed) && manilaDate(parsed) === value ? parsed : null;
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
export function activityScheduleEnd(date, { startTime, endTime }) {
  if (!date) return null;
  const validTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if ((startTime && !validTime(startTime)) || (endTime && !validTime(endTime)) ||
      (startTime && endTime && endTime < startTime)) return null;
  if (!endTime) return date + DAY;
  const [hour, minute] = endTime.split(":").map(Number);
  return date + (hour * 60 + minute) * 60000;
}
export function participationTotals(rows) {
  const metrics = attendanceStatistics(rows, { complete: false });
  const identity = row => {
    const studentId = String(row.studentId ?? "").trim();
    return studentId ? "student:" + studentId : "uid:" + row.uid;
  };
  return {
    registered: metrics.registered, completed: metrics.completed,
    absent: metrics.absent, incomplete: metrics.incomplete + metrics.checkedIn,
    pending: metrics.counts.Registered,
    rate: ratio(metrics.completed, metrics.registered),
    uniqueRegistered: new Set(rows.filter(row => row.registered).map(identity)).size,
    uniqueAttending: new Set(rows.filter(row => row.status === "Completed").map(identity)).size,
  };
}
export function participationGroups(rows, field) {
  return attendanceBreakdown(rows, field, { complete: false }).map(group => ({
    label: group.label, registered: group.registered, completed: group.completed, absent: group.absent,
    incomplete: group.incomplete + group.checkedIn, rate: ratio(group.completed, group.registered),
  }));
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
  const rows = [];
  for (const complaint of complaints) {
    if (complaint.created >= end) continue;
    if (complaint.created >= start) totals.received++;
    const history = (byCase.get(complaint.id) || []).sort((a, b) => a.at - b.at);
    let status = "Submitted", opening = status, unknown = !historyComplete || !complaint.created ||
      (!history.length && complaint.updated > complaint.created);
    let resolved = 0, closed = 0, without = 0, reopened = 0;
    for (const transition of history) {
      if (transition.at < complaint.created || !COMPLAINT_STATUSES.includes(transition.to) ||
          (transition.from && transition.from !== status)) unknown = true;
      if (transition.at < start) opening = transition.to;
      if (transition.at >= start && transition.at < end) {
        if (unresolved(status) && transition.to === "Resolved") resolved++;
        if (status !== "Closed" && transition.to === "Closed") closed++;
        if (unresolved(status) && transition.to === "Closed") without++;
        if (!unresolved(status) && unresolved(transition.to)) reopened++;
      }
      if (transition.at < end) status = transition.to;
      else break;
    }
    const latest = history.filter(item => item.at <= cutoff).at(-1)?.to || "Submitted";
    if (latest !== complaint.status || (complaint.statusUpdated && complaint.statusUpdated > cutoff)) unknown = true;
    if (unknown) { totals.unknownHistory++; continue; }
    if (complaint.created < start && unresolved(opening)) totals.opening++;
    if (unresolved(status)) totals.ending++;
    counts[status]++;
    totals.resolved += resolved;
    totals.closed += closed;
    totals.closedWithoutResolution += without;
    totals.reopened += reopened;
    rows.push({ id: complaint.id, department: complaint.department, status, received: complaint.created });
  }
  // With missing histories, received is still evidenced. Balances and transition totals are unknown.
  if (totals.unknownHistory || !historyComplete) {
    for (const field of ["opening", "resolved", "closed", "closedWithoutResolution", "reopened", "ending"]) totals[field] = null;
    for (const status of COMPLAINT_STATUSES) counts[status] = null;
  }
  return { totals, counts, rows };
}
