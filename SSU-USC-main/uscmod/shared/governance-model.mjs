export const ROLES = Object.freeze({
  president: "President",
  secretary: "Executive Secretary",
  pio: "Public Information Officer",
  representative: "USC Representative",
});
export const MEETING_TYPES = Object.freeze([
  "Regular Council Meeting", "Special or Emergency Meeting",
  "Executive Body Meeting", "Legislative Body Meeting", "Official Council Activity",
]);
export const DOCUMENT_CATEGORIES = Object.freeze([
  "Council Resolutions", "Meeting Minutes", "Accomplishment Reports",
  "Official Memoranda", "Constitution and By-Laws", "Other non-financial governance documents",
]);
export const ATTENDED = Object.freeze(["Present", "Late"]);
export const ABSENT = Object.freeze(["Notified Absence", "Unnotified Absence"]);
export const PENDING = "Pending Absence Review";
export const RECORD_LABELS = Object.freeze({
  council: "Council Accomplishments", attendance: "Officer Attendance",
  officer: "Officer Accomplishments", document: "Governance Documents",
});

export function manilaMonth(stamp) {
  return new Date(stamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

export function monthEnd(month) {
  const date = new Date(month + "-01T00:00:00Z");
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return date.toISOString().slice(0, 10);
}

export function requiredRoster(meeting) {
  return meeting.status === "cancelled" ? [] : (meeting.roster || []).filter(row => row.includedInAttendance !== false);
}

export function isFinalized(meeting) {
  return Boolean(meeting.approvedAtMs) && meeting.status !== "cancelled" &&
    requiredRoster(meeting).every(row => ATTENDED.includes(row.status) || ABSENT.includes(row.status));
}

export function attendanceCounts(rows) {
  const required = rows.length;
  const attended = rows.filter(row => ATTENDED.includes(row.status)).length;
  const notified = rows.filter(row => row.status === ABSENT[0]).length;
  const unnotified = rows.filter(row => row.status === ABSENT[1]).length;
  const unclassified = rows.filter(row => row.status === "Absent").length;
  return { required, attended, notified, unnotified, unclassified, rate: required ? attended / required * 100 : null };
}

export function combineAttendance(rows) {
  const totals = { required: 0, attended: 0, notified: 0, unnotified: 0, unclassified: 0 };
  for (const row of rows) for (const field of Object.keys(totals)) totals[field] += row[field] || 0;
  return { ...totals, rate: totals.required ? totals.attended / totals.required * 100 : null };
}

export function combineOfficers(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.term, row.assignmentId]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => {
    const { assignmentId, name, position, term } = group[0];
    return { assignmentId, name, position, term, ...combineAttendance(group) };
  }).sort((a, b) => a.position.localeCompare(b.position) || a.name.localeCompare(b.name));
}

export function attendanceTotals(meetings, { includeAssignments = false } = {}) {
  const officers = combineOfficers(meetings.flatMap(meeting => requiredRoster(meeting).map(row => ({
    assignmentId: row.assignmentId, name: row.name, position: row.position, term: meeting.term,
    ...attendanceCounts([row]),
  }))));
  return { ...combineAttendance(officers), officers: includeAssignments ? officers :
    officers.map(({ assignmentId, ...row }) => row) };
}

export function absenceAlerts(meetings) {
  const streaks = new Map();
  const alerts = new Map();
  const regular = meetings.filter(meeting => meeting.meetingType === MEETING_TYPES[0] && meeting.status !== "cancelled")
    .sort((a, b) => a.startsAtMs - b.startsAtMs || a.id.localeCompare(b.id));
  for (const meeting of regular) {
    const finalized = isFinalized(meeting);
    for (const entry of requiredRoster(meeting)) {
      const key = `${meeting.term}/${entry.assignmentId}`;
      const streak = finalized && entry.status === "Unnotified Absence" ? (streaks.get(key) || 0) + 1 : 0;
      streaks.set(key, streak);
      if (streak >= 3) alerts.set(key, { name: entry.name, position: entry.position, term: meeting.term,
        streak, date: meeting.date });
    }
  }
  return [...alerts.values()];
}
