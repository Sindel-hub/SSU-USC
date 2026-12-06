"use strict";
const { createHash, randomBytes } = require("node:crypto");
const { lookupQr } = require("./qr-identity.cjs");
const { allow, requireState, fail, date, select, servedOn, text, id } = require("./governance-common.cjs");

function meetingMutations({ db, clock }, { ref, get, appointment, personalReview, audit }, model, reporting) {
  const { ROLES, MEETING_TYPES, ABSENT, ATTENDED, PENDING } = model;
  async function requiredRoster(tx, term, startsAtMs) {
    const query = db.collection("officer_assignments").where("administration", "==", term).limit(1501);
    const { docs } = await tx.get(query);
    if (docs.length > 1500) fail("resource-exhausted", "This term has too many assignment records.");
    const roster = docs.flatMap(doc => {
      const row = doc.data();
      return (row.status === "active" || (row.status === "completed" && Number.isSafeInteger(row.actualEndsAtMs ?? row.endsAtMs))) &&
        typeof row.officerName === "string" && row.officerName.trim() && row.officerUid && Object.values(ROLES).includes(row.position) &&
        servedOn(row, term, startsAtMs) ? [{ assignmentId: doc.id, uid: row.officerUid, name: row.officerName,
          position: row.position, status: null, includedInAttendance: true }] : [];
    });
    requireState(roster.length && new Set(roster.map(row => row.uid)).size === roster.length,
      "The meeting date must have a valid roster with one assignment per officer.");
    return roster.sort((a, b) => a.position.localeCompare(b.position) || a.name.localeCompare(b.name) ||
      a.assignmentId.localeCompare(b.assignmentId));
  }

  async function previewRoster(who, data) {
    allow(who.position === ROLES.secretary);
    const day = date(data.date);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(data.time || "")) fail("invalid-argument", "Enter a valid meeting time.");
    const startsAtMs = Date.parse(`${day}T${data.time}:00+08:00`);
    const officers = await db.runTransaction(async tx => {
      const roster = await requiredRoster(tx, who.term, startsAtMs);
      return Promise.all(roster.map(async ({ uid, name, position }) => {
        const profile = (await tx.get(db.doc(`users/${uid}`))).data();
        const studentId = profile?.studentId;
        const school = typeof studentId === "string" && /^\d{1,64}$/.test(studentId)
          ? (await tx.get(db.doc(`school_accounts/${studentId}`))).data() : null;
        const verified = school?.uid === uid ? school
          : profile?.schoolProvisioned === true && profile.isVerifiedStudent === true ? profile : null;
        const fullName = typeof verified?.fullName === "string" ? verified.fullName.trim() : "";
        const nameParts = verified && [verified.firstName, verified.middleName, verified.lastName, verified.suffix]
          .filter(part => typeof part === "string" && part.trim()).map(part => part.trim()).join(" ");
        return { name: fullName || nameParts || name, position };
      }));
    });
    const positions = Object.values(ROLES);
    officers.sort((a, b) => positions.indexOf(a.position) - positions.indexOf(b.position) || a.name.localeCompare(b.name));
    return { officers };
  }

  async function create(tx, who, data) {
    allow(who.position === ROLES.secretary);
    if (Object.hasOwn(data, "required") || (data.meetingType !== undefined && data.meetingType !== MEETING_TYPES[0]))
      fail("invalid-argument", "The regular meeting roster is assigned automatically.");
    const day = date(data.date);
    const time = value => {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value || "")) fail("invalid-argument", "Enter a valid meeting time.");
      return value;
    };
    const startsAtMs = Date.parse(`${day}T${time(data.time)}:00+08:00`);
    const lateAfterMs = data.lateAfter ? Date.parse(`${day}T${time(data.lateAfter)}:00+08:00`) : null;
    if (lateAfterMs !== null && lateAfterMs < startsAtMs) fail("invalid-argument", "The late cutoff must follow the meeting start.");
    const key = id(data.operationId);
    const reference = ref("governance_meetings", key);
    const prior = (await tx.get(reference)).data();
    if (prior) {
      allow(prior.createdBy === who.uid && prior.term === who.term);
      return { id: key };
    }
    const roster = await requiredRoster(tx, who.term, startsAtMs);
    await reporting.touch(tx, { term: who.term, date: day });
    tx.create(reference, {
      title: text(data.title, "meeting title", 160), venue: text(data.venue, "venue", 160),
      date: day, time: data.time, startsAtMs, lateAfterMs, roster, requiredUids: roster.map(row => row.uid), term: who.term,
      meetingType: MEETING_TYPES[0], automaticRoster: true,
      status: "scheduled", approvedAtMs: null, createdBy: who.uid, createdAtMs: clock(),
    });
    audit(tx, who, key, "meeting created");
    return { id: key };
  }

  async function update(tx, who, data) {
    if (data.command === "meetingCreate") return create(tx, who, data);
    const reference = ref("governance_meetings", data.id);
    const meeting = await get(tx, reference);
    const sameTerm = meeting.term === who.term;
    const isSecretary = who.position === ROLES.secretary;
    const isPresident = who.position === ROLES.president;
    const patch = {};
    if (data.command === "meetingCorrectionRequest") {
      const [historical] = await reporting.withHistoricalEligibility([meeting], tx);
      const entry = historical.roster.find(row => row.uid === who.uid);
      allow(entry && entry.includedInAttendance !== false, "Only the required officer may request a correction to their record.");
      requireState(meeting.approvedAtMs, "Corrections apply to finalized attendance records.");
      allow(sameTerm, "Corrections must be submitted within the meeting’s council term.");
      const correctionId = id(data.operationId);
      const correction = ref("governance_corrections", correctionId);
      const saved = (await tx.get(correction)).data();
      if (saved) {
        allow(saved.ownerUid === who.uid && saved.meetingId === meeting.id);
        return { id: correctionId };
      }
      requireState(!meeting.pendingCorrections?.[who.uid], "A correction request for this meeting is already awaiting review.");
      tx.update(reference, { pendingCorrections: { ...meeting.pendingCorrections, [who.uid]: correctionId } });
      tx.create(correction, {
        meetingId: meeting.id, title: meeting.title, term: meeting.term, assignmentId: entry.assignmentId,
        ownerUid: who.uid, ownerName: entry.name, ownerPosition: entry.position,
        status: "review", original: entry, reason: text(data.reason, "correction reason", 1500), requestedAtMs: clock(),
      });
      audit(tx, who, correctionId, "attendance correction requested");
      return { id: correctionId };
    }
    allow(sameTerm, "This meeting belongs to a different council term.");
    switch (data.command) {
      case "meetingCancel":
        allow(isSecretary);
        requireState(meeting.status === "scheduled", "Only a scheduled meeting can be cancelled.");
        patch.status = "cancelled";
        patch.cancelReason = text(data.reason, "cancellation reason", 1500);
        await reporting.touch(tx, meeting);
        break;
      case "meetingOpen":
        allow(isSecretary);
        requireState(meeting.status === "scheduled", "Only a scheduled meeting can be opened.");
        patch.status = "open";
        patch.openedAtMs = clock();
        if (meeting.automaticRoster) {
          patch.roster = await requiredRoster(tx, meeting.term, meeting.startsAtMs);
          patch.requiredUids = patch.roster.map(row => row.uid);
          patch.rosterLockedAtMs = patch.openedAtMs;
        }
        break;
      case "meetingLookup":
      case "meetingScan": {
        allow(isSecretary || isPresident);
        requireState(meeting.status === "open", "The attendance session is closed.");
        const uid = await lookupQr(tx, db, data.qr);
        allow(uid !== who.uid, "You cannot record your own attendance.");
        const entry = meeting.roster.find(row => row.uid === uid);
        allow(entry, "This account is outside the required officer roster.");
        if (!meeting.automaticRoster) {
          const a = await appointment(tx, entry.assignmentId);
          allow(a.uid === uid && a.administration === meeting.term);
        }
        if (entry.status) fail("already-exists", "Attendance is already recorded for this officer.");
        const atMs = clock();
        const confirmations = Object.fromEntries(Object.entries(meeting.scanConfirmations || {})
          .filter(([, value]) => value.expiresAtMs > atMs));
        const hash = token => createHash("sha256").update(token).digest("hex");
        if (data.command === "meetingLookup") {
          const confirmation = randomBytes(32).toString("base64url");
          confirmations[who.uid] = { uid, hash: hash(confirmation), expiresAtMs: atMs + 120000 };
          tx.update(reference, { scanConfirmations: confirmations });
          return { name: entry.name, position: entry.position, confirmation };
        }
        const ticket = confirmations[who.uid];
        allow(typeof data.confirmation === "string" && /^[A-Za-z0-9_-]{43}$/.test(data.confirmation) &&
          data.identityConfirmed === true && ticket?.uid === uid && ticket.hash === hash(data.confirmation),
          "Verify the officer identity again before confirming the scan.");
        delete confirmations[who.uid];
        patch.scanConfirmations = confirmations;
        patch.scannedUid = uid;
        patch.roster = meeting.roster.map(row => row === entry ? {
          ...row, status: meeting.lateAfterMs !== null && atMs > meeting.lateAfterMs ? "Late" : "Present",
          recordedAtMs: atMs, recordedBy: who.uid,
        } : row);
        break;
      }
      case "meetingClose":
        allow(isSecretary);
        requireState(meeting.status === "open", "Only an open session can be closed.");
        patch.status = "closed";
        patch.scanConfirmations = {};
        patch.closedAtMs = clock();
        patch.roster = meeting.roster.map(row => row.status ? row : { ...row, status: PENDING });
        break;
      case "meetingAbsence": {
        allow(isSecretary);
        requireState(["closed", "returned"].includes(meeting.status) && !meeting.approvedAtMs,
          "The session must be closed and awaiting review.");
        const entry = meeting.roster.find(row => row.assignmentId === id(data.assignmentId));
        requireState(entry && !ATTENDED.includes(entry.status), "Only unscanned officers may undergo absence review.");
        const status = select(data.status, ABSENT, "Choose a verified absence status.");
        const reason = text(data.reason, "absence verification note", 1000);
        patch.roster = meeting.roster.map(row => row === entry ? {
          ...row, status, absenceReason: reason, absenceReviewedBy: who.uid, absenceReviewedAtMs: clock(),
        } : row);
        break;
      }
      case "meetingSubmit":
        allow(isSecretary);
        requireState(["closed", "returned"].includes(meeting.status) && meeting.roster.every(row => ATTENDED.includes(row.status) || ABSENT.includes(row.status)),
          "Close the session and review all pending absences first.");
        patch.status = "review";
        patch.submittedBy = who.uid;
        patch.submittedAtMs = clock();
        break;
      case "meetingApprove":
      case "meetingReturn":
        allow(isPresident);
        requireState(meeting.status === "review", "This summary is not pending review.");
        patch.status = data.command === "meetingApprove" ? "approved" : "returned";
        patch.reviewedBy = who.uid;
        patch.reviewedAtMs = clock();
        if (patch.status === "approved") {
          patch.approvedAtMs = clock();
          if (!meeting.automaticRoster) patch.roster = await Promise.all(meeting.roster.map(async row => {
            const assignment = (await tx.get(ref("officer_assignments", row.assignmentId))).data();
            return { ...row, includedInAttendance: servedOn(assignment, meeting.term, meeting.startsAtMs) };
          }));
          await reporting.touch(tx, meeting);
        }
        else patch.returnReason = text(data.reason, "return reason", 1500);
        break;
      default:
        fail("invalid-argument", "Unknown meeting action.");
    }
    const { scannedUid, ...changes } = patch;
    tx.update(reference, changes);
    audit(tx, who, meeting.id, data.command, {
      ...((patch.cancelReason || patch.returnReason) ? { reason: patch.cancelReason || patch.returnReason } : {}),
      ...(data.command === "meetingScan" ? { subjectUid: scannedUid } : {}),
      ...(data.command === "meetingAbsence" ? { assignment: data.assignmentId, status: data.status } : {}),
    });
    return { id: meeting.id, status: patch.status || meeting.status };
  }

  async function correction(tx, who, data) {
    const reference = ref("governance_corrections", data.id);
    const record = await get(tx, reference);
    requireState(record.status === "review", "This correction has already been reviewed.");
    allow(who.term === record.term);
    const authorization = await personalReview(tx, who, record, "attendance-correction");
    const review = { reviewedBy: who.uid, reviewedAtMs: clock(),
      reviewReason: text(data.reason, "review reason", 1500), councilAuthorization: authorization };
    const meetingRef = ref("governance_meetings", record.meetingId);
    const meeting = await get(tx, meetingRef);
    const { [record.ownerUid]: pendingId, ...remaining } = meeting.pendingCorrections || {};
    requireState(pendingId === record.id, "This correction request is no longer pending.");
    if (data.command === "correctionReturn") {
      tx.update(meetingRef, { pendingCorrections: remaining });
      tx.update(reference, { ...review, status: "returned" });
      audit(tx, who, record.id, data.command, review);
      return { id: record.id };
    }
    const [historical] = await reporting.withHistoricalEligibility([meeting], tx);
    const entry = meeting.roster.find(row => row.assignmentId === record.assignmentId);
    requireState(historical.roster.find(row => row.assignmentId === record.assignmentId)?.includedInAttendance !== false,
      "This roster entry is outside the officer’s applicable appointment.");
    requireState(meeting.approvedAtMs && entry && entry.includedInAttendance !== false && entry.status === record.original.status &&
      (entry.correctedAtMs || 0) === (record.original.correctedAtMs || 0),
    "Attendance changed after this correction was requested. Submit a new request.");
    const status = select(data.status, [...ATTENDED, ...ABSENT], "Choose the corrected attendance status.");
    requireState(status !== entry.status, "The corrected status must differ from the original.");
    const updated = { ...entry, status, correctedAtMs: clock(), correctedBy: who.uid };
    const revision = await reporting.touch(tx, meeting);
    tx.update(reference, { ...review, ...revision, status: "approved", corrected: updated });
    // Prior published data remains stable until the officer responsible for disclosure publishes this independently approved revision.
    tx.update(meetingRef, {
      roster: meeting.roster.map(row => row === entry ? updated : row),
      status: "approved", lastCorrectionId: record.id, pendingCorrections: remaining,
    });
    audit(tx, who, record.id, data.command, { ...review, ...revision, original: record.original, corrected: updated });
    return { id: record.id };
  }
  return { update, correction, previewRoster };
}
module.exports = { meetingMutations };
