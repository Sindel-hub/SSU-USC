import { manilaDate } from "../../shared/consolidated-reporting-model.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";
import { COMPLAINT_DEPARTMENTS, COMPLAINT_STATUSES, COMPLAINT_STATUS_COLORS, complaintStatusKey, complaintDepartmentSummary } from "../../shared/reporting-model.mjs?v=verified-complaint-departments";
import { departmentStyle, yearKey } from "../../shared/module-analytics-model.mjs";
import { bars, button, donut, element, metricGrid, panel, trend } from "./report-charts.js?v=integrated-reports";

export function table(parent, headings, rows, { search = false, sort = false, filters, searchColumns, action, pagination = true, emptyLabel = "No records for this scope." } = {}) {
  if (!rows.length) { parent.append(element("p", emptyLabel, "reports-chart-empty")); return; }
  const wrapper = element("div", null, "reports-table-scroll");
  const grid = element("table", null, "reports-table");
  const head = element("tr");
  const tbody = element("tbody");
  const shown = element("span");
  shown.setAttribute("role", "status");
  const back = element("button", "Previous"), next = element("button", "Next");
  back.type = next.type = "button";
  let page = 0, query = "", sorted = null, descending = false;
  const tools = element("div", null, "reports-table-tools");
  for (const [index, heading] of headings.entries()) {
    const cell = element("th");
    cell.scope = "col";
    if (sort && heading !== "Download") {
      cell.append(button(heading, () => {
        descending = sorted === index ? !descending : false;
        sorted = index;
        page = 0;
        render();
      }));
    } else cell.textContent = heading;
    head.append(cell);
  }
  grid.append(element("thead"), tbody);
  grid.tHead.append(head);
  wrapper.append(grid);
  if (search) {
    const searchLabel = element("label", "Search records ");
    const field = element("input");
    field.type = "search";
    field.oninput = () => { query = field.value.toLowerCase(); page = 0; render(); };
    searchLabel.append(field);
    tools.append(searchLabel);
  }
  const filtersApplied = new Map();
  for (const filter of filters ? [filters].flat() : []) {
    const filterLabel = element("label", filter.label + " ");
    const select = element("select");
    select.append(new Option("All " + filter.label.toLowerCase(), ""), ...filter.options.map(value => new Option(value, value)));
    if (filter.value && !filter.options.includes(filter.value)) select.append(new Option(filter.value, filter.value));
    select.value = filter.value || "";
    filtersApplied.set(filter.column, select.value);
    select.onchange = () => { filtersApplied.set(filter.column, select.value); page = 0; render(); };
    filterLabel.append(select);
    tools.append(filterLabel);
  }
  if (action) tools.append(action);
  if (tools.childElementCount) parent.append(tools);
  parent.append(wrapper);
  const paging = element("div", null, "reports-pagination");
  paging.append(back, shown, next);
  if (pagination) parent.append(paging);
  back.onclick = () => { page--; render(); };
  next.onclick = () => { page++; render(); };
  function render() {
    for (const [index, cell] of [...head.cells].entries()) {
      if (index === sorted) cell.setAttribute("aria-sort", descending ? "descending" : "ascending");
      else cell.removeAttribute("aria-sort");
    }
    const text = cell => cell instanceof Node ? cell.textContent : String(cell?.value ?? cell ?? "");
    const sortValue = cell => String(cell?.sort ?? text(cell));
    const filtered = rows.filter(row => [...filtersApplied].every(([index, value]) => !value || text(row[index]) === value) &&
      (!query || row.some((cell, index) => (!searchColumns || searchColumns.includes(index)) && text(cell).toLowerCase().includes(query))));
    if (sorted !== null) filtered.sort((a, b) => sortValue(a[sorted]).localeCompare(sortValue(b[sorted]), undefined, { numeric: true }) * (descending ? -1 : 1));
    tbody.replaceChildren(...(pagination ? filtered.slice(page * 20, page * 20 + 20) : filtered).map(row => {
      const tr = element("tr");
      tr.append(...row.map(cell => {
        const td = element("td");
        if (cell instanceof Node) td.append(cell);
        else td.textContent = cell?.value ?? cell ?? "Unavailable";
        return td;
      }));
      const open = tr.querySelector("[data-open-record]");
      if (open) {
        tr.classList.add("reports-record-row");
        tr.onclick = event => { if (!event.target.closest("button, a")) open.click(); };
      }
      return tr;
    }));
    shown.textContent = filtered.length ? `Page ${page + 1} of ${Math.ceil(filtered.length / 20)} · ${filtered.length} records` : "No matching records";
    back.disabled = page === 0;
    next.disabled = (page + 1) * 20 >= filtered.length;
  }
  render();
}

const sourceName = { events: "Events", programs: "Programs" };
const date = value => value == null ? "—" : manilaDate(value);
const time = value => value == null ? "—" : new Date(value).toLocaleString("en-PH", { timeZone: "Asia/Manila" });
const series = (key, label) => ({ key, label });
const registrationSeries = [series("registered", "Registered"), series("checkIns", "Attended"), series("completed", "Completed")];
const participationSeries = registrationSeries.map(item => item.key === "completed"
  ? { ...item, color: "#ADDC82" } : item);

const activityNames = {
  meetings: "Finalized council meetings",
  council: "Council accomplishments",
  announcements: "Published announcements",
  documents: "Governance documents",
  surveys: "Needs Assessment activities closed",
};
const metric = (label, value, icon, caption) => ({ label, value: count(value), caption, icon });
const rateMetric = (label, value, icon, part, total, qualifier) => ({
  label, value: value == null ? "Unavailable" : percent(value), icon,
  caption: Number.isFinite(part) && Number.isFinite(total) && total > 0 ? count(part) + " of " + count(total) + " " + qualifier : "",
});

function participationMetrics(p) {
  const t = p.totals;
  const common = [
    metric("Events conducted", t.events, "fa-calendar-days"),
    metric("Programs conducted", t.programs, "fa-globe"),
    metric("Registration records", t.registered, "fa-users"),
  ];
  common.push(rateMetric("Completed attendance rate", t.rate, "fa-circle-check", t.completed, t.registered, "registrations"));
  return common;
}

function complaintMetrics(c, metrics, detailed, filteredStatus) {
  const t = c.totals;
  const snapshot = c.currentSummary;
  if (c.snapshotOnly) return [
    metric("Total complaints", snapshot.total, "fa-inbox"),
    rateMetric("Verified resolution rate", snapshot.verifiedResolutionRate, "fa-circle-check",
      metrics?.verifiedResolved, snapshot.total, "current cases"),
  ];
  const primary = [
    metric("New complaints received", t.received, "fa-inbox", "During the selected period"),
    rateMetric("Verified resolution rate", snapshot?.verifiedResolutionRate ?? c.cutoffSummary?.verifiedResolutionRate ?? (metrics?.cutoffCases > 0 ? metrics.verifiedResolved / metrics.cutoffCases * 100 : null), "fa-circle-check",
      metrics?.verifiedResolved, snapshot?.total ?? c.cutoffSummary?.total ?? metrics?.cutoffCases, filteredStatus && snapshot ? "matching cases at cutoff" : "cases at cutoff"),
  ];
  if (detailed) primary.unshift(metric("Beginning unresolved", t.opening, "fa-list", t.opening == null ? "Incomplete status history" : ""));
  if (detailed) primary.splice(2, 0,
    metric("Resolved during period", t.resolved, "fa-check"),
    metric("Closed during period", t.closed, "fa-box-archive"),
    metric("Unresolved at cutoff", t.ending, "fa-hourglass-half"),
  );
  if (detailed && t.reopened != null) primary.push(metric("Reopened during period", t.reopened, "fa-rotate-left"));
  return primary;
}

function councilMetrics(g, detailed) {
  const { attendance, meetings } = g.totals;
  const items = [];
  if (meetings != null) items.push(metric(g.regularOnly ? "Finalized regular council meetings" : activityNames.meetings, meetings, "fa-calendar-days"));
  if (attendance) items.push(rateMetric(g.regularOnly ? "Regular meeting attendance rate" : "Officer attendance rate", attendance.rate, "fa-user-check", attendance.attended, attendance.required, "expected officer attendances"));
  if (detailed) {
    for (const [key, icon] of [["council", "fa-award"], ["announcements", "fa-bullhorn"],
      ["documents", "fa-file-lines"], ["surveys", "fa-clipboard-list"]]) {
      if (g.totals[key] != null) items.push(metric(activityNames[key], g.totals[key], icon));
    }
    if (g.publications?.length) items.push(metric("Published attendance summaries", g.publications.length, "fa-file-lines"));
    if (g.own?.length) items.push(metric("My meeting attendance records", g.own.length, "fa-calendar-days"));
  }
  return items;
}

function suite(parent) {
  const grid = element("div", null, "reports-chart-grid");
  parent.append(grid);
  return grid;
}

function sourceChart(parent, p, aggregates, filteredSource, chartSeries = registrationSeries) {
  const node = panel("Participation by activity type", "Attended means at least one check-in. Completed requires a check-in and check-out.");
  const groups = aggregates?.bySource || (filteredSource ? [{ source: filteredSource, ...p.totals }] : []);
  bars(node, groups.map(row => ({ ...row, label: sourceName[row.source] })), chartSeries, {
    emptyLabel: "Separate event and program totals are unavailable for this preview.",
  });
  parent.append(node);
}

function statusChart(parent, c, onSelect) {
  const title = c.currentSummary ? "Current complaint status" : "Complaint status at cutoff";
  const node = panel(title);
  node.classList.add("reports-complaint-status");
  const entries = Object.entries(c.counts).filter(([, value]) => Number.isFinite(value) && value >= 0)
    .map(([label, value]) => ({ label, value, color: COMPLAINT_STATUS_COLORS[label], selectable: label !== "Other" || value > 0 }));
  const named = entries.reduce((total, row) => total + row.value, 0);
  if (c.currentSummary?.total > named) entries.push({
    label: "Other", value: c.currentSummary.total - named, color: COMPLAINT_STATUS_COLORS.Other,
  });
  donut(node, entries, { center: "Cases", onSelect,
    emptyLabel: entries.length ? "No cases at this cutoff." : "Status distribution is unavailable for this cutoff." });
  parent.append(node);
}

function studentAttendance(parent, p, finalizedCategories = false) {
  const t = p.totals;
  const outcomes = [
    ["Completed", t.completed],
    ["Incomplete", t.incomplete],
    ["Absent", t.absent],
    ["Provisional", Number.isFinite(t.checkedIn) && Number.isFinite(t.pending) ? t.checkedIn + t.pending : null],
  ];
  // Reconcile the full cohort before charting any subset of its outcomes.
  const balanced = outcomes.every(([, value]) => Number.isFinite(value) && value >= 0)
    && outcomes.reduce((sum, [, value]) => sum + value, 0) === t.registered;
  const unresolved = outcomes[3][1];
  const partial = balanced && finalizedCategories && unresolved > 0;
  const unresolvedNote = count(unresolved) + (unresolved === 1
    ? " registration has unresolved attendance." : " registrations have unresolved attendance.");
  const node = panel("Student attendance outcomes", partial
    ? count(t.registered - unresolved) + " of " + count(t.registered) + " registrations have known outcomes. " + unresolvedNote
    : "Each registration appears in one outcome only.");
  const entries = balanced && (!partial || unresolved < t.registered)
    ? outcomes.filter(([name, value]) => name !== "Provisional" || (!finalizedCategories && value > 0))
    .map(([label, value]) => ({ label, value,
      ...(finalizedCategories && label === "Completed" ? { color: "#ADDC82" } : {}),
    })) : [];
  donut(node, entries, { center: partial ? "Known outcomes" : "Registrations",
    emptyLabel: !balanced ? "Complete outcome totals are unavailable for this selection."
      : partial ? "No known attendance outcomes for this selection." : "No registrations for this selection." });
  parent.append(node);
}

function officerAttendance(parent, g) {
  const node = panel(g.regularOnly ? "Regular Council Meeting Attendance" : "Officer attendance outcomes", null);
  node.classList.add("reports-centered-donut");
  const stats = g.totals.attendance;
  const entries = stats && stats.required >= stats.attended ? [
    { label: "Attended", value: stats.attended },
    { label: "Did not attend", value: stats.required - stats.attended },
  ] : [];
  donut(node, entries, { center: "Expected",
    emptyLabel: stats ? "No finalized meeting attendance records." : "Internal finalized attendance is unavailable for this scope." });
  parent.append(node);
}

function councilBreakdown(parent, g) {
  const node = panel("Council activity breakdown");
  const rows = Object.entries(activityNames).filter(([key]) => Number.isFinite(g.totals[key]))
    .map(([key, label]) => ({ label, total: g.totals[key] }));
  bars(node, rows, [series("total", "Records")]);
  parent.append(node);
}

export function renderGeneral(parent, report, metadata, { preview = false, navigate } = {}) {
  const { participation: p, complaints: c, council: g } = report;
  const metrics = [
    ...(p ? participationMetrics(p) : []),
    ...(c && !preview ? complaintMetrics(c, metadata?.complaints, false) : []),
    ...(g ? councilMetrics(g, false) : []),
  ];
  metricGrid(parent, preview ? "Report preview" : "Key performance indicators", metrics);
  const first = suite(parent);
  const second = preview ? first : suite(parent);
  if (!preview) second.classList.add("reports-overview-breakdowns");
  if (p) {
    sourceChart(first, p, metadata?.participation);
    if (!preview) studentAttendance(first, p);
  }
  if (c && !preview) statusChart(second, c);
  if (g && !preview) {
    councilBreakdown(second, g);
    officerAttendance(second, g);
  }
  if (preview && c) renderComplaints(parent, c, metadata?.complaints, { filters: report.filters, preview, consolidated: true });
  if (!preview) {
    const links = element("div", null, "reports-drill-links");
    if (p) links.append(button("View participation details", () => navigate("participation")));
    if (c) links.append(button("View complaint details", () => navigate("complaints")));
    if (g) links.append(button("View council activity details", () => navigate("council")));
    parent.append(links);
  }
}

function recordTable(parent, title, headings, rows) {
  const details = element("details", null, "reports-disclosure reports-records");
  details.append(element("summary", title + " (" + rows.length + ")"));
  table(details, headings, rows, { search: true, sort: true });
  parent.append(details);
}

export function recordDialog(dialogHost, title, headings, rows, { buttonLabel = title, compact = false } = {}) {
  const trigger = button(buttonLabel, () => {
    const dialog = element("dialog", null, "reports-record-dialog");
    dialog.setAttribute("aria-label", title);
    const header = element("header", null, "reports-dialog-header");
    const close = button("Close", () => dialog.close());
    close.autofocus = true;
    header.append(element("h2", title), close);
    dialog.append(header);
    if (compact) {
      const fields = element("dl", null, "reports-complaint-fields");
      for (const [label, value] of rows) fields.append(element("dt", label), element("dd", value || "—"));
      dialog.append(fields);
    } else table(dialog, headings, rows, { search: true, sort: true });
    dialogHost.append(dialog);
    dialog.addEventListener("close", () => { dialog.remove(); trigger.focus(); }, { once: true });
    dialog.showModal();
  }, compact ? "reports-chart-link" : "reports-primary");
  trigger.setAttribute("aria-haspopup", "dialog");
  return trigger;
}

function studentAttendanceTable(parent, details) {
  table(parent, ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"],
      details.map(row => [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration,
        time(row.timeIn), time(row.timeOut), row.status]), { search: true, sort: true, emptyLabel: "No student records are available in this scope." });
}

export function renderParticipation(parent, p, analytics, { filters, selectAcademic, preview = false, academicOnly = false }) {
  if (!academicOnly) {
    const totals = !preview && analytics?.overview ? analytics.overview : p.totals;
    metricGrid(parent, preview ? "Report preview" : "Participation Overview", [
      metric("Events conducted", totals.events),
      metric("Programs conducted", totals.programs),
      metric("Total registrations", totals.registered),
      metric("Total attendances", totals.checkIns),
      metric("Completed attendances", totals.completed),
      metric("Absent", totals.absent),
    ]);
    parent.lastElementChild.classList.add("reports-participation-kpis");
    const grid = suite(parent);
    sourceChart(grid, { totals }, analytics, filters.source, participationSeries);
    studentAttendance(grid, { totals }, true);
  }
  if (preview) {
    if (p.details.length) {
      const attendance = panel("Student Attendance");
      studentAttendanceTable(attendance, p.details);
      parent.append(attendance);
    }
    return;
  }
  const academicPanel = parent.querySelector(".reports-academic-participation") ||
    element("section", null, "reports-academic-participation");
  academicPanel.replaceChildren(element("h2", "Academic Participation"));
  const academic = analytics?.academicGroups || p.groups;
  const comparisons = element("div", null, "reports-chart-grid reports-academic-grid");
  const selector = (field, label, all) => {
    const wrapper = element("label", label, "reports-academic-filter");
    const select = element("select");
    select.dataset.academicField = field;
    const choices = academic[field].filter(row => row.label !== "Not recorded");
    select.append(new Option(all, ""), ...choices.map(row => new Option(row.label, row.label)));
    select.value = filters[field] || "";
    select.disabled = field === "program" && !filters.college;
    select.onchange = () => selectAcademic(field, select.value);
    wrapper.append(select);
    return wrapper;
  };

  const departments = panel("Department Analytics");
  const filtersRow = element("div", null, "reports-academic-filters");
  filtersRow.append(selector("college", "Academic department", "All departments"),
    selector("program", "Academic program", "All programs"), selector("yearLevel", "Year level", "All years"));
  academicPanel.append(filtersRow);
  bars(departments, academic.college.map(row => ({
    ...row, label: row.label === "Not recorded" ? row.label : departmentStyle(row.label).abbreviation,
  })), participationSeries, { columns: academic.college.length <= 6 &&
    academic.college.every(row => row.label === "Not recorded" || departmentStyle(row.label).abbreviation.length <= 8) });

  const programs = panel("Program Analytics", filters.college || "Select a department to view its programs.");
  if (filters.college) bars(programs, academic.program, participationSeries);
  else programs.append(element("p", "Select a department to display program participation.", "reports-chart-empty reports-academic-empty"));

  const years = panel("Year Level Analytics", "Registered, attended, and completed by year level");
  years.classList.add("reports-academic-wide");
  const sortedYears = [...academic.yearLevel].sort((a, b) =>
    (Number(yearKey(a.label)) || Infinity) - (Number(yearKey(b.label)) || Infinity) || a.label.localeCompare(b.label));
  bars(years, sortedYears, participationSeries, { columns: sortedYears.length <= 6 &&
    sortedYears.every(row => row.label.length <= 16) });
  comparisons.append(departments, programs, years);

  academicPanel.append(comparisons);
  if (filters.program && filters.yearLevel) {
    const sections = panel("Section Analytics & Student Records");
    sections.append(selector("section", "Academic section", "All sections"));
    bars(sections, academic.section, participationSeries);
    studentAttendanceTable(sections, p.details);
    academicPanel.append(sections);
  }
  if (academicOnly) return;
  parent.append(academicPanel);
  const records = panel("Activity participation summary");
  const totals = new Map(analytics?.byActivity.map(row => [row.source + "/" + row.id, row]));
  const formatRate = value => Number.isFinite(value) ? percent(value) : "Unavailable";
  table(records, ["Activity", "Type", "Activity date", "Status", "Status basis", "Registered", "Attended", "Completed", "Incomplete", "Absent", "Check-in rate", "Completion rate"],
    p.catalog.map(row => {
      const stats = totals.get(row.source + "/" + row.id);
      return [row.title, sourceName[row.source], date(row.date), row.status, row.basis || "—", stats?.registered, stats?.checkIns,
        stats?.completed, stats?.incomplete, stats?.absent, formatRate(stats?.checkInRate), formatRate(stats?.rate)];
    }), { search: true, sort: true, filters: { label: "Activity type", column: 1, options: [...new Set(p.catalog.map(row => sourceName[row.source]))] } });
  parent.append(records);
}

export function complaintSummaryTable(parent, groups, onSelect) {
  const { rows, total } = complaintDepartmentSummary(groups, { verifiedOnly: true });
  const summary = panel("Complaint Status by Department");
  const cell = (value, department, status) => value > 0 && onSelect
    ? button(String(value), () => onSelect(department, status), "reports-chart-link") : value;
  table(summary, ["Department", ...COMPLAINT_STATUSES, "Total"], [...rows, total].map(row => [
    row.department, ...COMPLAINT_STATUSES.map(status => row === total ? row.counts[status] : cell(row.counts[status], row.department, status)),
    row === total ? row.total : cell(row.total, row.department, ""),
  ]), { pagination: false });
  summary.querySelector("tbody tr:last-child")?.classList.add("reports-department-total");
  const other = total.total - Object.values(total.counts).reduce((sum, count) => sum + count, 0);
  if (other > 0) summary.append(element("p", other + " records have an unrecognized status and appear in Total.", "reports-section-caption"));
  parent.append(summary);
}

export function complaintRecords(parent, rows, openRecord, { department = "", status = "" } = {}) {
  const headings = ["Reference ID", "Subject", "College Department", "Date Submitted", "Status"];
  table(parent, headings, rows.map(row => {
    const values = [row.reference || "Not Recorded", row.subject || "Untitled complaint", COMPLAINT_DEPARTMENTS.includes(row.department) ? row.department : "—",
      row.received ? { value: date(row.received), sort: row.received } : "Not Recorded", complaintStatusKey(row.status)];
    const open = openRecord ? button(values[1], () => openRecord(row, open), "reports-chart-link") :
      recordDialog(parent, "Complaint details", [], [
        ...headings.map((label, i) => [label, values[i]?.value ?? values[i]]),
        ...(row.category ? [["Category", row.category]] : []),
        ...(row.description ? [["Complaint Details", row.description]] : []),
      ],
        { compact: true, buttonLabel: values[1] });
    open.dataset.openRecord = "";
    return [values[0], open, ...values.slice(2)];
  }), { search: true, searchColumns: [0, 1], sort: true, filters: [
    { label: "College Department", column: 2, value: department, options: COMPLAINT_DEPARTMENTS.filter(code => rows.some(row => row.department === code)) },
    { label: "Status", column: 4, value: status, options: [...new Set(rows.map(row => complaintStatusKey(row.status)))] },
  ] });
}

export function renderComplaints(parent, c, analytics, { filters, preview = false, consolidated = false }) {
  const complete = Object.values(c.counts).every(Number.isFinite);
  const total = c.currentSummary?.total ?? c.cutoffSummary?.total ?? (complete ? Object.values(c.counts).reduce((sum, value) => sum + value, 0) : null);
  const stats = [
    metric(c.snapshotOnly ? "Total complaints" : c.currentSummary ? "Current complaint total" : "Total complaints at cutoff", total, "fa-inbox"),
    ...(!c.snapshotOnly ? complaintMetrics(c, analytics, true, filters.complaintStatus)
      .filter(item => item.label !== "Verified resolution rate") : []),
    ...Object.entries(c.counts).map(([status, value]) => metric(status, value)),
    complaintMetrics(c, analytics, false, filters.complaintStatus).find(item => item.label === "Verified resolution rate"),
  ];
  metricGrid(parent, consolidated ? "Complaints & Feedback" : preview ? "Report preview" : "Complaint indicators", stats);
  const grid = suite(parent);
  grid.classList.add("reports-complaint-summary");
  const records = panel("Complaint Records");
  const results = element("div");
  records.append(results);
  const showRecords = (department, status) => {
    results.replaceChildren();
    complaintRecords(results, c.details.map(row => ({
      ...row, description: analytics?.recordDescriptions?.[row.id],
    })), null, { department, status });
  };
  const investigate = c.details.length && !preview ? (department, status) => {
    showRecords(department, status);
    if (department) {
      records.scrollIntoView({ block: "start" });
      records.querySelector("h2").focus();
    }
  } : null;
  statusChart(grid, c, investigate ? row => investigate("", row.label) : null);
  const groups = analytics?.departmentRows || c.departments;
  const breakdown = panel("Complaints by department");
  const rows = complaintDepartmentSummary(groups, { verifiedOnly: true }).rows.map(row => ({
    label: row.department, total: row.total, color: departmentStyle(row.department).color,
  }));
  bars(breakdown, rows, [series("total", "Cases")], {
    integer: true, onSelect: investigate ? row => investigate(row.label, "") : null,
  });
  grid.append(breakdown);
  if (analytics?.categories?.length || analytics?.activity?.length) {
    const breakdown = suite(parent);
    const categories = panel("Recurring categories");
    bars(categories, analytics.categories.map(row => ({ label: row.label, share: row.percentage })), [series("share", "Share")], { rate: true });
    const activity = panel("Monthly complaint activity");
    if (analytics.activity.length) trend(activity, analytics.activity, [series("submitted", "Submitted"), series("resolved", "Resolved")], { integer: true });
    breakdown.append(categories, activity);
  }
  if (preview) return;
  complaintSummaryTable(parent, groups, investigate);
  if (c.unverifiable?.length) recordTable(records, "Cases with incomplete status history", ["Reference ID", "College Department", "Date Submitted"],
    c.unverifiable.map(row => [row.reference || "Not Recorded", row.department, time(row.received)]));
  records.querySelector("h2").tabIndex = -1;
  showRecords();
  parent.append(records);
}

export function renderCouncil(parent, g, { preview = false }) {
  metricGrid(parent, preview ? "Report preview" : "Council activity indicators", councilMetrics(g, true));
  const grid = suite(parent);
  officerAttendance(grid, g);
  councilBreakdown(grid, g);
  if (preview) return;
  const officerChart = panel(g.regularOnly ? "Regular meeting attendance by position" : "Officer attendance by position");
  bars(officerChart, g.officers.map(row => ({
    ...row, label: row.name + (row.position ? " · " + row.position : ""),
    note: count(row.attended) + " of " + count(row.required) + " expected meetings",
  })), [series("rate", "Attendance rate")], { rate: true });
  parent.append(officerChart);

  const contributions = suite(parent);
  for (const [kind, title] of [["council", "Council accomplishments by category"]]) {
    const totals = new Map();
    for (const row of g.records) {
      if (row.kind !== kind) continue;
      const category = row.category || "Uncategorized";
      totals.set(category, (totals.get(category) || 0) + 1);
    }
    const node = panel(title);
    bars(node, [...totals].map(([label, total]) => ({ label, total })), [series("total", "Records")]);
    contributions.append(node);
  }
  const records = panel("Supporting council records");
  const actions = element("div", null, "reports-record-actions");
  records.append(actions);
  const add = (title, headings, rows) => actions.append(recordDialog(records, title, headings, rows));
  const governanceRecords = g.records.filter(row => row.kind === "council" || row.kind === "document");
  if (governanceRecords.length) add("Accomplishments and governance documents",
    ["Title", "Category", "Date", "Date basis", "Status", "Reference", "Description", "Related activity", "Outcome"],
    governanceRecords.map(row => [row.title, row.category, date(row.date), row.basis, row.status, row.reference, row.description, row.related, row.outcome]));
  if (g.meetings.length) add("Meeting attendance", ["Meeting", "Date", "Expected", "Attended", "Notified", "Unnotified", "Attendance Rate"],
    g.meetings.map(row => [row.title, date(row.date), row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
  if (g.officers.length) add("Individual officer attendance", ["Officer", "Position", "Expected", "Attended", "Notified", "Unnotified", "Attendance Rate"],
    g.officers.map(row => [row.name, row.position, row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
  if (g.publications?.length) add("Published attendance summaries", ["Month", "Version", "Expected", "Attended", "Attendance Rate"],
    g.publications.map(row => [row.month, row.version, row.required, row.attended, percent(row.rate)]));
  if (g.own?.length) add("My meeting attendance", ["Meeting", "Date", "Status"], g.own.map(row => [row.title, date(row.date), row.status]));
  if (g.announcements.length) add("Published announcements", ["Announcement", "Category", "Date"], g.announcements.map(row => [row.title, row.category, date(row.date)]));
  if (g.surveys.length) add("Closed Needs Assessment surveys", ["Survey", "Date", "Date basis", "Responses"],
    g.surveys.map(row => [row.title, date(row.date), row.basis, count(row.responses)]));
  if (!actions.childElementCount) records.append(element("p", "No supporting records available for this scope.", "reports-chart-empty"));
  parent.append(records);
}
