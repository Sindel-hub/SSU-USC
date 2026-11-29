import test from "node:test";
import assert from "node:assert/strict";
import {
  studentStatus,
  participationRows,
  participationTotals,
  loadStudentParticipation,
} from "../shared/student-participation.mjs";
const rows = [
  {
    id: "1",
    eventId: "a",
    source: "events",
    registeredAtMs: 1,
    status: "Completed",
    eventSnapshot: { title: "Assembly", eventDate: "2026-11-01" },
  },
  {
    id: "2",
    eventId: "b",
    source: "events",
    registeredAtMs: 3,
    status: "Registered",
  },
  {
    id: "3",
    eventId: "c",
    source: "programs",
    registeredAtMs: 2,
    status: "Incomplete",
  },
  {
    id: "4",
    eventId: "d",
    source: "programs",
    registeredAtMs: 4,
    status: "Completed",
  },
  { id: "5", eventId: "e", source: "programs", status: "Not Registered" },
];
test("independent totals preserve completion rules and exclude eligibility-only rows", () => {
  assert.deepEqual(participationTotals(rows, "events"), {
    registered: 2,
    attended: 1,
  });
  assert.deepEqual(participationTotals(rows, "programs"), {
    registered: 2,
    attended: 1,
  });
  assert.equal(
    studentStatus({ status: "Checked In" }),
    "Incomplete Attendance",
  );
  assert.equal(studentStatus({ status: "Registered" }), "Registered");
});
test("type, term, status and dates combine with sorting", () => {
  assert.deepEqual(
    participationRows(rows, { type: "events" }).map((r) => r.id),
    ["2", "1"],
  );
  assert.deepEqual(
    participationRows(rows, { sort: "oldest" }).map((r) => r.id),
    ["1", "3", "2", "4"],
  );
  assert.deepEqual(
    participationRows(rows, { sort: "status" }).map((r) => r.id),
    ["2", "3", "4", "1"],
  );
  assert.equal(
    participationRows(rows, {
      term: "assembly",
      status: "Attended",
      from: "2026-11-01",
      until: "2026-11-01",
    }).length,
    1,
  );
});
test("summary loads every page, deduplicates and fails on repeated cursors", async () => {
  let calls = 0;
  assert.equal(
    (
      await loadStudentParticipation(async () =>
        ++calls === 1
          ? { rows, next: "next" }
          : { rows: [rows[0]], next: null },
      )
    ).length,
    5,
  );
  await assert.rejects(
    loadStudentParticipation(async () => ({ rows: [], next: "loop" })),
    /finish loading/,
  );
});
