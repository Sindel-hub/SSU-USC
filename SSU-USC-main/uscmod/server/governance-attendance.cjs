"use strict";
const { createHash } = require("node:crypto");
const { allow, fail, queryRows, requireState, servedOn } = require("./governance-common.cjs");

const COLLECTION = "governance_attendance_months";
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const monthId = (term, month) => hash([term, month]);
const versionPath = (key, version) => `${COLLECTION}/${key}/publications/${version}`;

function attendanceReporting({ db, clock }, { audit }, model) {
  const { ROLES, attendanceCounts, attendanceTotals, combineAttendance, combineOfficers,
    MEETING_TYPES, isFinalized, manilaMonth, monthEnd, requiredRoster } = model;
  const monthRef = (term, month) => db.doc(`${COLLECTION}/${monthId(term, month)}`);
  const periodOf = meeting => meeting.date.slice(0, 7);
  const currentMonth = () => manilaMonth(clock());
  const validMonth = month => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || "")) fail("invalid-argument", "Select a valid reporting month.");
    return month;
  };
  function meetingSummary(meeting) {
    const { id, title, term, meetingType, date } = meeting;
    const roster = requiredRoster(meeting);
    return { id, title, term, meetingType, date, ...attendanceCounts(roster) };
  }

  // Approval, correction, and publication all contend on the same period document.
  async function touch(tx, meeting) {
    const month = periodOf(meeting);
    const reference = monthRef(meeting.term, month);
    const saved = (await tx.get(reference)).data();
    const sourceRevision = (saved?.sourceRevision || 0) + 1;
    tx.set(reference, { term: meeting.term, month, sourceRevision }, { merge: true });
    return { monthlyReportId: reference.id, sourceRevision };
  }

  async function withHistoricalEligibility(rows, tx) {
    const requiresCheck = row => row.assignmentId && row.includedInAttendance === undefined;
    const keys = new Set(rows.filter(row => row.approvedAtMs)
      .flatMap(row => row.roster.filter(requiresCheck).map(entry => entry.assignmentId)));
    if (!keys.size) return rows;
    const assignments = new Map(await Promise.all([...keys].map(async key => {
      const reference = db.doc("officer_assignments/" + key);
      const entry = (await (tx ? tx.get(reference) : reference.get())).data();
      return [key, entry];
    })));
    return rows.map(meeting => meeting.approvedAtMs ? { ...meeting, roster: meeting.roster.map(row => {
      const assignment = assignments.get(row.assignmentId);
      return requiresCheck(row) && assignment && Number.isSafeInteger(assignment.startsAtMs)
        ? { ...row, includedInAttendance: servedOn(assignment, meeting.term, meeting.startsAtMs) } : row;
    }) } : meeting);
  }

  function safeReport(report) {
    return {
      term: report.term, month: report.month, cutoff: report.cutoff, legacy: Boolean(report.legacy), regularOnly: report.regularOnly === true,
      publishedAtMs: report.publishedAtMs || null, version: report.version || null,
      ...combineAttendance(report.officers),
      officers: report.officers.map(({ assignmentId, ...officer }) => officer),
      meetings: report.meetings,
    };
  }

  function draft(term, month, sessions, saved = {}) {
    const included = sessions.filter(row => row.meetingType === MEETING_TYPES[0] && row.status !== "cancelled").sort((a, b) =>
      a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    const approved = included.filter(isFinalized);
    const sources = approved.map(row => ({ id: row.id, approvedAtMs: row.approvedAtMs, correctionId: row.lastCorrectionId || null }));
    const report = {
      term, month, regularOnly: true, cutoff: monthEnd(month), ...attendanceTotals(approved, { includeAssignments: true }),
      meetings: approved.map(meetingSummary), sources,
    };
    const contentHash = hash(report);
    const token = hash([saved.sourceRevision || 0, contentHash]);
    const pending = included.length - approved.length;
    let state = "no-meetings";
    if (included.length) {
      if (month >= currentMonth()) state = "in-progress";
      else if (pending) state = "pending-approvals";
      else if (!saved.hasPublication) state = "ready";
      else state = saved.publishedContentHash === contentHash ? "published" : "revision-required";
    }
    return { report, token, contentHash, card: {
      term, month, regularOnly: true, state, conducted: included.filter(row => row.status !== "scheduled").length,
      approved: approved.length, pending, participating: report.officers.length,
      required: report.required, attended: report.attended, notified: report.notified,
      unnotified: report.unnotified, rate: report.rate, publishedAtMs: saved.publishedAtMs || null,
      version: saved.publishedVersion || 0,
    } };
  }

  function authorized(who) {
    allow([ROLES.secretary, ROLES.president, ROLES.pio].includes(who.position));
  }
  const pointers = term => queryRows(db.collection(COLLECTION).where("term", "==", term));
  const termMeetings = term => db.collection("governance_meetings").where("term", "==", term);

  async function termCards(term, sessions, { includeCurrent = true } = {}) {
    const saved = new Map((await pointers(term)).map(row => [row.month, row]));
    const groups = new Map(includeCurrent ? [[currentMonth(), []]] : []);
    for (const row of sessions) {
      const month = periodOf(row);
      if (!groups.has(month)) groups.set(month, []);
      groups.get(month).push(row);
    }
    return [...groups].sort(([a], [b]) => b.localeCompare(a))
      .map(([month, rows]) => draft(term, month, rows, saved.get(month)).card);
  }

  async function preview(who, data) {
    authorized(who);
    const month = validMonth(data.month);
    const result = await db.runTransaction(async tx => readDraft(tx, who.term, month));
    return {
      ...result.card, report: safeReport(result.report), previewToken: result.token,
      canPublish: who.position === ROLES.pio && ["ready", "revision-required"].includes(result.card.state),
    };
  }

  async function readDraft(tx, term, month) {
    const reference = monthRef(term, month);
    const [pointer, meetings] = await Promise.all([tx.get(reference), tx.get(termMeetings(term).limit(1501))]);
    if (meetings.docs.length > 1500) fail("resource-exhausted", "This council term exceeds the governance listing limit.");
    const rows = meetings.docs.map(doc => ({ ...doc.data(), id: doc.id })).filter(row => periodOf(row) === month);
    const saved = pointer.data() || {};
    return { ...draft(term, month, await withHistoricalEligibility(rows, tx), saved), reference, saved };
  }

  async function publish(tx, who, data) {
    allow(who.position === ROLES.pio);
    const month = validMonth(data.month);
    const { reference, saved, report, token, contentHash, card } = await readDraft(tx, who.term, month);
    requireState(["ready", "revision-required"].includes(card.state),
      "The month must be closed, all applicable meetings approved, and a new report or revision available.");
    requireState(data.previewToken === token, "Attendance changed. Open a new preview before publishing.");
    const version = (saved.publishedVersion || 0) + 1;
    const publishedAtMs = clock();
    const sourceRevision = saved.sourceRevision || 0;
    tx.create(db.doc(versionPath(reference.id, version)), { ...report, version, sourceRevision, publishedAtMs, publishedBy: who.uid });
    tx.set(reference, { term: who.term, month, hasPublication: true, publishedVersion: version, publishedAtMs,
      publishedContentHash: contentHash, publishedSourceRevision: sourceRevision }, { merge: true });
    audit(tx, who, reference.id, "monthly attendance published", { month, version, sourceRevision });
    return { month, version, publishedAtMs };
  }

  async function publicationHistory(who, data) {
    authorized(who);
    const month = validMonth(data.month);
    const key = monthId(who.term, month);
    if (data.version !== undefined) {
      if (!Number.isSafeInteger(data.version) || data.version < 1) fail("invalid-argument", "Select a valid revision.");
      const snapshot = await db.doc(versionPath(key, data.version)).get();
      if (!snapshot.exists) fail("not-found", "This publication revision is unavailable.");
      return { report: safeReport(snapshot.data()) };
    }
    const versions = await queryRows(db.collection(`${COLLECTION}/${key}/publications`));
    return { versions: versions.map(row => ({ version: row.version, publishedAtMs: row.publishedAtMs,
      required: row.required, attended: row.attended, rate: row.rate })).sort((a, b) => b.version - a.version) };
  }

  async function publicReports(legacyMeetings) {
    const published = await queryRows(db.collection(COLLECTION).where("hasPublication", "==", true));
    const latest = await Promise.all(published.map(async row =>
      (await db.doc(versionPath(row.id, row.publishedVersion)).get()).data()));
    const groups = new Map();
    for (const meeting of legacyMeetings) {
      const id = monthId(meeting.term, periodOf(meeting));
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(meeting);
    }
    for (const row of published) groups.delete(row.id);
    for (const sessions of groups.values()) {
      const first = sessions[0];
      latest.push({ term: first.term, month: periodOf(first), cutoff: monthEnd(periodOf(first)),
        legacy: true, ...attendanceTotals(sessions, { includeAssignments: true }), meetings: sessions.map(meetingSummary) });
    }
    return latest.filter(Boolean).sort((a, b) => b.month.localeCompare(a.month));
  }

  function publicView(reports, activeTerms, data) {
    const attendanceTerms = [...new Set([...activeTerms, ...reports.map(row => row.term)])].sort().reverse();
    const term = data.term ? (attendanceTerms.includes(data.term) ? data.term : "") : activeTerms[0] || attendanceTerms[0] || "";
    const periods = reports.filter(row => row.term === term);
    const month = data.month ? validMonth(data.month) : "";
    const selected = month ? periods.find(row => row.month === month) : null;
    const summary = safeReport(selected || {
      term, month, cutoff: month ? null : periods[0]?.cutoff || null,
      officers: month ? [] : combineOfficers(periods.flatMap(row => row.officers)),
      meetings: month ? [] : periods.flatMap(row => row.meetings),
    });
    return {
      attendanceTerms, attendanceTerm: term,
      attendancePeriods: periods.map(({ month, legacy }) => ({ month, legacy: Boolean(legacy) })),
      currentMonth: currentMonth(),
      attendance: {
        term, month, cutoff: summary.cutoff, publishedMeetings: summary.meetings.length,
        attended: summary.attended, rate: summary.rate,
        officers: summary.officers.map(({ name, position, attended, rate }) => ({ name, position, attended, rate })),
      },
    };
  }

  return { touch, preview, publish, publicationHistory, termCards, publicReports, publicView, meetingSummary, withHistoricalEligibility };
}
module.exports = { attendanceReporting };
