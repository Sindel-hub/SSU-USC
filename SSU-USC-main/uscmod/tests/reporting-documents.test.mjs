import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildReportingWorkbook } from "../shared/reporting-export.mjs";
import { buildReportNarrative } from "../shared/reporting-narrative.mjs";
import { writeNarrativePdf } from "../shared/reporting-documents.js";
import { summarizeStudentSignIns } from "../usc-admin/overview/js/student-signin-model.mjs";
import { participationFixture } from "./helpers/participation-fixture.cjs";
import { createReportingHandlers } from "../server/reporting.cjs";

const require = createRequire(import.meta.url);
const ExcelJS = require("../vendor/exceljs/exceljs-4.4.0.min.js");
const PDFLib = require("../vendor/pdf-lib/pdf-lib-1.17.1.min.js");
const atMs = Date.parse("2026-11-30T08:00+08:00");
const metadata = { atMs, actor: "Synthetic officer", context: "Synthetic report scope" };

test("narrative and workbook apply complaint metrics, metadata, and privacy consistently", async () => {
  const rows = [
    { reference: "CS-001", subject: "Facilities request with a long description in the subject line for wrapping", college: "College of Education", status: "Resolved", studentName: "Protected record owner", createdAtMs: atMs - 3600000, resolvedAtMs: atMs },
    { reference: "CS-002", college: "College of Engineering", status: "Closed" },
  ];
  const options = { type: "complaints", filters: { from: "2026-11-01" }, rows, ...metadata };
  const narrative = buildReportNarrative(options);
  assert.match(narrative.sections[1][1], /1 has a verified resolution \(50.00%\)/);
  assert.match(narrative.filters, /From: 2026-11-01/);
  assert.doesNotMatch(JSON.stringify(narrative), /Protected record owner/);

  const pdf = await writeNarrativePdf(PDFLib, narrative);
  assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-");
  assert.ok((await PDFLib.PDFDocument.load(pdf)).getPageCount() >= 1);

  const read = new ExcelJS.Workbook();
  await read.xlsx.load(await buildReportingWorkbook(ExcelJS, options).xlsx.writeBuffer());
  assert.deepEqual(read.worksheets.map(ws => ws.name), ["Summary", "Department Breakdown", "Resolved", "Closed"]);
  const status = read.getWorksheet("Resolved");
  assert.equal(status.views[0].ySplit, 6);
  assert.equal(status.views[0].showGridLines, false);
  assert.equal(status.autoFilter, "A6:I7");
  assert.equal(status.getCell("B7").alignment.wrapText, true);
  assert.ok(status.getRow(7).height > 23);
  assert.doesNotMatch(JSON.stringify(read.model), /Protected record owner/);
});

test("attendance narrative uses recorded completion and labels ongoing reports preliminary", () => {
  const rows = [
    { uid: "s1", registered: true, status: "Completed", timeInAtMs: atMs, timeOutAtMs: atMs },
    { uid: "s2", registered: true, status: "Registered" },
    { uid: "s3", registered: true, status: "Checked In", timeInAtMs: atMs },
  ];
  const report = buildReportNarrative({ type: "attendance", rows, closed: false, ...metadata });
  assert.match(report.sections[1][1], /1 of 3 registrations completed attendance \(33.33%\)/);
  assert.match(report.sections[3][1], /preliminary.*1 check-in and 1 registration awaiting/);
});

test("student website exports preserve IDs and split program records by year", () => {
  const rows = [
    { studentId: "00073", fullName: "Synthetic A", department: "CAS", college: "CAS", program: "BSIT", yearLevel: "1", signInCount: 3 },
    { studentId: "00074", fullName: "Synthetic B", department: "CAS", college: "CAS", program: "BSIT", yearLevel: "2", signInCount: 0 },
  ];
  const options = { ...metadata, type: "students", rows, filters: { program: "BSIT" }, studentSummary: summarizeStudentSignIns(rows) };
  const book = buildReportingWorkbook(ExcelJS, options);
  assert.equal(book.getWorksheet("Student Activity Records").getCell("A7").value, "00073");
  assert.equal(book.worksheets.length, 5);
  assert.match(buildReportNarrative(options).sections[1][1], /1 distinct student signed in, with 3 recorded lifetime sign-ins/);
});

test("student report endpoint grants academic groups without identities to officers", async () => {
  const f = participationFixture();
  await f.assign("other", "Treasurer");
  Object.assign(f.records.get("users/first"), { studentId: "00123", fullName: "Private name" });
  f.records.set("student_signin_stats/first", {
    department: "College of Arts and Sciences",
    program: "Bachelor of Science in Information Technology",
    signInCount: 2, firstSignInAt: atMs - 86400000, lastSignInAt: atMs,
  });
  f.db.getAll = async (...args) => Promise.all(args.slice(0, -1).map(async ref => ({
    id: ref.path.split("/").at(-1), data: (await ref.get()).data,
  })));
  const api = createReportingHandlers({ db: f.db, ...f.authorization, history: f.history, clock: () => f.now });
  const request = { section: "students" };
  await assert.rejects(api.reportingPage(f.req("first", request)), { code: "permission-denied" });
  const officer = await api.reportingPage(f.req("other", request));
  assert.equal(officer.rows[0].yearLevel, "4th Year");
  assert.equal(officer.rows[0].studentId, undefined);
  assert.equal(officer.rows[0].fullName, undefined);
  const admin = await api.reportingPage(f.req("admin", request));
  assert.equal(admin.rows[0].studentId, "00123");
});

test("officer activity reports cover every matching row while preserving assignment scope", async () => {
  const f = participationFixture();
  await f.assign("first", "Treasurer");
  await f.assign("second", "USC Representative");
  for (let index = 0; index < 40; index++) {
    f.records.set(`officer_records/activity-${index}`, {
      officerUid: "first", officerName: "Synthetic officer", module: "Events",
      action: "Published", status: "published", recordId: "event-" + index, createdAtMs: f.now - index,
    });
  }
  f.records.set("officer_records/other-activity", {
    officerUid: "second", module: "Events", action: "Published",
    status: "published", recordId: "other", createdAtMs: f.now,
  });
  const list = f.history.handlers.officerActivityList;
  const report = await list(f.req("first", { report: true, action: "Published", status: "published" }));
  assert.equal(report.items.length, 40);
  assert.ok(report.items.every(item => item.officerUid === "first"));
  assert.equal((await list(f.req("first", {}))).items.length, 30);
  await assert.rejects(list(f.req("second", { report: true })), { code: "permission-denied" });
  assert.match(buildReportNarrative({ ...metadata, type: "activities", rows: report.items }).sections[1][1], /40 recorded activities/);
});
