import { hostedManagementCall } from "../../shared/hosted-management-client.js";
import { ACADEMIC_LEVELS, manilaDate, REPORT_LABELS } from "../../shared/consolidated-reporting-model.mjs";
import { count, percent } from "../../shared/consolidated-reporting-export.mjs";
import { COMPLAINT_STATUSES } from "../../shared/reporting-model.mjs";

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
    item.append(element("span", names[key] || label(key)), element("strong", ["rate", "verifiedResolutionRate"].includes(key) ? percent(value) : count(value)));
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
const colors = { CAS:"#132e55", CONHS:"#bd427a", COENG:"#bd3438", COED:"#1761ab", CIT:"#278044" };
function chart(parent, rows, { keys, name = row => row.label, choose, asRate = false, compare = false } = {}) {
  if (!rows.length) return;
  const list = element("div", null, "reports-chart");
  const max = asRate ? 100 : Math.max(1, ...rows.flatMap(row => keys.map(key => Number(row[key]) || 0)));
  for (const row of rows) {
    const item = element(choose ? "button" : "div", null, "reports-bar");
    if (choose) { item.type = "button"; item.onclick = () => choose(row); }
    const label = name(row);
    const colorKey = Object.keys(colors).find(key => label.includes(key));
    item.style.setProperty("--chart-color", colors[colorKey] || "#1565b3");
    const track = element("span", null, "reports-bar-track");
    track.setAttribute("aria-hidden", "true");
    for (const key of keys) {
      const line = element("span", null, "reports-bar-line");
      line.style.width = Math.max(0, ((row[key] ?? 0) / max) * 100) + "%";
      track.append(line);
    }
    const values = keys.map(key => asRate ? percent(row[key]) : count(row[key]));
    item.append(element("span", label), track, element("strong", values.join(compare ? " / " : " · ")));
    list.append(item);
  }
  parent.append(list);
}

function initialize() {
  const $ = id => document.getElementById(id);
  const form = $("reportFilters");
  const controls = form.elements;
  const content = $("reportsContent");
  const status = $("reportsStatus");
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
    content.replaceChildren();
    status.textContent = "Loading authorized report data…";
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
      if (request === epoch) status.textContent = error.message;
    }
  }
  function display(report, reportStatus) {
    content.replaceChildren(element("p", `${date(report.start)} – ${date(report.end - 1)} · Asia/Manila · ${reportStatus} · Cutoff ${time(report.cutoff)}`, "reports-meta"));
    if (report.limits.length) {
      const limits = element("ul", null, "reports-limits");
      for (const item of report.limits) limits.append(element("li", item));
      content.append(limits);
    }
    const p = report.participation;
    if (p) {
      if (!lastFilters.activity) activities = lastFilters.source ? [...activities.filter(row => row.source !== lastFilters.source), ...p.catalog] : p.catalog;
      fill(controls.activity, activities.filter(row => !controls.source.value || row.source === controls.source.value)
        .map(row => ({ value: row.source + "/" + row.id, label: label(row.source) + " · " + row.title + " · " + date(row.date) })));
      for (const field of ACADEMIC_LEVELS) fill(controls[field], p.groups[field].map(row => row.label).filter(value => value !== "Not recorded"));
      const node = panel("Events & Participation");
      displayMetrics(node, p.totals, { events: "Events conducted", programs: "Programs conducted", awaitingCompletion: "Awaiting officer confirmation", scheduleCompleted: "Completed by schedule only", rate: "Completed attendance rate" });
      const level = lastFilters.yearLevel ? "section" : lastFilters.program ? "yearLevel" : lastFilters.college ? "program" : "college";
      node.append(element("h3", `${label(level)} · Registered / Completed`));
      chart(node, p.groups[level], { compare: true, keys: ["registered", "completed"], choose: tab === "participation" ? row => {
        if (row.label === "Not recorded") return;
        controls[level].value = row.label;
        void refresh();
      } : null });
      if (tab !== "general") {
        node.append(element("h3", "Activities"));
        table(node, ["Title", "Type", "Associated date", "Status", "Status basis"], p.catalog.map(row => [row.title, label(row.source), date(row.date), row.status, row.basis]));
        if (p.details.length) {
          node.append(element("h3", "Individual student attendance"));
          table(node, ["Student ID", "Name", "Department", "Program", "Year", "Section", "Activity", "Registration", "Time-in", "Time-out", "Status"], p.details.map(row =>
            [row.studentId, row.name, row.college, row.program, row.yearLevel, row.section, row.activity, row.registration, time(row.timeIn), time(row.timeOut), row.status]), { search: true, sort: true });
        }
      }
      if (p.trend.length > 1) {
        node.append(element("h3", "Monthly activities · Events / Programs"));
        chart(node, p.trend, { keys: ["events", "programs"], name: row => row.month });
        node.append(element("h3", "Monthly participation · Registered / Completed"));
        chart(node, p.trend, { keys: ["registered", "completed"], name: row => row.month });
        node.append(element("h3", "Monthly completed attendance rate"));
        chart(node, p.trend, { keys: ["rate"], asRate: true, name: row => row.month });
      }
      content.append(node);
    }
    const c = report.complaints;
    if (c) {
      if (tab === "complaints" || type() === "complaints") fill(controls.college, [...new Set(c.departments.map(row => row.department))]);
      const node = panel("Complaints & Feedback");
      displayMetrics(node, c.totals, { opening: "Beginning unresolved", ending: "Ending unresolved" });
      node.append(element("h3", c.currentSummary ? "Current complaint snapshot through cutoff" : "Known statuses at cutoff"));
      if (c.currentSummary) displayMetrics(node, c.currentSummary, { total: "Total complaints" });
      displayMetrics(node, c.counts);
      if (tab !== "general") {
        node.append(element("h3", "Department breakdown"));
        const known = c.departments.reduce((sum, row) => sum + row.count, 0);
        table(node, ["Department", "Status", "Count", "Share of known cases"],
          c.departments.map(row => [row.department, row.status, row.count, percent(known ? row.count / known * 100 : null)]));
        if (c.details.length) table(node, ["Case ID", "Department", "Received", "Status"],
          c.details.map(row => [row.id, row.department, date(row.received), row.status]), { search: true, sort: true });
      }
      if (c.trend.length > 1) {
        node.append(element("h3", "Monthly complaints · Received / Resolved / Closed / Ending unresolved"));
        chart(node, c.trend, { keys: ["received", "resolved", "closed", "ending"], name: row => row.month });
      }
      content.append(node);
    }
    const g = report.council;
    if (g) {
      const node = panel("Student Council Activities");
      displayMetrics(node, g.totals, { council: "Council accomplishments", officer: "Verified officer contributions" });
      if (g.totals.attendance) displayMetrics(node, g.totals.attendance, { rate: "Officer attendance rate" });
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
        node.append(element("h3", "Monthly council records · Meetings / Accomplishments / Contributions / Announcements"));
        chart(node, g.trend, { keys: ["meetings", "council", "officer", "announcements"], name: row => row.month });
        node.append(element("h3", "Monthly officer attendance rate"));
        chart(node, g.trend.map(row => ({ month: row.month, rate: row.attendance?.rate })), { keys: ["rate"], asRate: true, name: row => row.month });
      }
      content.append(node);
    }
    if (!p && !c && !g) content.append(element("p", "No datasets could be retrieved for this scope."));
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
    status.textContent = "Filters changed. Preview to apply them.";
    setActions();
  };
  document.querySelector(".reports-tabs").onclick = event => {
    const button = event.target.closest("[data-tab]");
    if (!button) return;
    for (const sibling of button.parentElement.children) sibling.removeAttribute("aria-current");
    button.setAttribute("aria-current", "page");
    tab = button.dataset.tab;
    visibility();
    void refresh();
  };
  visibility();
  void refresh();
}
