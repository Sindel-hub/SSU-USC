"use strict";
const { ServiceError } = require("./settings.cjs");
const { id, text } = require("./officer-history.cjs");
const { active } = require("./officer-term.cjs");

function fail(code, message) { throw new ServiceError(code, message); }
function allow(condition, message = "Your assigned office cannot perform this action.") {
  if (!condition) fail("permission-denied", message);
}
function requireState(condition, message) {
  if (!condition) fail("failed-precondition", message);
}
function date(value) {
  const result = /^\d{4}-\d{2}-\d{2}$/.test(value || "") && new Date(value + "T00:00:00Z").toJSON();
  if (!result || result.slice(0, 10) !== value) fail("invalid-argument", "Enter a valid date.");
  return value;
}
function select(value, options, message) {
  if (!options.includes(value)) fail("invalid-argument", message);
  return value;
}
function safeUrl(value) {
  if (typeof value !== "string" || !/^(https?:\/\/|firestore-media:\/\/)/i.test(value)) return "";
  return value;
}
function meetingPublic(meeting, ATTENDED) {
  return {
    id: meeting.id, title: meeting.title, term: meeting.term, meetingType: meeting.meetingType,
    date: meeting.date, time: meeting.time, venue: meeting.venue,
    roster: meeting.roster.map(({ assignmentId, name, position, status }) => ({
      assignmentId, name, position, status: ATTENDED.includes(status) ? "Present" : "Absent",
    })),
  };
}
function publicAttendance(meetings, { ATTENDED, attendanceTotals }) {
  const totals = attendanceTotals(meetings);
  return { ...totals, meetings: meetings.map(({ roster, ...meeting }) => ({
    ...meeting, required: roster.length, attended: roster.filter(entry => ATTENDED.includes(entry.status)).length,
  })) };
}
async function queryRows(query, maximum = 1500) {
  const rows = [];
  let after;
  for (;;) {
    let page = query.orderBy("__name__").limit(101);
    if (after) page = page.startAfter(after);
    const docs = (await page.get()).docs;
    rows.push(...docs.slice(0, 100).map(doc => ({ ...doc.data(), id: doc.id })));
    if (rows.length > maximum) fail("resource-exhausted", "This scope exceeds the governance listing limit.");
    if (docs.length <= 100) return rows;
    after = docs[99].id;
  }
}
function common({ db, history, clock }, { ROLES }) {
  const ref = (collection, key) => db.doc(`${collection}/${id(key)}`);
  const get = async (tx, reference) => {
    const snapshot = await tx.get(reference);
    if (!snapshot.exists) fail("not-found", "Governance record not found.");
    return { ...snapshot.data(), id: snapshot.id || reference.id };
  };
  async function actor(tx, request) {
    const assignment = await history.context(tx, request);
    allow(assignment?.assignmentId && assignment.administration && Object.values(ROLES).includes(assignment.position),
      "An active, verified USC appointment is required for governance actions.");
    return { ...assignment, uid: request.auth.uid, term: assignment.administration };
  }
  async function appointment(tx, assignmentId) {
    const a = await get(tx, ref("officer_assignments", assignmentId));
    const profile = await get(tx, ref("users", a.officerUid));
    allow(active(a, clock()) && Object.values(ROLES).includes(a.position) &&
      profile.officerAssignmentId === a.id && profile.officePosition === a.position &&
      profile.role === "officer" && profile.accountStatus === "approved" && profile.isActive !== false &&
      !profile.accountRemoved && !profile.accountRemovalPending &&
      (!profile.studentStanding || profile.studentStanding === "active"), "This officer does not have an active appointment.");
    return { ...a, uid: a.officerUid };
  }
  async function personalReview(tx, reviewer, record, scope) {
    allow(reviewer.uid !== record.ownerUid, "You cannot review your own record.");
    if (record.ownerPosition !== ROLES.president) {
      allow(reviewer.position === ROLES.president);
      return null;
    }
    const grant = (await tx.get(ref("governance_reviewer_authorizations", record.id))).data();
    allow(grant?.active === true && grant.scope === scope &&
      grant.reviewerAssignmentId === reviewer.assignmentId && grant.term === reviewer.term &&
      typeof grant.councilAuthorization === "string" && Boolean(grant.councilAuthorization.trim()),
    "An independent reviewer must be explicitly authorized by the council for this record.");
    return grant.councilAuthorization;
  }
  function audit(tx, who, recordId, action, extra = {}) {
    tx.create(db.collection("governance_audit").doc(), {
      recordId, action, actorUid: who.uid, assignmentId: who.assignmentId,
      term: who.term, atMs: clock(), ...extra,
    });
  }
  return { ref, get, actor, appointment, personalReview, audit };
}

module.exports = { allow, requireState, fail, date, select, safeUrl, meetingPublic, publicAttendance, queryRows, common, text, id };
