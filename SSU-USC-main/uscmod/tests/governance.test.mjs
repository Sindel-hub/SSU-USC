import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import fixtureModule from "./helpers/governance-fixture.cjs";
import pdfLib from "../vendor/pdf-lib/pdf-lib-1.17.1.min.js";
import { ABSENT, MEETING_TYPES, PENDING, absenceAlerts } from "../shared/governance-model.mjs";
const { governanceFixture } = fixtureModule;

const denied = { code: "permission-denied" };
const invalid = { code: "invalid-argument" };
const wrongState = { code: "failed-precondition" };
const duplicate = { code: "already-exists" };
const term = "2026–2027";
const assignment = uid => "assignment-" + uid;

async function meeting(f, roster = [f.president, f.secretary, f.rep], additions = {}) {
  const { meetingType = MEETING_TYPES[0], ...fields } = additions;
  const { id } = await f.act(f.secretary, "meetingCreate", {
    operationId: randomUUID(), title: "Synthetic council meeting", venue: "Test training room", date: "2026-11-21", time: "08:00",
    ...fields,
  });
  // Historical fixtures model records created before automatic roster locking.
  const reference = "governance_meetings/" + id;
  const row = f.records.get(reference);
  const entries = roster.map(uid => {
    const a = f.records.get("officer_assignments/" + assignment(uid));
    return { assignmentId: assignment(uid), uid, name: a.officerName, position: a.position, status: null };
  });
  f.records.set(reference, { ...row, meetingType, automaticRoster: false, requiredUids: roster, roster: entries });
  return id;
}
async function ticket(f, id, scanner, subject) {
  const qr = f.studentQr[subject];
  const { confirmation, name } = await f.act(scanner, "meetingLookup", { id, qr });
  assert.ok(name.startsWith("Synthetic"));
  return { id, qr, confirmation, identityConfirmed: true };
}
async function scan(f, id, scanner, subject) {
  return f.act(scanner, "meetingScan", await ticket(f, id, scanner, subject));
}
async function approveMeeting(f, id) {
  await f.act(f.secretary, "meetingSubmit", { id });
  await f.act(f.president, "meetingApprove", { id });
}
function moveTo(f, date) {
  f.advance(Date.parse(date) - f.now);
}
async function publishMonth(f, month) {
  const { previewToken } = await f.read(f.pio, "attendance-preview", { month });
  return f.act(f.pio, "monthlyAttendancePublish", { month, previewToken });
}
async function conduct(f, id, statuses = {}) {
  await f.act(f.secretary, "meetingOpen", { id });
  const roster = f.records.get("governance_meetings/" + id).roster;
  for (const row of roster) if (!statuses[row.uid]) {
    await scan(f, id, row.uid === f.secretary ? f.president : f.secretary, row.uid);
  }
  await f.act(f.secretary, "meetingClose", { id });
  for (const row of roster) if (statuses[row.uid]) {
    await f.act(f.secretary, "meetingAbsence", { id, assignmentId: row.assignmentId,
      status: statuses[row.uid], reason: "Confidential fixture absence evidence." });
  }
}
async function pdf() {
  const file = await pdfLib.PDFDocument.create();
  file.addPage();
  return { filename: "synthetic-minutes.pdf", base64: await file.saveAsBase64() };
}
function draft(kind, overrides = {}) {
  return {
    operationId: randomUUID(), kind, title: "Synthetic report", date: "2026-11-21",
    category: kind === "document" ? "Meeting Minutes" : "Consultation",
    description: "Synthetic public description.", outcome: "Synthetic outcome from the fixture.",
    ...overrides,
  };
}

test("officer QR reuses student identity and enforces live roster, role, confirmation, and duplicate rules", async () => {
  const f = await governanceFixture();
  const { act, president, secretary, rep, pio, studentQr } = f;
  for (const uid of [president, secretary, rep, pio]) {
    const qr = await act(uid, "personalQr");
    assert.equal(qr.term, term);
    assert.ok(qr.name.startsWith("Synthetic "));
    if (studentQr[uid]) assert.equal(qr.payload, studentQr[uid]);
  }
  const legacyQr = await act("operator", "personalQr");
  assert.match(legacyQr.payload, /^ssu-qr:[A-Za-z0-9_-]+$/);
  assert.equal(legacyQr.meetingEligible, false);
  await assert.rejects(f.read("operator", "personal"), denied);
  await assert.rejects(act("student", "personalQr"), denied);
  const id = await meeting(f, [president, secretary, rep], { lateAfter: "08:00" });
  await assert.rejects(act(president, "meetingOpen", { id }), denied);
  await assert.rejects(act(secretary, "meetingLookup", { id, qr: studentQr[president] }), wrongState);
  await act(secretary, "meetingOpen", { id });
  await assert.rejects(act(secretary, "meetingLookup", { id, qr: "bad" }), invalid);
  for (const uid of ["student", "another-rep", secretary])
    await assert.rejects(act(secretary, "meetingLookup", { id, qr: studentQr[uid] }), denied);
  for (const uid of [pio, rep, "student", "operator"])
    await assert.rejects(act(uid, "meetingLookup", { id, qr: studentQr[president] }), denied);
  f.records.get("users/" + rep).isActive = false;
  await assert.rejects(act(secretary, "meetingLookup", { id, qr: studentQr[rep] }), denied);
  f.records.get("users/" + rep).isActive = true;
  const expiry = await ticket(f, id, secretary, president);
  await assert.rejects(act(president, "meetingScan", expiry), denied);
  f.advance(120000);
  await assert.rejects(act(secretary, "meetingScan", expiry), denied);
  const approved = await ticket(f, id, secretary, president);
  await assert.rejects(act(secretary, "meetingScan", { ...approved, identityConfirmed: false }), denied);
  const competing = await Promise.allSettled([act(secretary, "meetingScan", approved), act(secretary, "meetingScan", approved)]);
  assert.equal(competing.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(competing.find(result => result.status === "rejected").reason.code, duplicate.code);
  await scan(f, id, president, secretary);
  const saved = f.records.get("governance_meetings/" + id);
  assert.equal(saved.roster[0].recordedAtMs, f.now);
  assert.equal(saved.roster[0].recordedBy, secretary);
  assert.equal(saved.roster[1].recordedBy, president);
  assert.equal(saved.roster[0].status, "Late");
  await act(secretary, "meetingClose", { id });
  await assert.rejects(act(secretary, "meetingLookup", { id, qr: studentQr[rep] }), wrongState);
  assert.equal(f.records.get("governance_meetings/" + id).roster[2].status, PENDING);
  assert.equal((await f.read(rep, "personal")).totals.rate, null);
});

test("finalized required attendance denominators, private absence review, and independent corrections", async () => {
  const f = await governanceFixture();
  const { act, read, president, secretary, rep, pio } = f;
  const id = await meeting(f);
  await act(secretary, "meetingOpen", { id });
  await scan(f, id, secretary, president);
  await act(secretary, "meetingClose", { id });
  await assert.rejects(act(secretary, "meetingSubmit", { id }), wrongState);
  await assert.rejects(act(president, "meetingAbsence", { id, assignmentId: assignment(rep) }), denied);
  await act(secretary, "meetingAbsence", { id, assignmentId: assignment(secretary), status: ABSENT[0], reason: "Private notice." });
  await act(secretary, "meetingAbsence", { id, assignmentId: assignment(rep), status: ABSENT[1], reason: "Private absence note." });
  await assert.rejects(act(pio, "meetingPublish", { id }), invalid);
  await approveMeeting(f, id);
  assert.equal((await read("student")).attendance.rate, null);
  assert.equal((await read(rep, "personal")).totals.rate, 0);
  assert.equal((await read("another-rep", "personal")).totals.rate, null);
  const preview = JSON.stringify(await read(pio, "workspace"));
  assert.doesNotMatch(preview, /Private|recordedBy|assignmentId|absenceReason|studentId|scanConfirmations/);
  moveTo(f, "2026-12-01T00:00:00+08:00");
  await publishMonth(f, "2026-11");
  const details = (await read("student", "public", { term })).attendance;
  assert.equal(details.publishedMeetings, 1);
  assert.equal(details.attended, 1);
  assert.ok(Math.abs(details.rate - 100 / 3) < 0.0001);
  assert.doesNotMatch(JSON.stringify(details), /Private|uid|roster|absenceReason|assignmentId/i);
  assert.equal((await read("student", "public", { term: "2025–2026" })).attendance.rate, null);

  const { id: correction } = await act(rep, "meetingCorrectionRequest", { id, operationId: randomUUID(), reason: "Private correction reason." });
  await assert.rejects(act(rep, "meetingCorrectionRequest", { id, operationId: randomUUID(), reason: "Repeated request." }), wrongState);
  const fix = { id: correction, status: "Present", reason: "Verified evidence." };
  await assert.rejects(act(rep, "correctionApprove", fix), denied);
  await assert.rejects(act(pio, "correctionApprove", fix), denied);
  await act(president, "correctionApprove", fix);
  assert.equal((await read(rep, "personal")).totals.attended, 1);
  assert.equal((await read("student")).attendance.attended, 1);
  await publishMonth(f, "2026-11");
  assert.equal((await read("student")).attendance.attended, 2);
  const corrected = f.records.get("governance_corrections/" + correction);
  assert.equal(corrected.original.status, "Unnotified Absence");
  assert.equal(corrected.corrected.status, "Present");
  assert.equal(corrected.ownerUid, rep);
  assert.equal(corrected.reviewedBy, president);
  assert.ok(corrected.requestedAtMs && corrected.reviewedAtMs);
  assert.equal([...f.records].find(([path, row]) => path.startsWith("governance_audit/") &&
    row.action === "correctionApprove")[1].corrected.status, "Present");

  const { id: exclusive } = await act(president, "meetingCorrectionRequest", { id, operationId: randomUUID(), reason: "Example correction for President." });
  const approval = { id: exclusive, status: "Late", reason: "Council reviewed." };
  await assert.rejects(act(president, "correctionApprove", approval), denied);
  await assert.rejects(act(secretary, "correctionApprove", approval), denied);
  f.records.set("governance_reviewer_authorizations/" + exclusive, { active: true, scope: "attendance-correction",
    reviewerAssignmentId: assignment(secretary), term, councilAuthorization: "Synthetic authorization" });
  assert.equal((await read(secretary, "workspace")).delegated[0].id, exclusive);
  await act(secretary, "correctionApprove", approval);
});

test("Article XIV flags only qualifying consecutive regular meeting absences", async () => {
  const f = await governanceFixture();
  for (const [offset, meetingType, status] of [
    [21, MEETING_TYPES[0], ABSENT[1]], [22, MEETING_TYPES[1], ABSENT[0]],
    [23, MEETING_TYPES[0], ABSENT[1]], [24, MEETING_TYPES[0], ABSENT[1]],
  ]) {
    const id = await meeting(f, [f.rep], { date: "2026-11-" + offset, meetingType });
    await f.act(f.secretary, "meetingOpen", { id });
    await f.act(f.secretary, "meetingClose", { id });
    await f.act(f.secretary, "meetingAbsence", { id, assignmentId: assignment(f.rep), status, reason: "Test verification." });
    await approveMeeting(f, id);
  }
  await meeting(f, [f.rep], { date: "2026-11-25" });
  const alerts = (await f.read(f.president, "workspace")).alerts;
  assert.deepEqual(alerts.map(row => [row.position, row.streak]), [["USC Representative", 3]]);
  assert.deepEqual((await f.read(f.pio, "workspace")).alerts, []);
  assert.equal(f.records.get("users/" + f.rep).isActive, true);
  const entries = [...f.records].filter(([key]) => key.startsWith("governance_meetings/")).map(([key, row]) => ({ ...row, id: key }));
  const regular = entries.filter(row => row.meetingType === MEETING_TYPES[0]);
  assert.deepEqual(absenceAlerts(regular.map((row, index) => index === 1 ? { ...row, approvedAtMs: null } : row)), []);
  assert.deepEqual(absenceAlerts(regular.map((row, index) => index === 1 ? { ...row, roster: [{...row.roster[0], status: ABSENT[0]}] } : row)), []);
});

test("council reports snapshot existing activity data and aggregate attendance through review", async () => {
  const f = await governanceFixture();
  const { act, read, president, secretary, rep, pio } = f;
  Object.assign(f.records.get("events/assembly"), { title: "Synthetic Assembly", status: "Completed",
    description: "Assembly description from Events.", venue: "Training hall", startTime: "09:00", endTime: "12:00",
    imageUrl: "https://example.invalid/assembly.webp" });
  f.records.set("events/assembly/registrations/student", { uid: "student", status: "Completed", timeInAtMs: f.now - 60000, timeOutAtMs: f.now });
  f.records.set("events/assembly/registrations/private-id", { uid: "private-id", status: "Registered" });
  const input = draft("council", { event: { id: "assembly", source: "events" } });
  await assert.rejects(act(rep, "recordSave", input), denied);
  await assert.rejects(act("student", "recordSave", input), denied);
  await assert.rejects(act(secretary, "recordSave", { ...input, event: { id: "service", source: "programs" } }), wrongState);
  const program = f.records.get("programs/service");
  Object.assign(program, { eventDate: "2026-11-19", startTime: "08:00", endTime: "09:00", timeOutClosesAtMs: f.now - 5000 });
  const programInput = { ...input, operationId: randomUUID(), event: { id: "service", source: "programs" } };
  assert.deepEqual((await read(secretary, "workspace")).completedActivities.map(row => row.id), ["assembly"]);
  await assert.rejects(act(secretary, "recordSave", programInput), wrongState);
  for (const status of ["Draft", "Cancelled"]) {
    Object.assign(program, { status, completedAtMs: f.now - 1000 });
    await assert.rejects(act(secretary, "recordSave", programInput), wrongState);
  }
  Object.assign(program, { status: "Published", completedAtMs: f.now - 1000 });
  assert.deepEqual(new Set((await read(secretary, "workspace")).completedActivities.map(row => row.id)), new Set(["assembly", "service"]));
  f.records.set("governance_records/legacy-program", {
    kind: "council", term: "2026–2027", status: "published", title: "Archived version of a program accomplishment",
    sourceKey: "council/programs/service", event: programInput.event,
  });
  await assert.rejects(act(secretary, "recordSave", programInput), duplicate);
  assert.deepEqual((await read(secretary, "workspace")).completedActivities.map(row => row.id), ["assembly"]);
  f.records.delete("governance_records/legacy-program");
  const { id } = await act(secretary, "recordSave", input);
  assert.equal((await act(secretary, "recordSave", input)).id, id);
  await assert.rejects(act(secretary, "recordSave", { ...input, operationId: randomUUID() }), duplicate);
  await assert.rejects(act(pio, "recordPublish", { id }), wrongState);
  await act(secretary, "recordSubmit", { id });
  await act(president, "recordReturn", { id, reason: "Confirm outcome." });
  const recordPath = "governance_records/" + id;
  f.records.get(recordPath).contributions = "Historical contribution";
  await act(secretary, "recordSave", { ...input, id, contributions: "Ignored replacement", outcome: "The report records the confirmed outcome." });
  assert.equal(f.records.get(recordPath).contributions, "Historical contribution");
  await act(secretary, "recordSubmit", { id });
  await act(president, "recordApprove", { id });
  assert.equal((await read("student")).records.length, 0);
  assert.equal((await read(pio, "workspace")).records[0].activity.registered, 2);
  await assert.rejects(act(president, "recordPublish", { id }), denied);
  await act(pio, "recordPublish", { id });
  assert.equal(f.records.get(recordPath).disclosure.contributions, undefined);
  f.records.get(recordPath).disclosure.contributions = "Historical contribution";
  const [published] = (await read("student")).records;
  assert.equal(published.contributions, undefined);
  assert.equal(f.records.get(recordPath).disclosure.contributions, "Historical contribution");
  assert.equal(published.description, "Assembly description from Events.");
  assert.equal(published.activity.registered, 2);
  assert.equal(published.activity.attended, 1);
  assert.equal(published.activity.participationRate, 50);
  assert.equal(published.outcome, "The report records the confirmed outcome.");
  assert.doesNotMatch(JSON.stringify(published), /private-id|subjectUid|ownerUid|Confirm outcome/);
});

test("official PDFs and officer contributions have independent authorization and safe disclosures", async () => {
  const f = await governanceFixture();
  const { act, read, president, secretary, rep, pio } = f;
  const file = await pdf();
  await assert.rejects(act(rep, "recordSave", draft("document", { attachment: file })), denied);
  await assert.rejects(act(secretary, "recordSave", draft("document", { attachment: { ...file, base64: "aW52YWxpZA==" } })), invalid);
  await assert.rejects(act(secretary, "recordSave", draft("document", { attachment: file, category: "Financial report" })), invalid);
  const { id: documentId } = await act(secretary, "recordSave", draft("document", { attachment: file }));
  await assert.rejects(read("student", "attachment", { id: documentId }), denied);
  await assert.rejects(read(pio, "attachment", { id: documentId }), denied);
  await act(secretary, "recordSubmit", { id: documentId });
  await act(president, "recordApprove", { id: documentId });
  assert.equal((await read(pio, "attachment", { id: documentId })).base64, file.base64);
  await assert.rejects(read("student", "attachment", { id: documentId }), denied);
  await act(pio, "recordPublish", { id: documentId });
  assert.deepEqual(await read("student", "attachment", { id: documentId }), file);
  await assert.rejects(f.governance.governanceRead({ data: { view: "public" } }), { code: "unauthenticated" });

  f.records.set("officer_records/history-test", { assignmentId: assignment(rep), officerUid: rep, recordId: "classified-complaint-id",
    recordTitle: "Private complaint title", module: "Complaints", action: "Resolved", createdAtMs: f.now });
  f.records.set("officer_records/history-duplicate", { ...f.records.get("officer_records/history-test") });
  f.records.set("officer_records/history-draft", { assignmentId: assignment(rep), officerUid: rep,
    recordId: "private-draft", module: "Bulletin Board", action: "Draft saved", createdAtMs: f.now });
  const historical = { kind: "officer", term, ownerUid: rep, status: "published", title: "Historical officer accomplishment",
    disclosure: { kind: "officer", title: "Historical officer accomplishment", publicationDateMs: f.now } };
  f.records.set("governance_records/retired-officer-record", historical);
  await assert.rejects(act(rep, "recordSave", draft("officer")), invalid);
  for (const command of ["recordSubmit", "recordApprove", "recordReturn", "recordPublish"])
    await assert.rejects(act(president, command, { id: "retired-officer-record" }), denied);
  await assert.rejects(act(secretary, "recordConsolidate", { id: "retired-officer-record" }), invalid);
  await assert.rejects(read(rep, "attachment", { id: "retired-officer-record" }), denied);
  assert(!Object.hasOwn(await read(rep, "personal"), "accomplishments"));
  assert(!(await read(president, "workspace")).records.some(row => row.kind === "officer"));
  assert(!(await read("student")).records.some(row => row.kind === "officer"));
  assert.deepEqual(f.records.get("governance_records/retired-officer-record"), historical);
});

test("November report, Manila cutoff, correction revisions and weighted December totals", async () => {
  const f = await governanceFixture();
  const { act, read, president, secretary, rep, pio } = f;
  const november = "2026-11";
  const december = "2026-12";
  const ids = [];
  const current = month => read(pio, "attendance-preview", { month });
  const published = month => read("student", "public", { term, month }).then(data => data.attendance);
  for (const [day, index] of [4, 11, 18, 25].map((day, index) => [day, index])) {
    moveTo(f, `2026-11-${String(day).padStart(2, "0")}T10:00:00+08:00`);
    const id = await meeting(f, undefined, { date: `2026-11-${String(day).padStart(2, "0")}`, title: "November meeting " + day,
      meetingType: MEETING_TYPES[[1, 0, 2, 0][index]] });
    ids.push(id);
    await conduct(f, id, index === 1 ? { [rep]: ABSENT[0] } : index === 3 ? { [rep]: ABSENT[1] } : {});
    if (index !== 3) await approveMeeting(f, id);
  }
  const inProgress = await current(november);
  assert.equal(inProgress.state, "in-progress");
  assert.equal(inProgress.pending, 1);
  assert.equal(inProgress.canPublish, false);
  moveTo(f, "2026-11-30T15:59:59.999Z");
  await assert.rejects(publishMonth(f, november), wrongState);
  f.advance(1);
  assert.equal((await current(november)).state, "pending-approvals");
  await assert.rejects(publishMonth(f, november), wrongState);
  await approveMeeting(f, ids[3]);
  const preview = await current(november);
  assert.equal(preview.state, "ready");
  assert.equal(preview.report.required, 6);
  assert.equal(preview.report.attended, 4);
  assert.equal(preview.report.rate.toFixed(2), "66.67");
  assert.equal(preview.report.officers.find(row => row.position === "USC Representative").rate, 0);
  assert.equal((await read(rep, "personal")).months[0].rate, 0);
  assert.equal((await read(president, "workspace")).summaries.attended, 10);
  assert.equal((await read(secretary, "attendance-preview", { month: november })).canPublish, false);
  assert.equal((await published(november)).rate, null);
  for (const uid of ["student", rep]) {
    for (const view of ["attendance-preview", "attendance-publications", "attendance-history"])
      await assert.rejects(read(uid, view, { month: november }), denied);
  }
  const payload = { month: november, previewToken: preview.previewToken };
  for (const uid of [president, secretary, rep, "student"])
    await assert.rejects(act(uid, "monthlyAttendancePublish", payload), denied);
  const attempts = await Promise.allSettled([act(pio, "monthlyAttendancePublish", payload), act(pio, "monthlyAttendancePublish", payload)]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(attempts.find(result => result.status === "rejected").reason.code, wrongState.code);
  assert.equal((await published(november)).cutoff, "2026-11-30");
  assert.equal((await published(november)).attended, 4);
  assert.doesNotMatch(JSON.stringify(await published(november)), /confidential|absenceReason|assignmentId|publishedBy|sourceRevision/i);

  const { id: correction } = await act(rep, "meetingCorrectionRequest", {
    id: ids[1], operationId: randomUUID(), reason: "Confidential justification.",
  });
  await act(president, "correctionApprove", { id: correction, status: "Present", reason: "Confidential adjudication." });
  const revision = await current(november);
  assert.equal(revision.state, "revision-required");
  assert.equal(revision.report.rate.toFixed(2), "83.33");
  assert.equal((await read(rep, "personal")).totals.rate, 50);
  assert.equal((await published(november)).attended, 4);
  await assert.rejects(act(pio, "monthlyAttendancePublish", payload), wrongState);
  await act(pio, "monthlyAttendancePublish", { month: november, previewToken: revision.previewToken });
  const old = await read(pio, "attendance-publications", { month: november, version: 1 });
  const revisions = await read(pio, "attendance-publications", { month: november });
  assert.equal(old.report.attended, 4);
  assert.deepEqual(revisions.versions.map(row => row.version), [2, 1]);
  assert.equal((await published(november)).attended, 5);
  assert.equal((await read("student", "public", { month: november, version: 1 })).attendance.attended, 5);

  for (const day of [9, 16]) {
    const date = `2026-12-${String(day).padStart(2, "0")}`;
    moveTo(f, date + "T09:00:00+08:00");
    const id = await meeting(f, undefined, { date });
    await conduct(f, id);
    await approveMeeting(f, id);
  }
  assert.equal((await published()).attended, 5);
  moveTo(f, "2027-01-01T00:00:00+08:00");
  await publishMonth(f, december);
  const overall = await published();
  assert.equal(overall.publishedMeetings, 4);
  assert.deepEqual(Object.keys(overall).sort(), ["attended", "cutoff", "month", "officers", "publishedMeetings", "rate", "term"]);
  assert(overall.officers.every(row => Object.keys(row).sort().join(",") === "attended,name,position,rate"));
  assert.equal(overall.attended, 11);
  assert.equal(overall.rate.toFixed(2), "91.67");
  assert.equal(overall.cutoff, "2026-12-31");
  assert.equal((await published(november)).publishedMeetings, 2);
  assert.equal((await current("2026-10")).state, "no-meetings");
  await assert.rejects(publishMonth(f, "2026-10"), wrongState);
});

test("legacy publications stay stable, cancelled meetings and former assignments are excluded", async () => {
  const f = await governanceFixture();
  const { act, read, president, secretary, pio, rep } = f;
  const first = await meeting(f);
  const second = await meeting(f, ["another-rep"], { title: "Representative-only meeting" });
  await conduct(f, first, { [rep]: ABSENT[1] });
  await approveMeeting(f, first);
  await conduct(f, second);
  await approveMeeting(f, second);
  const former = await meeting(f, [pio, secretary], { date: "2026-11-29" });
  await conduct(f, former);
  await approveMeeting(f, former);
  // Simulate an older approval which was recorded before service eligibility was saved on each roster row.
  for (const row of f.records.get("governance_meetings/" + former).roster) delete row.includedInAttendance;
  const future = f.records.get("officer_assignments/" + assignment(pio));
  const priorStart = future.startsAtMs;
  future.startsAtMs = Date.parse("2026-11-30T08:00:00+08:00");
  const priorReport = await read(president, "attendance-preview", { month: "2026-11" });
  assert.equal(priorReport.report.meetings.find(row => row.id === former).required, 1);
  future.startsAtMs = priorStart;
  f.records.get("governance_meetings/" + former).roster.find(row => row.uid === pio).includedInAttendance = false;
  await assert.rejects(meeting(f, undefined, { date: "2026-05-31" }), wrongState);
  const cancelled = await meeting(f, undefined, { date: "2026-11-30" });
  await act(secretary, "meetingCancel", { id: cancelled, reason: "Cancelled by the council." });
  await assert.rejects(act(secretary, "meetingOpen", { id: cancelled }), wrongState);
  const source = f.records.get("governance_meetings/" + first);
  const { title, date, meetingType } = source;
  source.hasDisclosure = true;
  source.disclosure = { id: first, title, date, term, meetingType, roster: source.roster.map(({ assignmentId, name, position, status }) =>
    ({ assignmentId, name, position, status: status === ABSENT[1] ? "Absent" : "Present" })) };
  const legacy = (await read("student")).attendance;
  assert.equal(legacy.publishedMeetings, 1);
  assert.equal(legacy.cutoff, "2026-11-30");

  const change = await act(rep, "meetingCorrectionRequest", { id: first, operationId: randomUUID(), reason: "Clerical error." });
  await act(president, "correctionApprove", { id: change.id, status: "Present", reason: "Verified evidence." });
  assert.equal((await read("student")).attendance.attended, 2);
  moveTo(f, "2026-12-01T00:00:00+08:00");
  await publishMonth(f, "2026-11");
  const result = (await read("student")).attendance;
  assert.equal(result.attended, 5);
  assert.equal(result.publishedMeetings, 3);
  assert.equal(result.officers.filter(row => row.position === "USC Representative").length, 2);
  assert.equal(source.disclosure.roster.at(-1).status, "Absent");
});

test("constitutional monitoring spans Manila reporting months without publication", async () => {
  const f = await governanceFixture();
  for (const date of ["2026-11-11", "2026-11-25", "2026-12-09"]) {
    moveTo(f, date + "T09:00:00+08:00");
    const id = await meeting(f, [f.rep], { date });
    await conduct(f, id, { [f.rep]: ABSENT[1] });
    await approveMeeting(f, id);
  }
  const state = await f.read(f.president, "workspace");
  assert.equal(state.alerts[0].streak, 3);
  assert.equal(state.alerts[0].date, "2026-12-09");
  assert.equal(state.summaries.required, 3);
  assert.equal((await f.read("student")).attendance.rate, null);
  await meeting(f, [f.rep], { date: "2026-12-02" });
  assert.equal((await f.read(f.president, "workspace")).alerts.length, 0);

});


test("regular meeting creation validates and locks all date-eligible assignments", async () => {
  const f = await governanceFixture();
  const fields = { operationId: randomUUID(), title: "Regular Council Meeting", venue: "Council Hall", date: "2026-11-21", time: "08:00" };
  await assert.rejects(f.act(f.secretary, "meetingCreate", { ...fields, required: [assignment(f.rep)] }), invalid);
  await assert.rejects(f.act(f.secretary, "meetingCreate", { ...fields, meetingType: MEETING_TYPES[1] }), invalid);
  await assert.rejects(f.read(f.rep, "meeting-roster", fields), denied);
  const presidentAssignment = f.records.get("officer_assignments/" + assignment(f.president));
  const appointmentName = presidentAssignment.officerName;
  presidentAssignment.officerName = "president-username";
  const presidentStudentId = f.records.get("users/" + f.president).studentId;
  const school = f.records.get("school_accounts/" + presidentStudentId);
  f.records.set("school_accounts/" + presidentStudentId, { ...school, uid: f.president, fullName: "Verified Council President" });
  const { officers } = await f.read(f.secretary, "meeting-roster", fields);
  assert.deepEqual(officers[0], { name: "Verified Council President", position: "President" });
  assert.deepEqual(officers.map(row => row.position), ["President", "Executive Secretary", "Public Information Officer", "USC Representative", "USC Representative"]);
  assert.equal(officers.length, 5);
  assert.equal(officers.filter(row => row.position === "USC Representative").length, 2);
  const { id } = await f.act(f.secretary, "meetingCreate", fields);
  const ref = "governance_meetings/" + id;
  assert.equal(f.records.get(ref).roster.length, 5);
  assert.equal(f.records.get(ref).roster.find(row => row.uid === f.president).name, "president-username");
  presidentAssignment.officerName = appointmentName;
  const departing = f.records.get("officer_assignments/" + assignment("another-rep"));
  departing.actualEndsAtMs = Date.parse("2026-11-20T00:00:00+08:00");
  await f.act(f.secretary, "meetingOpen", { id });
  const locked = f.records.get(ref);
  assert.equal(locked.requiredUids.length, 4);
  assert.equal(locked.rosterLockedAtMs, f.now);
  departing.actualEndsAtMs = null;
  await conductClosed();
  assert.deepEqual(f.records.get(ref).requiredUids, locked.requiredUids);
  assert.equal(f.records.get(ref).roster.filter(row => row.includedInAttendance).length, 4);

  async function conductClosed() {
    for (const uid of locked.requiredUids) await scan(f, id, uid === f.secretary ? f.president : f.secretary, uid);
    await f.act(f.secretary, "meetingClose", { id });
    await approveMeeting(f, id);
  }
});
