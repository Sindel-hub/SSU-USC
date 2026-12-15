import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { monthPeriod, midnight, participationTotals, participationSections, complaintBalance } from "../shared/consolidated-reporting-model.mjs";
import { excelFilename } from "../shared/report-workbook.mjs";
import { consolidatedNarrative, consolidatedWorkbook } from "../shared/consolidated-reporting-export.mjs";
import { writeNarrativePdf } from "../shared/reporting-documents.js";
const require = createRequire(import.meta.url);
const Excel = require("../vendor/exceljs/exceljs-4.4.0.min.js");
const PDF = require("../vendor/pdf-lib/pdf-lib-1.17.1.min.js");
const november = monthPeriod("2026-11");
const now = midnight("2026-12-04");
const date = midnight("2026-11-20");
const rows = [["events", 100, 90], ["programs", 20, 10]].flatMap(([source, count, attended]) =>
  Array.from({ length: count }, (_, i) => ({
    uid: String(i), source, eventId: "same-id", registered: true,
    status: i < attended ? "Completed" : "Absent", timeInAtMs: i < attended ? date : null,
    timeOutAtMs: i < attended ? date + 30 : null,
  })));
test("combined rate is weighted, identities deduplicate across sources, and empty rates stay unavailable", () => {
  const totals = participationTotals([...rows, rows[0]]);
  assert.equal(totals.registered, 120);
  assert.equal(totals.completed, 100);
  assert.equal(totals.uniqueRegistered, 100);
  assert.equal(totals.uniqueAttending, 90);
  assert.equal(totals.rate.toFixed(2), "83.33");
  assert.equal(participationTotals([]).rate, null);
  const five = rows.slice(0, 1).flatMap(row => [1,2,3,4,5].map(eventId => ({ ...row, eventId })));
  assert.equal(participationTotals(five).uniqueAttending, 1);
  assert.equal(participationTotals(five).completed, 5);
  const replacedAccount = five.map((row, index) => ({ ...row, uid: String(index), studentId: "001" }));
  assert.equal(participationTotals(replacedAccount).uniqueAttending, 5);
  assert.equal(participationTotals(five.map((row, index) => ({ ...row, studentId: index ? "002" : "" }))).uniqueRegistered, 1);
  const unknown = participationTotals([{ ...five[0], identityVerified: false }]);
  assert.equal(unknown.registered, 1);
  assert.equal(unknown.uniqueRegistered, null);
  assert.equal(unknown.uniqueAttending, null);
  assert.equal(unknown.unverifiedIdentities, 1);
});
test("Manila boundaries are start-inclusive, end-exclusive, including invalid date handling", () => {
  assert.equal(new Date(november.start).toISOString(), "2026-10-31T16:00:00.000Z");
  assert.equal(new Date(november.end).toISOString(), "2026-11-30T16:00:00.000Z");
  assert.equal(midnight("2026-02-30"), null);
  const candidates = [november.start - 1, november.start, november.end - 1, november.end];
  assert.equal(complaintBalance(candidates.map((created,id) => ({ id, created, status:"Submitted" })), [],
    { ...november, cutoff: now }).totals.received, 2);
});
test("complaint balance handles 10 opening, 40 received, resolved-to-closed and reopened without duplicate subtraction", () => {
  const source = Array.from({ length: 50 }, (_, id) => ({ id, created: id < 10 ? november.start - 10 : november.start,
    status: id < 5 || (id >= 30 && id < 35) ? "Closed" : id < 30 ? "Resolved" : "Submitted" }));
  const history = source.slice(0,35).flatMap(({ id }) => [
    { id, at: date, from: "Submitted", to: id < 30 ? "Resolved" : "Closed" },
    ...(id < 5 ? [{ id, at: date + 1, from: "Resolved", to: "Closed" }] : []),
  ]);
  const totals = complaintBalance(source, history, { ...november, cutoff: now }).totals;
  assert.deepEqual(totals, { opening:10, received:40, resolved:30, closed:10, closedWithoutResolution:5, reopened:0, ending:15, unknownHistory:0 });
  history.push({ id: 6, at:date+2, from:"Resolved", to:"Under Review" });
  source[6].status = "Under Review";
  assert.equal(complaintBalance(source, history, { ...november, cutoff:now }).totals.reopened, 1);
  assert.equal(complaintBalance(source, history, { ...november, cutoff:now }).totals.ending, 16);
  history.push({ id:6, at:date+3, from:"Under Review", to:"Resolved" });
  source[6].status = "Resolved";
  const reResolved = complaintBalance(source, history, { ...november, cutoff:now }).totals;
  assert.equal(reResolved.resolved, 31);
  assert.equal(reResolved.ending, reResolved.opening + reResolved.received + reResolved.reopened - reResolved.resolved - reResolved.closedWithoutResolution);
  source[0].status = "In Progress";
  const incomplete = complaintBalance(source, history, { ...november, cutoff:now }).totals;
  assert.equal(incomplete.ending, null);
  assert.equal(incomplete.received, 40);
});
test("later resolutions and reopenings preserve the original Manila month", () => {
  const december = monthPeriod("2026-12");
  const complaint = { id: "case", created: midnight("2026-11-25"), status: "In Progress" };
  const transitions = [
    { id: "case", at: december.start, from: "Submitted", to: "Resolved" },
    { id: "case", at: midnight("2026-12-03"), from: "Resolved", to: "In Progress" },
  ];
  const previous = complaintBalance([complaint], transitions, { ...november, cutoff: now });
  assert.equal(previous.totals.received, 1);
  assert.equal(previous.totals.resolved, 0);
  assert.equal(previous.totals.ending, 1);
  assert.equal(previous.counts.Submitted, 1);
  const current = complaintBalance([complaint], transitions, { ...december, end: now + 1, cutoff: now });
  assert.equal(current.totals.opening, 1);
  assert.equal(current.totals.received, 0);
  assert.equal(current.totals.resolved, 1);
  assert.equal(current.totals.reopened, 1);
  assert.equal(current.totals.ending, 1);
  const reopenedAcrossMonths = complaintBalance([complaint], [
    { ...transitions[0], at: november.end - 1 }, transitions[1],
  ], { ...december, end: now + 1, cutoff: now });
  assert.equal(reopenedAcrossMonths.totals.opening, 0);
  assert.equal(reopenedAcrossMonths.totals.reopened, 1);
  const gap = complaintBalance([complaint], transitions.slice(1), { ...november, cutoff: now });
  assert.equal(gap.totals.ending, null);
  assert.equal(gap.unverifiable[0].id, "case");
});

test("100 registrations distinguish the two attendance rates and finalized statuses", () => {
  const sample = Array.from({ length: 100 }, (_, i) => ({
    uid: String(i), eventId: "assembly", registered: true, timeInAtMs: i < 85 ? date : null,
    timeOutAtMs: i < 75 ? date + 100 : null,
    status: i < 75 ? "Completed" : i < 85 ? "Incomplete" : "Absent",
  }));
  const totals = participationTotals([...sample, sample[0]]);
  assert.deepEqual([totals.registered, totals.checkIns, totals.completed, totals.incomplete, totals.absent], [100, 85, 75, 10, 15]);
  assert.equal(totals.checkInRate, 85);
  assert.equal(totals.rate, 75);
});

test("shared snapshot produces genuine PDF and XLSX with consistent totals and formula-like text cells", async () => {
  const totals = { ...participationTotals(rows), events:1, programs:1 };
  const dataset = {
    report: { ...november, cutoff: now, generatedBy: "Synthetic", organization: "SSU-USC", role: "President", councilTerm: "2026-2027",
      limits: ["Synthetic input"], filters: { type: "general" },
      complaints: { totals: { received: 4 }, counts: { Resolved: 2 }, departments: [], details: [],
        currentSummary: { total: 14, verifiedResolutionRate: 2 / 14 * 100, assigned: 0, unassigned: 14 } },
      participation: { totals, groups: { college: [], program: [], yearLevel: [], section: [] }, details: [],
        catalog: [{ title: "=1+1", source: "events", date, completion: date, status: "Completed" }], trend: [] } },
    metadata: { status: "Finalized", version: 1, generatedAt: now },
  };
  const narrative = consolidatedNarrative(dataset);
  assert.match(narrative.sections.flat(2).join(" "), /83.33%/);
  assert.match(narrative.sections.flat(2).join(" "), /includes 14 cases.*14\.29%/);
  const pdf = await writeNarrativePdf(PDF, narrative);
  assert.ok((await PDF.PDFDocument.load(pdf)).getPageCount());
  const workbook = new Excel.Workbook();
  await workbook.xlsx.load(await consolidatedWorkbook(Excel, dataset).xlsx.writeBuffer());
  assert.equal(workbook.getWorksheet("Events and Programs").getCell("A2").value, "=1+1");
  assert.ok(workbook.getWorksheet("General Summary").getSheetValues().some(row => row?.includes("83.33%")));
  assert.equal(workbook.getWorksheet("Current Complaint Snapshot").getCell("B2").value, 14);
  assert.equal(workbook.getWorksheet("Authorized Complaint Records"), undefined);
});

test("complaint department normalization and zero-activity months retain verified evidence", async () => {
  const { complaintDepartment, complaintDepartmentSummary, complaintActivity } = await import("../shared/reporting-model.mjs");
  assert.equal(complaintDepartment({ studentDepartment: "College of Education", college: "CAS" }), "COED");
  assert.equal(complaintDepartment({ studentDepartment: "College of Education (COEd)" }), "COED");
  assert.equal(complaintDepartment({ studentDepartment: "College of Arts and Sciences (CAS)" }), "CAS");
  assert.equal(complaintDepartment({ studentDepartment: "College of Education (CAS)" }), "Not Recorded");
  assert.equal(complaintDepartment({ studentDepartment: "Bachelor of Information Technology", program: "CIT" }), "Not Recorded");
  assert.equal(complaintDepartment({ studentDepartment: "Bachelor of Information Technology", studentCollege: "College of Industrial Technology" }), "CIT");
  const summary = complaintDepartmentSummary([{ department: "CAS", status: "In Review", count: 2 },
    { department: "Bachelor of Information Technology", status: "Submitted", count: 1 }]);
  assert.equal(summary.total.total, 3);
  assert.equal(summary.rows.find(row => row.department === "CAS").counts["Under Review"], 2);
  assert.equal(summary.rows.find(row => row.department === "Not Recorded").total, 1);
  const activity = complaintActivity([
    { createdAtMs: Date.parse("2026-08-10"), resolvedAtMs: Date.parse("2026-10-02"), status: "Resolved" },
    { createdAtMs: Infinity, resolvedAtMs: 100, status: "Resolved" },
    { createdAtMs: Date.parse("2026-12-20"), status: "Submitted" },
  ], Date.parse("2026-11-05"));
  assert.deepEqual(activity, [{ month: "2026-08", submitted: 1, resolved: 0 },
    { month: "2026-09", submitted: 0, resolved: 0 }, { month: "2026-10", submitted: 0, resolved: 1 }]);
});

test("Excel keeps separate academic paths without exposing restricted details and rejects mismatched totals", async () => {
  const records = ["CAS", "COED"].map((college, index) => ({ ...rows[index], college, program: "Shared",
    yearLevel: "1st Year", section: "" }));
  const totals = { ...participationTotals(records), events: 1, programs: 0 };
  const participation = { totals, sections: participationSections(records), details: [],
    catalog: [{ source: "events", id: "one", title: "=Activity", status: "Completed", counts: { ...totals } }] };
  const dataset = { report: { workbookVersion: 2, filters: { type: "participation", period: "activities" },
    cutoff: now, participation, limits: ["Individual attendance is restricted for part or all of this scope."] },
    metadata: { key: "scope", version: 1, generatedAt: now, status: "Finalized" } };
  const book = new Excel.Workbook();
  await book.xlsx.load(await consolidatedWorkbook(Excel, dataset).xlsx.writeBuffer());
  assert.equal(book.getWorksheet("Events and Programs").getCell("A8").value, "=Activity");
  assert.match(book.getWorksheet("Student Attendance").getCell("A8").value, /restricted/);
  for (const sheet of ["Program Analytics", "Year Level Analytics", "Section Analytics"]) {
    assert.deepEqual(book.getWorksheet(sheet).getSheetValues().slice(8).map(row => row[1]), ["CAS", "COED", "Total"]);
  }
  assert.equal(book.getWorksheet("Section Analytics").getCell("D8").value, "Not Recorded");
  participation.catalog[0].counts.absent++;
  assert.throws(() => consolidatedWorkbook(Excel, dataset), /reconcile/);
});

test("Excel names use Manila dates, safe scope labels and distinct report references", () => {
  const report = { filters: { type: "participation", college: "CAS", program: "Arts & Design", period: "activities" },
    participation: { catalog: [{ title: "../Fiesta: Niño / 2026?" }] }, councilTerm: "2026–2027" };
  const metadata = { key: "1234567890abcdef", generatedAt: now, version: 2 };
  const name = excelFilename({ report, metadata });
  assert.match(name, /Fiesta-Nino-2026_CAS-Arts-Design_2026-2027_2026-12-04_1234567890_v2.xlsx$/);
  assert.match(name, /^[a-z0-9_-]+[.]xlsx$/i);
  report.participation.catalog[0].title = "Festival".repeat(100);
  const long = excelFilename({ report, metadata });
  assert(long.length < 220);
  assert.notEqual(long, excelFilename({ report, metadata: { ...metadata, key: "abcdef0123456" } }));
  assert.notEqual(long, excelFilename({ report, metadata: { ...metadata, version: 3 } }));
});
