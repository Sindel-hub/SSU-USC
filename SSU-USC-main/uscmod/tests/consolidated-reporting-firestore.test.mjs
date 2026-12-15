import test from "node:test";
import assert from "node:assert/strict";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Query, Timestamp } from "firebase-admin/firestore";
import { createAuthorization } from "../server/authorization.cjs";
import { createOfficerHistory } from "../server/officer-history.cjs";
import { createConsolidatedReportingHandler } from "../server/consolidated-reporting.cjs";
import { createGovernanceHandlers } from "../server/governance.cjs";
import { createOfficerModuleHandlers } from "../server/officer-modules.cjs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createManagementHTTPHandler } from "../server/http.cjs";
import { writeNarrativePdf } from "../shared/reporting-documents.js";
import { consolidatedNarrative, consolidatedWorkbook } from "../shared/consolidated-reporting-export.mjs";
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
  const { governanceAction } = createGovernanceHandlers({ db, history, requireActiveRole, clock });
  const handle = createConsolidatedReportingHandler({ db, history, requireActiveRole, clock });
  const id = String(Date.now());
  const admin = "admin-" + id;
  const president = "president-" + id;
  const noAssignment = "unassigned-" + id, expired = "expired-" + id, student = "student-" + id;
  const evidenceUsers = new Map();
  const permissionEvidence = [];
  const december = midnight("2026-12-01");
  const pio = "pio-" + id;
  const rep = "rep-" + id;
  const term = "2026-2027";
  const call = (data, uid = admin, role = "admin") => handle({ auth: { uid, token: { role, email_verified: true } }, data });
  const endpoint = createManagementHTTPHandler({
    hosted: false, log() {},
    getRuntime: () => ({
      settings: { allowedOrigins: new Set() },
      handlers: { consolidatedReport: handle },
      verifyIdToken: async token => {
        const identity = evidenceUsers.get(token);
        if (!identity) throw new Error("Unknown test identity");
        return identity;
      },
    }),
  });
  async function httpRequest(account, data, expected) {
    const { uid, role, label, assignment } = account;
    evidenceUsers.set(uid, { uid, role, email_verified: true });
    const response = { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
    await endpoint({ method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + uid },
      body: { action: "consolidatedReport", data } }, response);
    assert.equal(response.statusCode, expected, JSON.stringify(response.body.error));
    if (expected !== 200) assert.deepEqual(Object.keys(response.body), ["error"]);
    permissionEvidence.push({ role: label, assignment, operation: data.finalize ? "finalize or revise" : data.action,
      expected, status: response.statusCode, returnedData: Boolean(response.body.data), sensitive: Boolean(
        response.body.data?.report?.participation?.details?.length || response.body.data?.report?.complaints?.details?.length ||
        response.body.data?.report?.council?.meetings?.length), result: "Pass" });
    return response.body.data;
  }
  const presidentAccount = { uid: president, role: "officer", label: "President", assignment: "Active" };
  const event = { title: "Synthetic Event", venue: "Activity Hall", eventDate: "2026-11-20", status: "Completed", completedAtMs: date + 100, timeOutClosesAtMs: date + 1000 };
  try {
    const batch = db.batch();
    batch.set(db.doc("users/" + admin), { role:"admin", fullName:"Synthetic Reviewer", accountStatus:"approved", isActive:true });
    const presidentPermissions = ["dashboard.view", "organization.view", "reports.generate", "complaints.report", "complaints.view", "bulletin.manage", "programs.manage"];
    batch.set(db.doc("users/" + president), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"President",
      officerAssignmentId:president, officerPermissionSource:"custom", officerPermissions:presidentPermissions });
    batch.set(db.doc("officer_assignments/" + president), { officerUid:president, status:"active", termPolicy:"until-turnover",
      startsAtMs:midnight("2026-08-01"), administration:term, position:"President", officerName:"Synthetic President", department:"", permissions:presidentPermissions });
    for (const [uid, assignmentId] of [[noAssignment, null], [expired, expired]]) {
      batch.set(db.doc("users/" + uid), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"President",
        officerAssignmentId:assignmentId, officerPermissionSource:"custom", officerPermissions:presidentPermissions });
    }
    batch.set(db.doc("officer_assignments/" + expired), { officerUid:expired, status:"completed",
      actualEndsAtMs:december, startsAtMs:date - 10000, administration:term, position:"President", permissions:presidentPermissions });
    batch.set(db.doc("users/" + student), { role:"student", accountStatus:"approved", isActive:true });
    batch.set(db.doc("users/student"), { role:"student", accountStatus:"approved", isActive:true });
    batch.set(db.doc("governance_meetings/nov-" + id), { term, status:"approved", meetingType:"Regular Council Meeting", title:"November test meeting", date:"2026-11-20",
      startsAtMs:date + 28800000, approvedAtMs:date + 36000000,
      roster:["Present","Late","Notified Absence"].map((status, i) => ({ uid:"officer-" + i,
        assignmentId:"assignment-" + i, name:"Test officer " + i, position:["President", "Executive Secretary", "USC Representative"][i], status, includedInAttendance:true })) });
    batch.set(db.doc("governance_meetings/" + id), { term, status:"approved", meetingType:"Regular Council Meeting", title:"Test Council Meeting", date:"2026-12-01",
      startsAtMs:december + 28800000, approvedAtMs:december + 36000000,
      roster:["Present","Late","Notified Absence"].map((status, i) => ({ uid:"officer-" + i,
        assignmentId:"assignment-" + i, name:"Test officer " + i, position:["President", "Executive Secretary", "USC Representative"][i], status, includedInAttendance:true })) });
    batch.set(db.doc("governance_meetings/non-regular-" + id), {
      term, status:"approved", meetingType:"Special Council Meeting", title:"Legacy special meeting", date:"2026-11-20",
      startsAtMs:date + 28800000, approvedAtMs:date + 36000000,
      roster:[{ uid:"officer-0", assignmentId:"assignment-0", name:"Test officer 0", status:"Present", includedInAttendance:true }],
    });
    batch.set(db.doc("programs/schedule-" + id), { title:"Scheduled completion", status:"Published", eventDate:"2026-12-01", startTime:"08:00", endTime:"17:00" });
    for (const [name, status, eventDate] of [["upcoming","Published","2026-12-15"], ["ongoing","Published","2026-12-04"],
      ["draft","Draft","2026-12-01"], ["cancelled","Cancelled","2026-12-01"]]) {
      const path = "events/" + name + "-" + id;
      batch.set(db.doc(path), { title:name, status, eventDate });
      batch.set(db.doc(path + "/registrations/student"), { registeredAtMs:december + 50,
        timeInAtMs:december + 100, timeOutAtMs:december + 150 });
    }
    batch.set(db.doc("programs/schedule-" + id + "/registrations/student"), { registeredAtMs:december + 50,
      timeInAtMs:december + 100, timeOutAtMs:december + 150, academicSnapshot:{ studentId:"0001" } });
    batch.set(db.doc("complaints/updated-" + id), { status:"Resolved", college:"CAS", category:"Facilities", subject:"=Synthetic subject", complaintRef:"CASE-1",
      thread:[{ by:"Officer", kind:"feedback", message:"Repair completed", at:Timestamp.fromMillis(december + 450) },
        { by:"Student", message:"Private text", at:Timestamp.fromMillis(december) }], createdAt:Timestamp.fromMillis(december),
      updatedAt:Timestamp.fromMillis(december + 500), resolvedAt:Timestamp.fromMillis(december + 500), resolutionOutcome:"resolved" });
    batch.set(db.doc("users/" + pio), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"Public Information Officer" });
    batch.set(db.doc("users/" + rep), { role:"officer", accountStatus:"approved", isActive:true, officePosition:"USC Representative", officerAssignmentId:rep, officerPermissionSource:"custom",
      officerPermissions:["dashboard.view", "organization.view", "complaints.view"] });
    batch.set(db.doc("officer_assignments/" + rep), { officerUid:rep, status:"active", termPolicy:"until-turnover", startsAtMs:midnight("2026-08-01"),
      administration:term, position:"USC Representative", department:"CAS", permissions:["dashboard.view", "organization.view", "complaints.view"] });
    for (const source of ["events", "programs"]) {
      batch.set(db.doc(source + "/" + id), source === "events" ? event : {
        title:"Synthetic Program", venue:"Learning Center", archivedEventDate:event.eventDate, status:"Archived", completedAtMs:event.completedAtMs, timeOutClosesAtMs:event.timeOutClosesAtMs,
      });
      batch.set(db.doc(source + "/" + id + "/registrations/student"), { registeredAtMs: date - 100,
        timeInAtMs: date, timeOutAtMs: date + 50, academicSnapshot: { studentId:"0001", college:"CAS", program:"BS Psychology", yearLevel:"2nd Year", section:"A", fullName:"Synthetic Student" } });
    }
    batch.set(db.doc("events/" + id + "/registrations/duplicate-" + id), { studentUid:"student",
      registeredAtMs:date - 100, timeInAtMs:date, timeOutAtMs:date + 50 });
    batch.set(db.doc("programs/" + id + "/registrations/legacy-copy-" + id), { uid:"student",
      registeredAtMs:date - 100, timeInAtMs:date, timeOutAtMs:date + 50 });
    batch.set(db.doc("events/" + id + "/registrations/check-in-" + id), { studentUid:"another-student",
      academicSnapshot:{ studentId:"0002", fullName:"Example Student", college:"COED", program:"Elementary Education", yearLevel:"3rd Year" },
      schemaVersion:1, registeredAtMs:date - 100, timeInAtMs:date });
    batch.set(db.doc("programs/" + id + "/registrations/absent-" + id), { studentUid:"another-student",
      academicSnapshot:{ studentId:"0002", fullName:"Example Student", college:"COED", program:"Elementary Education", yearLevel:"3rd Year" },
      schemaVersion:1, registeredAtMs:date - 100 });
    batch.set(db.doc("events/private-" + id), { title:"Confidential draft", status:"Draft", eventDate:"2026-11-20" });
    batch.set(db.doc("complaints/" + id), { status:"Resolved", updatedAt:Timestamp.fromMillis(december + 750), studentDepartment:"CAS", createdAt:Timestamp.fromMillis(date),
      complaintRef:"CASE-2", subject:"Library access", category:"Services", description:"Confidential case", studentId:"private-id" });
    batch.set(db.doc("officer_records/resolution-" + id), { module:"Complaints", action:"Resolved", recordId:id,
      status:"Resolved", previousStatus:"Submitted", createdAtMs:december + 750 });
    batch.set(db.doc("governance_records/accomplishment-" + id), { term, status:"approved", kind:"council",
      title:"Synthetic Event", outcome:"Student workshops completed.", date:"2026-11-20", approvedAtMs:midnight("2026-12-02") });
    batch.set(db.doc("governance_records/document-" + id), { term, status:"published", kind:"document",
      title:"Published council minutes", category:"Minutes", date:"2026-11-20", publishedAtMs:date });
    batch.set(db.doc("governance_records/draft-" + id), { term, status:"draft", kind:"document",
      title:"Draft council minutes", date:"2026-11-20" });
    batch.set(db.doc("needs_assessment_surveys/" + id), { title:"Closed survey", status:"closed", responseCount:12 });
    batch.set(db.doc("needs_assessment_surveys/scheduled-" + id), { title:"Scheduled close only", status:"published", closesAt:date });
    batch.set(db.doc("needs_assessment_surveys/archived-" + id), { title:"Archived survey", status:"archived" });
    for (const prefix of ["archived-", "deleted-", ""]) {
      batch.set(db.doc("officer_records/other-close-" + prefix + id), { module:"Needs Assessment", action:"Survey close", recordId:prefix + id, createdAtMs:date + 1 });
    }
    batch.set(db.doc("officer_records/survey-" + id), { module:"Needs Assessment", action:"Survey close", recordId:id, createdAtMs:date });
    for (const owner of [rep, pio]) {
      batch.set(db.doc("governance_records/contribution-" + owner), { status:"approved", kind:"officer", term, ownerUid:owner, assignmentId:owner,
        title:owner === rep ? "Own verified contribution" : "Other private contribution", date:"2026-11-20", approvedAtMs:date + 200 });
    }
    batch.set(db.doc("complaints/outside-" + id), { status:"Submitted", complaintRef:"CASE-3", subject:"Workshop access", category:"Facilities", studentDepartment:"College of Engineering (CoEng)", createdAt:Timestamp.fromMillis(date) });
    const liveBulletins = Array.from({ length: 11 }, (_, index) => "Live bulletin " + index);
    for (const [index, title] of liveBulletins.entries()) {
      batch.set(db.doc(`announcements/live-${id}-${index}`), { title, createdAtMs:date });
      batch.set(db.doc(`announcement_drafts/live-${id}-${index}`), { status:"published", publishedAtMs:date, content:{ title } });
    }
    batch.set(db.doc("announcements/pending-" + id), { title:"Pending bulletin", status:"pending", createdAtMs:date });
    batch.set(db.doc("archived_announcements/archived-" + id), { post:{ title:"Archived bulletin", createdAtMs:date } });
    for (const kind of ["archived", "deleted", "unpublished", "pending", "draft"]) {
      batch.set(db.doc(`announcement_drafts/${kind}-${id}`), { status:"published", publishedAtMs:date, content:{ title:kind } });
    }
    batch.set(db.doc("announcements/deleted-" + id), { title:"Deleted bulletin", status:"published", deleted:true, createdAtMs:date });
    await batch.commit();
    await db.doc("users/" + president).update({ studentId: "170020", displayName: "uscpresident", fullName: "uscpresident" });
    const linked = db.doc("school_accounts/170020");
    await linked.set({ uid: "another-account", fullName: "Unrelated Person" });
    const fallback = await call({ action: "preview", filters: { type: "general", period: "current-term" } }, president, "officer");
    assert.equal(fallback.report.generatedBy, "Synthetic President");
    await db.doc("officer_assignments/" + president).update({ officerName: "uscpresident" });
    const unnamed = await call({ action: "preview", filters: { type: "general", period: "current-term" } }, president, "officer");
    assert.equal(unnamed.canFinalize, true, unnamed.exportIssues.join("; "));
    assert.equal(unnamed.report.generatedBy, "Office of the USC President");
    const officeReport = await call({ action: "save", filters: { type: "general", period: "current-term" },
      signature: unnamed.signature, finalize: true }, president, "officer");
    await linked.set({ uid: president, firstName: "Jamie", middleName: "R.", lastName: "Santos" });
    const termPreview = await call({ action: "preview", filters: { type: "general", period: "current-term" } }, president, "officer");
    assert.equal(termPreview.report.generatedBy, "Jamie R. Santos");
    assert.notEqual(termPreview.signature, unnamed.signature);
    const archived = await call({ action: "download", id: officeReport.id }, president, "officer");
    assert.equal(archived.metadata.generatedBy, "Office of the USC President");
    assert.equal(archived.report.role, "President");
    const workbook = consolidatedWorkbook(createRequire(import.meta.url)("../vendor/exceljs/exceljs-4.4.0.min.js"), archived);
    const infoRows = workbook.getWorksheet("Report Information").getSheetValues().slice(8);
    assert(infoRows.some(row => row[1] === "Generated By" && row[2] === "Office of the USC President"));
    assert(!JSON.stringify(infoRows).includes("uscpresident"));
    assert.equal(termPreview.report.role, "President");
    assert.equal(termPreview.report.councilTerm, term);
    assert.equal(termPreview.report.complaints.snapshotOnly, true);
    assert(termPreview.report.participation && termPreview.report.council);
    assert.equal(termPreview.canSave, true);

    failAudit = true;
    const overallComplaints = await call({ action: "preview", filters: { type: "complaints", period: "overall" } });
    assert.equal(overallComplaints.report.complaints.currentSummary.total, 3);
    assert.equal(overallComplaints.report.complaints.counts.Resolved, 2);
    assert.equal(overallComplaints.report.complaints.details.length, 3);
    assert.equal(overallComplaints.canFinalize, true);
    const departmentPreview = await call({ action: "preview", dashboard: true,
      filters: { type: "complaints", period: "overall", college: "CAS" } });
    assert.equal(departmentPreview.report.complaints.currentSummary.total, 2);
    assert.equal(departmentPreview.dashboard.complaints.departmentDenominator, 3);
    assert.equal(departmentPreview.dashboard.complaints.departmentRows.reduce((sum, row) => sum + row.count, 0), 2);
    assert.equal(departmentPreview.dashboard.complaints.categories.reduce((sum, row) => sum + row.count, 0), 2);
    assert.equal(departmentPreview.dashboard.complaints.activity.reduce((sum, row) => sum + row.submitted, 0), 2);
    const incompleteMonthly = await call({ action: "preview", filters: { type: "general", month: "2026-11" } });
    const incompleteComplaints = incompleteMonthly.report.complaints;
    assert.deepEqual(incompleteComplaints.cutoffSummary, { total: 2, verifiedResolutionRate: null });
    assert.equal(incompleteComplaints.totals.received, 2);
    assert.equal(incompleteComplaints.totals.ending, null);
    assert.deepEqual(incompleteComplaints.departments.map(row => row.department).sort(), ["CAS", "COENG"]);
    assert(incompleteComplaints.departments.every(row => row.status === "Unverified at cutoff" && row.count === 1));
    assert.equal(incompleteMonthly.canFinalize, false);
    failAudit = false;

    const activityCatalog = await call({ action: "activityCatalog" });
    assert(!activityCatalog.rows.some(row => row.id === "schedule-" + id));
    assert(activityCatalog.rows.every(row => row.conducted));
    const activities = await call({ action: "preview", filters: {
      type: "participation", period: "activities", activities: "events/" + id + ",programs/" + id,
    } });
    assert.equal(activities.report.participation.catalog.length, 2);
    assert.equal(activities.canSave, true);
    await assert.rejects(call({ action: "preview", filters: {
      type: "participation", period: "activities", activities: "programs/schedule-" + id,
    } }), { code: "failed-precondition" });

    const singleActivity = { type: "participation", period: "overall", source: "events", activity: id };
    const university = await call({ action: "preview", filters: singleActivity, dashboard: true });
    const department = university.dashboard.participation.academicGroups.college.find(row => row.label === "CAS");
    assert(department);
    const scopedActivity = await call({ action: "preview", filters: { ...singleActivity, college: "CAS" }, dashboard: true });
    assert.deepEqual(scopedActivity.dashboard.participation.academicGroups.college,
      university.dashboard.participation.academicGroups.college);
    assert.deepEqual(scopedActivity.dashboard.participation.overview, university.dashboard.participation.overview);
    assert.deepEqual(scopedActivity.dashboard.participation.bySource, university.dashboard.participation.bySource);
    assert.deepEqual(scopedActivity.dashboard.participation.byActivity, university.dashboard.participation.byActivity);
    for (const key of ["registered", "checkIns", "completed"]) {
      assert.equal(scopedActivity.report.participation.totals[key], department[key]);
    }
    assert.deepEqual(scopedActivity.dashboard.participation.academicGroups.yearLevel, scopedActivity.report.participation.groups.yearLevel);

    const repPermissions = ["dashboard.view", "organization.view", "complaints.view", "complaints.review", "complaints.status"];
    await db.doc("users/" + rep).update({ officerPermissions: repPermissions });
    await db.doc("officer_assignments/" + rep).update({ permissions: repPermissions });
    await assert.rejects(officerModuleAction({ auth:{ uid:rep, token:{ role:"officer" } }, data:{
      module:"complaints", action:"review", recordId:id, operationId:"blocked-" + id, input:{ status:"Under Review" },
    } }), { code:"permission-denied" });
    const filters = { type:"general", month:"2026-11" };
    const preview = await call({ action:"preview", filters });
    assert.equal(preview.report.participation.totals.completed, 2);
    assert.equal(preview.report.participation.totals.uniqueAttending, 2);
    assert.equal(preview.report.participation.totals.registered, 4);
    assert.equal(preview.report.complaints.totals.ending, 2);
    assert.equal(preview.report.council.totals.council, 1);
    assert.deepEqual(preview.report.council.surveys, [{ title:"Closed survey", date, basis:"Recorded close", responses:12 }]);
    assert(!JSON.stringify(preview).includes("Confidential"));
    assert.equal(preview.report.participation.details.length, 0);
    const dashboardPreview = await call({ action: "preview", filters, dashboard: true });
    assert.equal(dashboardPreview.signature, preview.signature);
    assert.deepEqual(dashboardPreview.report, preview.report);
    assert.deepEqual(dashboardPreview.dashboard.participation.bySource.map(row => [row.source, row.registered]), [
      ["events", 2], ["programs", 2],
    ]);
    assert.equal(dashboardPreview.dashboard.participation.byActivity.reduce((sum, row) => sum + row.registered, 0),
      preview.report.participation.totals.registered);
    assert(!JSON.stringify(dashboardPreview.dashboard).includes("Synthetic Student"));
    assert(!JSON.stringify(dashboardPreview.dashboard).includes("Confidential"));
    await assert.rejects(call({ action:"preview", filters:{ type:"complaints" } }, pio, "officer"), { code:"permission-denied" });
    await assert.rejects(call({ action:"preview", filters }, admin, "student"), { code:"permission-denied" });
    const summary = await call({ action:"preview", filters:{ type:"participation", month:"2026-11" } }, rep, "officer");
    assert.equal(summary.report.participation.details.length, 0);
    const representative = (await call({ action:"preview", filters }, rep, "officer")).report;
    assert.deepEqual(representative.council.records.map(row => row.title), ["Published council minutes"]);
    assert.deepEqual(representative.complaints.departments.map(row => row.department), ["CAS"]);
    assert.equal(representative.complaints.details.length, 0);
    await assert.rejects(call({ action:"save", filters, signature:preview.signature }, rep, "officer"), { code:"permission-denied" });
    const decemberFilters = { type:"general", month:"2026-12" };
    const live = (await call({ action:"preview", filters:decemberFilters }, president, "officer")).report;
    assert.equal(live.participation.catalog.length, 0);
    assert.equal(live.participation.totals.registered, 0);
    await assert.rejects(call({ action:"preview", filters:{ type:"participation", period:"overall", source:"programs",
      activity:"schedule-" + id } }), { code:"failed-precondition" });
    for (const source of ["", "events", "programs"]) {
      const overall = await call({ action:"preview", filters:{ type:"participation", period:"overall", source } });
      assert(overall.report.participation.catalog.every(row => row.conducted && row.status === "Completed"));
      assert(!overall.report.participation.catalog.some(row => row.id === "schedule-" + id));
    }
    assert.equal(live.participation.totals.programs, 0);
    assert.equal(live.council.totals.attendance.required, 3);
    assert.equal(live.council.totals.attendance.attended, 2);
    assert.equal(live.council.totals.attendance.rate.toFixed(2), "66.67");
    assert.equal(live.complaints.currentSummary.total, 3);
    assert.equal(live.complaints.counts.Resolved, 2);
    assert.equal(live.complaints.totals.ending, null);
    const currentDashboard = await call({ action:"preview", filters:decemberFilters, dashboard:true }, president, "officer");
    assert.equal(currentDashboard.dashboard.complaints.openAtCutoff, 1);
    await db.doc("complaint_case_logs/legacy-resolution-" + id).set({
      action: "COMPLAINT_STATUS_UPDATED", complaintId: "updated-" + id, statusBefore:"Submitted", statusAfter:"Resolved",
      createdAt: Timestamp.fromMillis(december + 500),
    });
    const repaired = await call({ action:"preview", filters:decemberFilters, dashboard:true }, president, "officer");
    assert.equal(repaired.report.complaints.totals.unknownHistory, 0);
    assert.equal(repaired.report.complaints.totals.ending, 1);
    assert(indexFailures > 0);
    await officerModuleAction({ auth:{ uid:president, token:{ role:"officer" } }, data:{
      module:"programs", action:"complete", recordId:"schedule-" + id, operationId:"complete-" + id,
    } });
    const confirmed = (await call({ action:"preview", filters:decemberFilters }, president, "officer")).report.participation;
    assert.equal(confirmed.totals.programs, 1);
    assert.equal(confirmed.catalog[0].status, "Completed");
    const selectedProgram = { type:"participation", period:"activities", activities:"programs/schedule-" + id };
    const program = db.doc("programs/schedule-" + id);
    await program.update({ timeOutClosesAtMs:clock() + 60000 });
    const provisional = await call({ action:"preview", filters:selectedProgram });
    assert.equal(provisional.canSave, true);
    assert.equal(provisional.canFinalize, false);
    await assert.rejects(call({ action:"save", filters:selectedProgram, signature:provisional.signature, finalize:true }),
      { code:"failed-precondition" });
    await program.update({ timeOutClosesAtMs:clock() });
    const ready = await call({ action:"preview", filters:selectedProgram });
    assert.equal(ready.canFinalize, true);
    const saveProgram = signature => call({ action:"save", filters:selectedProgram, signature, finalize:true });
    const first = await saveProgram(ready.signature);
    await program.update({ venue: "Updated venue" });
    const refreshed = await call({ action:"preview", filters:selectedProgram });
    assert.equal(refreshed.canFinalize, true);
    assert.equal(refreshed.reportStatus, "Preliminary");
    await assert.rejects(saveProgram(ready.signature), { code:"failed-precondition" });
    const second = await saveProgram(refreshed.signature);
    assert.equal(second.metadata.status, "Finalized");
    assert.equal(second.metadata.reason, "");
    assert.equal(second.metadata.version, 2);
    assert.equal((await saveProgram(refreshed.signature)).id, second.id);
    const originalProgram = await call({ action:"download", id:first.id });
    assert.equal(originalProgram.report.participation.catalog[0].venue, "");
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
    const adminAccount = { uid: admin, role: "admin", label: "System Administrator", assignment: "Not applicable" };
    await httpRequest(adminAccount, { action:"preview", filters }, 200);
    const legacy = db.doc("events/" + id + "/registrations/unverified-legacy");
    await legacy.set({ registeredAtMs: date - 1, timeInAtMs: date, timeOutAtMs: date + 200 });
    const incomplete = await httpRequest(presidentAccount, { action:"preview", dashboard:true, filters }, 200);
    assert(incomplete.dashboard.warnings.some(note => note.includes("no verified account UID")));
    assert.equal(incomplete.report.participation.totals.unverifiedIdentities, 1);
    assert.equal(incomplete.report.participation.totals.uniqueRegistered, null);
    assert.equal(incomplete.canFinalize, false);
    await httpRequest(presidentAccount, { action:"save", filters, signature:incomplete.signature, finalize:true }, 412);
    await legacy.delete();

    const monthly = await httpRequest(presidentAccount, { action:"preview", filters }, 200);
    assert(monthly.canFinalize, monthly.report.limits.join("; "));
    const p = monthly.report.participation.totals;
    const c = monthly.report.complaints.totals;
    const g = monthly.report.council.totals;
    const council = await httpRequest(presidentAccount, { action:"preview", filters:{ ...filters, type:"council" } }, 200);
    assert.deepEqual(council.report.council.totals, g);
    assert.deepEqual(council.report.council.announcements.map(row => row.title).sort(), liveBulletins.sort());
    assert.deepEqual(council.report.council.surveys.map(row => row.title), ["Closed survey"]);
    assert(!council.report.council.records.some(row => row.kind === "officer"));

    const excel = createRequire(import.meta.url)("../vendor/exceljs/exceljs-4.4.0.min.js");
    const exportAsOfficer = data => call(data, president, "officer");
    const setPermissions = async permissions => {
      await db.doc("users/" + president).update({ officerPermissions: permissions });
      await db.doc("officer_assignments/" + president).update({ permissions });
    };
    await setPermissions([...presidentPermissions, "events.manage", "complaints.review"]);
    for (const [type, period, names] of [
      ["participation", "activities", ["Events and Programs", "Department Analytics", "Program Analytics", "Year Level Analytics", "Section Analytics", "Student Attendance"]],
      ["complaints", "overall", ["Department Breakdown", "Category Breakdown", "Complaint Records", "Resolutions", "Outstanding Concerns"]],
      ["council", "monthly", ["Council Meetings", "Officer Attendance", "Council Accomplishments", "Governance Documents", "Published Announcements"]],
      ["general", "current-term", ["Events and Participation", "Complaints and Feedback", "Student Council Activities"]],
    ]) {
      const filters = { type, period, ...(type === "participation" && { activities: "events/" + id + ",programs/" + id }),
        ...(type === "council" && { month:"2026-11" }) };
      const preview = await exportAsOfficer({ action:"preview", filters });
      assert(preview.canFinalize, preview.exportIssues.join("; "));
      const saved = await exportAsOfficer({ action:"save", filters, signature:preview.signature, finalize:true });
      const dataset = await exportAsOfficer({ action:"download", id:saved.id });
      const file = await consolidatedWorkbook(excel, dataset).xlsx.writeBuffer();
      const book = new excel.Workbook();
      await book.xlsx.load(file);
      assert.deepEqual(book.worksheets.map(sheet => sheet.name), ["General Summary", ...names, "Report Information"]);
      for (const sheet of book.worksheets) {
        assert.equal(sheet.views[0].ySplit, 7);
        assert.equal(Boolean(sheet.autoFilter), sheet.name !== "Report Information");
        assert.equal(sheet.pageSetup.fitToWidth, 1);
      }
      const values = name => book.getWorksheet(name).getSheetValues().slice(8);
      const info = values("Report Information");
      assert.deepEqual(info.map(row => row[1]), ["Report Reference", "Council Term", "Report Coverage",
        ...(type === "participation" ? ["Activities"] : []), "Academic Scope", "Generated By", "Position", "Date Generated", "Data Cutoff"]);
      assert.equal(info.at(-4)[2], "Jamie R. Santos");
      assert.equal(info.at(-3)[2], "President");
      assert(info.at(-1)[2] instanceof Date && info.at(-2)[2] instanceof Date);
      if (type === "participation") {
        assert.equal(values("Student Attendance").length, 4);
        assert.equal(values("Student Attendance").filter(row => row[6] === "Not Recorded").length, 2);
        assert(values("Section Analytics").some(row => row[1] === "CAS" && row[2] === "BS Psychology" && row[3] === "2nd Year" && row[4] === "A"));
        assert(values("Events and Programs").some(row => row[4] === "Activity Hall"));
        assert.deepEqual(values("Section Analytics").at(-1).slice(5), [4,3,2,1,1]);
      }
      if (type === "complaints") {
        assert.equal(values("Outstanding Concerns").length, 1);
        assert.equal(values("Resolutions").length, 2);
        assert(values("Resolutions").some(row => row[2] === "=Synthetic subject" && row[3] === "Repair completed" && row[4] instanceof Date));
        assert(!JSON.stringify(dataset).includes("Private text"));
      }
      if (type === "council") assert.equal(values("Published Announcements").length, liveBulletins.length);
      if (type === "general") assert(!JSON.stringify(dataset).includes("Repair completed"));
      if (process.env.SSU_REPORT_EVIDENCE_DIR) {
        await mkdir(process.env.SSU_REPORT_EVIDENCE_DIR, { recursive:true });
        await writeFile(join(process.env.SSU_REPORT_EVIDENCE_DIR, type + ".json"), JSON.stringify(dataset));
      }
    }
    await setPermissions(presidentPermissions);
    const reconciliation = [
      ["Events conducted", 1, p.events], ["Programs conducted", 1, p.programs],
      ["Registrations", 4, p.registered], ["Unique registered students", 2, p.uniqueRegistered],
      ["Unique attending students", 2, p.uniqueAttending], ["Check-ins", 3, p.checkIns],
      ["Completed attendance", 2, p.completed], ["Incomplete attendance", 1, p.incomplete], ["Absentees", 1, p.absent],
      ["Check-in Attendance Rate (%)", 75, p.checkInRate], ["Completed Attendance Rate (%)", 50, p.rate],
      ["Beginning unresolved complaints", 0, c.opening], ["Complaints received", 2, c.received],
      ["Complaints resolved", 0, c.resolved], ["Complaints closed", 0, c.closed],
      ["Complaints reopened", 0, c.reopened], ["Ending unresolved complaints", 2, c.ending],
      ["Official council meetings", 1, g.meetings], ["Required officer attendance", 3, g.attendance.required],
      ["Officer attendances", 2, g.attendance.attended], ["Officer attendance rate (%)", 66.67, Number(g.attendance.rate.toFixed(2))],
      ["Council accomplishments", 1, g.council], ["Governance documents", 1, g.documents], ["Published announcements", liveBulletins.length, g.announcements], ["Needs Assessments closed", 1, g.surveys],
    ].map(([metric, expected, actual]) => ({ metric, expected, actual, result: expected === actual ? "Pass" : "Fail" }));
    for (const row of reconciliation) assert.equal(row.actual, row.expected, row.metric);

    const save = { action:"save", filters, signature:monthly.signature, finalize:true };
    const concurrent = await Promise.all([httpRequest(presidentAccount, save, 200), httpRequest(presidentAccount, save, 200)]);
    assert.equal(concurrent[0].id, concurrent[1].id);
    const saved = concurrent.find(item => item.metadata);
    assert.equal(saved.metadata.version, 1);
    assert.equal((await httpRequest(presidentAccount, save, 200)).id, saved.id);
    const original = await httpRequest(presidentAccount, { action:"download", id:saved.id }, 200);
    for (const account of [
      { uid:noAssignment, role:"officer", label:"Approved President", assignment:"Missing" },
      { uid:expired, role:"officer", label:"President", assignment:"Ended" },
      { uid:student, role:"student", label:"Student", assignment:"Not applicable" },
    ]) {
      for (const data of [{ action:"preview", filters }, { action:"history" }, save, { action:"download", id:saved.id }])
        await httpRequest(account, data, 403);
    }
    await assert.rejects(call({ action:"download", id:saved.id }, pio, "officer"), { code:"permission-denied" });

    await db.doc("governance_records/late-" + id).set({ term, status:"review", kind:"council", title:"Late approval",
      date:"2026-11-24" });
    await governanceAction({ auth:{ uid:president, token:{ role:"officer" } },
      data:{ command:"recordApprove", id:"late-" + id } });
    const changed = await httpRequest(presidentAccount, { action:"preview", filters }, 200);
    assert.equal(changed.reportStatus, "Revision Required");
    await httpRequest(presidentAccount, save, 412);
    await httpRequest(presidentAccount, { ...save, signature:changed.signature }, 400);
    const revised = await httpRequest(presidentAccount, { ...save, signature:changed.signature, reason:"Late approval" }, 200);
    assert.equal(revised.metadata.status, "Revised");
    assert.equal(revised.metadata.version, 2);
    const prior = await httpRequest(presidentAccount, { action:"download", id:saved.id }, 200);
    assert.deepEqual(prior, original);
    const replacement = await httpRequest(presidentAccount, { action:"download", id:revised.id }, 200);
    assert.equal(original.report.council.totals.council, 1);
    assert.equal(replacement.report.council.totals.council, 2);
    const historyRows = (await httpRequest(presidentAccount, { action:"history" }, 200)).rows;
    assert.deepEqual(historyRows.filter(row => row.key === saved.metadata.key).map(row => row.version), [2, 1]);
    const versions = db.collection("reporting_consolidated").doc(president).collection("versions");
    const archivedVersion = (await versions.doc(saved.id).get()).data();
    const unrelated = db.batch();
    for (let i = 0; i < 51; i++) {
      unrelated.set(versions.doc("newer-council-" + i), {
        scopeHash: archivedVersion.scopeHash,
        generatedAt: clock() + i + 1,
        metadata: { type: "council", generatedAt: clock() + i + 1, version: 1 },
      });
    }
    await unrelated.commit();
    const generalHistory = (await httpRequest(presidentAccount, { action:"history", type:"general" }, 200)).rows;
    assert(generalHistory.every(row => row.type === "general"));
    assert.deepEqual(generalHistory.filter(row => row.key === saved.metadata.key).map(row => row.version), [2, 1]);
    const councilHistory = (await httpRequest(presidentAccount, { action:"history", type:"council" }, 200)).rows;
    assert.equal(councilHistory.length, 50);
    assert(councilHistory.every(row => row.type === "council"));
    await httpRequest(presidentAccount, { action:"history", type:"unsupported" }, 400);


    const require = createRequire(import.meta.url);
    const PDF = require("../vendor/pdf-lib/pdf-lib-1.17.1.min.js");
    const Excel = require("../vendor/exceljs/exceljs-4.4.0.min.js");
    const hash = bytes => createHash("sha256").update(bytes).digest("hex");
    async function files(dataset) {
      const pdf = await writeNarrativePdf(PDF, consolidatedNarrative(dataset));
      const xlsx = await consolidatedWorkbook(Excel, dataset).xlsx.writeBuffer();
      assert((await PDF.PDFDocument.load(pdf)).getPageCount() > 0);
      const workbook = new Excel.Workbook();
      await workbook.xlsx.load(xlsx);
      const labels = Object.fromEntries(workbook.getWorksheet("General Summary").getSheetValues().filter(Boolean)
        .map(row => [row[2], row[3]]));
      assert.equal(labels["Total Attendances"] / labels["Total Registrations"], .75);
      assert.equal(labels["Completed Attendances"] / labels["Total Registrations"], .5);
      assert.equal(labels["Council Accomplishments"], dataset.report.council.totals.council);
      const metadata = Object.fromEntries(workbook.getWorksheet("Report Information").getSheetValues().filter(Boolean)
        .map(row => [row[1], row[2]]));
      assert.equal(metadata.Version, undefined);
      assert(metadata["Report Reference"].endsWith("-" + dataset.metadata.version));
      assert.equal(metadata["Generated By"], "Jamie R. Santos");
      assert.equal(metadata.Position, "President");
      const workbookContent = workbook.worksheets.map(sheet => [sheet.name, sheet.getSheetValues()]);
      return { pdf, xlsx, workbookContent: hash(JSON.stringify(workbookContent)) };
    }
    const originalFiles = await files(original);
    const revisedFiles = await files(replacement);
    const archivedFiles = await files(prior);
    const integrity = {};
    for (const format of ["pdf", "xlsx"]) {
      integrity[format] = { original: hash(originalFiles[format]), archived: hash(archivedFiles[format]), revised: hash(revisedFiles[format]) };
      if (format === "pdf") assert.equal(integrity.pdf.original, integrity.pdf.archived);
      assert.notEqual(integrity[format].original, integrity[format].revised);
    }
    integrity.xlsx.originalContents = originalFiles.workbookContent;
    integrity.xlsx.archivedContents = archivedFiles.workbookContent;
    assert.equal(integrity.xlsx.originalContents, integrity.xlsx.archivedContents);
    const deletePermissions = [...presidentPermissions, "complaints.review", "complaints.status"];
    await db.doc("users/" + president).update({ officerPermissions: deletePermissions });
    await db.doc("officer_assignments/" + president).update({ permissions: deletePermissions });
    const testComplaint = db.doc("complaints/cleanup-" + id);
    await testComplaint.set({ status: "Submitted" });
    await testComplaint.collection("attachmentChunks").doc("chunk").set({ payload: "synthetic" });
    await testComplaint.collection("feedbackPhotos").doc("photo").set({ image: "synthetic" });
    const deleteRequest = { auth: { uid: president, token: { role: "officer" } }, data: {
      module: "complaints", action: "delete", operationId: "cleanup-" + id, recordId: testComplaint.id,
    } };
    assert.deepEqual(await officerModuleAction(deleteRequest), { ok: true });
    assert.deepEqual(await officerModuleAction(deleteRequest), { ok: true });
    assert.equal((await testComplaint.get()).exists, false);
    assert((await testComplaint.collection("attachmentChunks").get()).empty);
    assert((await testComplaint.collection("feedbackPhotos").get()).empty);
    await db.doc("officer_assignments/" + president).update({ status:"completed", actualEndsAtMs:clock() });
    const revoked = { ...presidentAccount, assignment:"Revoked after generation" };
    for (const data of [{ action:"preview", filters }, { action:"history" }, save,
      { action:"download", id:saved.id }, { action:"download", id:revised.id }])
      await httpRequest(revoked, data, 403);

    const output = process.env.SSU_REPORT_EVIDENCE_DIR;
    if (output) {
      await mkdir(output, { recursive: true });
      for (const format of ["pdf", "xlsx"]) {
        await writeFile(join(output, "original-v1." + format), originalFiles[format]);
        await writeFile(join(output, "revised-v2." + format), revisedFiles[format]);
      }
      await writeFile(join(output, "local-verification.json"), JSON.stringify({ environment:"Local Firestore emulator with synthetic accounts and HTTP token fixtures", reconciliation,
        permissionEvidence, integrity,
        original:{ version: saved.metadata.version, cutoff: saved.metadata.cutoff, generatedAt: saved.metadata.generatedAt },
        revised:{ version: revised.metadata.version, cutoff: revised.metadata.cutoff, generatedAt: revised.metadata.generatedAt, reason: revised.metadata.reason },
      }, null, 2) + "\n");
    }
  } finally {
    await deleteApp(app);
  }
});
