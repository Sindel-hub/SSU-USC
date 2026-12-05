import { manilaDate } from "../../shared/consolidated-reporting-model.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";
import { COMPLAINT_STATUS_COLORS, complaintStatusKey } from "../../shared/reporting-model.mjs";
import { departmentStyle } from "../../shared/module-analytics-model.mjs";
import { bars, button, donut, element, metricGrid, panel, trend } from "./report-charts.js";

export function table(parent, headings, rows, { search = false, sort = false, filters, emptyLabel = "No records for this scope." } = {}) {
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
  let filterIndex = null, filterValue = "";
  if (filters) {
    filterIndex = filters.column;
    const filterLabel = element("label", filters.label + " ");
    const select = element("select");
    select.append(new Option("All " + filters.label.toLowerCase(), ""), ...filters.options.map(value => new Option(value, value)));
    select.onchange = () => { filterValue = select.value; page = 0; render(); };
    filterLabel.append(select);
    tools.append(filterLabel);
  }
  if (tools.childElementCount) parent.append(tools);
  parent.append(wrapper);
  const paging = element("div", null, "reports-pagination");
  paging.append(back, shown, next);
  parent.append(paging);
  back.onclick = () => { page--; render(); };
  next.onclick = () => { page++; render(); };
  function render() {
    for (const [index, cell] of [...head.cells].entries()) {
      if (index === sorted) cell.setAttribute("aria-sort", descending ? "descending" : "ascending");
      else cell.removeAttribute("aria-sort");
    }
    const text = cell => cell instanceof Node ? cell.textContent : String(cell?.value ?? cell ?? "");
    const sortValue = cell => String(cell?.sort ?? text(cell));
    const filtered = rows.filter(row => (!filterValue || row[filterIndex] === filterValue) &&
      (!query || row.some(cell => text(cell).toLowerCase().includes(query))));
    if (sorted !== null) filtered.sort((a, b) => sortValue(a[sorted]).localeCompare(sortValue(b[sorted]), undefined, { numeric: true }) * (descending ? -1 : 1));
    tbody.replaceChildren(...filtered.slice(page * 20, page * 20 + 20).map(row => {
      const tr = element("tr");
      tr.append(...row.map(cell => {
        const td = element("td");
        if (cell instanceof Node) td.append(cell);
        else td.textContent = cell?.value ?? cell ?? "Unavailable";
        return td;
      }));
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
const activitiesSeries = [series("events", "Events"), series("programs", "Programs")];
const complaintSeries = [series("received", "Received"), series("resolved", "Resolved"), series("closed", "Closed")];
const activityNames = {
  meetings: "Finalized council meetings",
  council: "Council accomplishments",
  officer: "Officer contributions",
  announcements: "Published announcements",
  documents: "Governance documents",
  surveys: "Needs Assessment activities closed",
};
const metric = (label, value, icon, caption) => ({ label, value: count(value), caption, icon });
const rateMetric = (label, value, icon, part, total, qualifier) => ({
  label, value: value == null ? "Unavailable" : percent(value), icon,
  caption: Number.isFinite(part) && Number.isFinite(total) && total > 0 ? count(part) + " of " + count(total) + " " + qualifier : "",
});

function participationMetrics(p, detailed) {
  const t = p.totals;
  const common = [
    metric("Events conducted", t.events, "fa-calendar-days"),
    metric("Programs conducted", t.programs, "fa-globe"),
    metric("Registration records", t.registered, "fa-users"),
  ];
  if (detailed) common.push(
    metric("Registered students", t.uniqueRegistered, "fa-user-plus"),
    metric("Attending students", t.uniqueAttending, "fa-user-check"),
    rateMetric("Check-in attendance rate", t.checkInRate, "fa-arrow-right-to-bracket", t.checkIns, t.registered, "registrations"),
  );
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
    rateMetric("Verified resolution rate", snapshot?.verifiedResolutionRate ?? (metrics?.cutoffCases > 0 ? metrics.verifiedResolved / metrics.cutoffCases * 100 : null), "fa-circle-check",
      metrics?.verifiedResolved, snapshot?.total ?? metrics?.cutoffCases, filteredStatus && snapshot ? "matching cases at cutoff" : "cases at cutoff"),
  ];
  if (detailed) primary.unshift(metric("Beginning unresolved", t.opening, "fa-list", t.opening == null ? "Incomplete status history" : ""));
  if (detailed) primary.splice(2, 0,
    metric("Resolved during period", t.resolved, "fa-check"),
    metric("Closed during period", t.closed, "fa-box-archive"),
    metric("Unresolved at cutoff", t.ending ?? metrics?.openAtCutoff, "fa-hourglass-half"),
  );
  if (detailed && t.reopened != null) primary.push(metric("Reopened during period", t.reopened, "fa-rotate-left"));
  return primary;
}

function councilMetrics(g, detailed) {
  const { attendance, meetings } = g.totals;
  const items = [];
  if (meetings != null) items.push(metric(g.regularOnly ? "Finalized regular council meetings" : activityNames.meetings, meetings, "fa-calendar-days"));
  if (attendance) items.push(rateMetric(g.regularOnly ? "Regular meeting attendance rate" : "Officer attendance rate", attendance.rate, "fa-user-check", attendance.attended, attendance.required, "required attendances"));
  if (detailed) {
    for (const [key, icon] of [["council", "fa-award"], ["officer", "fa-users"], ["announcements", "fa-bullhorn"],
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

function transitionTrends(parent, c) {
  const node = panel("Complaint activity by month", "Received, resolved, and closed during each month in scope.");
  trend(node, c.trend, complaintSeries);
  parent.append(node);
}

function sourceChart(parent, p, aggregates, filteredSource) {
  const node = panel("Participation by activity type", "Attended means at least one check-in. Completed requires a check-in and check-out.");
  const groups = aggregates?.bySource || (filteredSource ? [{ source: filteredSource, ...p.totals }] : []);
  bars(node, groups.map(row => ({ ...row, label: sourceName[row.source] })), registrationSeries, {
    emptyLabel: "Separate event and program totals are unavailable for this preview.",
  });
  parent.append(node);
}

function statusChart(parent, c, onSelect, filteredStatus) {
  const title = c.snapshotOnly ? "Current complaint status" : filteredStatus && c.currentSummary ? "Matching complaints at cutoff" : "Complaint status at cutoff";
  const node = panel(title, c.snapshotOnly ? null : "Includes cases received before the selected period.");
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

function studentAttendance(parent, p) {
  const node = panel("Student attendance outcomes", "Each registration appears in one outcome only.");
  const t = p.totals;
  const outcomes = [
    ["Completed", t.completed, "#196681"],
    ["Incomplete", t.incomplete, "#9e621d"],
    ["Absent", t.absent, "#a14660"],
    ["Provisional", Number.isFinite(t.checkedIn) && Number.isFinite(t.pending) ? t.checkedIn + t.pending : null, "#657b94"],
  ];
  // A partial status set must never be shown as if it represents the full registration cohort.
  const balanced = outcomes.every(([, value]) => Number.isFinite(value) && value >= 0)
    && outcomes.reduce((sum, [, value]) => sum + value, 0) === t.registered;
  const entries = balanced ? outcomes.filter(([name, value]) => name !== "Provisional" || value > 0)
    .map(([label, value, color]) => ({ label, value, color })) : [];
  donut(node, entries, { center: "Registrations",
    emptyLabel: balanced ? "No registrations for this selection." : "Complete outcome totals are unavailable for this selection." });
  parent.append(node);
}

function officerAttendance(parent, g) {
  const node = panel(g.regularOnly ? "Regular Council Meeting Attendance" : "Officer attendance outcomes", "Finalized required officer-meeting records.");
  const stats = g.totals.attendance;
  const entries = stats && stats.required >= stats.attended ? [
    { label: "Attended", value: stats.attended, color: "#23766c" },
    { label: "Did not attend", value: stats.required - stats.attended, color: "#af772b" },
  ] : [];
  donut(node, entries, { center: "Required",
    emptyLabel: stats ? "No finalized required attendance records." : "Internal finalized attendance is unavailable for this scope." });
  parent.append(node);
}

function councilBreakdown(parent, g) {
  const node = panel("Council activity breakdown", "Counts by record type.");
  const rows = Object.entries(activityNames).filter(([key]) => Number.isFinite(g.totals[key]))
    .map(([key, label]) => ({ label, total: g.totals[key] }));
  bars(node, rows, [series("total", "Records")]);
  parent.append(node);
}

function periods(parent, p, c, g) {
  const available = [p?.trend, c?.trend, g?.trend].some(rows => rows?.length > 1);
  if (!available) return;
  const section = element("section", null, "reports-section");
  section.append(element("h2", "Monthly trends"), element("p", "Partial months reflect the dates and cutoff selected.", "reports-section-caption"));
  const grid = suite(section);
  if (p?.trend.length > 1) {
    const activity = panel("Events and programs conducted");
    trend(activity, p.trend, activitiesSeries);
    const participation = panel("Student participation");
    trend(participation, p.trend, registrationSeries);
    grid.append(activity, participation);
  }
  if (c?.trend.length > 1) transitionTrends(grid, c);
  if (g?.trend.length > 1) {
    const attendance = panel(g.regularOnly ? "Regular Council Meeting attendance by month" : "Officer attendance rate by month");
    trend(attendance, g.trend.map(row => ({ month: row.month, rate: row.attendance?.rate })),
      [series("rate", "Officer attendance rate")], { rate: true });
    grid.append(attendance);
  }
  parent.append(section);
}

export function renderGeneral(parent, report, metadata, { preview = false, navigate } = {}) {
  const { participation: p, complaints: c, council: g } = report;
  const metrics = [
    ...(p ? participationMetrics(p, false) : []),
    ...(c ? complaintMetrics(c, metadata?.complaints, preview) : []),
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
  if (c) {
    statusChart(second, c);
    if (preview && !c.snapshotOnly) reconciliation(second, c);
  }
  if (g && !preview) {
    councilBreakdown(second, g);
    officerAttendance(second, g);
  }
  if (!preview) {
    periods(parent, p, c, g);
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

export function renderParticipation(parent, p, analytics, { filters, drill, breadcrumbs, preview = false }) {
  metricGrid(parent, preview ? "Report preview" : "Participation indicators", participationMetrics(p, true));
  const grid = suite(parent);
  sourceChart(grid, p, analytics, filters.source);
  studentAttendance(grid, p);
  if (preview) return;
  const levels = [["college", "Department participation"], ["program", "Academic program participation"],
    ["yearLevel", "Year-level participation"], ["section", "Section participation"]];
  const index = levels.findIndex(([key]) => !filters[key]);
  const groups = panel(index === -1 ? "Selected section" : levels[index][1], "Registration and attendance by academic classification.");
  groups.append(breadcrumbs);
  if (index >= 0) {
    const [level] = levels[index];
    bars(groups, p.groups[level].map(row => ({
      ...row, color: level === "college" ? departmentStyle(row.label.replace(/ \([^)]*\)$/, "")).color : undefined,
      selectable: row.label !== "Not recorded",
    })), registrationSeries, { onSelect: row => drill(level, row.label) });
  } else {
    bars(groups, [{ ...p.totals, label: filters.section }], registrationSeries);
  }
  parent.append(groups);
  periods(parent, p);
  const records = panel("Activity comparison");
  const totals = new Map(analytics?.byActivity.map(row => [row.source + "/" + row.id, row]));
  const formatRate = value => Number.isFinite(value) ? percent(value) : "Unavailable";
  table(records, ["Activity", "Type", "Activity date", "Status", "Status basis", "Registered", "Attended", "Completed", "Incomplete", "Absent", "Check-in rate", "Completion rate"],
    p.catalog.map(row => {
      const stats = totals.get(row.source + "/" + row.id);
      return [row.title, sourceName[row.source], date(row.date), row.status, row.basis || "—", stats?.registered, stats?.checkIns,
        stats?.completed, stats?.incomplete, stats?.absent, formatRate(stats?.checkInRate), formatRate(stats?.rate)];
    }), { search: true, sort: true, filters: { label: "Activity type", column: 1, options: [...new Set(p.catalog.map(row => sourceName[row.source]))] } });
  if (p.details.length) recordTable(records, "Individual student attendance",
    ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"],
    p.details.map(row => [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration,
      time(row.timeIn), time(row.timeOut), row.status]));
  parent.append(records);
}

export function complaintClassification(value) {
  const college = departmentStyle(value?.replace(/ \([^)]*\)$/, ""));
  if (college.aliases) return { kind: "college", label: college.name, color: college.color };
  if (/^(bachelor|master|doctor|associate|diploma)\b/i.test(value || "")) return { kind: "program", label: value };
  return { kind: "other", label: value || "Not recorded" };
}

function reconciliation(parent, c) {
  const node = panel("Unresolved complaint reconciliation", "Closures after resolution are excluded from the subtraction.");
  const t = c.totals;
  const steps = [
    ["Beginning unresolved", t.opening], ["New cases", t.received, "+"], ["Reopened", t.reopened, "+"],
    ["Resolved from open", t.resolved, "−"], ["Closed without resolution", t.closedWithoutResolution, "−"],
    ["Ending unresolved", t.ending],
  ];
  if (steps.every(([, value]) => Number.isFinite(value))) {
    const track = element("ol", null, "reports-reconcile");
    for (const [name, value, symbol] of steps) {
      const item = element("li", null);
      if (symbol) item.dataset.change = symbol;
      item.append(element("span", name), element("strong", (symbol || "") + count(value)));
      track.append(item);
    }
    node.append(track);
  } else {
    node.append(element("p", "Historical status records are incomplete for this selection.", "reports-chart-empty"));
  }
  parent.append(node);
}

export function renderComplaints(parent, c, analytics, { filters, preview = false }) {
  metricGrid(parent, preview ? "Report preview" : "Complaint indicators", complaintMetrics(c, analytics, true, filters.complaintStatus));
  if (!c.snapshotOnly && filters.complaintStatus) parent.append(element("p",
    "Period totals and historical status figures include all statuses. The filter limits the current snapshot, classifications, and case records.",
    "reports-section-caption"));
  const grid = suite(parent);
  grid.classList.add("reports-complaint-summary");
  const records = panel("Authorized complaint records");
  const results = element("div");
  const classification = value => c.snapshotOnly
    ? { kind: "department", label: value || "Not recorded", color: complaintClassification(value).color }
    : complaintClassification(value);
  const classificationGroups = new Map();
  for (const row of c.departments) {
    const { kind, label, color } = classification(row.department);
    if (!classificationGroups.has(kind)) classificationGroups.set(kind, new Map());
    const named = classificationGroups.get(kind);
    const group = named.get(label) || { kind, label, color, total: 0 };
    group.total += row.count;
    named.set(label, group);
  }
  let selected = {};
  const showRecords = () => {
    const next = element("div");
    if (selected.status || selected.group) {
      const summary = element("div", null, "reports-table-tools");
      summary.append(element("p", [selected.status, selected.group?.label].filter(Boolean).join(" · ")),
        button("Clear record filters", () => { selected = {}; showRecords(); records.querySelector("h2").focus(); }));
      next.append(summary);
    }
    const matches = (status, department) => {
      if (selected.status && complaintStatusKey(status) !== selected.status) return false;
      if (!selected.group) return true;
      const group = classification(department);
      return group.kind === selected.group.kind && group.label === selected.group.label;
    };
    table(next, ["Case ID", "Recorded classification", "Received", "Status"],
      c.details.filter(row => matches(row.status, row.department)).map(row => [row.id, row.department, date(row.received), row.status]),
      { search: true, sort: true, emptyLabel: "No matching authorized complaint records." });
    results.replaceChildren(next);
  };
  const investigate = c.details.length && !preview ? (kind, value) => {
    selected[kind] = value;
    showRecords();
    records.scrollIntoView({ block: "start" });
    records.querySelector("h2").focus();
  } : null;
  statusChart(grid, c, investigate ? row => investigate("status", row.label) : null, filters.complaintStatus);
  if (!preview && !c.snapshotOnly) reconciliation(grid, c);
  if (c.trend.length > 1) transitionTrends(parent, c);
  if (preview) return;
  const breakdowns = suite(parent);
  if (c.snapshotOnly) {
    const breakdown = panel("Complaints by department");
    const rows = [...classificationGroups.values()].flatMap(group => [...group.values()]).sort((a, b) => b.total - a.total);
    bars(breakdown, rows, [series("total", "Cases")], { onSelect: investigate ? row => investigate("group", row) : null });
    breakdowns.append(breakdown);
  } else {
    for (const [key, title] of [["college", "Complaints by verified college"], ["program", "Complaints recorded by academic program"],
      ["other", "Other recorded classifications"]]) {
      const rows = [...(classificationGroups.get(key)?.values() || [])].sort((a, b) => b.total - a.total);
      if (!rows.length && key !== "college") continue;
      const chart = panel(title, key === "college" ? "Only recorded college names and recognized college codes are included." : null);
      bars(chart, rows, [series("total", "Cases")], { onSelect: investigate ? row => investigate("group", row) : null,
        emptyLabel: "The selected complaint records do not contain verified colleges." });
      breakdowns.append(chart);
    }
  }
  if (c.departments.length) recordTable(records, "Classification and status breakdown", ["Recorded classification", "Status", "Count"],
    c.departments.map(row => [row.department, row.status, row.count]));
  if (c.unverifiable?.length) recordTable(records, "Cases with incomplete status history", ["Record", "Recorded classification", "Received"],
    c.unverifiable.map(row => [row.id, row.department, time(row.received)]));
  records.querySelector("h2").tabIndex = -1;
  records.append(results);
  showRecords();
  parent.append(records);
}

export function renderCouncil(parent, g, { preview = false }) {
  metricGrid(parent, preview ? "Report preview" : "Council activity indicators", councilMetrics(g, true));
  const grid = suite(parent);
  officerAttendance(grid, g);
  councilBreakdown(grid, g);
  if (preview) return;
  const officerChart = panel(g.regularOnly ? "Regular meeting attendance by position" : "Officer attendance by position", "Officers appear in position order. Counts reflect finalized required attendance.");
  bars(officerChart, g.officers.map(row => ({
    ...row, label: row.name + (row.position ? " · " + row.position : ""),
    note: count(row.attended) + " of " + count(row.required) + " required attendances",
  })), [series("rate", "Attendance rate")], { rate: true });
  parent.append(officerChart);

  const contributions = suite(parent);
  for (const [kind, title] of [["council", "Council accomplishments by category"], ["officer", "Officer contributions by category"]]) {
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
  periods(parent, null, null, g);
  const records = panel("Supporting council records");
  if (g.records.length) recordTable(records, "Accomplishments and governance documents",
    ["Title", "Category", "Date", "Date basis", "Status", "Reference", "Description", "Related activity", "Outcome", "Officer"],
    g.records.map(row => [row.title, row.category, date(row.date), row.basis, row.status, row.reference, row.description, row.related, row.outcome, row.officer]));
  if (g.meetings.length) recordTable(records, "Meeting attendance", ["Meeting", "Date", "Required", "Attended", "Notified", "Unnotified", "Rate"],
    g.meetings.map(row => [row.title, date(row.date), row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
  if (g.officers.length) recordTable(records, "Individual officer attendance", ["Officer", "Position", "Required", "Attended", "Notified", "Unnotified", "Rate"],
    g.officers.map(row => [row.name, row.position, row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
  if (g.publications?.length) recordTable(records, "Published attendance summaries", ["Month", "Version", "Required", "Attended", "Rate"],
    g.publications.map(row => [row.month, row.version, row.required, row.attended, percent(row.rate)]));
  if (g.own?.length) recordTable(records, "My meeting attendance", ["Meeting", "Date", "Status"], g.own.map(row => [row.title, date(row.date), row.status]));
  if (g.announcements.length) recordTable(records, "Published announcements", ["Announcement", "Category", "Date"], g.announcements.map(row => [row.title, row.category, date(row.date)]));
  if (g.surveys.length) recordTable(records, "Closed Needs Assessment surveys", ["Survey", "Date", "Date basis", "Responses"],
    g.surveys.map(row => [row.title, date(row.date), row.basis, count(row.responses)]));
  if (!records.querySelector("details")) records.append(element("p", "No supporting records available for this scope.", "reports-chart-empty"));
  parent.append(records);
}
