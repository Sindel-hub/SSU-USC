import { workbookIssues, REPORT_LABELS, MANILA_OFFSET, manilaDate } from "./consolidated-reporting-model.mjs";
import { departmentStyle } from "./department-styles.mjs";
import { chartColor } from "./chart-colors.mjs";

const missing = "Not Recorded";
const text = value => String(value ?? "").trim() || missing;
const date = value => value ? new Date(value + MANILA_OFFSET) : missing;
const rate = value => value == null ? "No records" : value / 100;
const metrics = ["registered", "checkIns", "completed", "incomplete", "absent"];
const labels = ["Registered", "Attended", "Completed", "Incomplete", "Absent"];
const counts = row => metrics.map(key => row[key]);
const academic = ["Department", "Program", "Year Level", "Section"];
const scopePeriod = report => {
  const { filters, start, end } = report;
  if (filters.period === "overall") return "Overall";
  if (filters.period === "activities") return "Selected completed activities";
  return (filters.period === "current-term" ? "Active term · " : "") +
    manilaDate(start) + " to " + manilaDate(end - 1);
};

const academicFilters = filters => [filters.college, filters.program, filters.yearLevel, filters.section].filter(Boolean);

// Keep the reference suffix even when long titles or academic paths are shortened.
export function excelFilename({ report, metadata }) {
  const filters = report.filters;
  const type = filters.type;
  const category = { general: "General-Consolidated", participation: "Events-Programs-Participation",
    complaints: "Complaints-Feedback", council: "Student-Council-Activities" }[type];
  const clean = (value, length) => String(value || "").normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/gi, "-").slice(0, length).replace(/^-+|-+$/g, "");
  const activities = type === "participation" ? report.participation?.catalog || [] : [];
  const activity = activities.length === 1 ? activities[0].title : activities.length ? activities.length + " activities" : "";
  const scope = [...academicFilters(filters), filters.complaintStatus, filters.council].filter(Boolean).join("-")
    || (type === "participation" ? "University-wide" : "");
  const coverage = filters.period === "current-term" ? "Term-to-date" : filters.month ||
    (filters.period === "overall" ? "Overall" : "");
  return ["SSU-USC", category, clean(activity, 46), clean(scope, 45), clean(coverage, 14),
    clean(report.councilTerm, 20), manilaDate(metadata.generatedAt), clean(metadata.key, 10),
    "v" + metadata.version].filter(Boolean).join("_") + ".xlsx";
}

function rollup(sections, depth) {
  const groups = new Map();
  for (const section of sections) {
    const path = section.path.slice(0, depth);
    const key = JSON.stringify(path);
    if (!groups.has(key)) groups.set(key, [...path, ...metrics.map(() => 0)]);
    const row = groups.get(key);
    metrics.forEach((metric, index) => { row[depth + index] += section[metric]; });
  }
  return [...groups.values()].sort((a, b) => {
    for (let i = 0; i < depth; i++) {
      const order = a[i].localeCompare(b[i], "en", { numeric: true });
      if (order) return order;
    }
    return 0;
  });
}

// The browser's ExcelJS build embeds PNGs. Keep the source values in the
// adjacent sortable table so the chart is never the only copy of the data.
function comparison(book, sheet, title, rows, series) {
  if (typeof document === "undefined" || !rows.length || rows.length > 8) return;
  const max = Math.max(...rows.flatMap(row => row.slice(1)));
  if (!max) return;
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 568;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, 640, 284);
  ctx.fillStyle = "#174675";
  ctx.font = "bold 15px Arial";
  ctx.fillText(title, 12, 22);
  ctx.textAlign = "center";
  ctx.font = "13px Arial";
  const step = Math.ceil(max / 4);
  for (let i = 0; i <= 4; i++) {
    ctx.fillStyle = "#dce9f5";
    ctx.fillRect(48, 210 - i * 39, 580, 1);
    ctx.fillStyle = "#456380";
    ctx.fillText(i * step, 23, 214 - i * 39);
  }
  const span = 580 / rows.length;
  const width = Math.min(68, span * .8 / series.length);
  rows.forEach(([label, ...values], i) => {
    const center = 48 + (i + .5) * span;
    ctx.fillStyle = "#254968";
    ctx.fillText(label, center, 231, span - 4);
    values.forEach((value, j) => {
      const x = center + (j - series.length / 2) * width;
      const h = value / step * 39;
      ctx.fillStyle = chartColor(series[j] || label);
      ctx.fillRect(x + 1, 210 - h, width - 2, h);
      ctx.fillStyle = "#174675";
      ctx.fillText(value, x + width / 2, 205 - h, width);
    });
  });
  if (series.length > 1) series.forEach((label, i) => {
    ctx.fillStyle = chartColor(label);
    ctx.fillRect(151 + 118 * i, 255, 11, 11);
    ctx.fillStyle = "#254968";
    ctx.fillText(label, 210 + 118 * i, 265);
  });
  const id = book.addImage({ base64: canvas.toDataURL("image/png"), extension: "png" });
  const top = sheet.rowCount + 1;
  // Use a two-cell anchor so worksheet readers can retain the drawing.
  const chartWidth = sheet.columns.reduce((n, col) => n + col.width, 0);
  const height = Math.round(chartWidth * 7 * 284 / 640 * .75 / 12);
  for (let i = 1; i <= 12; i++) sheet.getRow(top + i).height = height;
  sheet.addImage(id, { tl: { col: 0, row: top }, br: { col: sheet.columnCount, row: top + 12 }, editAs: "absolute" });
}

export function analyticsWorkbook(ExcelJS, { report, metadata }) {
  if (report.participation?.finalizedAttendance === false) throw Error("Attendance is still awaiting finalization.");
  const issues = workbookIssues(report);
  if (issues.length) throw Error(issues.join(" "));
  const { filters, participation: p, complaints: c, council: g } = report;
  const general = filters.type === "general";
  const title = REPORT_LABELS[filters.type] + (general ? "" : " Report");
  const scope = scopePeriod(report);
  const academicScope = academicFilters(filters).join(" · ");
  const subtitle = [p && !general && p.catalog.length === 1 ? text(p.catalog[0].title) : scope,
    academicScope, filters.complaintStatus].filter(Boolean).join(" · ");
  const book = new ExcelJS.Workbook();
  book.creator = "Samar State University · University Student Council";
  book.created = book.modified = new Date(metadata.generatedAt);
  book.title = title;
  const navy = "174675";
  const fill = rgb => ({ type: "pattern", pattern: "solid", fgColor: { argb: "FF" + rgb } });
  const header = 7;
  function sheet(name, headers, widths, rows, total) {
    const page = book.addWorksheet(name, {
      views: [{ state: "frozen", ySplit: header, showGridLines: false }],
      pageSetup: { paperSize: 9, orientation: widths.length > 4 ? "landscape" : "portrait",
        fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true,
        printTitlesRow: "1:" + header, margins: { left: .3, right: .3, top: .45, bottom: .6, header: .2, footer: .25 } },
      headerFooter: { oddFooter: "&LSSU-USC · System-generated statistical report&RPage &P of &N" },
    });
    page.columns = widths.map(width => ({ width }));
    const fullWidth = widths.reduce((a, b) => a + b);
    function banner(n, value, size, bg, bold = false) {
      page.mergeCells(n, 1, n, headers.length);
      const cell = page.getCell(n, 1);
      cell.value = value;
      cell.font = { name: "Calibri", size, bold, color: { argb: "FF" + (bg === navy ? "FFFFFF" : navy) } };
      cell.fill = fill(bg);
      cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
      page.getRow(n).height = (size + 7) * Math.ceil(value.length * size / (fullWidth * 9));
    }
    banner(1, "Republic of the Philippines", 10, "FFFFFF");
    banner(2, "SAMAR STATE UNIVERSITY", 14, "FFFFFF", true);
    banner(3, "University Student Council · Catbalogan City, Samar", 11, "FFFFFF");
    banner(4, title, 14, navy, true);
    const information = name === "Report Information";
    if (information) page.getRow(5).height = 6;
    else banner(5, "Council term: " + text(report.councilTerm) + "   |   " + subtitle, 10, "F2F8FE");
    banner(6, name === "General Summary" ? name + "   ·   Generated " + manilaDate(metadata.generatedAt) : name, 12, "FFFFFF", true);
    function line(values, kind) {
      const row = page.addRow(values);
      let lines = 1;
      headers.forEach((label, i) => {
        const cell = row.getCell(i + 1);
        const value = cell.value;
        cell.fill = fill(kind ? "DAECFB" : row.number % 2 ? "F0F7FD" : "FFFFFF");
        cell.font = { name: "Calibri", size: 11, bold: !!kind, color: { argb: kind ? "FF174675" : "FF243F59" } };
        cell.alignment = { vertical: "middle", wrapText: true, indent: 1,
          horizontal: typeof value === "number" ? "right" : "left" };
        if (information && value instanceof Date) {
          cell.numFmt = values[0] === "Data Cutoff" ? "mmmm d, yyyy, h:mm AM/PM" : "mmmm d, yyyy";
        } else if (value instanceof Date) cell.numFmt = /Time|Submitted|Resolved|Published/.test(label)
          ? "mmm d, yyyy h:mm AM/PM" : "mmm d, yyyy";
        if (label === "Attendance Rate" && typeof value === "number") cell.numFmt = "0.00%";
        if (typeof value === "string") lines = Math.max(lines, value.split("\n")
          .reduce((n, part) => n + Math.max(1, Math.ceil(part.length / ((widths[i] - 4) * .88))), 0));
      });
      row.height = Math.min(409, Math.max(kind ? 29 : 23, 16 * lines + 6));
    }
    line(headers, "header");
    rows.forEach(values => line(values));
    if (!information) page.autoFilter = { from: { row: header, column: 1 }, to: { row: page.rowCount, column: headers.length } };
    if (total) line(total, "total");
    if (!rows.length && !total) {
      const restricted = report.limits.some(note => note.includes("restricted") &&
        ((name === "Student Attendance" && note.includes("Individual attendance")) ||
         (c && note.includes("Individual complaint")) || (g && note.includes("Internal"))));
      banner(header + 1, restricted ? "Individual records are restricted for this role." : "No records in this scope.", 11, "F2F8FE");
    }
    return page;
  }

  const summary = [];
  function add(category, entries) {
    for (const [label, value] of entries) summary.push(general ? [category, label, value] : [label, value]);
  }
  if (p) {
    const t = p.totals;
    add("Events & Participation", [["Events Conducted", t.events], ["Programs Conducted", t.programs],
      ["Total Registrations", t.registered], ["Total Attendances", t.checkIns], ["Completed Attendances", t.completed],
      ["Incomplete Attendances", t.incomplete], ["Absent", t.absent]]);
  }
  if (c) add("Complaints & Feedback", [["Total Complaints", c.currentSummary?.total ?? c.cutoffSummary.total],
    ...Object.entries(c.counts), ["Verified Resolutions", c.verified]]);
  const councilRows = [];
  if (g) {
    const t = g.totals;
    councilRows.push(...[["Finalized Regular Council Meetings", t.meetings],
      ["Expected Officer Attendances", t.attendance?.required], ["Officer Attendances", t.attendance?.attended],
      ["Council Accomplishments", t.council], ["Governance Documents", t.documents],
      ["Published Announcements", t.announcements], ["Needs Assessments Closed", t.surveys]].filter(([, value]) => value != null));
    add("Student Council Activities", councilRows);
  }
  const summaryPage = sheet("General Summary", general ? ["Category", "Indicator", "Count"] : ["Indicator", "Count"],
    general ? [34, 46, 18] : [64, 30], summary);
  if (p && !general) comparison(book, summaryPage, "Participation Overview",
    labels.map((label, i) => [label, counts(p.totals)[i]]), [""]);
  if (c && !general) comparison(book, summaryPage, "Complaint Status", Object.entries(c.counts), [""]);

  if (p) {
    const participationSheet = (name, fields, widths, rows) => sheet(name, [...fields, ...labels],
      [...widths, 17, 16, 17, 17, 14], rows, ["Total", ...fields.slice(1).map(() => null), ...counts(p.totals)]);
    participationSheet(general ? "Events and Participation" : "Events and Programs",
      ["Activity Title", "Type", "Date", "Venue"], [38, 16, 20, 28],
      p.catalog.map(row => [text(row.title), row.source === "events" ? "Event" : "Program",
        date(row.activityDate), text(row.venue), ...counts(row.counts)]));
    if (!general) {
      academic.forEach((name, index) => {
        const rows = rollup(p.sections, index + 1);
        const page = participationSheet(name + " Analytics", academic.slice(0, index + 1),
          [32, 38, 17, 18].slice(0, index + 1), rows);
        if (!index) comparison(book, page, "Participation by Department",
          rows.map(([department, ...values]) => [departmentStyle(department).abbreviation || department, ...values.slice(0, 3)]), labels.slice(0, 3));
      });
      sheet("Student Attendance", ["Student ID", "Name", ...academic, "Activity", "Registration", "Time-in", "Time-out", "Attendance Status"],
        [18, 32, 24, 32, 16, 16, 34, 19, 28, 28, 22], p.details.map(row => [
          ...[row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration].map(text),
          date(row.timeIn), date(row.timeOut), row.status]));
    }
  }
  if (c) {
    const departments = new Map();
    for (const row of c.departments) departments.set(row.department, (departments.get(row.department) || 0) + row.count);
    const breakdown = (name, label, rows) => sheet(name, [label, "Complaints"], [68, 26], rows,
      ["Total", rows.reduce((total, row) => total + row[1], 0)]);
    breakdown(general ? "Complaints and Feedback" : "Department Breakdown", "College Department", [...departments]);
    if (!general) {
      breakdown("Category Breakdown", "Category", c.categories.map(row => [row.label, row.count]));
      const records = (name, rows) => sheet(name, ["Reference ID", "Subject", "Department", "Category", "Submitted", "Status"],
        [28, 44, 22, 26, 28, 20], rows.map(row => [text(row.reference), text(row.subject), row.department,
          text(row.category), date(row.received), row.status]));
      records("Complaint Records", c.details);
      sheet("Resolutions", ["Reference ID", "Subject", "Documented Officer Feedback", "Resolved"],
        [28, 38, 62, 28], c.details.filter(row => row.resolved)
          .map(row => [text(row.reference), text(row.subject), text(row.actions), date(row.resolvedAt)]));
      records("Outstanding Concerns", c.details.filter(row => ["Submitted", "Under Review", "In Progress"].includes(row.status)));
    }
  }
  if (g && general) {
    sheet("Student Council Activities", ["Month", "Meetings", "Accomplishments", "Documents", "Announcements", "Assessments Closed"],
      [18, 16, 23, 18, 22, 22], g.trend.map(({ month, meetings, council, documents, announcements, surveys }) =>
        [month, meetings, council, documents, announcements, surveys ?? "Restricted"]),
      ["Total", g.totals.meetings, g.totals.council, g.totals.documents, g.totals.announcements, g.totals.surveys ?? "Restricted"]);
  } else if (g) {
    const a = g.totals.attendance;
    const total = a && ["Total", null, a.required, a.attended, rate(a.rate)];
    const attendance = ["Expected Meetings", "Attended Meetings", "Attendance Rate"];
    sheet("Council Meetings", ["Meeting Title", "Date", "Expected Officers", "Attended", "Attendance Rate"],
      [42, 20, 21, 16, 21], g.meetings.map(row => [text(row.title), date(row.date), row.required, row.attended, rate(row.rate)]), total);
    sheet("Officer Attendance", ["Officer Name", "Position", ...attendance], [34, 34, 21, 21, 21],
      g.officers.map(row => [text(row.name), text(row.position), row.required, row.attended, rate(row.rate)]), total);
    sheet("Council Accomplishments", ["Completed Activity", "Date", "Documented Outcome"], [40, 20, 66],
      g.records.filter(row => row.kind === "council").map(row => [text(row.title), date(row.date), text(row.outcome)]));
    sheet("Governance Documents", ["Document Title", "Type", "Date", "Status"], [46, 32, 20, 18],
      g.records.filter(row => row.kind === "document").map(row => [text(row.title), text(row.category), date(row.date),
        row.status === "published" ? "Published" : "Approved"]));
    sheet("Published Announcements", ["Announcement Title", "Published"], [66, 30],
      g.announcements.map(row => [text(row.title), date(row.date)]));
  }
  const info = [
    ["Report Reference", "SSU-" + metadata.key.slice(0, 16).toUpperCase() + "-" + metadata.version],
    ["Council Term", text(report.councilTerm)],
    ["Report Coverage", [scope, filters.complaintStatus, filters.council].filter(Boolean).join(" · ")],
    ...(p && !general && p.catalog.length ? [[p.catalog.length === 1 ? "Activity" : "Activities",
      p.catalog.map(row => text(row.title)).join("\n")]] : []),
    ["Academic Scope", academicScope || "University-wide"],
    ["Generated By", text(report.generatedBy)], ["Position", text(report.role)],
    ["Date Generated", date(metadata.generatedAt)], ["Data Cutoff", date(report.cutoff)],
  ];
  sheet("Report Information", ["Field", "Details"], [31, 72], info);
  return book;
}
