import { describeReportFilters, reportTimestamp, reportTitle } from "./reporting-narrative.mjs";
import {
  attendanceStatistics,
  complaintMetrics,
  complaintBreakdown,
  complaintStatusKey,
  COMPLAINT_STATUSES,
} from "./reporting-model.mjs";
import { compareParticipationRecords } from "./module-analytics-model.mjs";
const safe = (value) => String(value ?? "").slice(0, 32000);
const excelDate = (ms) => (ms > 0 ? new Date(ms + 8 * 3600000) : null);
const eventDateCell = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return "Not recorded";
  const date = new Date(value + "T00:00:00Z");
  return date.toJSON()?.slice(0, 10) === value ? date : "Not recorded";
};
export const MAX_EXCEL_ROWS = 10000;
export function buildReportingWorkbook(
  ExcelJS,
  {
    type,
    rows,
    context,
    filters = {},
    actor,
    atMs,
    complete = true,
    closed = false,
    details = true,
    activitySummary = null,
    eventSummaries = [],
    completionTrend = [],
    reportEvents = [],
    activityAttendance = null,
    studentSummary = null,
    recordsMode = "completed",
  },
) {
  const attendanceRecords = activityAttendance && details
    ? rows.filter((row) =>
        (recordsMode === "all" ? row.registered : row.status === "Completed") &&
        (!activityAttendance.search ||
          `${row.fullName} ${row.studentId}`.toLowerCase().includes(activityAttendance.search)),
      )
    : rows;
  const exportRowCount = activityAttendance && !details ? 0 : attendanceRecords.length;
  if (exportRowCount > MAX_EXCEL_ROWS)
    throw Error(
      "Excel reports are limited to 10,000 records. Narrow your filters.",
    );
  const book = new ExcelJS.Workbook();
  book.creator = "SSU University Student Council";
  book.created = new Date(atMs);
  book.modified = new Date(atMs);
  const title = reportTitle(type);
  const meta = [
    ["SAMAR STATE UNIVERSITY  /  UNIVERSITY STUDENT COUNCIL"],
    [`${title} Report`],
    [safe(context)],
    [`Filters: ${describeReportFilters(filters)}`],
    [`Generated ${reportTimestamp(atMs)} (Manila time) · ${safe(actor)}`],
  ];
  const headerRow = 6;
  function sheet(name, headers, widths, filterable = true) {
    const ws = book.addWorksheet(name, { pageSetup: {
      paperSize: 9, orientation: headers.length > 6 ? "landscape" : "portrait",
      fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "6:6",
    } });
    ws.columns = headers.map((header, i) => ({ width: widths?.[i] || Math.max(16, Math.min(34, header.length + 6)) }));
    ws.addRows(meta);
    ws.addRow(headers);
    for (let i = 1; i < headerRow; i++) ws.mergeCells(i, 1, i, headers.length);
    ws.views = [{ state: "frozen", ySplit: headerRow, showGridLines: false }];
    if (filterable) ws.autoFilter = {
      from: { row: headerRow, column: 1 },
      to: { row: headerRow, column: headers.length },
    };
    return ws;
  }
  function groupSheets(rows, fields, create) {
    const groups = new Map();
    for (const record of rows) {
      const key = JSON.stringify(fields.map(field => record[field] || "Not recorded"));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(record);
    }
    for (const [key, records] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
      const label = JSON.parse(key).join(" - ").replace(/[\[\]:*?\/\\]/g, " ").replace(/^'+|'+$/g, "");
      create(`${book.worksheets.length} ${label}`.slice(0, 31).replace(/'+$/, ""), records);
    }
  }
  function groupFields(scope) {
    if (scope.section) return [];
    if (scope.yearLevel || scope.year) return ["college", "program", "section"].filter(field => !scope[field]);
    if (scope.program) return ["yearLevel"];
    if (scope.college) return ["program", "yearLevel"];
    return ["college"];
  }
  function style(ws) {
    const columns = ws.columns;
    const reportWidth = columns.reduce((sum, column) => sum + column.width, 0) - 4;
    for (let n = 1; n <= ws.rowCount; n++) {
      const row = ws.getRow(n);
      const heading = n === headerRow;
      if (n < headerRow) {
        const cell = row.getCell(1);
        cell.font = { name: "Calibri", size: n === 2 ? 16 : 11, bold: n < 3, color: { argb: n < 3 ? "FF173B63" : "FF46637F" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEAF3FC" } };
        cell.alignment = { vertical: "middle", wrapText: true, indent: 1 };
        row.height = Math.max(n === 2 ? 30 : 20, Math.ceil(String(cell.value || "").length / reportWidth) * (n === 2 ? 22 : 16) + 6);
        continue;
      }
      let lines = 1;
      for (let column = 1; column <= columns.length; column++) {
        const cell = row.getCell(column);
        const numeric = typeof cell.value === "number";
        cell.font = { name: "Calibri", size: 11, bold: heading || (ws === summary && column === 1), color: { argb: heading ? "FFFFFFFF" : "FF223D58" } };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: {
          argb: heading ? "FF245580" : n % 2 ? "FFF2F7FC" : "FFFFFFFF",
        } };
        cell.border = { bottom: { style: "thin", color: { argb: "FFE0E9F2" } } };
        cell.alignment = { vertical: "middle", horizontal: !heading && numeric ? "right" : "left", wrapText: true, indent: 1 };
        if (typeof cell.value === "string") {
          const width = Math.max(5, columns[column - 1].width - (heading && ws.autoFilter ? 5 : 3));
          lines = Math.max(lines, ...cell.value.split("\n").map(line => Math.ceil(line.length / width)));
        }
      }
      row.height = Math.min(400, Math.max(heading ? 29 : 23, lines * 16 + 8));
    }
    if (ws.autoFilter) ws.autoFilter.to = { row: ws.rowCount, column: columns.length };
  }
  const summary = sheet("Summary", ["Metric", "Value"], [46, 65], false);
  if (type === "attendance") {
    const stats = attendanceStatistics(rows, { complete, closed });
    if (activityAttendance) {
      summary.addRow([
        "Report status",
        closed ? "Final" : "Preliminary — attendance is not finalized",
      ]);
      summary.addRow(["Checked in", stats.checkedIn]);
      summary.addRow(["Awaiting attendance", stats.counts.Registered]);
    }
    for (const [label, key] of [
      ["Eligible student-event opportunities", "eligible"],
      ["Registered student-event records", "registered"],
      ["Actual student-event attendances", "attended"],
      ["Unique registered students", "uniqueRegistered"],
      ["Unique actual attendees", "uniqueAttendees"],
      ["Registrations with unverified UID", "unverifiedIdentities"],
      ["Completed", "completed"],
      ["Incomplete", "incomplete"],
      ["Absent", "absent"],
    ])
      summary.addRow([label, stats[key] ?? "N/A"]);
    for (const [label, key] of [
      ["Participation rate", "participationRate"],
      ["Registration rate", "registrationRate"],
      ["Check-in Attendance Rate", "attendanceRate"],
      ["Completed Attendance Rate", "completedAttendanceRate"],
      ["Completion among check-ins", "completionRate"],
      ["Absence rate (finalized)", "absenceRate"],
      ["Incomplete rate (finalized)", "incompleteRate"],
    ]) {
      const row = summary.addRow([
        label,
        stats[key] == null ? "N/A" : stats[key] / 100,
      ]);
      row.getCell(2).numFmt = "0.00%";
    }
    summary.addRow([
      "Historical eligibility",
      complete
        ? "Captured at publication"
        : "Unavailable — registered records only; eligibility-based rates N/A",
    ]);
    const sourceEvents = new Map(
      reportEvents.map((e) => [
        `${e.source}/${e.id}`,
        {
          title: e.title,
          date: e.eventDate || e.archivedEventDate,
          venue: e.venue,
        },
      ]),
    );
    for (const row of rows) {
      const key = `${row.source}/${row.eventId}`;
      if (!sourceEvents.has(key))
        sourceEvents.set(key, {
          title: row.eventTitle,
          date: row.eventDate,
          venue: row.eventVenue,
        });
    }
    const eventSheet = sheet(
      "Event Details",
      ["Event / Program", "Event Date", "Venue"],
      [44, 24, 50],
    );
    for (const e of sourceEvents.values()) {
      const r = eventSheet.addRow([
        safe(e.title),
        eventDateCell(e.date),
        safe(e.venue) || "Not recorded",
      ]);
      r.getCell(2).numFmt = "mmm d, yyyy";
    }
    const breakdown = sheet("Academic Breakdown", [
      "Department",
      "Program",
      "Year",
      "Section",
      "Eligible",
      "Registered",
      "Attended",
      "Completed",
      "Incomplete",
      "Absent",
      activityAttendance ? "Check-in Attendance Rate" : "Participation rate",
    ]);
    const groups = new Map();
    for (const row of rows) {
      const key = JSON.stringify([
        row.college,
        row.program,
        row.yearLevel,
        row.section,
      ]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    for (const [key, group] of [...groups].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const s = attendanceStatistics(group, { complete, closed }),
        rate = activityAttendance
          ? s.attendanceRate
          : s.participationRate,
        r = breakdown.addRow([
          ...JSON.parse(key).map(safe),
          s.eligible ?? "N/A",
          s.registered,
          s.attended,
          s.completed,
          s.incomplete,
          s.absent,
          rate == null ? "N/A" : rate / 100,
        ]);
      r.getCell(11).numFmt = "0.00%";
    }
    if (activityAttendance) {
      const include = [
        ["By Department", ["college"], ["Department"]],
        ["By Program", ["college", "program"], ["Department", "Program"]],
        ["By Year Level", ["yearLevel"], ["Year level"]],
      ];
      for (const [name, keys, headings] of include) {
        const ws = sheet(name, [
          ...headings,
          "Registered",
          "Attended",
          "Incomplete",
          "Absent",
          "Checked in",
          "Awaiting attendance",
          "Check-in Attendance Rate",
          "Completed Attendance Rate",
        ]);
        const grouped = new Map();
        for (const record of rows) {
          const key = JSON.stringify(
            keys.map((field) => record[field] || "Not recorded"),
          );
          if (!grouped.has(key)) grouped.set(key, []);
          grouped.get(key).push(record);
        }
        for (const [key, group] of [...grouped].sort(([a], [b]) =>
          a.localeCompare(b),
        )) {
          const stats = attendanceStatistics(group, { complete, closed });
          const rate = stats.attendanceRate;
          const row = ws.addRow([
            ...JSON.parse(key).map(safe),
            stats.registered,
            stats.attended,
            stats.incomplete,
            closed || stats.absent > 0 ? stats.absent : "N/A",
            stats.checkedIn,
            stats.counts.Registered,
            rate == null ? "N/A" : rate / 100,
            stats.completedAttendanceRate == null ? "N/A" : stats.completedAttendanceRate / 100,
          ]);
          row.getCell(headings.length + 7).numFmt = "0.00%";
          row.getCell(headings.length + 8).numFmt = "0.00%";
        }
      }
    }
    if (details) {
      function attendanceSheet(name, records) {
        const ws = sheet(
          name,
          [
            "No.",
            "Student ID",
            "Full Name",
            "Department",
            "Program",
            "Year Level",
            "Section",
            "Event / Program",
            "Event Date",
            "Venue",
            "Registration Date and Time",
            "Time-in",
            "Time-out",
            "Attendance Duration",
            "Participation Status",
            "Time-in Officer UID",
            "Time-out Officer UID",
          ],
          [8, 22, 32, 35, 38, 18, 18, 36, 24, 36, 26, 26, 26, 22, 22, 32, 32],
        );
        const sorted = [...records].sort(
          (a, b) => activityAttendance
            ? compareParticipationRecords(a, b, activityAttendance.sort)
            : ["college", "program", "yearLevel", "section", "fullName"]
              .map((k) => safe(a[k]).localeCompare(safe(b[k])))
              .find((n) => n) || 0,
        );
        sorted.forEach((r, i) => {
          const line = ws.addRow([
            i + 1,
            safe(r.studentId),
            safe(r.fullName),
            safe(r.college),
            safe(r.program),
            safe(r.yearLevel),
            safe(r.section),
            safe(r.eventTitle),
            eventDateCell(r.eventDate),
            safe(r.eventVenue) || "Not recorded",
            excelDate(r.registeredAtMs),
            excelDate(r.timeInAtMs),
            excelDate(r.timeOutAtMs),
            r.durationMs == null ? null : r.durationMs / 86400000,
            safe(r.status),
            safe(r.timeInOfficerUid),
            safe(r.timeOutOfficerUid),
          ]);
          line.getCell(2).numFmt = "@";
          line.getCell(9).numFmt = "mmm d, yyyy";
          for (const c of [11, 12, 13])
            line.getCell(c).numFmt = "mmm d, yyyy h:mm AM/PM";
          line.getCell(14).numFmt = "[h]:mm";
        });
        return ws;
      }
      const records = attendanceRecords;
      const ws = attendanceSheet("Individual Attendance Records", records);
      const fields = groupFields(activityAttendance || filters);
      if (fields.length) groupSheets(records.filter(row => row.registered), fields, attendanceSheet);
      ws.addConditionalFormatting({
        ref: `O7:O${Math.max(7, ws.rowCount)}`,
        rules: [
          "Completed",
          "Incomplete",
          "Absent",
          "Checked In",
          "Registered",
          "Not Registered",
        ].map((status, i) => ({
          type: "containsText",
          operator: "containsText",
          text: status,
          priority: i + 1,
          style: {
            font: {
              bold: true,
              color: {
                argb: [
                  "FF246335",
                  "FF9A6700",
                  "FFAE2838",
                  "FF256695",
                  "FF526955",
                  "FF697279",
                ][i],
              },
            },
          },
        })),
      });
    }
  } else if (type === "complaints") {
    const s = complaintMetrics(rows, atMs);
    for (const [k, v] of Object.entries(s.counts)) summary.addRow([k, v]);
    summary.addRow(["Total", s.total]);
    summary.addRow(["Verified resolved", s.resolved]);
    const rate = summary.addRow([
      "Verified resolution rate",
      s.resolutionRate == null ? "N/A" : s.resolutionRate / 100,
    ]);
    rate.getCell(2).numFmt = "0.00%";
    summary.addRow([
      "Average resolution time (hours)",
      s.averageResolutionMs == null ? "N/A" : s.averageResolutionMs / 3600000,
    ]);
    summary.addRow(["Valid resolution timestamp samples", s.resolutionSamples]);
    summary.addRow([
      "Confidentiality",
      "Complainant identity, descriptions and attachments excluded",
    ]);
    const ws = sheet("Department Breakdown", [
      "Department",
      "Complaints",
      "Share",
    ]);
    for (const r of complaintBreakdown(rows, "college")) {
      const x = ws.addRow([safe(r.label), r.count, r.percentage / 100]);
      x.getCell(3).numFmt = "0.00%";
    }
    if (details) {
      const groups = [...COMPLAINT_STATUSES, "Other"];
      for (const status of groups) {
        const records = rows.filter(row => complaintStatusKey(row.status) === status);
        if (!records.length) continue;
        const cases = sheet(status, [
          "Reference ID", "Subject", "Department", "Submitted", "Assigned officer",
          "Status", "Updated", "Resolved", "Category",
        ], [22, 42, 34, 27, 26, 19, 27, 27, 30]);
        records.sort((a, b) => safe(a.college).localeCompare(safe(b.college)) || a.createdAtMs - b.createdAtMs);
        for (const r of records) {
          const line = cases.addRow([
            safe(r.reference), safe(r.subject), safe(r.college) || "Not recorded",
            excelDate(r.createdAtMs), safe(r.assignedOfficer), safe(r.status),
            excelDate(r.updatedAtMs), excelDate(r.resolvedAtMs), safe(r.category),
          ]);
          for (const c of [4, 7, 8]) line.getCell(c).numFmt = "mmm d, yyyy h:mm AM/PM";
        }
      }
    }
  } else if (type === "students") {
    for (const row of [
      ["Known accounts", studentSummary.knownAccounts],
      ["Distinct signed-in students", studentSummary.uniqueStudents],
      ["Lifetime sign-ins for accounts in scope", studentSummary.sessions],
      ["Last signed in today", studentSummary.activeToday],
      ["Period coverage", "Date filters use last sign-in. Individual session dates are unavailable."],
      ["Academic classification", "Year and section use matching current student profiles where available."],
    ]) summary.addRow(row);
    const ws = sheet("Department Breakdown", ["Department", "Accounts", "Signed-in students", "Lifetime sign-ins"], [38, 18, 24, 24]);
    for (const group of studentSummary.departments)
      ws.addRow([group.department, group.accountCount, group.uniqueStudents, group.sessions]);
    function studentSheet(name, records) {
      const sheetData = sheet(name, ["Student ID", "Full name", "Department", "Program", "Year level", "Section", "Lifetime sign-ins", "First sign-in", "Last sign-in"],
        [19, 33, 34, 39, 18, 18, 21, 27, 27]);
      const sorted = [...records].sort((a, b) =>
        ["college", "program", "yearLevel", "section", "fullName", "studentId"].map(key => safe(a[key]).localeCompare(safe(b[key]))).find(Boolean) || 0);
      for (const r of sorted) {
        const line = sheetData.addRow([safe(r.studentId) || "Restricted", safe(r.fullName) || "Restricted",
          safe(r.college), safe(r.program), safe(r.yearLevel), safe(r.section), r.signInCount,
          excelDate(r.firstSignInAt), excelDate(r.lastSignInAt)]);
        line.getCell(1).numFmt = "@";
        for (const c of [8, 9]) line.getCell(c).numFmt = "mmm d, yyyy h:mm AM/PM";
      }
    }
    studentSheet("Student Activity Records", rows);
    const fields = groupFields(filters);
    if (fields.length) groupSheets(rows, fields, studentSheet);
  } else {
    summary.addRow(["Recorded activities", rows.length]);
    summary.addRow([
      "Historical limitations",
      "Only available authorized audit metadata is included",
    ]);
    if (activitySummary) {
      for (const [label, value] of [
        ["Conducted events/programs", activitySummary.conducted],
        ["Upcoming events/programs", activitySummary.upcoming],
        ["Ongoing events/programs", activitySummary.ongoing],
        [
          "Actual student-event attendances",
          activitySummary.participation.attended,
        ],
        [
          "Verified resolved complaints",
          activitySummary.complaints?.resolved ?? "Not authorized",
        ],
        [
          "Complaints received",
          activitySummary.complaints?.total ?? "Not authorized",
        ],
      ])
        summary.addRow([label, value]);
      const events = sheet("Events and Participation", [
        "Event / program",
        "Date",
        "Venue",
        "Academic year",
        "Semester",
        "Evidence",
        "Eligible",
        "Registered",
        "Attended",
        "Completed",
        "Participation rate",
        "Completion rate",
      ]);
      for (const e of eventSummaries) {
        const s = e.metrics,
          r = events.addRow([
            safe(e.title),
            eventDateCell(e.eventDate || e.archivedEventDate),
            safe(e.venue) || "Not recorded",
            safe(e.academicYear),
            safe(e.semester),
            safe(e.evidence),
            s.eligible ?? "N/A",
            s.registered,
            s.attended,
            s.completed,
            s.participationRate == null ? "N/A" : s.participationRate / 100,
            s.completionRate == null ? "N/A" : s.completionRate / 100,
          ]);
        r.getCell(2).numFmt = "mmm d, yyyy";
        for (const c of [11, 12]) r.getCell(c).numFmt = "0.00%";
      }
      const trend = sheet("Completion Trend", [
        "Time-in month",
        "Completion rate",
      ]);
      for (const entry of completionTrend) {
        const r = trend.addRow([entry.label, entry.count / 100]);
        r.getCell(2).numFmt = "0.00%";
      }
    }
    const ws = sheet("Activity Records", [
      "Date and Time",
      "Officer",
      "Officer UID",
      "Module",
      "Action",
      "Record title",
      "Status",
      "Administration",
    ]);
    for (const r of rows) {
      const line = ws.addRow([
        excelDate(r.createdAtMs),
        safe(r.officerName),
        safe(r.officerUid),
        safe(r.module),
        safe(r.action),
        safe(r.recordTitle),
        safe(r.status),
        safe(r.administration),
      ]);
      line.getCell(1).numFmt = "mmm d, yyyy h:mm AM/PM";
    }
  }
  for (const ws of book.worksheets) style(ws);
  return book;
}
export function reportFilename(type, context) {
  return `USC_${type}_${
    String(context)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 120) || "Overall"
  }.xlsx`;
}
