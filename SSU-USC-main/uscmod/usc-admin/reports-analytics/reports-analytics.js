import { moduleLoaded } from "../../shared/module-loading.js";
import { hostedManagementCall } from "../../shared/hosted-management-client.js";
import { ACADEMIC_LEVELS, manilaDate, REPORT_LABELS } from "../../shared/consolidated-reporting-model.mjs";
import { COMPLAINT_DEPARTMENTS, COMPLAINT_STATUSES } from "../../shared/reporting-model.mjs";
import { button, element } from "./report-charts.js?v=integrated-reports";
import { renderGeneral, renderParticipation, renderComplaints, renderCouncil, table } from "./report-dashboard.js?v=preview-attendance-1";

const zone = "Asia/Manila";
const periodDates = new Intl.DateTimeFormat("en-PH", { month: "short", day: "numeric", year: "numeric", timeZone: zone });
const cutoffDate = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: zone });
const reportPeriod = (start, end) => periodDates.formatRange(new Date(start), new Date(end - 1));
const statuses = { Preliminary: "Preliminary report", Finalized: "Finalized report", Revised: "Revised report", "Revision Required": "Revision required" };
const sources = { events: "Event", programs: "Program" };

function renderContext(target, reportStatus) {
  target.replaceChildren();
  if (reportStatus === "Preliminary") return;
  const badge = element("span", statuses[reportStatus] || reportStatus, "reports-state");
  badge.dataset.status = reportStatus;
  target.append(badge);
}

function initialize() {
  const $ = id => document.getElementById(id);
  const form = $("reportFilters");
  const controls = form.elements;
  const content = $("reportsContent");
  const status = $("reportsStatus");
  const generator = $("reportGenerator"), archive = $("reportArchive");
  const options = $("reportOptions"), previewContent = $("reportPreview");
  const activityList = $("reportActivityList");
  const selectedActivities = () => [...activityList.querySelectorAll("input:checked")];
  const updateActivityCount = () => {
    $("reportActivityHelp").textContent = selectedActivities().length + " of 20 selected";
  };
  const previewStatus = $("reportPreviewStatus"), historyStatus = $("reportHistoryStatus");
  const previewButton = options.querySelector("button[type=submit]");
  const tabs = document.querySelector(".reports-tabs");
  const sections = new Map([...tabs.querySelectorAll("[data-tab]")].map(node => [node.dataset.tab, node]));
  const sectionPicker = $("reportSection");
  sectionPicker.replaceChildren(...[...sections].map(([key, node]) => new Option(node.textContent, key)));
  const apply = form.querySelector("button[type=submit]");
  const councilPeriod = controls.councilPeriod;
  const exportButtons = [...generator.querySelectorAll("[data-report-export]")];
  const reason = $("reportReason");
  const historyTarget = $("reportHistory");
  let tab = "general", analytics, pending, ticket = 0;
  let preview, appliedFilters, saving = false, previewTicket = 0, historyTicket = 0;
  let activities = [];
  let catalogRequest;
  const call = args => hostedManagementCall("consolidatedReport", args);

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
    const council = tab === "council";
    const monthly = council && councilPeriod.value === "monthly";
    form.hidden = tab === "general";
    form.dataset.view = tab;
    $("reportCouncilPeriod").hidden = !council;
    $("reportMonth").hidden = !monthly;
    controls.month.required = monthly;
    if (tab === "participation") void loadActivityCatalog();
    for (const group of form.querySelectorAll("[data-show]")) {
      group.hidden = !group.dataset.show.split(" ").includes(tab);
    }
    apply.hidden = tab === "participation";
    $("reportCollegeLabel").textContent = tab === "complaints" ? "College Department" : "Department";
  }

  async function loadActivityCatalog() {
    if (catalogRequest) return catalogRequest;
    activityList.replaceChildren(element("p", "Loading completed activities…"));
    catalogRequest = call({ action: "activityCatalog" }).then(({ rows }) => {
      activities = rows.filter(row => row.conducted === true);
      fillActivities();
      const items = activities.map(row => {
        const item = element("label", null, "reports-activity-choice");
        const check = document.createElement("input");
        check.type = "checkbox";
        check.name = "activities";
        check.value = row.source + "/" + row.id;
        const detail = element("span", null, "reports-activity-detail");
        detail.append(
          element("span", row.title, "reports-activity-title"),
          element("span", sources[row.source] + " · " + periodDates.format(row.date), "reports-activity-meta"),
        );
        item.append(check, detail);
        return item;
      });
      activityList.replaceChildren(...(items.length ? items : [element("p", "No completed activities are available.")]));
      updateActivityCount();
    }).catch(error => {
      catalogRequest = null;
      const info = "Unable to load activity choices. " + error.message;
      activityList.replaceChildren(element("p", "Could not load completed activities."));
      if (generator.open) message(info, true, previewStatus);
      else if (tab === "participation") message(info, true);
    });
    return catalogRequest;
  }

  function selection() {
    const filters = { ...Object.fromEntries([...form.querySelectorAll("input[name],select[name]")]
      .filter(control => !control.closest("[hidden]") && (control.type !== "radio" || control.checked)).map(control => [control.name, control.value])), type: tab };
    filters.period = tab === "general" ? "current-term" : tab === "council" ? councilPeriod.value : "overall";
    delete filters.councilPeriod;
    if (tab === "participation") for (const field of ACADEMIC_LEVELS) filters[field] = controls[field].value;
    if (filters.activity) [filters.source, filters.activity] = filters.activity.split("/");
    return filters;
  }

  function message(text, error = false, target = status) {
    target.textContent = text;
    target.classList.toggle("reports-error", error);
  }

  function setActions() {
    const revision = preview?.reportStatus === "Revision Required";
    const ready = preview?.canFinalize === true;
    $("reportReasonLabel").hidden = !revision || !ready;
    reason.disabled = saving;
    for (const control of exportButtons) {
      control.disabled = saving || !ready || (revision && !reason.value.trim());
    }
    const status = !preview ? "" : ready ? "Report Ready for Export"
      : preview.exportIssues?.join(" ") || "This report could not be validated for export.";
    message(status, Boolean(preview && !ready), $("reportExportStatus"));
  }

  function busy(value) {
    content.setAttribute("aria-busy", String(value));
    apply.disabled = value;
  }

  async function refresh({ quiet = false, academicOnly = false } = {}) {
    if (!form.reportValidity()) return;
    const filters = selection();
    const key = JSON.stringify([tab, filters]);
    if (pending === key) return;
    pending = key;
    const request = ++ticket;
    if (!quiet) {
      analytics = null;
      busy(true);
      message("Loading figures…");
    }
    try {
      const result = await call({ action: "preview", filters, dashboard: true });
      if (request !== ticket) return;
      const unchanged = quiet && result.signature === analytics?.signature &&
        JSON.stringify(result.dashboard?.participation?.academicGroups) ===
        JSON.stringify(analytics?.dashboard?.participation?.academicGroups);
      analytics = result;
      if (!unchanged) display(result, filters, false, academicOnly);
      moduleLoaded("reports");
      message("");
    } catch (error) {
      if (request !== ticket) return;
      if (quiet && analytics) {
        message("Automatic refresh failed. Showing the last available figures.", true);
        return;
      }
      content.replaceChildren();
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

  function display(result, filters, isPreview = false, academicOnly = false) {
    const target = isPreview ? previewContent : content;
    const focusedField = target.contains(document.activeElement) && document.activeElement.dataset.academicField;
    const activityKey = JSON.stringify([filters.source, filters.activity]);
    academicOnly = academicOnly && !isPreview && target.dataset.activityKey === activityKey &&
      Boolean(target.querySelector(".reports-academic-participation")) && Boolean(result.report.participation);
    if (!academicOnly) target.replaceChildren();
    if (!isPreview) target.dataset.activityKey = activityKey;
    const { report, dashboard } = result;
    const { participation: p, complaints: c, council: g } = report;
    if (!p && !c && !g) {
      target.append(element("p", "No datasets are available for this reporting scope.", "reports-chart-empty"));
      return;
    }
    if (filters.type === "general") {
      renderGeneral(target, report, dashboard, { preview: isPreview, navigate: section => selectTab(sections.get(section), true) });
      return;
    }
    if (p) {
      if (!isPreview) {
        const groups = dashboard?.participation?.academicGroups || p.groups;
        for (const field of ACADEMIC_LEVELS) {
          fill(controls[field], groups[field].map(row => row.label).filter(value => value !== "Not recorded"));
        }
      }
      const selectAcademic = (field, value) => {
        controls[field].value = value;
        controls[field].dispatchEvent(new Event("change", { bubbles: true }));
      };
      renderParticipation(target, p, dashboard?.participation, { filters, selectAcademic, preview: isPreview, academicOnly });
      if (focusedField) target.querySelector(`[data-academic-field="${focusedField}"]`)?.focus({ preventScroll: true });
    }
    if (c) {
      if (!isPreview && !filters.college) fill(controls.college, COMPLAINT_DEPARTMENTS.filter(code => c.departments.some(row => row.department === code)));
      renderComplaints(target, c, dashboard?.complaints, { filters, preview: isPreview });
    }
    if (g) renderCouncil(target, g, { preview: isPreview });
  }

  async function download(id, fileFormat) {
    const dataset = await call({ action: "download", id });
    const documents = await import("../../shared/reporting-documents.js");
    await documents.downloadConsolidatedReport(dataset, fileFormat);
  }

  async function history() {
    const request = ++historyTicket;
    const category = tab;
    message("", false, historyStatus);
    historyTarget.textContent = "Loading report history…";
    try {
      const { rows } = await call({ action: "history", type: category });
      if (request !== historyTicket || !archive.open) return;
      historyTarget.replaceChildren();
      const latest = new Set();
      const visits = rows.map(row => {
        const state = latest.has(row.key) ? "Superseded" : "Current";
        latest.add(row.key);
        const action = button("Download", async () => {
          action.disabled = true;
          try { await download(row.id, "excel"); message("Report downloaded.", false, historyStatus); }
          catch (error) { message(error.message, true, historyStatus); }
          finally { action.disabled = false; }
        }, "reports-chart-link");
        action.setAttribute("aria-label", "Download " + REPORT_LABELS[row.type] + " version " + row.version);
        return [REPORT_LABELS[row.type], { value: row.period === "overall" ? "Overall" : row.period === "activities" ? "Selected completed activities" : reportPeriod(row.start, row.end), sort: row.start }, row.version, row.status === "Preliminary" ? "Draft" : row.status, state,
          row.generatedBy || "Officer", { value: cutoffDate.format(row.generatedAt), sort: row.generatedAt }, row.reason || "—", action];
      });
        table(historyTarget, ["Report", "Period", "Version", "Status", "Version state", "Generated by", "Generated", "Revision reason", "Download"],
        visits, { search: true, sort: true, filters: { label: "Statuses", column: 3, options: [...new Set(rows.map(row => row.status === "Preliminary" ? "Draft" : row.status))] },
          emptyLabel: "No reports have been generated in your current scope." });
    } catch (error) { if (request === historyTicket && archive.open) historyTarget.textContent = error.message; }
  }

  function syncParticipationScope() {
    const scope = $("reportParticipationScope");
    const selected = new Set(selectedActivities().map(check => check.value));
    const names = activities.filter(row => selected.has(row.source + "/" + row.id)).map(row => row.title);
    const academic = ACADEMIC_LEVELS.map(field => controls[field].value).filter(Boolean);
    scope.hidden = tab !== "participation";
    scope.textContent = "Activity scope: " + (names.length ? names.join(", ") : "Select completed activities") +
      ". Academic scope: " + (academic.length ? academic.join(" · ") : "University-wide") + ".";
  }

  function resetPreview() {
    previewTicket++;
    preview = appliedFilters = null;
    reason.value = "";
    $("reportGeneration").hidden = true;
    $("reportPreviewContext").replaceChildren();
    previewContent.replaceChildren();
    previewContent.setAttribute("aria-busy", "false");
    previewButton.disabled = saving;
    for (const control of options.elements) control.disabled = saving;
    message("", false, previewStatus);
    setActions();
  }

  async function refreshPreview() {
    if (!generator.open || !options.reportValidity()) return;
    const period = tab === "general" ? options.elements.generalPeriod.value :
      tab === "council" ? "monthly" : tab === "participation" ? "activities" : "overall";
    const filters = { type: tab, period };
    if (period === "monthly") filters.month = options.elements.month.value;
    if (tab === "participation") {
      const selected = selectedActivities();
      if (!selected.length || selected.length > 20) {
        message("Select between one and twenty completed activities.", true, previewStatus);
        activityList.querySelector("input")?.focus();
        return;
      }
      filters.activities = selected.map(option => option.value).join(",");
      for (const field of ACADEMIC_LEVELS) {
        if (controls[field].value) filters[field] = controls[field].value;
      }
    }
    resetPreview();
    const request = previewTicket;
    previewContent.setAttribute("aria-busy", "true");
    previewButton.disabled = true;
    message("Loading preview…", false, previewStatus);
    try {
      const result = await call({ action: "preview", filters, dashboard: true });
      if (request !== previewTicket || !generator.open) return;
      preview = result;
      appliedFilters = filters;
      display(result, filters, true);
      renderContext($("reportPreviewContext"), result.reportStatus);
      $("reportGeneration").hidden = false;
      message("", false, previewStatus);
      setActions();
    } catch (error) {
      if (request === previewTicket) message(error.message, true, previewStatus);
    } finally {
      if (request === previewTicket) {
        previewContent.setAttribute("aria-busy", "false");
        previewButton.disabled = saving;
      }
    }
  }

  options.onsubmit = event => { event.preventDefault(); void refreshPreview(); };
  options.onchange = event => {
    if (event.target.name === "generalPeriod") {
      $("reportGenerateMonth").hidden = event.target.value !== "monthly";
      options.elements.month.required = event.target.value === "monthly";
    }
    if (event.target.name === "activities") {
      if (selectedActivities().length > 20) {
        event.target.checked = false;
        message("You can select up to 20 completed activities.", true, previewStatus);
        return;
      }
      updateActivityCount();
      syncParticipationScope();
    }
    resetPreview();
  };
  generator.onclose = resetPreview;
  generator.oncancel = event => { if (saving) event.preventDefault(); };
  generator.querySelector('form[method="dialog"]').onsubmit = event => { if (saving) event.preventDefault(); };
  archive.onclose = () => { historyTicket++; };

  $("openReportGenerator").onclick = () => {
    $("reportGeneralPeriod").hidden = tab !== "general";
    options.elements.generalPeriod.value = "current-term";
    const monthly = tab === "council";
    $("report-generator-title").textContent = "Generate report · " + REPORT_LABELS[tab];
    $("reportGenerateMonth").hidden = !monthly;
    options.elements.month.required = monthly;
    $("reportActivitySelection").hidden = tab !== "participation";
    for (const check of selectedActivities()) check.checked = false;
    updateActivityCount();
    activityList.scrollTop = 0;
    const previous = new Date(manilaDate(Date.now()).slice(0, 7) + "-01T00:00:00Z");
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    options.elements.month.value = tab === "council" && councilPeriod.value === "monthly"
      ? controls.month.value : previous.toISOString().slice(0, 7);
    resetPreview();
    generator.showModal();
    syncParticipationScope();
    if (tab === "participation") void loadActivityCatalog().then(() => {
      if (!generator.open) return;
      const specific = controls.activity.value;
      if (specific && !selectedActivities().length) {
        const match = [...activityList.querySelectorAll("input")].find(check => check.value === specific);
        if (match) match.checked = true;
      }
      updateActivityCount();
      syncParticipationScope();
    });
  };
  $("openReportHistory").onclick = () => {
    $("report-history-title").textContent = "Report history · " + REPORT_LABELS[tab];
    archive.showModal();
    void history();
  };

  async function exportReport(event) {
    if (saving || !preview?.canFinalize) return;
    const fileFormat = event.currentTarget.dataset.reportExport;
    saving = true;
    for (const control of options.elements) control.disabled = true;
    setActions();
    message("Preparing report download…", false, previewStatus);
    try {
      const reply = await call({ action: "save", filters: appliedFilters, signature: preview.signature,
        finalize: true, reason: reason.value });
      await download(reply.id, fileFormat);
      saving = false;
      for (const control of options.elements) control.disabled = false;
      await refreshPreview();
      if (!previewStatus.classList.contains("reports-error")) message("Report downloaded.", false, previewStatus);
    } catch (error) { message(error.message, true, previewStatus); }
    finally {
      saving = false;
      for (const control of options.elements) control.disabled = false;
      setActions();
    }
  }
  for (const control of exportButtons) control.onclick = exportReport;
  reason.oninput = setActions;
  const autoRefresh = () => {
    if (tab === "general" && !document.hidden) void refresh({ quiet: Boolean(analytics) });
  };
  setInterval(autoRefresh, 60000);
  document.addEventListener("visibilitychange", autoRefresh);
  window.addEventListener("focus", autoRefresh);
  form.onsubmit = event => { event.preventDefault(); void refresh(); };
  form.onchange = event => {
    if (!event.target.name && event.target !== councilPeriod) return;
    const analyticsAtChange = analytics || content.querySelector(".reports-academic-participation");
    if (tab === "participation" && ["source", "activity"].includes(event.target.name)) {
      for (const field of ACADEMIC_LEVELS) {
        controls[field].value = "";
        fill(controls[field], []);
      }
    }
    if (event.target.name === "source") {
      controls.activity.value = "";
      fillActivities();
    }
    const index = ACADEMIC_LEVELS.indexOf(event.target.name);
    if (index >= 0) for (const field of ACADEMIC_LEVELS.slice(index + 1)) {
      controls[field].value = "";
      if (tab === "participation") fill(controls[field], []);
    }
    visibility();
    ticket++;
    analytics = pending = null;
    busy(false);
    if (tab === "participation") void refresh({ academicOnly: index >= 0 && Boolean(analyticsAtChange) });
    else message("Apply filters to update the displayed figures.");
  };

  function selectTab(node, focus) {
    if (!node || node.dataset.tab === tab) return;
    const previousType = tab;
    controls.activity.value = "";
    form.querySelector('input[name="source"][value=""]').checked = true;
    content.replaceChildren();
    tabs.querySelector("[aria-current]").removeAttribute("aria-current");
    node.setAttribute("aria-current", "page");
    tab = sectionPicker.value = node.dataset.tab;
    ticket++;
    analytics = pending = null;
    if (previousType === "complaints" || tab === "complaints") {
      for (const field of ACADEMIC_LEVELS) {
        controls[field].value = "";
        fill(controls[field], []);
      }
    }
    visibility();
    void refresh();
    if (focus) (sectionPicker.getClientRects().length ? sectionPicker : node).focus();
  }

  tabs.onclick = event => selectTab(event.target.closest("[data-tab]"));
  sectionPicker.onchange = () => selectTab(sections.get(sectionPicker.value));
  visibility();
  sectionPicker.parentElement.hidden = false;
  void call({ action: "capabilities" }).then(({ canExport }) => {
    $("reportActions").hidden = !canExport;
  }).catch(error => message("Report actions are unavailable. " + error.message, true));
  void refresh();
}

if (await (globalThis.USC_AUTH_READY || Promise.resolve(false)) === true) initialize();
else moduleLoaded("reports", true);
