import test from "node:test";
import assert from "node:assert/strict";
import {
  councilActivityView,
  attendanceRows,
} from "../shared/reporting-model.mjs";
import { buildReportingWorkbook } from "../shared/reporting-export.mjs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url),
  ExcelJS = require("../vendor/exceljs/exceljs-4.4.0.min.js");
const at = Date.parse("2026-11-29T10:00:00+08:00");
const events = [
  {
    id: "same",
    source: "events",
    title: "Assembly",
    eventDate: "2026-11-29",
    venue: "Gym",
    academicYear: "2026-2027",
    semester: "First",
  },
  {
    id: "same",
    source: "programs",
    title: "Service",
    eventDate: "2026-11-29",
    venue: "Town Hall",
    academicYear: "2026-2027",
    semester: "Second",
  },
];
const attendance = events.flatMap((e, i) =>
  attendanceRows(
    e,
    [
      {
        uid: "student" + i,
        college: i ? "CONHS" : "CAS",
        program: "Program",
        yearLevel: "4",
        section: "A",
      },
    ],
    [
      {
        studentUid: "student" + i,
        timeInAtMs: at,
        timeOutAtMs: at + 1000,
        timeInOfficerUid: i ? "B" : "A",
      },
    ],
    at,
  ),
);
const complaints = [
  {
    id: "case1",
    reportKey: "safe-case1",
    college: "CAS",
    academicYear: "2026-2027",
    semester: "First",
    createdAtMs: at,
    status: "Resolved",
    resolvedAtMs: at + 1000,
    assignedOfficer: "A",
  },
  {
    id: "case2",
    reportKey: "safe-case2",
    college: "CONHS",
    academicYear: "2026-2027",
    semester: "Second",
    createdAtMs: at,
    status: "Submitted",
    assignedOfficer: "B",
  },
  { id: "legacy", college: "CAS", createdAtMs: at, status: "Closed" },
];
const activities = [
  {
    id: "eventA",
    module: "Events",
    source: "events",
    recordId: "same",
    action: "Published",
    officerUid: "A",
    createdAtMs: at,
  },
  {
    id: "programB",
    module: "Programs",
    source: "programs",
    recordId: "same",
    action: "Published",
    officerUid: "B",
    createdAtMs: at,
  },
  {
    id: "caseA",
    module: "Complaints",
    reportKey: "safe-case1",
    recordId: "",
    action: "Resolved",
    officerUid: "A",
    createdAtMs: at,
  },
  {
    id: "caseB",
    module: "Complaints",
    reportKey: "safe-case2",
    recordId: "",
    action: "Status updated",
    officerUid: "B",
    createdAtMs: at,
  },
  {
    id: "reportA",
    module: "Reporting",
    action: "Report export authorized",
    officerUid: "A",
    createdAtMs: at,
    academicYear: "2026-2027",
    semester: "First",
    college: "CAS",
  },
  {
    id: "legacy-audit",
    module: "Bulletin Board",
    action: "Published",
    officerUid: "A",
    createdAtMs: at,
  },
];
const data = { events, attendance, complaints, activities };
test("overall activity view includes each authorized source without conflating matching event/program IDs", () => {
  const r = councilActivityView(data);
  assert.equal(r.events.length, 2);
  assert.equal(r.attendance.length, 2);
  assert.equal(r.complaints.length, 3);
  assert.equal(r.activities.length, 6);
});
test("academic year, semester and department apply together to charts, records and complaint metrics; unknown terms are excluded", () => {
  const r = councilActivityView(data, {
    academicYear: "2026-2027",
    semester: "First",
    college: "CAS",
  });
  assert.deepEqual(
    r.events.map((e) => e.source),
    ["events"],
  );
  assert.deepEqual(
    r.attendance.map((e) => e.uid),
    ["student0"],
  );
  assert.deepEqual(
    r.complaints.map((e) => e.id),
    ["case1"],
  );
  assert.deepEqual(
    r.activities.map((e) => e.id),
    ["eventA", "caseA", "reportA"],
  );
  assert.equal(
    councilActivityView(data, { academicYear: "2030-2031" }).activities.length,
    0,
  );
});
test("officer selection scopes event/attendance/case summaries as well as the audit table", () => {
  const r = councilActivityView(data, { officer: "B" });
  assert.deepEqual(
    r.events.map((e) => e.source),
    ["programs"],
  );
  assert.deepEqual(
    r.attendance.map((e) => e.uid),
    ["student1"],
  );
  assert.deepEqual(
    r.complaints.map((e) => e.id),
    ["case2"],
  );
  assert.deepEqual(
    r.activities.map((e) => e.id),
    ["programB", "caseB"],
  );
});
test("event-specific scope excludes unrelated complaint and report records, preserving source identity", () => {
  const r = councilActivityView(
    { ...data, events: [events[0]], attendance: [attendance[0]] },
    {},
    { restrictEvents: true },
  );
  assert.equal(r.events.length, 1);
  assert.equal(r.complaints.length, 0);
  assert.deepEqual(
    r.activities.map((e) => e.id),
    ["eventA"],
  );
});
test("module and action filters remove unrelated datasets rather than leaving unchanged chart totals", () => {
  const cases = councilActivityView(data, {
    activityType: "module:Complaints",
  });
  assert.equal(cases.events.length, 0);
  assert.equal(cases.attendance.length, 0);
  assert.equal(cases.complaints.length, 3);
  assert.deepEqual(
    cases.activities.map((e) => e.id),
    ["caseA", "caseB"],
  );
  const resolved = councilActivityView(data, { activityType: "Resolved" });
  assert.equal(resolved.events.length, 0);
  assert.deepEqual(
    resolved.complaints.map((e) => e.id),
    ["case1"],
  );
  assert.deepEqual(
    resolved.activities.map((e) => e.id),
    ["caseA"],
  );
  const reports = councilActivityView(data, {
    activityType: "module:Reporting",
  });
  assert.equal(reports.complaints.length, 0);
  assert.equal(reports.attendance.length, 0);
  assert.deepEqual(
    reports.activities.map((e) => e.id),
    ["reportA"],
  );
});
test("date and category filters combine; empty results stay empty", () => {
  const r = councilActivityView(data, {
    from: "2026-11-30",
    until: "2026-12-01",
    activityType: "module:Events",
  });
  for (const rows of Object.values(r)) assert.equal(rows.length, 0);
});
test("metadata persists in empty and multi-event attendance workbooks, and formula-like venues remain literal cells", async () => {
  const book = buildReportingWorkbook(ExcelJS, {
    type: "attendance",
    rows: [],
    context: "No matching students",
    actor: "Officer",
    atMs: at,
    details: false,
    reportEvents: [events[0], { ...events[1], venue: "=1+1" }],
  });
  const copy = new ExcelJS.Workbook();
  await copy.xlsx.load(await book.xlsx.writeBuffer());
  const sheet = copy.getWorksheet("Event Details");
  assert.equal(sheet.rowCount, 8);
  assert.equal(sheet.getCell("A7").value, "Assembly");
  assert.equal(
    sheet.getCell("B7").value.toISOString().slice(0, 10),
    "2026-11-29",
  );
  assert.equal(sheet.getCell("C8").value, "=1+1");
  assert.equal(sheet.getCell("C8").type, ExcelJS.ValueType.String);
  assert.equal(copy.getWorksheet("Individual Attendance Records"), undefined);
});
test("an active end-date filter excludes records with no recorded date", () => {
  const result = councilActivityView(
    {
      events: [{ id: "undated", source: "events", title: "Legacy" }],
      complaints: [{ id: "undated", status: "Submitted" }],
      activities: [{ module: "Reporting", action: "Report export authorized" }],
    },
    { until: "2026-11-29" },
  );
  for (const rows of Object.values(result)) assert.equal(rows.length, 0);
});
