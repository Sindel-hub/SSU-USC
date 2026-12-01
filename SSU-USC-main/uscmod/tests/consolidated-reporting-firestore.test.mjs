import test from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Query, Timestamp } from "firebase-admin/firestore";
import { createAuthorization } from "../server/authorization.cjs";
import { createOfficerHistory } from "../server/officer-history.cjs";
import { createConsolidatedReportingHandler } from "../server/consolidated-reporting.cjs";
import { createOfficerModuleHandlers } from "../server/officer-modules.cjs";
import { midnight } from "../shared/consolidated-reporting-model.mjs";

test("centralized reports enforce scope, combine activity sources and preserve immutable revisions", {
  skip: !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || ""),
}, async t => {
  const app = initializeApp({ projectId: "demo-consolidated-" + Date.now().toString().slice(-8) }, "consolidated-reporting-test");
  const db = getFirestore(app);
  const get = Query.prototype.get;
  let indexFailures = 0, failAudit = false;
  t.mock.method(Query.prototype, "get", function () {
    const { collectionId, filters, fieldOrders } = this._queryOptions;
    if (failAudit && collectionId === "officer_records") {
      return Promise.reject(Object.assign(new Error("Synthetic unavailable query"), { code: 14 }));
    }
    if (filters.length > 1 && fieldOrders.length > 1 &&
        ["complaints", "officer_records", "governance_meetings", "governance_records", "governance_attendance_months"].includes(collectionId)) {
      indexFailures++;
      return Promise.reject(Object.assign(new Error("The query requires an index"), { code: 9 }));
    }
    return get.call(this);
  });
  const date = midnight("2026-11-20"), clock = () => midnight("2026-12-04");
  const { requireActiveRole } = createAuthorization({ db, clock });
  const history = createOfficerHistory({ db, clock });
  const { officerModuleAction } = createOfficerModuleHandlers({ db, history, requireActiveRole, Timestamp, clock });
  const handle = createConsolidatedReportingHandler({ db, history, requireActiveRole, clock });
  const id = String(Date.now());
  const admin = "admin-" + id;
  const president = "president-" + id;
  const december = midnight("2026-12-01");
  const pio = "pio-" + id;
  const rep = "rep-" + id;
  const term = "2026-2027";
  const call = (data, uid = admin, role = "admin") => handle({ auth: { uid, token: { role, email_verified: true } }, data });
  const event = { title: "Synthetic Event", eventDate: "2026-11-20", status: "Completed", completedAtMs: date + 100, timeOutClosesAtMs: date + 1000 };
  try {
    const batch = db.batch();
    batch.set(db.doc("users/" + admin), { role:"admin", accountStatus:"approved", isActive:true });
    const presidentPermissions = ["dashboard.view", "organization.view", "reports.generate", "complaints.report", "complaints.view", "bulletin.manage", "programs.manage"];
    batch.set(db.doc("users/" + president), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"President",
      officerAssignmentId:president, officerPermissionSource:"custom", officerPermissions:presidentPermissions });
    batch.set(db.doc("officer_assignments/" + president), { officerUid:president, status:"active", termPolicy:"until-turnover",
      startsAtMs:midnight("2026-08-01"), administration:term, position:"President", officerName:"Synthetic President", department:"", permissions:presidentPermissions });
    batch.set(db.doc("governance_meetings/" + id), { term, status:"approved", title:"Test Council Meeting", date:"2026-12-01",
      startsAtMs:december + 28800000, approvedAtMs:december + 36000000,
      roster:["Present","Late","Notified Absence"].map((status, i) => ({ uid:"officer-" + i,
        assignmentId:"assignment-" + i, name:"Test officer " + i, status, includedInAttendance:true })) });
    batch.set(db.doc("programs/schedule-" + id), { title:"Scheduled completion", status:"Published", eventDate:"2026-12-01", startTime:"08:00", endTime:"17:00" });
    batch.set(db.doc("complaints/updated-" + id), { status:"Resolved", college:"CAS", createdAt:Timestamp.fromMillis(december),
      updatedAt:Timestamp.fromMillis(december + 500), resolvedAt:Timestamp.fromMillis(december + 500), resolutionOutcome:"resolved" });
    batch.set(db.doc("users/" + pio), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"Public Information Officer" });
    batch.set(db.doc("users/" + rep), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"USC Representative", officerAssignmentId:rep, officerPermissionSource:"custom",
      officerPermissions:["dashboard.view", "organization.view", "complaints.view"] });
    batch.set(db.doc("officer_assignments/" + rep), { officerUid:rep, status:"active", termPolicy:"until-turnover", startsAtMs:midnight("2026-08-01"),
      administration:term, position:"USC Representative", department:"CAS", permissions:["dashboard.view", "organization.view", "complaints.view"] });
    for (const source of ["events", "programs"]) {
      batch.set(db.doc(source + "/" + id), source === "events" ? event : {
        title:event.title, archivedEventDate:event.eventDate, status:"Archived", completedAtMs:event.completedAtMs, timeOutClosesAtMs:event.timeOutClosesAtMs,
      });
      batch.set(db.doc(source + "/" + id + "/registrations/student"), { registeredAtMs: date - 100,
        timeInAtMs: date, timeOutAtMs: date + 50, academicSnapshot: { studentId:"0001", college:"CAS", fullName:"Synthetic Student" } });
    }
    batch.set(db.doc("events/private-" + id), { title:"Confidential draft", status:"Draft", eventDate:"2026-11-20" });
    batch.set(db.doc("complaints/" + id), { status:"Submitted", studentDepartment:"CAS", createdAt:Timestamp.fromMillis(date),
      description:"Confidential case", studentId:"private-id" });
    batch.set(db.doc("governance_records/accomplishment-" + id), { status:"approved", kind:"council",
      title:"Verified outcome", date:"2026-11-20", approvedAtMs:midnight("2026-12-02") });
    batch.set(db.doc("needs_assessment_surveys/" + id), { title:"Closed survey", status:"closed", responseCount:12 });
    batch.set(db.doc("needs_assessment_surveys/scheduled-" + id), { title:"Scheduled close only", status:"published", closesAt:date });
    batch.set(db.doc("officer_records/survey-" + id), { module:"Needs Assessment", action:"Survey close", recordId:id, createdAtMs:date });
    for (const owner of [rep, pio]) {
      batch.set(db.doc("governance_records/contribution-" + owner), { status:"approved", kind:"officer", term, ownerUid:owner, assignmentId:owner,
        title:owner === rep ? "Own verified contribution" : "Other private contribution", date:"2026-11-20", approvedAtMs:date + 200 });
    }
    batch.set(db.doc("complaints/outside-" + id), { status:"Submitted", studentDepartment:"COE", createdAt:Timestamp.fromMillis(date) });
    await batch.commit();
    const filters = { type:"general", month:"2026-11" };
    const preview = await call({ action:"preview", filters });
    assert.equal(preview.report.participation.totals.completed, 2);
    assert.equal(preview.report.participation.totals.uniqueAttending, 1);
    assert.equal(preview.report.council.totals.council, 1);
    assert.deepEqual(preview.report.council.surveys, [{ title:"Closed survey", date, basis:"Recorded close", responses:12 }]);
    assert(!JSON.stringify(preview).includes("Confidential"));
    assert.equal(preview.report.participation.details.length, 0);
    await assert.rejects(call({ action:"preview", filters:{ type:"complaints" } }, pio, "officer"), { code:"permission-denied" });
    await assert.rejects(call({ action:"preview", filters }, admin, "student"), { code:"permission-denied" });
    const summary = await call({ action:"preview", filters:{ type:"participation", month:"2026-11" } }, rep, "officer");
    assert.equal(summary.report.participation.details.length, 0);
    const representative = (await call({ action:"preview", filters }, rep, "officer")).report;
    assert.deepEqual(representative.council.records.map(row => row.title), ["Own verified contribution"]);
    assert.deepEqual(representative.complaints.departments.map(row => row.department), ["CAS"]);
    assert.equal(representative.complaints.details.length, 0);
    await assert.rejects(call({ action:"save", filters, signature:preview.signature }, rep, "officer"), { code:"permission-denied" });
    const decemberFilters = { type:"general", month:"2026-12" };
    const live = (await call({ action:"preview", filters:decemberFilters }, president, "officer")).report;
    assert.equal(live.participation.catalog[0].basis, "Awaiting officer confirmation");
    assert.equal(live.participation.catalog[0].status, "Awaiting completion");
    assert.equal(live.participation.totals.awaitingCompletion, 1);
    assert.equal(live.participation.totals.programs, 0);
    assert.equal(live.council.totals.attendance.required, 3);
    assert.equal(live.council.totals.attendance.attended, 2);
    assert.equal(live.council.totals.attendance.rate.toFixed(2), "66.67");
    assert.equal(live.complaints.currentSummary.total, 3);
    assert.equal(live.complaints.counts.Resolved, 1);
    assert.equal(live.complaints.totals.ending, null);
    assert(indexFailures > 0);
    await officerModuleAction({ auth:{ uid:president, token:{ role:"officer" } }, data:{
      module:"programs", action:"complete", recordId:"schedule-" + id, operationId:"complete-" + id,
    } });
    const confirmed = (await call({ action:"preview", filters:decemberFilters }, president, "officer")).report.participation;
    assert.equal(confirmed.totals.programs, 1);
    assert.equal(confirmed.catalog[0].status, "Completed");
    failAudit = true;
    const complaintFilters = { type:"complaints", month:"2026-12" };
    const available = await call({ action:"preview", filters:complaintFilters }, president, "officer");
    assert(available.canSave);
    const snapshot = await call({ action:"save", filters:complaintFilters, signature:available.signature }, president, "officer");
    const exported = await call({ action:"download", id:snapshot.id }, president, "officer");
    assert.equal(exported.report.complaints.currentSummary.total, 3);
    const partial = await call({ action:"preview", filters:decemberFilters }, president, "officer");
    assert.equal(partial.report.council.totals.attendance.attended, 2);
    assert.equal(partial.report.council.totals.surveys, null);
    failAudit = false;
    assert(preview.canFinalize, preview.report.limits.join("; "));
    const saved = await call({ action:"save", filters, signature:preview.signature, finalize:true });
    assert.equal(saved.metadata.version, 1);
    const repeated = await call({ action:"save", filters, signature:preview.signature, finalize:true });
    assert.equal(repeated.id, saved.id);
    await assert.rejects(call({ action:"download", id:saved.id }, pio, "officer"), { code:"permission-denied" });
    await db.doc("governance_records/late-" + id).set({ status:"approved", kind:"council", title:"Late approval",
      date:"2026-11-24", approvedAtMs:midnight("2026-12-03") });
    const changed = await call({ action:"preview", filters });
    assert.equal(changed.reportStatus, "Revision Required");
    await assert.rejects(call({ action:"save", filters, signature:preview.signature, finalize:true }), { code:"failed-precondition" });
    const revised = await call({ action:"save", filters, signature:changed.signature, finalize:true, reason:"Late approval" });
    assert.equal(revised.metadata.status, "Revised");
    assert.equal((await call({ action:"download", id:saved.id })).report.council.totals.council, 1);
    assert.equal((await call({ action:"download", id:revised.id })).report.council.totals.council, 2);
    await db.doc("users/" + admin).update({ isActive:false });
    await assert.rejects(call({ action:"download", id:saved.id }), { code:"permission-denied" });
  } finally {
    await deleteApp(app);
  }
});
