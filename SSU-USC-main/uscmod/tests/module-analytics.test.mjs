import test from "node:test";
import assert from "node:assert/strict";
import {
  attendanceSummary,
  scopeRows,
  selectScope,
  yearBreakdown,
  breakdown,
  compareParticipationRecords,
} from "../shared/module-analytics-model.mjs";
test("record ordering treats equivalent year labels alike and keeps unknown years last", () => {
  const records = [
    { yearLevel: "", fullName: "A" },
    { yearLevel: "5th Year", fullName: "D" },
    { yearLevel: "Fourth Year", fullName: "C" },
    { yearLevel: "4th Year", fullName: "B" },
    { yearLevel: "First Year", fullName: "E" },
  ];
  records.sort((a, b) => compareParticipationRecords(a, b, "yearLevel"));
  assert.deepEqual(records.map((row) => row.fullName), ["E", "B", "C", "D", "A"]);
});
const event = { timeOutClosesAtMs: 2000 };
const rows = [
  {
    uid: "1",
    college: "CAS",
    program: "BSIT",
    yearLevel: "4th Year",
    section: "4A",
    registered: true,
    timeInAtMs: 100,
    status: "Incomplete",
  },
  {
    uid: "2",
    college: "CAS",
    program: "BSIT",
    yearLevel: "Fourth Year",
    section: "4B",
    registered: true,
    timeInAtMs: null,
    status: "Absent",
  },
  {
    uid: "3",
    college: "CAS",
    program: "Psychology",
    yearLevel: "4th Year",
    section: "4A",
    registered: true,
    timeInAtMs: 100,
    status: "Completed",
  },
  {
    uid: "4",
    college: "CON",
    program: "Nursing",
    yearLevel: "1st Year",
    section: "1A",
    registered: false,
    status: "Not Registered",
  },
];
test("registered attendance denominator includes missing time-out, not unregistered eligible students", () => {
  const s = attendanceSummary(rows, event, 3000);
  assert.equal(s.registered, 3);
  assert.equal(s.attended, 2);
  assert.equal(s.incomplete, 1);
  assert.equal(s.absent, 1);
  assert.equal(s.attendanceRate, (2 / 3) * 100);
  assert.equal(s.finalized, true);
});
test("upcoming and ongoing windows show pending, and legacy records never invent absences", () => {
  assert.equal(attendanceSummary(rows, event, 1000).absent, null);
  assert.equal(
    attendanceSummary([{ registered: true, status: "Registered" }], event, 3000)
      .absent,
    null,
  );
  const mixed = attendanceSummary([
    { registered: true, status: "Registered" },
    { registered: true, status: "Absent" },
  ], event, 3000);
  assert.equal(mixed.absent, 1);
  assert.equal(mixed.absenceRate, null);
});
test("live check-ins count as attendance while registrations awaiting a scan do not", () => {
  const live = attendanceSummary([
    { registered: true, status: "Registered" },
    { registered: true, status: "Checked In", timeInAtMs: 800 },
    { registered: true, status: "Completed", timeInAtMs: 400, timeOutAtMs: 900 },
  ], event, 1000);
  assert.equal(live.registered, 3);
  assert.equal(live.attended, 2);
  assert.equal(live.checkedIn, 1);
  assert.equal(live.awaiting, 1);
  assert.equal(live.absent, null);
  assert.equal(live.incomplete, 0);
});
test("both navigation orders preserve the same year/program/section cohort", () => {
  let a = selectScope({}, "college", "CAS");
  a = selectScope(a, "program", "BSIT");
  a = selectScope(a, "year", "4");
  let b = selectScope({}, "college", "CAS");
  b = selectScope(b, "year", "4");
  b = selectScope(b, "program", "BSIT");
  assert.deepEqual(a, b);
  assert.equal(scopeRows(rows, a).length, 2);
  assert.equal(breakdown(scopeRows(rows, a), "section", event, 3000).length, 2);
  assert.equal(scopeRows(rows, selectScope(a, "section", "4A")).length, 1);
});
test("university-wide years remain selectable and changing department clears child selections", () => {
  assert.deepEqual(selectScope({}, "program", "BSIT"), {});
  assert.deepEqual(selectScope({}, "year", "4"), { year: "4", section: "" });
  assert.deepEqual(
    selectScope(
      { college: "CAS", program: "BSIT", year: "4", section: "4A" },
      "college",
      "CON",
    ),
    { college: "CON", program: "", year: "", section: "" },
  );
});
test("year slots distinguish unavailable, no registrations, and registered non-attendees", () => {
  const years = yearBreakdown(rows, event, 3000);
  assert.equal(years[4].available, false);
  assert.equal(years[0].available, true);
  assert.equal(years[0].registered, 0);
  assert.equal(years[0].attendanceRate, null);
  assert.equal(years[3].registered, 3);
  assert.equal(years[3].attendanceRate, (2 / 3) * 100);
});

test("switching to a program without the selected year clears that incompatible year", () => {
  const next = selectScope(
    { college: "CAS", program: "BSIT", year: "4", section: "4A" },
    "program",
    "New Program",
    [
      ...rows,
      { college: "CAS", program: "New Program", yearLevel: "1st Year" },
    ],
  );
  assert.equal(next.year, "");
  assert.equal(next.section, "");
});

test("missing year records remain an independent selectable cohort", () => {
  const records = [
    ...rows,
    {
      college: "CAS",
      program: "BSIT",
      registered: true,
      yearLevel: "",
      uid: "missing",
    },
  ];
  const missing = yearBreakdown(records, event, 3000).find(
    (g) => g.value === "__missing__",
  );
  assert.equal(missing.label, "Not recorded");
  assert.equal(missing.registered, 1);
  assert.deepEqual(
    scopeRows(records, {
      college: "CAS",
      program: "BSIT",
      year: missing.value,
    }).map((r) => r.uid),
    ["missing"],
  );
});

test("department colors normalize saved names and identifiers with a neutral fallback", async () => {
  const { departmentStyle } =
    await import("../shared/module-analytics-model.mjs");
  for (const [name, abbreviation, color] of [
    ["College of Arts and Sciences", "CAS", "#142D5C"],
    ["College of Nursing and Health Sciences", "CONHS", "#EC4899"],
    ["College of Engineering", "COENG", "#DC2626"],
    ["College of Education", "COED", "#3B82F6"],
    ["College of Industrial Technology", "CIT", "#16A34A"],
  ]) {
    for (const value of [
      name,
      abbreviation.toLowerCase(),
      name.toLowerCase().replaceAll(" ", "_"),
    ]) {
      assert.equal(departmentStyle(value).color, color);
      assert.equal(departmentStyle(value).abbreviation, abbreviation);
      assert.equal(departmentStyle(value).name, name);
    }
  }
  assert.equal(departmentStyle("Unknown Campus").color, "#7A8797");
});

test("standalone report navigation is retired while module reports keep shared dependencies", async () => {
  const { readFile, access } = await import("node:fs/promises");
  const read = (name) =>
    readFile(new URL("../" + name, import.meta.url), "utf8");
  for (const name of [
    "usc-admin/shared/js/nav-active.js",
    "shared/officer-permissions.js",
  ]) {
    assert.doesNotMatch(
      await read(name),
      /reporting\/reporting\.html|\/usc-admin\/reporting\//,
    );
  }
  await assert.rejects(
    access(new URL("../usc-admin/reporting/reporting.html", import.meta.url)),
  );
  const complaint = await read("usc-admin/complaints/complaint-reports.html");
  assert.match(complaint, /data-report-module="complaints"/);
  assert.match(complaint, /shared\/reporting\.js/);
  assert.doesNotMatch(
    complaint,
    /data-tab="attendance"|data-tab="activities"|officer-module-nav/,
  );
  const redirects = JSON.parse(await read("vercel.json")).redirects;
  assert.equal(
    redirects.find((r) => r.source === "/usc-admin/reporting/:path*")
      .destination,
    "/usc-admin/complaints/complaints.html",
  );
});
