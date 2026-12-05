import { moduleLoaded } from "../../shared/module-loading.js";
import { hostedManagementCall } from "../../shared/hosted-management-client.js";
import { ACADEMIC_LEVELS, manilaDate, REPORT_LABELS } from "../../shared/consolidated-reporting-model.mjs";
import { COMPLAINT_STATUSES } from "../../shared/reporting-model.mjs";
import { button, element } from "./report-charts.js";
import { renderGeneral, renderParticipation, renderComplaints, renderCouncil, table } from "./report-dashboard.js?v=report-scopes-1";

const zone = "Asia/Manila";
const periodDates = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: zone });
const cutoffDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: zone });
const reportPeriod = (start, end) => periodDates.formatRange(new Date(start), new Date(end - 1));
const statuses = { Preliminary: "Preliminary report", Finalized: "Finalized report", Revised: "Revised report", "Revision Required": "Revision required" };
const formats = { pdf: "Narrative PDF", excel: "Detailed Excel", both: "PDF and Excel" };
const sources = { events: "Event", programs: "Program" };

function renderContext(target, result) {
  const { report, reportStatus, dashboard } = result;
  const meta = element("div", null, "reports-context");
  const period = element("div", null, "reports-period");
  const range = element("div", null, "reports-period-range");
  const badge = element("span", statuses[reportStatus] || reportStatus, "reports-state");
  badge.dataset.status = reportStatus;
  const coverage = {
    overall: "Overall",
    activities: "Selected completed activities",
    "current-term": report.councilTerm + " · Current council term"
  };
  range.append(element("strong", coverage[report.filters?.period] || reportPeriod(report.start, report.end)));
  if (reportStatus !== "Preliminary") range.append(badge);
  period.append(range, element("span", "Data cutoff " + cutoffDate.format(report.cutoff) + " (Philippine time)"));
  meta.append(period);
  const important = dashboard?.warnings || [];
  const other = report.limits.filter(note => !important.includes(note));
  if (other.length) {
    const details = element("details", null, "reports-data-notes");
    details.append(element("summary", "Data notes (" + other.length + ")"));
    const list = element("ul");
    for (const note of other) list.append(element("li", note));
    details.append(list);
    meta.append(details);
  }
  const notices = element("div", null, "reports-warnings");
  if (important.length || reportStatus === "Revision Required") {
    notices.append(element("strong", reportStatus === "Revision Required" ? "The source records changed after finalization." : "Data warnings"));
    if (important.length) {
      const list = element("ul");
      for (const warning of important) list.append(element("li", warning));
      notices.append(list);
    }
  }
  target.replaceChildren(meta);
  if (notices.childElementCount) target.append(notices);
}

function initialize() {
  const $ = id => document.getElementById(id);
  const form = $("reportFilters");
  const controls = form.elements;
  const content = $("reportsContent");
  const status = $("reportsStatus");
  const context = $("reportContext");
  const tabs = document.querySelector(".reports-tabs");
  const sections = new Map([...tabs.querySelectorAll("[data-tab]")].map(node => [node.dataset.tab, node]));
  const sectionPicker = $("reportSection");
  sectionPicker.replaceChildren(...[...sections].map(([key, node]) => new Option(node.textContent, key)));
  const apply = form.querySelector("button[type=submit]");
  const councilPeriod = $("councilPeriod");
  const advanced = $("reportAdvanced");
  const format = $("reportFormat");
  const generate = $("reportGenerate"), finalize = $("reportFinalize"), reason = $("reportReason");
  const historyTarget = $("reportHistory");
  let tab = "general", preview, appliedFilters, pending, saving = false, ticket = 0, historyLoaded = false;
  let activities = [];
  let catalogRequest;
  const call = args => hostedManagementCall("consolidatedReport", args);
  const type = () => tab === "generate" ? controls.type.value : tab;
  controls.month.value = manilaDate(Date.now()).slice(0, 7);

  function fill(select, values) {
    const selected = select.value;
    const options = values.map(value => value && typeof value === "object" ? value : { label: value, value });
    if (selected && !options.some(option => option.value === selected)) options.unshift({ label: selected, value: selected });
    select.replaceChildren(select.options[0], ...options.map(option => new Option(option.label, option.value)));
    select.value = selected;
  }
  fill(controls.complaintStatus, COMPLAINT_STATUSES);

  function fillActivities() {
    fill(controls.activity, activities.filter(row => !controls.source.value || row.source === controls.source.value)
      .map(row => ({ value: row.source + "/" + row.id, label: sources[row.source] + " · " + row.title + " · " + manilaDate(row.date) })));
  }

  function visibility() {
    const generating = tab === "generate";
    const council = tab === "council";
    const activityExport = generating && type() === "participation";
    const monthly = (council && councilPeriod.value === "monthly") ||
      (generating && ["general", "council"].includes(type()));
    form.hidden = tab === "general";
    $("reportCouncilPeriod").hidden = !council;
    $("reportMonth").hidden = !monthly;
    controls.month.required = monthly;
    $("reportActivitySelection").hidden = !activityExport;
    if (type() === "participation") void loadActivityCatalog();
    for (const group of form.querySelectorAll("[data-show]")) {
      group.hidden = !group.dataset.show.split(" ").some(part => part === tab || part === type());
    }
    if (activityExport) {
      for (const group of advanced.querySelectorAll("[data-show]")) group.hidden = true;
    }
    advanced.hidden = !advanced.querySelector("[data-show]:not([hidden])");
    if (advanced.hidden) advanced.open = false;
    $("reportGeneration").hidden = $("reportArchive").hidden = !generating;
    $("reportCollegeLabel").textContent = type() === "complaints" ? "Recorded classification" : "Department";
    controls.college.options[0].textContent = type() === "complaints" ? "All classifications" : "All departments";
    apply.textContent = generating ? "Preview report" : "Apply filters";
  }

  async function loadActivityCatalog() {
    if (catalogRequest) return;
    catalogRequest = call({ action: "activityCatalog" });
    try {
      const { rows } = await catalogRequest;
      activities = rows;
      fillActivities();
      controls.activities.replaceChildren(...rows.filter(row => row.conducted).map(row =>
        new Option(sources[row.source] + " · " + row.title + " · " + manilaDate(row.date), row.source + "/" + row.id)));
    } catch (error) {
      catalogRequest = null;
      if (type() === "participation") message("Unable to load activity choices. " + error.message, true);
    }
  }

  function selection() {
    const filters = { ...Object.fromEntries([...form.querySelectorAll("input[name],select[name]")]
      .filter(control => !control.closest("[hidden]")).map(control => [control.name, control.value])), type: type() };
    filters.period = tab === "general" ? "current-term" : tab === "council" ? councilPeriod.value :
      tab === "generate" && ["general", "council"].includes(type()) ? "monthly" :
      tab === "generate" && type() === "participation" ? "activities" : "overall";
    if (filters.period === "activities") filters.activities = [...controls.activities.selectedOptions].map(option => option.value).join(",");
    if (filters.activity) [filters.source, filters.activity] = filters.activity.split("/");
    return filters;
  }

  function message(text, error = false) {
    status.textContent = text;
    status.classList.toggle("reports-error", error);
  }

  function setActions() {
    const revision = preview?.reportStatus === "Revision Required";
    finalize.disabled = saving || !preview?.canFinalize;
    if (!preview?.canFinalize) finalize.checked = false;
    $("reportReasonLabel").hidden = !revision || !finalize.checked;
    generate.textContent = finalize.checked ? "Finalize and download " + formats[format.value] : "Download " + formats[format.value];
    generate.disabled = saving || !preview?.canSave || (revision && (!finalize.checked || !reason.value.trim()));
    $("reportExportStatus").textContent = !preview ? "Preview your selection to enable available exports."
      : !preview.canSave ? "Your current reporting scope does not allow exporting this selection."
      : revision ? "Finalize a revision with a reason before replacing the saved report."
      : !preview.canFinalize && preview.report.filters.period === "monthly" && preview.report.cutoff < preview.report.end ? "This period is open. You can still download the current figures."
      : !preview.canFinalize ? "Finalization is unavailable for this report or your current role."
      : "";
  }

  function busy(value) {
    content.setAttribute("aria-busy", String(value));
    apply.disabled = value || saving;
  }

  async function refresh({ quiet = false } = {}) {
    if (tab === "generate" && type() === "participation") await loadActivityCatalog();
    if (!form.reportValidity()) return;
    const filters = selection();
    if (filters.period === "activities") {
      const selected = controls.activities.selectedOptions.length;
      if (!selected || selected > 20) {
        message("Select between one and twenty completed activities.", true);
        controls.activities.focus();
        return;
      }
    }
    const key = JSON.stringify([tab, filters]);
    if (pending === key) return;
    pending = key;
    const request = ++ticket;
    if (!quiet) {
      preview = null;
      setActions();
      busy(true);
      message("Loading figures…");
    }
    try {
      const result = await call({ action: "preview", filters, dashboard: true });
      if (request !== ticket) return;
      const unchanged = quiet && result.signature === preview?.signature;
      preview = result;
      appliedFilters = filters;
      if (!unchanged) display(result, filters);
      moduleLoaded("reports");
      setActions();
      message("");
      if (tab === "generate" && !historyLoaded) void history();
    } catch (error) {
      if (request !== ticket) return;
      if (quiet && preview) {
        message("Automatic refresh failed. Showing the last available figures.", true);
        return;
      }
      content.replaceChildren();
      context.replaceChildren();
      const errorText = element("p", error.message);
      const retry = button("Try again", () => void refresh());
      content.append(errorText, retry);
      message("Could not load this report.", true);
      moduleLoaded("reports", error);
    } finally {
      if (request === ticket) {
        pending = null;
        busy(false);
      }
    }
  }

  function breadcrumb(filters) {
    const nav = element("nav", null, "reports-breadcrumb");
    nav.setAttribute("aria-label", "Academic breakdown");
    const clear = index => {
      for (const key of ACADEMIC_LEVELS.slice(index)) controls[key].value = "";
      void refresh();
    };
    const trail = [["University-wide", 0], ...ACADEMIC_LEVELS.flatMap((key, i) => filters[key] ? [[filters[key], i + 1]] : [])];
    for (const [name, level] of trail.slice(0, -1)) nav.append(button(name, () => clear(level), "reports-chart-link"));
    const current = element("span", trail.at(-1)[0]);
    current.setAttribute("aria-current", "location");
    nav.append(current);
    return nav;
  }

  function display(result, filters) {
    renderContext(context, result);
    content.replaceChildren();
    const { report, dashboard } = result;
    const { participation: p, complaints: c, council: g } = report;
    const isPreview = tab === "generate";
    if (!p && !c && !g) {
      content.append(element("p", "No datasets are available for this reporting scope.", "reports-chart-empty"));
      return;
    }
    if (type() === "general") {
      renderGeneral(content, report, dashboard, { preview: isPreview, navigate: section => selectTab(sections.get(section), true) });
      return;
    }
    if (p) {
      for (const field of ACADEMIC_LEVELS) {
        // The selected level and its ancestors already have their broader choice list.
        if (!filters[field]) fill(controls[field], p.groups[field].map(row => row.label).filter(value => value !== "Not recorded"));
      }
      const drill = (level, name) => {
        const index = ACADEMIC_LEVELS.indexOf(level);
        for (const key of ACADEMIC_LEVELS.slice(index + 1)) controls[key].value = "";
        controls[level].value = name;
        void refresh();
      };
      renderParticipation(content, p, dashboard?.participation, { filters, drill, breadcrumbs: breadcrumb(filters), preview: isPreview });
    }
    if (c) {
      if (!filters.college) fill(controls.college, [...new Set(c.departments.map(row => row.department))]);
      renderComplaints(content, c, dashboard?.complaints, { filters, preview: isPreview });
    }
    if (g) renderCouncil(content, g, { preview: isPreview });
  }

  async function download(id, fileFormat) {
    const dataset = await call({ action: "download", id });
    const documents = await import("../../shared/reporting-documents.js");
    await documents.downloadConsolidatedReport(dataset, fileFormat);
  }

  async function history() {
    historyLoaded = true;
    historyTarget.textContent = "Loading report history…";
    try {
      const { rows } = await call({ action: "history" });
      historyTarget.replaceChildren();
      const latest = new Set();
      const visits = rows.map(row => {
        const state = latest.has(row.key) ? "Superseded" : "Current";
        latest.add(row.key);
        const action = button("Download", async () => {
          action.disabled = true;
          try { await download(row.id, format.value); message("Report downloaded."); }
          catch (error) { message(error.message, true); }
          finally { action.disabled = false; }
        }, "reports-chart-link");
        action.setAttribute("aria-label", "Download " + REPORT_LABELS[row.type] + " version " + row.version);
        return [REPORT_LABELS[row.type], { value: row.period === "overall" ? "Overall" : row.period === "activities" ? "Selected completed activities" : reportPeriod(row.start, row.end), sort: row.start }, row.version, row.status === "Preliminary" ? "Draft" : row.status, state,
          row.generatedBy || "Officer", { value: cutoffDate.format(row.generatedAt), sort: row.generatedAt }, row.reason || "—", action];
      });
      if (visits.length) historyTarget.append(element("p", "Downloads use the selected file format.", "reports-section-caption"));
      table(historyTarget, ["Report", "Period", "Version", "Status", "Version state", "Generated by", "Generated", "Revision reason", "Download"],
        visits, { search: true, sort: true, filters: { label: "Statuses", column: 3, options: [...new Set(rows.map(row => row.status === "Preliminary" ? "Draft" : row.status))] },
          emptyLabel: "No reports have been generated in your current scope." });
    } catch (error) { historyTarget.textContent = error.message; }
  }

  generate.onclick = async () => {
    const fileFormat = format.value;
    const doFinalize = finalize.checked;
    saving = true;
    setActions();
    busy(false);
    message(doFinalize ? "Finalizing report…" : "Preparing report download…");
    try {
      const reply = await call({ action: "save", filters: appliedFilters, signature: preview.signature,
        finalize: doFinalize, reason: reason.value });
      await download(reply.id, fileFormat);
      reason.value = "";
      finalize.checked = false;
      historyLoaded = false;
      if (tab === "generate") await refresh();
      message("Report downloaded.");
    } catch (error) { message(error.message, true); }
    finally {
      saving = false;
      busy(Boolean(pending));
      setActions();
    }
  };
  finalize.onchange = format.onchange = reason.oninput = setActions;
  const autoRefresh = () => {
    if (tab === "general" && !document.hidden) void refresh({ quiet: Boolean(preview) });
  };
  setInterval(autoRefresh, 60000);
  document.addEventListener("visibilitychange", autoRefresh);
  window.addEventListener("focus", autoRefresh);
  form.onsubmit = event => { event.preventDefault(); void refresh(); };
  form.onchange = event => {
    if (!event.target.name && event.target !== councilPeriod) return;
    if (event.target === controls.type) {
      for (const field of ACADEMIC_LEVELS) {
        controls[field].value = "";
        fill(controls[field], []);
      }
    }
    if (event.target === controls.source) {
      controls.activity.value = "";
      fillActivities();
    }
    const index = ACADEMIC_LEVELS.indexOf(event.target.name);
    if (index >= 0) for (const field of ACADEMIC_LEVELS.slice(index + 1)) controls[field].value = "";
    visibility();
    ticket++;
    preview = pending = null;
    busy(false);
    message(tab === "generate" ? "Preview the report to apply your changes." : "Apply filters to update the displayed figures.");
    setActions();
  };

  function selectTab(node, focus) {
    if (!node || node.dataset.tab === tab) return;
    const previousType = type();
    controls.activity.value = "";
    controls.source.value = "";
    for (const option of controls.activities.options) option.selected = false;
    content.replaceChildren();
    context.replaceChildren();
    tabs.querySelector("[aria-current]").removeAttribute("aria-current");
    node.setAttribute("aria-current", "page");
    tab = sectionPicker.value = node.dataset.tab;
    ticket++;
    preview = pending = null;
    if (previousType === "complaints" || type() === "complaints") {
      for (const field of ACADEMIC_LEVELS) {
        controls[field].value = "";
        fill(controls[field], []);
      }
    }
    visibility();
    if (tab !== "generate") void refresh();
    else { busy(false); setActions(); message(""); if (!historyLoaded) void history(); }
    if (focus) (sectionPicker.getClientRects().length ? sectionPicker : node).focus();
  }

  tabs.onclick = event => selectTab(event.target.closest("[data-tab]"));
  sectionPicker.onchange = () => selectTab(sections.get(sectionPicker.value));
  visibility();
  sectionPicker.parentElement.hidden = false;
  void refresh();
}

if (await (globalThis.USC_AUTH_READY || Promise.resolve(false)) === true) initialize();
else moduleLoaded("reports", true);
