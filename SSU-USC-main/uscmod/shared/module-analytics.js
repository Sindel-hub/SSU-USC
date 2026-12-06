import { narrativeFilters } from "./reporting-narrative.mjs?v=official-template-1";
import { listenAttendanceChanges } from "./attendance-updates.js";
import { studentStatus } from "./student-participation.mjs";
import { hostedManagementCall as call } from "./hosted-management-client.js";
import { allPages } from "./reporting-data.mjs";
import { attendanceRows, percentage } from "./reporting-model.mjs";
import {
  scopeRows,
  attendanceSummary,
  attendanceExportReady,
  ATTENDANCE_EXPORT_PENDING,
  breakdown,
  yearBreakdown,
  selectScope,
  departmentStyle,
  yearKey,
  compareParticipationRecords,
} from "./module-analytics-model.mjs";
import { manilaTime, durationLabel } from "./event-participation-model.mjs";
import { downloadReportExcel, previewNarrativeReport } from "./reporting-documents.js?v=centered-title-1";
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const colors = [
  "#2474c9",
  "#1aa99b",
  "#9461d8",
  "#e6a11b",
  "#d55097",
  "#607d94",
];
const recordPageSize = 20;
export function mountModuleAnalytics(source, canGenerate, dialog) {
  dialog.classList.add("module-analytics-panel");
  dialog.setAttribute("aria-label", "Detailed participation analytics");
  if (!document.querySelector("link[data-module-analytics]")) {
    const link = document.createElement("link");
    link.dataset.moduleAnalytics = "";
    link.rel = "stylesheet";
    link.href = new URL("./module-analytics.css?v=completed-exports", import.meta.url);
    document.head.append(link);
  }
  let chartScope = {},
    recordScope = {},
    event,
    rows = [],
    now = 0,
    details = false,
    version = 0,
    search = "",
    recordPage = 0,
    loading = false,
    sort = "academic",
    statusFilter = "",
    registrationsByUid = new Map(),
    since = 0,
    timer,
    stopSignal,
    refreshBusy = false,
    refreshAgain = false;
  const registrationQuery = (id) => ({
    section: "attendance",
    source,
    eventId: id,
    phase: "registrations",
  });
  const registrationKey = (row) => row.recordKey || row.studentUid || row.uid;
  const refreshInterval = 15000;

  function stopRefreshing() {
    clearInterval(timer);
    stopSignal?.();
    stopSignal = undefined;
  }

  async function refresh() {
    if (document.hidden || loading || !event || !dialog.isConnected) return;
    if (refreshBusy) {
      refreshAgain = true;
      return;
    }
    refreshBusy = true;
    const current = version;
    try {
      let next = await allPages(call, {
        ...registrationQuery(event.id),
        since,
      });
      if (current !== version) return;
      if (details !== next.mayViewRecords) {
        registrationsByUid.clear();
        rows = [];
        details = false;
        render();
        next = await allPages(call, registrationQuery(event.id));
        if (current !== version) return;
      }
      const changed = next.rows.some((row) => {
        const previous = registrationsByUid.get(registrationKey(row));
        return !previous || JSON.stringify(row) !== JSON.stringify(previous);
      });
      const updated = JSON.stringify(next.event) !== JSON.stringify(event);
      const cutoff = next.event.timeOutClosesAtMs;
      const justClosed = cutoff > 0 && now < cutoff && next.nowMs >= cutoff;
      const oldStatuses = rows.map((row) => row.status).join("|");
      for (const row of next.rows)
        registrationsByUid.set(registrationKey(row), row);
      event = next.event;
      details = next.mayViewRecords;
      now = next.nowMs;
      since = next.startedAtMs ?? now;
      rows = attendanceRows(
        event,
        [],
        [...registrationsByUid.values()],
        now,
        false,
      );
      if (
        changed ||
        updated ||
        justClosed ||
        oldStatuses !== rows.map((row) => row.status).join("|") ||
        !dialog.querySelector(".ma-summary")
      ) {
        const active = document.activeElement;
        const scroll = dialog.closest("dialog");
        const scrollTop = scroll?.scrollTop;
        const chartScroll = [
          ...dialog.querySelectorAll(".ma-table-scroll,.ma-count-chart"),
        ].map((el) => el.scrollLeft);
        const controls = [
          "data-student-search",
          "data-record-sort",
          "data-record-status",
          "data-department",
          "data-academic-filter",
        ];
        const attribute = dialog.contains(active)
          ? controls.find((key) => active.hasAttribute(key))
          : null;
        const value = attribute ? active.getAttribute(attribute) : null;
        const selection =
          attribute === "data-student-search"
            ? [active.selectionStart, active.selectionEnd]
            : null;
        render();
        [
          ...dialog.querySelectorAll(".ma-table-scroll,.ma-count-chart"),
        ].forEach((el, i) => {
          el.scrollLeft = chartScroll[i] || 0;
        });
        const replacement = attribute
          ? [...dialog.querySelectorAll(`[${attribute}]`)].find(
              (el) => el.getAttribute(attribute) === value,
            )
          : null;
        if (replacement && document.activeElement === document.body) {
          replacement.focus({ preventScroll: true });
          if (selection) replacement.setSelectionRange(...selection);
        }
        if (scroll) scroll.scrollTop = scrollTop;
      }
    } catch (error) {
      if (current !== version) return;
      if (
        ["permission-denied", "unauthenticated"].some((code) =>
          String(error.code || "").includes(code),
        )
      ) {
        details = false;
        rows = [];
        registrationsByUid.clear();
        event = null;
        dialog.innerHTML =
          '<p role="alert">Attendance access is unavailable. Reopen analytics to check your permissions.</p>';
        stopRefreshing();
      }
    } finally {
      refreshBusy = false;
      if (refreshAgain && current === version) {
        refreshAgain = false;
        void refresh();
      }
    }
  }
  async function open(id) {
    stopRefreshing();
    chartScope = {};
    recordScope = {};
    statusFilter = "";
    search = "";
    sort = "academic";
    recordPage = 0;
    rows = [];
    registrationsByUid = new Map();
    event = null;
    loading = true;
    const current = ++version;
    dialog.innerHTML = '<p role="status">Loading participation analytics…</p>';
    try {
      const registrations = await allPages(call, registrationQuery(id));
      if (current !== version) return;
      event = registrations.event;
      now = registrations.nowMs;
      details = registrations.mayViewRecords;
      since = registrations.startedAtMs ?? now;
      for (const row of registrations.rows)
        registrationsByUid.set(registrationKey(row), row);
      rows = attendanceRows(
        event,
        [],
        [...registrationsByUid.values()],
        now,
        false,
      );
      loading = false;
      render();
      timer = setInterval(refresh, refreshInterval);
      stopSignal = listenAttendanceChanges((detail) => {
        if (detail?.source === source && detail.eventId === id) void refresh();
      });
    } catch (e) {
      if (current === version) {
        loading = false;
        dialog.innerHTML = `<p role="alert">${esc(e.message)}</p>`;
      }
    }
  }
  function comparisonBars(groups, type, selected) {
    const departmentComparison = type === "college";
    const max = departmentComparison ? Math.max(1, ...groups.map((group) => group.registered)) : 100;
    const buttons = groups
      .map((g) => {
        const department = departmentStyle(g.value);
        const label = departmentComparison ? department.name : g.label;
        const shortLabel = departmentComparison ? department.abbreviation : g.label;
        const description = `${label}. ${g.registered} registered, ${g.attended} attended, Check-in Attendance Rate: ${percentage(g.attendanceRate)}.`;
        const color = departmentComparison ? department.color : "#337dd4";
        const values = departmentComparison ? [g.registered, g.attended] : [g.attendanceRate];
        const columns = values
          .map(
            (value, i) =>
              `<span style="height:${((value ?? 0) / max) * 82}%;background:${color}${departmentComparison && i === 0 ? "66" : ""}"><b>${departmentComparison ? value : percentage(value)}</b></span>`,
          )
          .join("");
        return `<button type="button" data-${type}="${esc(g.value)}" aria-pressed="${selected === g.value}" aria-label="${esc(description)}" title="${esc(description)}" ${g.available === false ? "disabled" : ""}><span class="ma-pair" aria-hidden="true">${columns}</span>${esc(shortLabel)}${departmentComparison ? `<small>${percentage(g.attendanceRate)}</small>` : ""}</button>`;
      })
      .join("");
    return `<div class="ma-count-chart${departmentComparison ? "" : " ma-year-chart"}">${buttons}</div>${departmentComparison ? "<small>Light = registered · Dark = attended</small>" : ""}`;
  }

  function progress(rate, color = "#2871c4") {
    return `<span class="ma-progress"><i style="width:${rate ?? 0}%;background:${color}"></i></span>`;
  }

  function programPie(groups) {
    const total = groups.reduce((sum, group) => sum + group.registered, 0);
    if (!total) return "<p>No program registrations.</p>";
    const programKeys = [...new Set(rows.map((row) => row.program || "__missing__"))].sort();
    let start = 0;
    const entries = groups.map((group) => {
      const index = programKeys.indexOf(group.value);
      const color = colors[index] || `hsl(${index * 137.508 % 360} 56% 46%)`;
      const share = group.registered / total * 100;
      const end = start + share;
      const fill = chartScope.program && chartScope.program !== group.value
        ? `color-mix(in srgb, ${color} 48%, white)`
        : color;
      const segment = `${fill} ${start}% ${end}%`;
      start = end;
      const description = `${group.label}. ${group.registered} registered, ${percentage(share)} of registrations.`;
      const label = `<i style="background:${color}" aria-hidden="true"></i><span>${esc(group.label)}</span><strong>${percentage(share)}</strong>`;
      return {
        segment,
        legend: chartScope.college
          ? `<button type="button" data-program="${esc(group.value)}" aria-pressed="${chartScope.program === group.value}" aria-label="${esc(description)}">${label}</button>`
          : `<div aria-label="${esc(description)}">${label}</div>`,
      };
    });
    return `<div class="ma-program-breakdown"><div class="ma-program-pie" role="img" aria-label="Share of registrations by academic program" style="background:conic-gradient(${entries.map((entry) => entry.segment).join(",")})"></div>
      <div class="ma-program-legend">${entries.map((entry) => entry.legend).join("")}</div></div>`;
  }

  function sectionBars(selected) {
    const groups = breakdown(selected, "section", event, now);
    return groups.map((group) => `<button type="button" class="ma-section-bar" data-section="${esc(group.value)}" aria-pressed="${chartScope.section === group.value}" title="${group.attended} of ${group.registered} registered attended"><span>${esc(group.label)}</span>${progress(group.attendanceRate)}<strong>${percentage(group.attendanceRate)}</strong></button>`).join("") || "<p>No sections recorded.</p>";
  }

  const exportsReady = () => Boolean(event && attendanceExportReady(rows, event, now));

  function renderCharts() {
    const collegeRows = scopeRows(rows, { college: chartScope.college });
    const programRows = scopeRows(collegeRows, { program: chartScope.program });
    const selected = scopeRows(programRows, { year: chartScope.year });
    const scopedRows = scopeRows(selected, { section: chartScope.section });
    const summary = attendanceSummary(scopedRows, event, now);
    const departments = breakdown(rows, "college", event, now).map((group) => ({
      ...group,
      label: departmentStyle(group.value).name,
    }));
    const scopedYears = yearBreakdown(programRows, event, now);
    const selectedYear = scopedYears.find((year) => year.value === chartScope.year)?.label || chartScope.year;
    const scope = [
      ["college", chartScope.college && departmentStyle(chartScope.college).name],
      ["program", chartScope.program],
      ["year", selectedYear],
      ["section", chartScope.section],
    ].filter(([, value]) => value)
      .map(([key, value]) => [key, value === "__missing__" ? "Not recorded" : value]);
    const breadcrumbs = [["all", "University-wide"], ...scope];
    const showSections = chartScope.college && chartScope.program && chartScope.year;
    const metrics = [
      ["Registered", summary.registered],
      ["Attended", summary.attended],
      summary.absent != null ? ["Absent", summary.absent] : ["Pending attendance", summary.pending],
    ];
    dialog.querySelector(".ma-charts").innerHTML = `<div class="ma-report-heading"><h3>${esc(event.title)}</h3><p>${[event.eventDate || event.archivedEventDate, [event.startTime, event.endTime].filter(Boolean).join(" – "), event.venue].filter(Boolean).map(esc).join(" · ")}</p></div>
      <div class="ma-scope-bar">
      <nav class="ma-breadcrumb" aria-label="Analytics scope">${breadcrumbs.map(([key, label], index) => index === breadcrumbs.length - 1
        ? `<span aria-current="true">${esc(label)}</span>`
        : `<button type="button" data-crumb="${key}">${esc(label)}</button><span aria-hidden="true">›</span>`).join("")}</nav>
      ${scope.length ? '<button type="button" data-reset>Reset Charts</button>' : ""}
      </div>
      <div class="ma-summary">${metrics.map(([label, count], index) => `<article><span>${label}</span><strong>${count}</strong>${index === 1 ? `<small>Check-in Attendance Rate: ${percentage(summary.attendanceRate)}</small><small>Completed Attendance Rate: ${percentage(summary.completedAttendanceRate)}</small>` : ""}</article>`).join("")}</div>
      <div class="ma-grid ma-reference-grid">
        <section><h3>Department Analytics</h3><select data-department aria-label="Chart department"><option value="">All Departments</option>${departments.map((group) => `<option value="${esc(group.value)}" ${chartScope.college === group.value ? "selected" : ""}>${esc(group.label)}</option>`).join("")}</select>${comparisonBars(departments, "college", chartScope.college)}</section>
        <section><h3>Program Analytics</h3><small>Share of registrations</small>${programPie(breakdown(collegeRows, "program", event, now))}</section>
        <section class="ma-wide"><h3>Year Level Analytics</h3><small>Check-in Attendance Rate by year level</small>${comparisonBars(scopedYears, "year", chartScope.year)}</section>
        ${showSections ? `<section class="ma-wide"><h3>Sections</h3>${sectionBars(selected)}</section>` : ""}
      </div>`;
  }

  function render() {
    const ready = exportsReady();
    dialog.innerHTML = `<div class="ma-charts"></div>
      ${rows.some(row => row.identityVerified === false) ? "<p>Some registrations have no verified account UID. Affected unique-student totals are unavailable.</p>" : ""}
      ${details ? studentTable() : "<p>Individual attendance records are restricted by your assigned permissions.</p>"}
      ${canGenerate() ? `<footer><small>${ready ? "Reports use active participation record filters, or the chart scope when no record filters are set. Section selection applies to Excel reports." : ATTENDANCE_EXPORT_PENDING}</small>
        ${[["narrative", "Generate Narrative Report"], ["excel", "Generate Excel Report"], ["summary", "Download Overall Report"],
          ...(details ? [["attendees", "Download Completed Attendance"]] : [])].map(([mode, title]) =>
          `<button type="button" data-export="${mode}" ${ready ? "" : "disabled"}>${title}</button>`).join("")}
        <p data-message role="status"></p></footer>` : ""}`;
    renderCharts();
  }

  const academicFields = [
    ["college", "Department"],
    ["program", "Program"],
    ["year", "Year level"],
    ["section", "Section"],
  ];
  function academicFilters() {
    return academicFields
      .map(([key, label], index) => {
        const parentScope = Object.fromEntries(
          academicFields.slice(0, index).map(([field]) => [field, recordScope[field]]),
        );
        const sourceRows = scopeRows(rows, parentScope);
        const options =
          key === "year"
            ? yearBreakdown(sourceRows, event, now).filter(
                (group) => group.available,
              )
            : breakdown(sourceRows, key, event, now);
        return `<label>${label}<select data-academic-filter="${key}"><option value="">All</option>${options.map((option) => `<option value="${esc(option.value)}" ${recordScope[key] === option.value ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select></label>`;
      })
      .join("");
  }

  function studentTable() {
    const searchTerm = search.trim().toLowerCase();
    const selected = scopeRows(rows, recordScope).filter(
      (r) =>
        (!statusFilter || r.status === statusFilter) &&
        (!searchTerm ||
          `${r.fullName} ${r.studentId}`
            .toLowerCase()
            .includes(searchTerm)),
    );
    selected.sort((a, b) => compareParticipationRecords(a, b, sort));
    const sortOptions = [
      ["academic", "Academic classification"],
      ["fullName", "Student name"],
      ["college", "Department"],
      ["program", "Program"],
      ["yearLevel", "Year level"],
      ["section", "Section"],
    ].map(([value, label]) => `<option value="${value}" ${sort === value ? "selected" : ""}>${label}</option>`).join("");
    const pageCount = Math.max(1, Math.ceil(selected.length / recordPageSize));
    recordPage = Math.min(recordPage, pageCount - 1);
    const start = recordPage * recordPageSize;
    const visible = selected.slice(start, start + recordPageSize);
    return `<section class="ma-records">
      <header class="ma-record-head">
        <h3>Student Participation Records</h3>
        <button type="button" data-clear-records>Clear Filters</button>
      </header>
      <div class="ma-record-filters">
        ${academicFilters()}
        <label class="ma-record-search">Search student<input data-student-search type="search" value="${esc(search)}" placeholder="Student name or ID"></label>
        <label>Status<select data-record-status><option value="">All statuses</option>${
          [
            ["Registered", "Awaiting attendance"],
            ["Checked In", "Checked In"],
            ["Completed", "Completed attendance"],
            ["Incomplete", "Incomplete attendance"],
            ["Absent", "Absent"],
          ].map(([value, label]) =>
            `<option value="${value}" ${statusFilter === value ? "selected" : ""}>${label}</option>`,
          ).join("")
        }</select></label>
        <label>Sort records<select data-record-sort>${sortOptions}</select></label>
      </div>
      <div class="ma-table-scroll" role="region" aria-label="Student participation table" tabindex="0">
        <table>
          <thead><tr>${["Student", "Department / program", "Year / section", "Registered at", "Time-in", "Time-out", "Duration", "Status"].map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
          <tbody>${visible.map((row) => `<tr>
            <th scope="row">${esc(row.fullName || "—")}<small>${esc(row.studentId || "—")}</small></th>
            <td>${esc(row.college || "—")}<small>${esc(row.program || "—")}</small></td>
            <td>${esc(row.yearLevel || "—")}<small>${esc(row.section || "—")}</small></td>
            <td>${esc(manilaTime(row.registeredAtMs))}</td>
            <td>${esc(manilaTime(row.timeInAtMs))}</td>
            <td>${esc(manilaTime(row.timeOutAtMs))}</td>
            <td>${esc(durationLabel(row.durationMs))}</td>
            <td>${row.status === "Registered" ? "Awaiting attendance" : esc(studentStatus(row))}</td>
          </tr>`).join("") || '<tr><td colspan="8">No matching students.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="ma-record-pagination">
        <p role="status">${selected.length} matching students · Page ${recordPage + 1} of ${pageCount}</p>
        <div>
          <button type="button" data-record-page="-1" ${recordPage === 0 ? "disabled" : ""}>Previous</button>
          <button type="button" data-record-page="1" ${recordPage + 1 >= pageCount ? "disabled" : ""}>Next</button>
        </div>
      </div>
    </section>`;
  }

  function updateStudentTable(control) {
    const previous = dialog.querySelector(".ma-records");
    const scrollLeft = previous.querySelector(".ma-table-scroll").scrollLeft;
    const attribute = control.getAttributeNames().find((name) => name.startsWith("data-"));
    const value = control.getAttribute(attribute);
    const selection = control.matches("[data-student-search]")
      ? [control.selectionStart, control.selectionEnd]
      : null;
    previous.outerHTML = studentTable();
    const current = dialog.querySelector(".ma-records");
    current.querySelector(".ma-table-scroll").scrollLeft = scrollLeft;
    const replacement = [...current.querySelectorAll(`[${attribute}]`)]
      .find((element) => element.getAttribute(attribute) === value);
    if (replacement?.disabled) {
      current.querySelector("[data-record-page]:not(:disabled)")?.focus({ preventScroll: true });
    } else {
      replacement?.focus({ preventScroll: true });
      if (selection) replacement?.setSelectionRange(...selection);
    }
  }

  dialog.addEventListener("click", async (e) => {
    const button = e.target.closest(
      "[data-reset],[data-crumb],[data-college],[data-program],[data-year],[data-section],[data-export],[data-record-page],[data-clear-records]",
    );
    if (!button || loading) return;
    if (button.hasAttribute("data-record-page")) {
      recordPage += Number(button.dataset.recordPage);
      updateStudentTable(button);
      return;
    }
    if (button.hasAttribute("data-clear-records")) {
      recordScope = {};
      statusFilter = "";
      search = "";
      sort = "academic";
      recordPage = 0;
      updateStudentTable(button);
      return;
    }
    if (button.hasAttribute("data-export")) {
      await generate(button.dataset.export, button);
      return;
    }
    if (button.hasAttribute("data-reset")) {
      chartScope = {};
    } else if (button.hasAttribute("data-crumb")) {
      const key = button.dataset.crumb;
      const fields = academicFields.map(([field]) => field);
      if (key === "all") chartScope = {};
      else for (const field of fields.slice(fields.indexOf(key) + 1)) delete chartScope[field];
    } else {
      const type = academicFields.find(([key]) => button.hasAttribute("data-" + key))[0];
      chartScope = selectScope(chartScope, type, button.dataset[type], rows);
    }
    renderCharts();
  });
  dialog.addEventListener("change", (e) => {
    const control = e.target;
    if (control.matches("[data-department]")) {
      chartScope = selectScope(chartScope, "college", control.value);
      renderCharts();
      dialog.querySelector("[data-department]").focus({ preventScroll: true });
      return;
    }
    if (control.matches("[data-academic-filter]")) {
      const field = control.dataset.academicFilter;
      const index = academicFields.findIndex(([key]) => key === field);
      recordScope = {
        ...Object.fromEntries(
          academicFields.slice(0, index).map(([key]) => [key, recordScope[key]]),
        ),
        [field]: control.value,
      };
    } else if (control.matches("[data-record-status]")) {
      statusFilter = control.value;
    } else if (control.matches("[data-record-sort]")) {
      sort = control.value;
    } else {
      return;
    }
    recordPage = 0;
    updateStudentTable(control);
  });
  dialog.addEventListener("input", (e) => {
    if (!e.target.matches("[data-student-search]")) return;
    search = e.target.value;
    recordPage = 0;
    updateStudentTable(e.target);
  });

  async function generate(mode, button) {
    if (!canGenerate() || !exportsReady()) return;
    const reportEvent = event;
    const custom = mode === "excel" || mode === "narrative";
    const activeRecordScope = mode === "narrative" ? narrativeFilters(recordScope) : recordScope;
    const hasRecordFilters = Object.values(activeRecordScope).some(Boolean) || Boolean(statusFilter || search.trim());
    const selectedScope = details && (mode === "attendees" || hasRecordFilters) ? recordScope : chartScope;
    const reportState = mode === "summary" ? {} : mode === "narrative" ? narrativeFilters(selectedScope) : { ...selectedScope };
    const reportDetails = (mode === "attendees" || mode === "excel") && details;
    const reportSearch = mode !== "summary" && details ? search.trim().toLowerCase() : "";
    const appliedStatus = mode === "attendees" ? "Completed" : custom && details ? statusFilter : "";
    const msg = dialog.querySelector("[data-message]");
    button.disabled = true;
    try {
      const selected = scopeRows(rows, reportState).filter(row =>
        (!appliedStatus || row.status === appliedStatus) &&
        (!reportSearch || `${row.fullName} ${row.studentId}`.toLowerCase().includes(reportSearch)));
      const filters = Object.fromEntries(Object.entries({
        college: reportState.college,
        program: reportState.program,
        yearLevel: reportState.year && (selected[0]?.yearLevel || reportState.year),
        section: reportState.section,
        search: reportSearch,
        status: appliedStatus,
      }).filter(([, value]) => value));
      const auditRequest = {
        type: reportDetails ? "attendance" : "attendance-summary",
        filters,
        events: [{ source, eventId: reportEvent.id }],
        operationId: crypto.randomUUID(),
      };
      const audit = await call("reportingExportAudit", auditRequest);
      const report = {
        type: "attendance",
        rows: selected,
        reportEvents: [reportEvent],
        context: [reportEvent.title, reportEvent.eventDate || reportEvent.archivedEventDate].filter(Boolean).join(" · "),
        filters,
        actor: audit.generatedBy, actorPosition: audit.generatedByPosition,
        atMs: audit.atMs,
        complete: false,
        closed: attendanceSummary(selected, reportEvent, now).finalized,
        details: reportDetails,
        recordsMode: mode === "excel" ? "all" : "completed",
        activityAttendance: { ...reportState, search: reportSearch, sort },
      };
      if (mode === "narrative") {
        previewNarrativeReport(report, () => call("reportingExportAudit", auditRequest));
      } else {
        await downloadReportExcel(report);
        msg.textContent = "Report downloaded.";
      }
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      button.disabled = !exportsReady();
    }
  }
  return {
    open,
    dispose() {
      stopRefreshing();
      version++;
      dialog.replaceChildren();
    },
  };
}

export function openActivityAnalytics(
  parent,
  trigger,
  source,
  id,
  canGenerate,
  onClose,
) {
  const modal = document.createElement("dialog");
  modal.className = "ma-modal";
  modal.setAttribute("aria-label", "Activity data analytics");
  const activity = source === "programs" ? "Program" : "Event";
  modal.innerHTML = `<header><h2>${activity} Analytics</h2><div>${parent ? '<button class="ma-report-back" type="button">Back to Detailed Report</button>' : ""}<button type="button" aria-label="Close data analytics">×</button></div></header><div></div>`;
  document.body.append(modal);
  const panel = modal.lastElementChild;
  const controller = mountModuleAnalytics(source, canGenerate, panel);
  modal.querySelectorAll("header button").forEach((button) => {
    button.onclick = () => modal.close();
  });
  modal.addEventListener(
    "close",
    () => {
      controller.dispose();
      parent?.classList.remove("ma-suspended");
      modal.remove();
      onClose?.();
      trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  modal.showModal();
  parent?.classList.add("ma-suspended");
  controller.open(id);
}
