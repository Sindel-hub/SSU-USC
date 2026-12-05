import { hostedManagementCall } from "../../shared/hosted-management-client.js";
import { ACADEMIC_LEVELS, manilaDate, REPORT_LABELS } from "../../shared/consolidated-reporting-model.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";
import { COMPLAINT_STATUSES, COMPLAINT_STATUS_COLORS } from "../../shared/reporting-model.mjs";

if (await (globalThis.USC_AUTH_READY || Promise.resolve(false)) === true) initialize();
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

function initialize() {
  const $ = id => document.getElementById(id);
  const form = $("reportFilters");
  const controls = form.elements;
  const content = $("reportsContent");
  const status = $("reportsStatus");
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
    generatePanel.hidden = tab !== "generate";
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
        status.textContent = error.message;
      }
    } finally {
      if (request === epoch) content.setAttribute("aria-busy", "false");
    }
  }
  function display(report, reportStatus) {
    const meta = element("div", null, "reports-context");
    const period = element("div");
    period.append(element("strong", date(report.start) + " to " + date(report.end - 1)),
      element("span", "Cutoff " + time(report.cutoff) + " · Asia/Manila"));
    meta.append(period, element("span", reportStatus, "reports-state"));
    content.replaceChildren(meta);
    const { participation: p, complaints: c, council: g } = report;
    const general = tab === "general";
    if (general) {
      const overview = element("div", null, "reports-overview");
      const headlines = {};
      if (p) Object.assign(headlines, { conducted: p.totals.events + p.totals.programs, checkInRate: p.totals.checkInRate, rate: p.totals.rate });
      if (c) headlines.received = c.totals.received;
      if (g?.totals.attendance) headlines.officerAttendance = g.totals.attendance.rate;
      displayMetrics(overview, headlines, { conducted: "Activities conducted", checkInRate: "Check-in Attendance Rate", rate: "Completed Attendance Rate",
        received: "New complaints", officerAttendance: "Officer attendance rate" });
      if (Object.keys(headlines).length) content.append(overview);
    }
    const panels = element("div", null, general ? "reports-dashboard" : "reports-detail");
    content.append(panels);
    if (p) {
      if (!lastFilters.activity) activities = lastFilters.source ? [...activities.filter(row => row.source !== lastFilters.source), ...p.catalog] : p.catalog;
      fill(controls.activity, activities.filter(row => !controls.source.value || row.source === controls.source.value)
        .map(row => ({ value: row.source + "/" + row.id, label: label(row.source) + " · " + row.title + " · " + date(row.date) })));
      for (const field of ACADEMIC_LEVELS) fill(controls[field], p.groups[field].map(row => row.label).filter(value => value !== "Not recorded"));
      const node = panel("Events & Participation");
      node.classList.add("reports-participation");
      const names = { events: "Events conducted", programs: "Programs conducted", awaitingCompletion: "Awaiting officer confirmation",
        scheduleCompleted: "Completed by schedule only", checkIns: "Valid check-ins", checkInRate: "Check-in Attendance Rate", rate: "Completed Attendance Rate" };
      if (!general) compactMetrics(node, p.totals, ["events", "programs", "registered", "checkInRate", "rate"], names);
      const level = lastFilters.yearLevel ? "section" : lastFilters.program ? "yearLevel" : lastFilters.college ? "program" : "college";
      if (general) chart(node, "Participation by month", p.trend.length ? p.trend : [{ month: date(report.start).slice(0, 7), ...p.totals }],
        { keys: ["registered", "completed"], columns: true, name: row => row.month });
      chart(node, (level === "college" ? "Department" : label(level)) + " participation", p.groups[level], { keys: ["registered", "completed"], choose: tab === "participation" ? row => {
        if (row.label === "Not recorded") return;
        advanced.open = true;
        controls[level].value = row.label;
        void refresh();
      } : null });
      displayMetrics(collapsible(node, "Participation figures"), p.totals, names);
      if (!general) {
        node.append(element("h3", "Activities"));
        table(node, ["Title", "Type", "Associated date", "Status", "Status basis"], p.catalog.map(row => [row.title, label(row.source), date(row.date), row.status, row.basis]));
        if (p.details.length) {
          node.append(element("h3", "Individual student attendance"));
          table(node, ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"], p.details.map(row =>
            [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration, time(row.timeIn), time(row.timeOut), row.status]), { search: true, sort: true });
        }
      }
      if (!general && p.trend.length > 1) {
        chart(node, "Monthly activities", p.trend, { keys: ["events", "programs"], columns: true, name: row => row.month });
        chart(node, "Monthly Check-in Attendance Rate", p.trend, { keys: ["checkInRate"], asRate: true, name: row => row.month });
        chart(node, "Monthly Completed Attendance Rate", p.trend, { keys: ["rate"], asRate: true, name: row => row.month });
      }
      panels.append(node);
    }
    if (c) {
      if (tab === "complaints" || type() === "complaints") fill(controls.college, [...new Set(c.departments.map(row => row.department))]);
      const node = panel("Complaints & Feedback");
      complaintChart(node, c);
      if (c.currentSummary) compactMetrics(node, c.currentSummary, ["total", "verifiedResolutionRate"], { total: "Total complaints" });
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
      if (!general) {
        const byDepartment = new Map();
        for (const row of c.departments) byDepartment.set(row.department, (byDepartment.get(row.department) || 0) + row.count);
        const departments = [...byDepartment].map(([label, cases]) => ({ label, cases })).sort((a, b) => b.cases - a.cases);
        chart(node, "Complaints by department", departments, { keys: ["cases"] });
        node.append(element("h3", "Department breakdown"));
        const known = c.departments.reduce((sum, row) => sum + row.count, 0);
        table(node, ["Department", "Status", "Count", "Share of known cases"],
          c.departments.map(row => [row.department, row.status, row.count, percent(known ? row.count / known * 100 : null)]));
        if (c.details.length) table(node, ["Case ID", "Department", "Received", "Status"],
          c.details.map(row => [row.id, row.department, date(row.received), row.status]), { search: true, sort: true });
      }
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
        if (!general) compactMetrics(node, stats, ["required", "rate"], { rate: "Officer attendance rate" });
      }
      if (tab !== "general") {
        if (g.records.length) table(node, ["Title", "Category", "Date", "Date basis", "Status", "Reference", "Description", "Related activity", "Outcome", "Officer"],
          g.records.map(row => [row.title, row.category, date(row.date), row.basis, row.status, row.reference, row.description, row.related, row.outcome, row.officer]));
        if (g.meetings.length) table(node, ["Meeting", "Date", "Required", "Attended", "Notified", "Unnotified", "Rate"],
          g.meetings.map(row => [row.title, date(row.date), row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
        if (g.officers.length) table(node, ["Officer", "Position", "Required", "Attended", "Notified", "Unnotified", "Rate"],
          g.officers.map(row => [row.name, row.position, row.required, row.attended, row.notified, row.unnotified, percent(row.rate)]));
        if (g.publications?.length) table(node, ["Published month", "Version", "Required", "Attended", "Rate"],
          g.publications.map(row => [row.month, row.version, row.required, row.attended, percent(row.rate)]));
        if (g.own?.length) table(node, ["My meeting", "Date", "Status"], g.own.map(row => [row.title, date(row.date), row.status]));
        if (g.announcements.length) table(node, ["Published announcement", "Category", "Date"], g.announcements.map(row => [row.title, row.category, date(row.date)]));
        if (g.surveys.length) table(node, ["Needs Assessment", "Date", "Date basis", "Responses"],
          g.surveys.map(row => [row.title, date(row.date), row.basis, count(row.responses)]));
      }
      if (g.trend.length > 1) {
        chart(node, "Monthly council records", g.trend, { keys: ["meetings", "council", "officer", "announcements"],
          names, name: row => row.month, columns: true });
        chart(node, "Monthly officer attendance rate", g.trend.map(row => ({ month: row.month, rate: row.attendance?.rate })),
          { keys: ["rate"], asRate: true, name: row => row.month });
      }
      panels.append(node);
    }
    if (!p && !c && !g) content.append(element("p", "No datasets could be retrieved for this scope."));
    if (report.limits.length) {
      const notes = collapsible(content, "Data notes (" + report.limits.length + ")");
      const list = element("ul", null, "reports-limits");
      for (const item of report.limits) list.append(element("li", item));
      notes.append(list);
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
        const line = element("p", `${REPORT_LABELS[row.type]} · ${date(row.start)}–${date(row.end - 1)} · ${row.status} v${row.version} · ${state} · ${row.generatedBy || "Officer"} · ${time(row.generatedAt)}${row.reason ? " · " + row.reason : ""} `);
        const button = element("button", "Download");
        button.type = "button";
        button.onclick = async () => {
          button.disabled = true;
          try { await download(row.id); status.textContent = "Report downloaded."; }
          catch (error) { status.textContent = error.message; }
          finally { button.disabled = false; }
        };
        line.append(button);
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
    status.textContent = "Filters changed. Preview to apply them.";
    setActions();
  };
  document.querySelector(".reports-tabs").onclick = event => {
    const button = event.target.closest("[data-tab]");
    if (!button || button.dataset.tab === tab) return;
    content.replaceChildren();
    for (const sibling of button.parentElement.children) sibling.removeAttribute("aria-current");
    button.setAttribute("aria-current", "page");
    tab = button.dataset.tab;
    visibility();
    void refresh();
  };
  visibility();
  form.hidden = false;
  void refresh();
}
