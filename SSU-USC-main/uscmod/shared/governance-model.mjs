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

export function attendanceTotals(meetings) {
  const officers = new Map();
  for (const meeting of meetings) {
    for (const entry of meeting.roster) {
      const key = `${meeting.term}/${entry.assignmentId}`;
      const tally = officers.get(key) || {
        name: entry.name, position: entry.position, term: meeting.term, required: 0, attended: 0,
      };
      tally.required++;
      if (ATTENDED.includes(entry.status)) tally.attended++;
      officers.set(key, tally);
    }
  }
  let required = 0, attended = 0;
  const rows = [...officers.values()].map(row => {
    required += row.required;
    attended += row.attended;
    return { ...row, rate: row.attended / row.required * 100 };
  });
  return { required, attended, rate: required ? attended / required * 100 : null, officers: rows };
}

export function absenceAlerts(meetings) {
  const streaks = new Map();
  const alerts = new Map();
  const regular = meetings.filter(meeting => meeting.meetingType === MEETING_TYPES[0])
    .sort((a, b) => a.startsAtMs - b.startsAtMs || a.id.localeCompare(b.id));
  for (const meeting of regular) {
    for (const entry of meeting.roster) {
      const key = `${meeting.term}/${entry.assignmentId}`;
      const streak = meeting.approvedAtMs && entry.status === "Unnotified Absence" ? (streaks.get(key) || 0) + 1 : 0;
      streaks.set(key, streak);
      if (streak >= 3) alerts.set(key, { name: entry.name, position: entry.position, term: meeting.term,
        streak, date: meeting.date });
    }
  }
  return [...alerts.values()];
}
