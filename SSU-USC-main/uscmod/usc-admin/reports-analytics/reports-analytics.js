import { hostedManagementCall } from "../../shared/hosted-management-client.js";
import { ACADEMIC_LEVELS, manilaDate, REPORT_LABELS } from "../../shared/consolidated-reporting-model.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";
import { COMPLAINT_STATUSES, COMPLAINT_STATUS_COLORS } from "../../shared/reporting-model.mjs";

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}
const label = text => text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, letter => letter.toUpperCase());
const time = value => value == null ? "—" : new Date(value).toLocaleString("en-PH", { timeZone: "Asia/Manila" });
const date = value => value ? manilaDate(value) : "—";
function panel(title) {
  const node = element("section", null, "reports-panel");
  node.append(element("h2", title));
  return node;
}
function displayMetrics(parent, metrics, names = {}) {
  const layout = element("div", null, "reports-metrics");
  for (const [key, value] of Object.entries(metrics)) {
    if (value && typeof value === "object") continue;
    const item = element("div", null, "reports-metric");
    item.append(element("span", names[key] || label(key)), element("strong", ["rate", "checkInRate", "verifiedResolutionRate", "officerAttendance"].includes(key) ? percent(value) : count(value)));
    layout.append(item);
  }
  parent.append(layout);
}
function table(parent, headings, rows, { search = false, sort = false } = {}) {
  if (!rows.length) { parent.append(element("p", "No records for this scope.")); return; }
  const wrapper = element("div", null, "reports-table-scroll");
  const grid = element("table", null, "reports-table");
  const head = element("tr");
  const tbody = element("tbody");
  const shown = element("span");
  const back = element("button", "Previous"), next = element("button", "Next");
  back.type = next.type = "button";
  let page = 0, query = "", sorted = null, descending = false;
  for (const [index, heading] of headings.entries()) {
    const cell = element("th");
    cell.scope = "col";
    if (sort) {
      const button = element("button", heading);
      button.type = "button";
      button.onclick = () => { descending = sorted === index ? !descending : false; sorted = index; page = 0; render(); };
      cell.append(button);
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
    parent.append(searchLabel);
  }
  parent.append(wrapper);
  const paging = element("div", null, "reports-pagination");
  paging.append(back, shown, next);
  parent.append(paging);
  back.onclick = () => { page--; render(); };
  next.onclick = () => { page++; render(); };
  function render() {
    const filtered = rows.filter(row => !query || row.some(cell => String(cell ?? "").toLowerCase().includes(query)));
    if (sorted !== null) filtered.sort((a, b) => String(a[sorted] ?? "").localeCompare(String(b[sorted] ?? ""), undefined, { numeric: true }) * (descending ? -1 : 1));
    tbody.replaceChildren(...filtered.slice(page * 20, page * 20 + 20).map(row => {
      const tr = element("tr");
      tr.append(...row.map(cell => element("td", cell ?? "Unavailable")));
      return tr;
    }));
    shown.textContent = filtered.length ? `Page ${page + 1} of ${Math.ceil(filtered.length / 20)} · ${filtered.length} records` : "No matching records";
    back.disabled = page === 0;
    next.disabled = (page + 1) * 20 >= filtered.length;
  }
  render();
}
const seriesColors = ["#1768ad", "#39a4b6", "#e5a23b", "#7365ad"];
function chart(parent, title, rows, { keys, names = {}, name = row => row.label, choose, asRate = false, columns = false } = {}) {
  const figure = element("section", null, "reports-chart-card");
  figure.append(element("h3", title));
  const values = rows.flatMap(row => keys.map(key => row[key])).filter(Number.isFinite);
  if (!values.length) {
    figure.append(element("p", "No figures available for this scope.", "reports-empty"));
    parent.append(figure);
    return;
  }
  if (keys.length > 1) {
    const legend = element("ul", null, "reports-legend");
    keys.forEach((key, i) => {
      const item = element("li", names[key] || label(key));
      item.style.setProperty("--series", seriesColors[i]);
      legend.append(item);
    });
    figure.append(legend);
  }
  const list = element("div", null, columns ? "reports-columns" : "reports-chart");
  const max = asRate ? 100 : Math.max(1, ...values);
  for (const row of rows) {
    const item = element(choose ? "button" : "div", null, columns ? "reports-column" : "reports-bar");
    if (choose) { item.type = "button"; item.onclick = () => choose(row); }
    const category = name(row);
    const track = element("span", null, "reports-bar-track");
    track.setAttribute("aria-hidden", "true");
    keys.forEach((key, i) => {
      const line = element("span", null, "reports-bar-line");
      line.style.setProperty("--amount", Math.max(0, (row[key] || 0) / max * 100) + "%");
      line.style.setProperty("--series", row.color || seriesColors[i]);
      track.append(line);
    });
    const display = keys.map(key => asRate ? percent(row[key]) : count(row[key]));
    const description = keys.map((key, i) => (names[key] || label(key)) + " " + display[i]).join(", ");
    item.title = category + " · " + description;
    if (choose) item.setAttribute("aria-label", item.title);
    item.append(element("span", category, "reports-bar-label"), track, element("strong", display.join(" / ")));
    list.append(item);
  }
  figure.append(list);
  parent.append(figure);
}
function complaintChart(parent, complaint) {
  const section = element("section", null, "reports-chart-card");
  section.append(element("h3", "Complaint status"));
  const entries = Object.entries(complaint.counts).filter(([, value]) => Number.isFinite(value));
  if (!entries.length) {
    section.append(element("p", "Status history is unavailable for this scope.", "reports-empty"));
  } else {
    const total = entries.reduce((sum, [, value]) => sum + value, 0);
    const wrap = element("div", null, "reports-donut-wrap");
    const ring = element("div", null, "reports-donut");
    ring.setAttribute("aria-hidden", "true");
    ring.append(element("strong", count(total)), element("span", "Cases"));
    const legend = element("ul", null, "reports-legend reports-legend-counts");
    let edge = 0;
    const stops = [];
    entries.forEach(([key, value], index) => {
      const color = COMPLAINT_STATUS_COLORS[key] || seriesColors[index % seriesColors.length];
      if (value > 0) {
        const next = edge + value / total * 100;
        stops.push(color + " " + edge + "% " + next + "%");
        edge = next;
      }
      const item = element("li");
      item.style.setProperty("--series", color);
      item.append(element("span", key), element("strong", count(value)));
      legend.append(item);
    });
    if (stops.length) ring.style.background = "conic-gradient(" + stops.join(", ") + ")";
    wrap.append(ring, legend);
    section.append(wrap);
  }
  parent.append(section);
}
function collapsible(parent, title) {
  const details = element("details", null, "reports-disclosure");
  details.append(element("summary", title));
  const body = element("div", null, "reports-disclosure-body");
  details.append(body);
  parent.append(details);
  return body;
}
function compactMetrics(parent, metrics, keys, names = {}) {
  displayMetrics(parent, Object.fromEntries(keys.filter(key => Object.hasOwn(metrics, key))
    .map(key => [key, metrics[key]])), names);
}

const periodDates = new Intl.DateTimeFormat("en-PH", {
  month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Manila",
});
const cutoffDate = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila",
});
const reportPeriod = (start, end) => periodDates.formatRange(new Date(start), new Date(end - 1));
const counted = (value, unit) => count(value) + " " + unit + (value === 1 ? "" : "s");
const metricRatio = (part, total, suffix) => Number.isFinite(part) && Number.isFinite(total) && total > 0
  ? count(part) + " of " + count(total) + " " + suffix : "";

function summaryCard(title, icon, metrics, action) {
  const card = element("section", null, "reports-summary-card");
  const header = element("div", null, "reports-summary-heading");
  const mark = element("span", null, "reports-summary-icon");
  mark.setAttribute("aria-hidden", "true");
  mark.append(element("i", null, "fa-solid " + icon));
  header.append(mark, element("h3", title));
  const figures = element("dl", null, "reports-summary-figures");
  for (const [name, value, caption] of metrics) {
    const row = element("div", null, "reports-summary-figure");
    const number = element("dd");
    number.append(element("span", value));
    if (caption) number.append(element("small", caption));
    row.append(element("dt", name), number);
    figures.append(row);
  }
  card.append(header, figures);
  if (action) card.append(action);
  return card;
}

function reportSummary(parent, report, detailButton) {
  const { participation: p, complaints: c, council: g } = report;
  const overview = element("section", null, "reports-overview");
  const cards = element("div", null, "reports-summary-grid");
  if (p) {
    const t = p.totals;
    cards.append(summaryCard("Events & Participation", "fa-calendar-days", [
      ["Activities conducted", count(t.events + t.programs), counted(t.events, "event") + " · " + counted(t.programs, "program")],
      ["Check-in attendance rate", percent(t.checkInRate), metricRatio(t.checkIns, t.registered, "registrations checked in")],
      ["Completed attendance rate", percent(t.rate), metricRatio(t.completed, t.registered, "registrations marked complete")],
    ], detailButton?.("participation", "View participation details")));
  }
  if (c) {
    const snapshot = c.currentSummary;
    cards.append(summaryCard("Complaints & Feedback", "fa-message", [
      ["New complaints", count(c.totals.received), "Received during this period"],
      snapshot ? ["Total cases at cutoff", count(snapshot.total), "Includes complaints from earlier periods"]
        : ["Unresolved at period end", count(c.totals.ending), "Includes cases still open from earlier periods"],
      ...(snapshot ? [["Verified resolution rate", percent(snapshot.verifiedResolutionRate), "Based on all cases at cutoff"]]
        : [["Resolved during this period", count(c.totals.resolved)]]),
    ], detailButton?.("complaints", "View complaint details")));
  }
  if (g) {
    const { meetings, council, attendance } = g.totals;
    const figures = [];
    if (meetings != null) figures.push(["Finalized meetings", count(meetings)]);
    if (council != null) figures.push(["Council accomplishments", count(council)]);
    if (attendance) figures.push(["Officer attendance rate", percent(attendance.rate),
      metricRatio(attendance.attended, attendance.required, "required attendances met")]);
    for (const [key, name] of [["officer", "Officer contributions"], ["documents", "Governance documents"],
      ["announcements", "Published announcements"], ["surveys", "Needs Assessment surveys closed"]]) {
      if (figures.length < 3 && g.totals[key] != null) figures.push([name, count(g.totals[key])]);
    }
    if (!figures.length) {
      if (g.publications?.length) figures.push(["Published attendance summaries", count(g.publications.length)]);
      if (g.own?.length) figures.push(["My meeting attendance records", count(g.own.length)]);
    }
    if (figures.length) cards.append(summaryCard("Student Council Activities", "fa-users", figures,
      detailButton?.("council", "View council activity details")));
  }
  if (cards.childElementCount) {
    overview.append(element("h2", "Period at a glance"), cards);
    parent.append(overview);
  }
}

function initialize() {
  const $ = id => document.getElementById(id);
  const form = $("reportFilters");
  const controls = form.elements;
  const content = $("reportsContent");
  const status = $("reportsStatus");
  const context = $("reportContext");
  const tabs = document.querySelector(".reports-tabs");
  const sections = new Map([...tabs.querySelectorAll("[data-tab]")].map(button => [button.dataset.tab, button]));
  const sectionPicker = $("reportSection");
  sectionPicker.replaceChildren(...[...sections].map(([key, button]) => new Option(button.textContent, key)));
  const apply = form.querySelector("button[type=submit]");
  const advanced = $("reportAdvanced");
  const generatePanel = $("reportGeneration");
  const generate = $("reportGenerate"), finalize = $("reportFinalize");
  let tab = "general", preview, lastFilters, epoch = 0, activities = [];
  const call = args => hostedManagementCall("consolidatedReport", args);
  controls.month.value = manilaDate(Date.now()).slice(0, 7);
  const fill = (select, values) => {
    const selected = select.value;
    select.replaceChildren(select.options[0], ...values.map(value => new Option(value.label || value, value.value || value)));
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
  };
  fill(controls.complaintStatus, COMPLAINT_STATUSES);
  function type() { return tab === "generate" ? controls.type.value : tab; }
  function visibility() {
    for (const group of form.querySelectorAll("[data-show]")) {
      group.hidden = !group.dataset.show.split(" ").some(part => part === tab || part === type());
    }
    for (const group of form.querySelectorAll("[data-period]")) {
      group.hidden = group.dataset.period !== controls.period.value;
      group.querySelector("input").required = !group.hidden;
    }
    advanced.hidden = !advanced.querySelector("[data-show]:not([hidden])");
    if (advanced.hidden) advanced.open = false;
    generatePanel.hidden = $("reportArchive").hidden = tab !== "generate";
    apply.textContent = tab === "generate" ? "Preview report" : "Apply filters";
  }
  function requestFilters() {
    const filters = { ...Object.fromEntries([...form.querySelectorAll("input[name],select[name]")]
      .filter(control => !control.closest("[hidden]")).map(control => [control.name, control.value])), type: type() };
    if (filters.activity) [filters.source, filters.activity] = filters.activity.split("/");
    return filters;
  }
  function setActions() {
    generate.disabled = !preview?.canSave;
    finalize.disabled = !preview?.canFinalize;
    if (finalize.disabled) finalize.checked = false;
    $("reportReasonLabel").hidden = preview?.reportStatus !== "Revision Required";
  }
  async function refresh() {
    if (!form.reportValidity()) return;
    const request = ++epoch;
    const filters = requestFilters();
    preview = null;
    setActions();
    content.setAttribute("aria-busy", "true");
    status.textContent = "Loading report…";
    try {
      const result = await call({ action: "preview", filters });
      if (request !== epoch) return;
      preview = result;
      lastFilters = filters;
      display(result.report, result.reportStatus);
      setActions();
      status.textContent = "";
      if (tab === "generate") void history();
    } catch (error) {
      if (request === epoch) {
        content.replaceChildren();
        context.replaceChildren();
        status.textContent = error.message;
      }
    } finally {
      if (request === epoch) content.setAttribute("aria-busy", "false");
    }
  }
  function display(report, reportStatus) {
    const meta = element("div", null, "reports-context");
    const period = element("div", null, "reports-period");
    const range = element("div", null, "reports-period-range");
    range.append(element("strong", reportPeriod(report.start, report.end)), element("span", reportStatus, "reports-state"));
    period.append(range, element("span", "Data cutoff " + cutoffDate.format(report.cutoff) + " (Philippine time)"));
    meta.append(period);
    if (report.limits.length) {
      const notes = collapsible(meta, "Data notes (" + report.limits.length + ")");
      const list = element("ul", null, "reports-limits");
      for (const item of report.limits) list.append(element("li", item));
      notes.append(list);
    }
    context.replaceChildren(meta);
    content.replaceChildren();
    const { participation: p, complaints: c, council: g } = report;
    if (!p && !c && !g) {
      content.append(element("p", "No datasets could be retrieved for this scope.", "reports-empty"));
      return;
    }
    if (type() === "general") {
      reportSummary(content, report, tab === "general" ? detailButton : null);
      if (!content.childElementCount) content.append(element("p", "No summary figures are available for this scope.", "reports-empty"));
      return;
    }
    const panels = element("div", null, "reports-detail");
    content.append(panels);
    if (p) {
      if (!lastFilters.activity) activities = lastFilters.source ? [...activities.filter(row => row.source !== lastFilters.source), ...p.catalog] : p.catalog;
      fill(controls.activity, activities.filter(row => !controls.source.value || row.source === controls.source.value)
        .map(row => ({ value: row.source + "/" + row.id, label: label(row.source) + " · " + row.title + " · " + date(row.date) })));
      for (const field of ACADEMIC_LEVELS) fill(controls[field], p.groups[field].map(row => row.label).filter(value => value !== "Not recorded"));
      const node = panel("Events & Participation");
      const names = { events: "Events conducted", programs: "Programs conducted", awaitingCompletion: "Awaiting officer confirmation",
        scheduleCompleted: "Completed by schedule only", checkIns: "Valid check-ins", checkInRate: "Check-in Attendance Rate", rate: "Completed Attendance Rate" };
      compactMetrics(node, p.totals, ["events", "programs", "registered", "checkInRate", "rate"], names);
      const level = lastFilters.yearLevel ? "section" : lastFilters.program ? "yearLevel" : lastFilters.college ? "program" : "college";
      chart(node, (level === "college" ? "Department" : label(level)) + " participation", p.groups[level], { keys: ["registered", "completed"], choose: tab === "participation" ? row => {
        if (row.label === "Not recorded") return;
        advanced.open = true;
        controls[level].value = row.label;
        void refresh();
      } : null });
      displayMetrics(collapsible(node, "All participation figures"), p.totals, names);
      table(collapsible(node, "Activities (" + p.catalog.length + ")"),
        ["Title", "Type", "Associated date", "Status", "Status basis"],
        p.catalog.map(row => [row.title, label(row.source), date(row.date), row.status, row.basis]));
      if (p.details.length) {
        table(collapsible(node, "Individual student attendance"), ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"], p.details.map(row =>
          [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration, time(row.timeIn), time(row.timeOut), row.status]), { search: true, sort: true });
      }
      if (p.trend.length > 1) {
        chart(node, "Participation by month", p.trend,
          { keys: ["registered", "completed"], columns: true, name: row => row.month });
        chart(node, "Monthly activities", p.trend, { keys: ["events", "programs"], columns: true, name: row => row.month });
        chart(node, "Monthly Check-in Attendance Rate", p.trend, { keys: ["checkInRate"], asRate: true, name: row => row.month });
        chart(node, "Monthly Completed Attendance Rate", p.trend, { keys: ["rate"], asRate: true, name: row => row.month });
      }
      panels.append(node);
    }
    if (c) {
      if (tab === "complaints" || type() === "complaints") fill(controls.college, [...new Set(c.departments.map(row => row.department))]);
      const node = panel("Complaints & Feedback");
      const snapshot = c.currentSummary;
      const headline = snapshot ? { total: snapshot.total, verifiedResolutionRate: snapshot.verifiedResolutionRate }
        : { ending: c.totals.ending };
      displayMetrics(node, { received: c.totals.received, ...headline },
        { received: "New complaints in this period", total: "Total cases at cutoff", ending: "Unresolved at period end" });
      complaintChart(node, c);
      const balances = collapsible(node, "Complaint reconciliation");
      const complaintMetrics = { ...c.totals };
      if (c.currentSummary) {
        complaintMetrics.assigned = c.currentSummary.assigned;
        complaintMetrics.unassigned = c.currentSummary.unassigned;
      }
      displayMetrics(balances, complaintMetrics, { opening: "Beginning unresolved", ending: "Ending unresolved" });
      if (c.unverifiable?.length) {
        balances.append(element("h3", "Cases with incomplete status history"));
        table(balances, ["Record", "Department", "Received"], c.unverifiable.map(row =>
          [row.id, row.department, time(row.received)]));
      }
      const byDepartment = new Map();
      for (const row of c.departments) byDepartment.set(row.department, (byDepartment.get(row.department) || 0) + row.count);
      const departments = [...byDepartment].map(([label, cases]) => ({ label, cases })).sort((a, b) => b.cases - a.cases);
      chart(node, "Complaints by department", departments, { keys: ["cases"] });
      const known = c.departments.reduce((sum, row) => sum + row.count, 0);
      table(collapsible(node, "Department breakdown"), ["Department", "Status", "Count", "Share of known cases"],
        c.departments.map(row => [row.department, row.status, row.count, percent(known ? row.count / known * 100 : null)]));
      if (c.details.length) table(collapsible(node, "Individual complaint records"), ["Case ID", "Department", "Received", "Status"],
        c.details.map(row => [row.id, row.department, date(row.received), row.status]), { search: true, sort: true });
      if (c.trend.length > 1) {
        chart(node, "Monthly complaint activity", c.trend, { keys: ["received", "resolved", "closed", "ending"], name: row => row.month, columns: true });
      }
      panels.append(node);
    }
    if (g) {
      const node = panel("Student Council Activities");
      const names = { council: "Council accomplishments", officer: "Officer contributions", documents: "Governance documents",
        announcements: "Announcements", surveys: "Needs Assessment" };
      const activities = Object.entries(g.totals).filter(([key, value]) => key !== "attendance" && Number.isFinite(value))
        .map(([key, total]) => ({ label: names[key] || label(key), total }));
      chart(node, "Council activity", activities, { keys: ["total"] });
      if (g.totals.attendance) {
        const stats = g.totals.attendance;
        const outcomes = [["Attended", "attended", "#1768ad"], ["Notified absences", "notified", "#e5a23b"],
          ["Unnotified absences", "unnotified", "#7365ad"], ["Unclassified", "unclassified", "#6a819a"]]
          .map(([label, key, color]) => ({ label, total: stats[key], color }));
        chart(node, "Officer attendance", outcomes, { keys: ["total"] });
        compactMetrics(node, stats, ["required", "rate"], { rate: "Officer attendance rate" });
      }
      if (g.records.length) table(collapsible(node, "Council and officer records"), ["Title", "Category", "Date", "Date basis", "Status", "Reference", "Description", "Related activity", "Outcome", "Officer"],
        g.records.map(row => [row.title, row.category, date(row.date), row.basis, row.status, row.reference, row.description, row.related, row.outcome, row.officer]));
      if (g.meetings.length) table(collapsible(node, "Meeting attendance records"), ["Meeting", "Date", "Required", "Attended", "Notified", "Unnotified", "Rate"],
        g.meetings.map(row => [row.title, date(row.date), row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
      if (g.officers.length) table(collapsible(node, "Attendance by officer"), ["Officer", "Position", "Required", "Attended", "Notified", "Unnotified", "Rate"],
        g.officers.map(row => [row.name, row.position, row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
      if (g.publications?.length) table(collapsible(node, "Published attendance summaries"), ["Published month", "Version", "Required", "Attended", "Rate"],
        g.publications.map(row => [row.month, row.version, row.required, row.attended, percent(row.rate)]));
      if (g.own?.length) table(collapsible(node, "My meeting attendance"), ["My meeting", "Date", "Status"], g.own.map(row => [row.title, date(row.date), row.status]));
      if (g.announcements.length) table(collapsible(node, "Published announcements"), ["Published announcement", "Category", "Date"], g.announcements.map(row => [row.title, row.category, date(row.date)]));
      if (g.surveys.length) table(collapsible(node, "Closed Needs Assessment surveys"), ["Needs Assessment", "Date", "Date basis", "Responses"],
        g.surveys.map(row => [row.title, date(row.date), row.basis, count(row.responses)]));
      if (g.trend.length > 1) {
        chart(node, "Monthly council records", g.trend, { keys: ["meetings", "council", "officer", "announcements"],
          names, name: row => row.month, columns: true });
        chart(node, "Monthly officer attendance rate", g.trend.map(row => ({ month: row.month, rate: row.attendance?.rate })),
          { keys: ["rate"], asRate: true, name: row => row.month });
      }
      panels.append(node);
    }
  }
  async function download(id) {
    const dataset = await call({ action: "download", id });
    const documents = await import("../../shared/reporting-documents.js");
    await documents.downloadConsolidatedReport(dataset, $("reportFormat").value);
  }
  async function history() {
    const target = $("reportHistory");
    try {
      const { rows } = await call({ action: "history" });
      target.replaceChildren();
      if (!rows.length) target.append(element("p", "No generated versions in your current scope."));
      const latest = new Map();
      for (const row of rows) {
        const state = latest.has(row.key) ? "Superseded" : "Current";
        latest.set(row.key, row.id);
        const line = element("div", null, "reports-history-row");
        const description = element("div");
        description.append(element("strong", REPORT_LABELS[row.type]), element("span", reportPeriod(row.start, row.end)),
          element("small", row.status + " · Version " + row.version + " · " + state + " · " + (row.generatedBy || "Officer") + " · " + time(row.generatedAt)));
        if (row.reason) description.append(element("small", row.reason));
        const button = element("button", "Download");
        button.type = "button";
        button.onclick = async () => {
          button.disabled = true;
          try { await download(row.id); status.textContent = "Report downloaded."; }
          catch (error) { status.textContent = error.message; }
          finally { button.disabled = false; }
        };
        line.append(description, button);
        target.append(line);
      }
    } catch (error) { target.textContent = error.message; }
  }
  generate.onclick = async () => {
    generate.disabled = true;
    status.textContent = "Generating the approved report dataset…";
    try {
      const reply = await call({ action: "save", filters: lastFilters, signature: preview.signature,
        finalize: finalize.checked, reason: $("reportReason").value });
      await download(reply.id);
      await refresh();
      status.textContent = "Report downloaded.";
    } catch (error) { status.textContent = error.message; }
    finally { setActions(); }
  };
  form.onsubmit = event => { event.preventDefault(); void refresh(); };
  form.onchange = event => {
    if (event.target === controls.source) controls.activity.value = "";
    const index = ACADEMIC_LEVELS.indexOf(event.target.name);
    if (index >= 0) for (const field of ACADEMIC_LEVELS.slice(index + 1)) controls[field].value = "";
    visibility();
    epoch++;
    preview = null;
    content.setAttribute("aria-busy", "false");
    status.textContent = tab === "generate" ? "Filters changed. Preview the report to update the figures."
      : "Filters changed. Apply them to update the figures below.";
    setActions();
  };
  function selectTab(button) {
    if (!button || button.dataset.tab === tab) return;
    content.replaceChildren();
    context.replaceChildren();
    tabs.querySelector("[aria-current]").removeAttribute("aria-current");
    button.setAttribute("aria-current", "page");
    tab = sectionPicker.value = button.dataset.tab;
    visibility();
    void refresh();
  }
  function detailButton(section, name) {
    const link = element("button", name, "reports-detail-link");
    link.type = "button";
    link.onclick = () => {
      const target = sections.get(section);
      selectTab(target);
      (sectionPicker.getClientRects().length ? sectionPicker : target).focus();
    };
    return link;
  }
  tabs.onclick = event => {
    selectTab(event.target.closest("[data-tab]"));
  };
  sectionPicker.onchange = () => selectTab(sections.get(sectionPicker.value));
  visibility();
  form.hidden = sectionPicker.parentElement.hidden = false;
  void refresh();
}

if (await (globalThis.USC_AUTH_READY || Promise.resolve(false)) === true) initialize();
