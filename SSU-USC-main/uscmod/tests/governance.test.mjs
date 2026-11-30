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
  const { id } = await f.act(f.secretary, "meetingCreate", {
    operationId: randomUUID(), title: "Synthetic council meeting", venue: "Test training room", date: "2026-11-21", time: "08:00",
    meetingType: MEETING_TYPES[0], required: roster.map(assignment), ...additions,
  });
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
  await assert.rejects(act(pio, "meetingPublish", { id }), wrongState);
  await approveMeeting(f, id);
  assert.equal((await read("student")).attendance.rate, null);
  assert.equal((await read(rep, "personal")).totals.rate, 0);
  assert.equal((await read("another-rep", "personal")).totals.rate, null);
  const preview = JSON.stringify(await read(pio, "workspace"));
  assert.doesNotMatch(preview, /Private|recordedBy|assignmentId|absenceReason|studentId|scanConfirmations/);
  await act(pio, "meetingPublish", { id });
  const details = (await read("student", "public", { term })).attendance;
  assert.equal(details.required, 3);
  assert.equal(details.attended, 1);
  assert.ok(Math.abs(details.rate - 100 / 3) < 0.0001);
  assert.doesNotMatch(JSON.stringify(details), /Private|uid|roster|absenceReason|Unnotified|Notified/);
  assert.equal((await read("student", "public", { term: "2025–2026" })).attendance.rate, null);

  const { id: correction } = await act(rep, "meetingCorrectionRequest", { id, operationId: randomUUID(), reason: "Private correction reason." });
  await assert.rejects(act(rep, "meetingCorrectionRequest", { id, operationId: randomUUID(), reason: "Repeated request." }), wrongState);
  const fix = { id: correction, status: "Present", reason: "Verified evidence." };
  await assert.rejects(act(rep, "correctionApprove", fix), denied);
  await assert.rejects(act(pio, "correctionApprove", fix), denied);
  await act(president, "correctionApprove", fix);
  assert.equal((await read(rep, "personal")).totals.attended, 1);
  assert.equal((await read("student")).attendance.attended, 1);
  await act(pio, "meetingPublish", { id });
  assert.equal((await read("student")).attendance.attended, 2);
  const corrected = f.records.get("governance_corrections/" + correction);
  assert.equal(corrected.original.status, "Unnotified Absence");
  assert.equal(corrected.corrected.status, "Present");
  assert.equal(corrected.ownerUid, rep);
  assert.equal(corrected.reviewedBy, president);
  assert.ok(corrected.requestedAtMs && corrected.reviewedAtMs);
  assert.deepEqual((await read(rep, "personal")).evidenceMeetings.map(row => row.id), [id]);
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
  const input = draft("council", { event: { id: "assembly", source: "events" }, contributions: "Officers planned the assembly." });
  await assert.rejects(act(rep, "recordSave", input), denied);
  await assert.rejects(act("student", "recordSave", input), denied);
  await assert.rejects(act(secretary, "recordSave", { ...input, event: { id: "service", source: "programs" } }), wrongState);
  const { id } = await act(secretary, "recordSave", input);
  assert.equal((await act(secretary, "recordSave", input)).id, id);
  await assert.rejects(act(secretary, "recordSave", { ...input, operationId: randomUUID() }), duplicate);
  await assert.rejects(act(pio, "recordPublish", { id }), wrongState);
  await act(secretary, "recordSubmit", { id });
  await act(president, "recordReturn", { id, reason: "Confirm outcome." });
  await act(secretary, "recordSave", { ...input, id, outcome: "The report records the confirmed outcome." });
  await act(secretary, "recordSubmit", { id });
  await act(president, "recordApprove", { id });
  assert.equal((await read("student")).records.length, 0);
  assert.equal((await read(pio, "workspace")).records[0].activity.registered, 2);
  await assert.rejects(act(president, "recordPublish", { id }), denied);
  await act(pio, "recordPublish", { id });
  const [published] = (await read("student")).records;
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
  const attributed = (await read(rep, "personal")).activity;
  assert.equal(attributed.length, 1);
  assert.equal(attributed[0].title, "");
  await assert.rejects(act(pio, "recordSave", draft("officer", { historyId: attributed[0].id })), denied);
  const { id: linked } = await act(rep, "recordSave", draft("officer", { historyId: attributed[0].id }));
  await act(rep, "recordSubmit", { id: linked });
  await assert.rejects(act(president, "recordApprove", { id: linked }), wrongState);
  await act(secretary, "recordConsolidate", { id: linked });
  await act(president, "recordApprove", { id: linked });
  await act(pio, "recordPublish", { id: linked });
  assert.doesNotMatch(JSON.stringify((await read("student")).records), /classified-complaint-id|Private complaint title|history-test|assignmentId/);

  const { id: external } = await act(president, "recordSave", draft("officer", { title: "External council consultation" }));
  await assert.rejects(act(president, "recordSubmit", { id: external }), wrongState);
  await act(president, "recordSave", draft("officer", { id: external, title: "External council consultation", attachment: file }));
  await assert.rejects(act(rep, "recordSave", draft("officer", { id: external })), denied);
  await act(president, "recordSubmit", { id: external });
  await act(secretary, "recordConsolidate", { id: external });
  await assert.rejects(act(president, "recordApprove", { id: external }), denied);
  await assert.rejects(act(rep, "recordApprove", { id: external }), denied);
  f.records.set("governance_reviewer_authorizations/" + external, { active: true, scope: "officer-accomplishment",
    reviewerAssignmentId: assignment(rep), term, councilAuthorization: "Independent council review fixture" });
  assert.equal((await read(rep, "workspace")).delegated[0].id, external);
  await act(rep, "recordApprove", { id: external });
  await act(pio, "recordPublish", { id: external });
  await assert.rejects(read("student", "attachment", { id: external }), denied);
  assert.doesNotMatch(JSON.stringify((await read("student")).records), /Independent council review fixture|base64|attachmentName/);
  const representativeAccess = await read("another-rep", "workspace");
  assert.deepEqual(representativeAccess.meetings, []);
  assert.deepEqual(representativeAccess.records, []);
  assert.deepEqual(representativeAccess.delegated, []);
});
