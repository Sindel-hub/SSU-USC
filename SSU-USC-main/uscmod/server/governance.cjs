"use strict";
const { personalQr } = require("./qr-identity.cjs");
const { active } = require("./officer-term.cjs");
const { allow, fail, queryRows, common } = require("./governance-common.cjs");
const { attendanceReporting } = require("./governance-attendance.cjs");
const { meetingMutations } = require("./governance-meetings.cjs");
const { recordMutations, readUpload, activityChoices, attributableActivity, publicRecord } = require("./governance-records.cjs");

const MEETING_COMMANDS = new Set([
  "meetingCreate", "meetingOpen", "meetingLookup", "meetingScan", "meetingClose", "meetingAbsence",
  "meetingSubmit", "meetingReturn", "meetingApprove", "meetingCancel", "meetingCorrectionRequest",
]);
const RECORD_COMMANDS = new Set(["recordSave", "recordSubmit", "recordConsolidate", "recordReturn", "recordApprove", "recordPublish"]);

function createGovernanceHandlers(dependencies) {
  let loaded;
  const load = () => loaded ||= import("../shared/governance-model.mjs").then(model => governance(dependencies, model));
  return {
    governanceRead: async request => (await load()).governanceRead(request),
    governanceAction: async request => (await load()).governanceAction(request),
  };
}

function governance({ db, requireActiveRole, history, clock = Date.now }, model) {
  const { ROLES, ATTENDED, absenceAlerts, attendanceTotals, requiredRoster, isFinalized } = model;
  const helpers = common({ db, history, clock }, model);
  const { actor, ref } = helpers;
  const reporting = attendanceReporting({ db, clock }, helpers, model);
  const meetings = meetingMutations({ db, clock }, helpers, model, reporting);
  const records = recordMutations({ db, clock }, helpers, model);
  const list = name => db.collection(`governance_${name}`);
  const listTerm = (name, term) => queryRows(list(name).where("term", "==", term));

  async function currentAppointments() {
    const assigned = await queryRows(db.collection("officer_assignments").where("status", "==", "active"), 250);
    const current = assigned.filter(a => active(a, clock()) && Object.values(ROLES).includes(a.position));
    const profiles = await Promise.all(current.map(a => ref("users", a.officerUid).get()));
    return current.filter((a, index) => {
      const p = profiles[index].data();
      return p?.officerAssignmentId === a.id && p.officePosition === a.position &&
        p.accountStatus === "approved" && p.role === "officer" && p.isActive !== false &&
        !p.accountRemoved && !p.accountRemovalPending && (!p.studentStanding || p.studentStanding === "active");
    });
  }
  const publishableRecord = row => row.kind === "council" || row.kind === "document";
  const approvalStatus = row => row.kind === "officer" && row.status === "published" ? { ...row, status: "approved" } : row;

  async function disclosures() {
    const [posts, sessions, assignments] = await Promise.all([
      queryRows(list("records").where("status", "==", "published")),
      queryRows(list("meetings").where("hasDisclosure", "==", true)),
      currentAppointments(),
    ]);
    const records = posts.filter(publishableRecord).map(row => row.disclosure).filter(row => row && publishableRecord(row))
      .map(({ contributions, ...disclosure }) => disclosure)
      .sort((a, b) => b.publicationDateMs - a.publicationDateMs);
    const publishedMeetings = sessions.map(row => row.disclosure).filter(Boolean)
      .sort((a, b) => b.date.localeCompare(a.date));
    const terms = [...new Set(assignments.map(a => a.administration).filter(Boolean))].sort().reverse();
    return { records, reports: await reporting.publicReports(publishedMeetings), profile: {
      terms, officers: assignments.length, councilAccomplishments: records.filter(r => r.kind === "council").length,
      documents: records.filter(r => r.kind === "document").length,
    } };
  }

  async function delegatedTasks(who) {
    const grants = await queryRows(list("reviewer_authorizations").where("reviewerAssignmentId", "==", who.assignmentId), 100);
    const relevant = grants.filter(grant => grant.active === true && grant.term === who.term && grant.councilAuthorization);
    const authorized = await Promise.all(relevant.map(async grant => {
      const collection = grant.scope === "officer-accomplishment" ? "records" : grant.scope === "attendance-correction" ? "corrections" : null;
      if (!collection) return null;
      const snapshot = await ref(`governance_${collection}`, grant.id).get();
      const record = snapshot.data();
      return record?.term === who.term && record.status === "review" &&
        record.ownerUid !== who.uid && record.ownerPosition === ROLES.president
        ? { ...record, id: grant.id, delegated: true, scope: grant.scope } : null;
    }));
    return authorized.filter(Boolean);
  }

  async function workspace(who) {
    const role = who.position;
    const manage = [ROLES.secretary, ROLES.president].includes(role);
    const [termRecords, sessions, delegates, corrections, activities, appointments] = await Promise.all([
      role === ROLES.representative ? [] : listTerm("records", who.term),
      role === ROLES.representative ? [] : listTerm("meetings", who.term),
      delegatedTasks(who),
      role === ROLES.president ? listTerm("corrections", who.term) : [],
      role === ROLES.secretary ? activityChoices(db, clock) : [],
      role === ROLES.secretary ? currentAppointments() : [],
    ]);
    const sort = (a, b) => b.date?.localeCompare(a.date || "") || 0;
    const workingRecords = role === ROLES.pio
      ? termRecords.filter(row => publishableRecord(row) && ["approved", "published"].includes(row.status))
        .map(row => ({ ...publicRecord(row), status: row.status, attachmentName: row.kind === "document" ? row.attachmentName : "" }))
      : termRecords.map(approvalStatus);
    const termMeetings = await reporting.withHistoricalEligibility(sessions);
    const attendance = role === ROLES.representative ? [] : await reporting.termCards(who.term, termMeetings);
    const attendanceTerms = manage ? [...new Set([who.term,
      ...(await queryRows(db.collection("officer_assignments").select("administration"))).map(row => row.administration),
    ])].filter(Boolean).sort().reverse() : [];
    return {
      role, term: who.term, records: workingRecords.sort(sort),
      meetings: manage ? termMeetings.map(row => ({ ...row, legacyPublished: row.hasDisclosure === true, counts: reporting.meetingSummary(row) })).sort(sort) : [],
      attendance, attendanceTerms,
      summaries: manage ? attendanceTotals(termMeetings.filter(isFinalized)) : null,
      corrections: corrections.filter(row => ["review", "approved", "returned"].includes(row.status) &&
        row.ownerPosition !== ROLES.president).sort((a, b) => Number(b.status === "review") - Number(a.status === "review") ||
          (b.reviewedAtMs || b.requestedAtMs || 0) - (a.reviewedAtMs || a.requestedAtMs || 0)),
      alerts: role === ROLES.president ? absenceAlerts(termMeetings) : [],
      delegated: delegates, activities,
      appointments: appointments.filter(row => row.administration === who.term)
        .map(row => ({ id: row.id, name: row.officerName, position: row.position, department: row.department })),
    };
  }

  async function personal(who) {
    const [sessions, accomplishments, corrections, activity, activities] = await Promise.all([
      queryRows(list("meetings").where("requiredUids", "array-contains", who.uid)),
      queryRows(list("records").where("ownerUid", "==", who.uid)),
      queryRows(list("corrections").where("ownerUid", "==", who.uid)),
      attributableActivity(db, who),
      activityChoices(db, clock),
    ]);
    const own = (await reporting.withHistoricalEligibility(sessions)).flatMap(meeting => {
      const entry = requiredRoster(meeting).find(row => row.uid === who.uid);
      if (!entry) return [];
      return [{ id: meeting.id, term: meeting.term, title: meeting.title, date: meeting.date,
        meetingType: meeting.meetingType, finalized: isFinalized(meeting), roster: [entry] }];
    }).sort((a, b) => b.date.localeCompare(a.date));
    const current = own.filter(row => row.term === who.term && row.roster[0].assignmentId === who.assignmentId);
    const currentFinalized = current.filter(row => row.finalized);
    const regular = currentFinalized.filter(row => row.meetingType === model.MEETING_TYPES[0]);
    const months = [...new Set(current.map(row => row.date.slice(0, 7)))];
    return {
      term: who.term, totals: attendanceTotals(regular),
      months: months.map(month => ({ month, ...attendanceTotals(regular.filter(row => row.date.startsWith(month))) })),
      meetings: own.map(({ roster: [entry], ...meeting }) => ({ ...meeting, currentAppointment: entry.assignmentId === who.assignmentId,
        status: entry.status, recordedAtMs: entry.recordedAtMs || null })),
      accomplishments: accomplishments.filter(row => row.kind === "officer").map(approvalStatus), corrections,
      activity, activities,
      evidenceMeetings: currentFinalized.filter(row => row.roster[0].assignmentId === who.assignmentId && ATTENDED.includes(row.roster[0].status))
        .map(({ id, title, date }) => ({ id, title, date })),
    };
  }

  return {
    async governanceRead(request) {
      const profile = await requireActiveRole(request, ["student", "officer", "admin"], { useOfficerProfile: true });
      const data = request.data || {};
      if (data.view === "public") {
        const feed = await disclosures();
        return {
          profile: feed.profile, records: feed.records, ...reporting.publicView(feed.reports, feed.profile.terms, data),
        };
      }
      if (data.view === "attachment") {
        return db.runTransaction(async tx => {
          let who = null;
          if (profile.role === "officer" && profile.officerAssignmentId) who = await actor(tx, request);
          return records.readAttachment(tx, who, data);
        });
      }
      allow(profile.role === "officer" && profile.officerAssignmentId, "An active, verified USC appointment is required.");
      const who = await db.runTransaction(tx => actor(tx, request));
      if (data.view === "meeting-roster") return meetings.previewRoster(who, data);
      if (data.view === "workspace") return workspace(who);
      if (data.view === "attendance-preview") return reporting.preview(who, data);
      if (data.view === "attendance-publications") return reporting.publicationHistory(who, data);
      if (data.view === "attendance-history") {
        allow([ROLES.secretary, ROLES.president].includes(who.position));
        const term = data.term || who.term;
        const rows = await reporting.withHistoricalEligibility(await listTerm("meetings", term));
        return {
          meetings: rows.map(row => ({
            id: row.id, term: row.term, title: row.title, date: row.date, time: row.time, venue: row.venue,
            meetingType: row.meetingType, status: row.status, approvedAtMs: row.approvedAtMs, legacyPublished: row.hasDisclosure === true,
            roster: row.roster.map(({ name, position, status, includedInAttendance }) =>
              ({ name, position, status, includedInAttendance: includedInAttendance !== false })),
            counts: reporting.meetingSummary(row),
          })).sort((a, b) => b.date.localeCompare(a.date)),
          attendance: await reporting.termCards(term, rows, { includeCurrent: term === who.term }),
          summaries: attendanceTotals(rows.filter(isFinalized)),
        };
      }
      if (data.view === "personal") return personal(who);
      fail("invalid-argument", "Unknown governance view.");
    },
    async governanceAction(request) {
      await requireActiveRole(request, ["officer"], { useOfficerProfile: true });
      const data = request.data || {};
      const upload = data.command === "recordSave" ? await readUpload(data.attachment) : null;
      return db.runTransaction(async tx => {
        if (data.command === "personalQr") {
          const officer = await history.context(tx, request, undefined, { includeLegacy: true });
          allow(officer, "An active officer account is required.");
          const uid = request.auth.uid;
          return { payload: await personalQr(tx, db, uid, clock), name: officer.officerName,
            position: officer.position, term: officer.administration,
            meetingEligible: Boolean(officer.assignmentId && Object.values(ROLES).includes(officer.position)) };
        }
        const who = await actor(tx, request);
        if (data.command === "monthlyAttendancePublish") return reporting.publish(tx, who, data);
        if (MEETING_COMMANDS.has(data.command)) return meetings.update(tx, who, data);
        if (RECORD_COMMANDS.has(data.command)) return records.update(tx, who, data, upload);
        if (["correctionApprove", "correctionReturn"].includes(data.command)) return meetings.correction(tx, who, data);
        fail("invalid-argument", "Unknown governance action.");
      });
    },
  };
}
module.exports = { createGovernanceHandlers };
