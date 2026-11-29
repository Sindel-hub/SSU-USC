import { listenAttendanceChanges } from "./attendance-updates.js";
import { studentStatus } from "./student-participation.mjs";
import { hostedManagementCall as call } from "./hosted-management-client.js";
import { allPages } from "./reporting-data.mjs";
import { attendanceRows, percentage } from "./reporting-model.mjs";
import {
  scopeRows,
  attendanceSummary,
  breakdown,
  yearBreakdown,
  selectScope,
  departmentStyle,
  yearKey,
  compareParticipationRecords,
} from "./module-analytics-model.mjs";
import { manilaTime, durationLabel } from "./event-participation-model.mjs";
import { buildReportingWorkbook, reportFilename } from "./reporting-export.mjs";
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
export function mountModuleAnalytics(source, canGenerate, dialog) {
  dialog.classList.add("module-analytics-panel");
  dialog.setAttribute("aria-label", "Detailed participation analytics");
  if (!document.querySelector("link[data-module-analytics]")) {
    const link = document.createElement("link");
    link.dataset.moduleAnalytics = "";
    link.rel = "stylesheet";
    link.href = new URL("./module-analytics.css", import.meta.url);
    document.head.append(link);
  }
  let state = {},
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
  const registrationKey = (row) => row.studentUid || row.uid;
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
      } else {
        const status = dialog.querySelector("[data-live-message]");
        if (status) status.textContent = `Updated ${manilaTime(now)}`;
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
      } else {
        const status = dialog.querySelector("[data-live-message]");
        if (status) status.textContent = "Live update unavailable. Retrying.";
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
    state = {};
    statusFilter = "";
    search = "";
    recordPage = 0;
    rows = [];
    registrationsByUid = new Map();
    event = null;
    loading = true;
    const current = ++version;
    dialog.innerHTML = '<p role="status">Loading participation analytics…</p>';
    try {
      if (!canGenerate())
        throw Error("Reporting is not included in your assigned permissions.");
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
  function departmentBars(groups, selected) {
    const max = Math.max(1, ...groups.map((group) => group.registered));
    const buttons = groups
      .map((g) => {
        const department = departmentStyle(g.value);
        const rate = percentage(g.attendanceRate);
        const label = `${department.name}. ${g.registered} registered, ${g.attended} attended, ${rate} attendance.`;
        const columns = [g.registered, g.attended]
          .map(
            (count, i) =>
              `<span style="height:${(count / max) * 82}%;background:${department.color}${i === 0 ? "66" : ""}"><b>${count}</b></span>`,
          )
          .join("");
        return `<button data-college="${esc(g.value)}" aria-pressed="${selected === g.value}" aria-label="${esc(label)}" title="${esc(label)}"><span class="ma-pair" aria-hidden="true">${columns}</span>${esc(department.abbreviation)}<small>${rate}</small></button>`;
      })
      .join("");
    return `<div class="ma-count-chart" aria-label="Registrations and attendance by department">${buttons}</div><small>Light: Registered · Dark: Attended</small>`;
  }

  function progress(rate, color = "#2871c4") {
    return `<span class="ma-progress"><i style="width:${rate ?? 0}%;background:${color}"></i></span>`;
  }

  function programBars(groups) {
    const color = departmentStyle(state.college).color;
    const max = Math.max(1, ...groups.map((group) => group.registered));
    return (
      groups
        .map(
          (
            group,
          ) => `<button class="ma-metric-row" data-program="${esc(group.value)}" aria-pressed="${state.program === group.value}">
      <b>${esc(group.label)}</b><small>${group.registered} registered · ${group.attended} attended · ${percentage(group.attendanceRate)}</small>
      ${progress((group.registered / max) * 100, color + "66")}${progress((group.attended / max) * 100, color)}
    </button>`,
        )
        .join("") || "<p>No registrations.</p>"
    );
  }

  function yearBars(groups, selectable) {
    return groups
      .map((group) => {
        const content = `<b>${esc(group.label)}</b><small>${group.attended} of ${group.registered} registered · ${percentage(group.attendanceRate)}</small>${progress(group.attendanceRate)}`;
        return selectable
          ? `<button class="ma-metric-row" data-year="${esc(group.value)}" aria-pressed="${state.year === group.value}" ${group.available ? "" : "disabled"}>${content}</button>`
          : `<div class="ma-metric-row">${content}</div>`;
      })
      .join("");
  }

  function attendanceDoughnut(summary) {
    const statuses = [
      ["Attended", summary.attended],
      ["Incomplete", summary.incomplete],
      ["Absent", summary.absent ?? 0],
      ["Checked In", summary.checkedIn],
      ["Awaiting attendance", summary.awaiting],
    ];
    let start = 0;
    const stops = statuses.map(([, count], index) => {
      const end = start + (count * 100) / (summary.registered || 1);
      const segment = `${colors[index]} ${start}% ${end}%`;
      start = end;
      return segment;
    });
    return `<div class="ma-rate-card">
      <div class="ma-doughnut" role="img" aria-label="Attendance rate ${percentage(summary.attendanceRate)}" style="background:${summary.registered ? "conic-gradient(" + stops.join(",") + ")" : "#e8eef5"}"><b>${percentage(summary.attendanceRate)}<small>Attendance rate</small></b></div>
      <div class="ma-status-key">${statuses.map(([label, count], i) => `<span><i style="background:${colors[i]}"></i>${label} · ${count}</span>`).join("")}</div>
    </div>`;
  }

  function sectionTable(selected) {
    const groups = breakdown(selected, "section", event, now);
    return `<div class="ma-table-scroll"><table><thead><tr><th>Section</th><th>Registered</th><th>Attended</th><th>Attendance</th></tr></thead><tbody>
      ${groups.map((group) => `<tr><td><button data-section="${esc(group.value)}" aria-pressed="${state.section === group.value}">${esc(group.label)}</button></td><td>${group.registered}</td><td>${group.attended}</td><td>${percentage(group.attendanceRate)}${progress(group.attendanceRate)}</td></tr>`).join("") || '<tr><td colspan="4">No sections recorded.</td></tr>'}
    </tbody></table></div>`;
  }

  function render() {
    const collegeRows = scopeRows(rows, { college: state.college });
    const programRows = scopeRows(collegeRows, { program: state.program });
    const selected = scopeRows(programRows, { year: state.year });
    const summary = attendanceSummary(rows, event, now);
    const departments = breakdown(rows, "college", event, now).map((group) => ({
      ...group,
      label: departmentStyle(group.value).name,
    }));
    const generalYears = yearBreakdown(rows, event, now);
    const scopedYears = yearBreakdown(programRows, event, now);
    const scope = [
      state.college || "",
      state.program || "",
      state.year
        ? scopedYears.find((year) => year.value === state.year)?.label ||
          state.year
        : "",
      state.section || "",
    ].filter(Boolean);
    const scopeTitle = scope
      .map((value) => (value === "__missing__" ? "Not recorded" : value))
      .join(" › ");
    const metrics = [
      ["Registered", summary.registered],
      ["Attended", summary.attended],
      ["Absent", summary.absent ?? "N/A"],
      ["Incomplete", summary.incomplete],
      ["Attendance rate", percentage(summary.attendanceRate)],
      ...(!summary.finalized
        ? [
            ["Checked In", summary.checkedIn],
            ["Awaiting attendance", summary.awaiting],
          ]
        : []),
    ];
    dialog.innerHTML = `<div class="ma-report-heading"><h3>${esc(event.title)}</h3><p>${[event.eventDate || event.archivedEventDate, [event.startTime, event.endTime].filter(Boolean).join(" – "), event.venue].filter(Boolean).map(esc).join(" · ")}</p></div>
      <div class="ma-summary">${metrics.map(([label, count]) => `<article><span>${label}</span><strong>${count}</strong></article>`).join("")}</div>
      <div class="ma-grid ma-reference-grid">
        <section><h3>Departments</h3><select data-department aria-label="Department"><option value="">All Departments</option>${departments.map((group) => `<option value="${esc(group.value)}" ${state.college === group.value ? "selected" : ""}>${esc(group.label)}</option>`).join("")}</select>${departmentBars(departments, state.college)}</section>
        <section><h3>Attendance breakdown</h3>${attendanceDoughnut(summary)}</section>
        <section${state.college ? "" : ' class="ma-wide"'}><h3>University-wide year levels</h3>${yearBars(generalYears, !state.college && !state.program)}</section>
        ${state.college ? `<section><h3>Programs · ${esc(departmentStyle(state.college).abbreviation)}</h3><small>Light: Registered · Dark: Attended</small>${programBars(breakdown(collegeRows, "program", event, now))}</section>` : ""}
        ${state.college || state.program ? `<section${state.year ? "" : ' class="ma-wide"'}><h3>Year levels · ${esc(state.program || departmentStyle(state.college).name)}</h3>${yearBars(scopedYears, true)}</section>` : ""}
        ${state.year ? `<section${state.college ? "" : ' class="ma-wide"'}><h3>Sections · ${esc(scopedYears.find((year) => year.value === state.year)?.label || state.year)}</h3>${sectionTable(selected)}</section>` : ""}
      </div>
      ${details ? liveRecords() : "<p>Individual attendance records are restricted by your assigned permissions.</p>"}
      ${details ? studentTable(scopeTitle) : ""}
      <footer><button data-reset>Reset Filters</button><button data-export="summary">Download Overall Report</button>${details ? '<button data-export="attendees">Download Completed Attendance</button>' : ""}<p data-message role="status"></p></footer>`;
  }

  function liveRecords() {
    const recent = rows
      .filter((row) => row.timeInAtMs != null || row.timeOutAtMs != null)
      .sort(
        (a, b) =>
          (b.timeOutAtMs ?? b.timeInAtMs) - (a.timeOutAtMs ?? a.timeInAtMs),
      )
      .slice(0, 10);
    return `<section class="ma-records ma-live"><h3>Live Attendance Records</h3>
      <p data-live-message role="status">Updated ${esc(manilaTime(now))}</p>
      <div class="ma-table-scroll"><table><thead><tr><th>Student ID</th><th>Student</th><th>Department / program</th><th>Year / section</th><th>Registration</th><th>Time-in</th><th>Time-out</th><th>Status</th></tr></thead><tbody>
      ${recent.map((row) => `<tr>${[row.studentId, row.fullName, [row.college, row.program].filter(Boolean).join(" · "), [row.yearLevel, row.section].filter(Boolean).join(" · "), "Registered", manilaTime(row.timeInAtMs), manilaTime(row.timeOutAtMs), row.status === "Registered" ? "Awaiting attendance" : studentStatus(row)].map((value) => `<td>${esc(value)}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="8">No verified attendance scans yet.</td></tr>'}
      </tbody></table></div></section>`;
  }

  function academicFilters() {
    const keys = [
      ["college", "Department"],
      ["program", "Program"],
      ["year", "Year level"],
      ["section", "Section"],
    ];
    return keys
      .map(([key, label], index) => {
        const parentScope = Object.fromEntries(
          keys.slice(0, index).map(([field]) => [field, state[field]]),
        );
        const sourceRows = scopeRows(rows, parentScope);
        const options =
          key === "year"
            ? yearBreakdown(sourceRows, event, now).filter(
                (group) => group.available,
              )
            : breakdown(sourceRows, key, event, now);
        return `<label>${label}<select data-academic-filter="${key}"><option value="">All</option>${options.map((option) => `<option value="${esc(option.value)}" ${state[key] === option.value ? "selected" : ""}>${esc(option.label)}</option>`).join("")}</select></label>`;
      })
      .join("");
  }

  function studentTable(scopeTitle = "") {
    if (!details)
      return "<p>Individual attendance records are not included in your assigned permissions.</p>";
    const searchTerm = search.trim().toLowerCase();
    const selected = scopeRows(rows, state).filter(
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
    recordPage = Math.min(
      recordPage,
      Math.max(0, Math.ceil(selected.length / 50) - 1),
    );
    const visible = selected.slice(recordPage * 50, recordPage * 50 + 50);
    return `<section class="ma-records"><h3>Student Participation Records</h3>${scopeTitle ? `<p class="ma-record-scope">${esc(scopeTitle)}</p>` : ""}<div class="ma-record-filters">${academicFilters()}<label>Status<select data-record-status><option value="">All statuses</option>${[
      ["Registered", "Awaiting attendance"],
      ["Checked In", "Checked In"],
      ["Completed", "Attended"],
      ["Incomplete", "Incomplete attendance"],
      ["Absent", "Absent"],
    ]
      .map(
        ([value, label]) =>
          `<option value="${value}" ${statusFilter === value ? "selected" : ""}>${label}</option>`,
      )
      .join(
        "",
      )}</select></label><label>Search student<input data-student-search type="search" value="${esc(search)}" placeholder="Student name or ID"></label><label>Sort records<select data-record-sort>${sortOptions}</select></label></div><div class="ma-table-scroll"><table><thead><tr>${["Student ID", "Full name", "Department", "Program", "Year", "Section", "Registration", "Registered at", "Time-in", "Time-out", "Duration", "Status"].map((v) => `<th>${v}</th>`).join("")}</tr></thead><tbody>${visible.map((r) => `<tr>${[r.studentId, r.fullName, r.college, r.program, r.yearLevel, r.section, r.registered ? "Registered" : "Not Registered", manilaTime(r.registeredAtMs), manilaTime(r.timeInAtMs), manilaTime(r.timeOutAtMs), durationLabel(r.durationMs), r.status === "Registered" ? "Awaiting attendance" : studentStatus(r)].map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="12">No matching students.</td></tr>'}</tbody></table></div><p>${selected.length} matching students · Page ${recordPage + 1} of ${Math.max(1, Math.ceil(selected.length / 50))}</p><button data-record-page="-1" ${recordPage === 0 ? "disabled" : ""}>Previous</button><button data-record-page="1" ${(recordPage + 1) * 50 >= selected.length ? "disabled" : ""}>Next</button>${state.section ? "<button data-back>Back to analytics</button>" : ""}</section>`;
  }
  dialog.addEventListener("click", async (e) => {
    const button = e.target.closest(
      "[data-reset],[data-crumb],[data-college],[data-program],[data-year],[data-section],[data-back],[data-export],[data-record-page]",
    );
    if (!button) return;
    if (loading) return;
    if (button.hasAttribute("data-record-page")) {
      recordPage += Number(button.dataset.recordPage);
      render();
      return;
    }
    if (button.hasAttribute("data-export")) {
      await generate(button.dataset.export, button);
      return;
    }
    if (button.hasAttribute("data-reset")) {
      state = {};
      statusFilter = "";
    } else if (button.hasAttribute("data-back"))
      state = { ...state, section: "" };
    else if (button.hasAttribute("data-crumb")) {
      const k = button.dataset.crumb,
        keys = ["college", "program", "year", "section"];
      if (k === "all") state = {};
      else for (const key of keys.slice(keys.indexOf(k) + 1)) state[key] = "";
    } else {
      const type = ["college", "program", "year", "section"].find((k) =>
        button.hasAttribute("data-" + k),
      );
      if (button.getAttribute("aria-disabled") === "true") return;
      state = selectScope(state, type, button.dataset[type], rows);
    }
    search = "";
    recordPage = 0;
    render();
  });
  dialog.addEventListener("change", (e) => {
    if (e.target.matches("[data-academic-filter]")) {
      const field = e.target.dataset.academicFilter;
      const fields = ["college", "program", "year", "section"];
      const index = fields.indexOf(field);
      state = {
        ...Object.fromEntries(
          fields.slice(0, index).map((key) => [key, state[key]]),
        ),
        [field]: e.target.value,
      };
      recordPage = 0;
      render();
    }
    if (e.target.matches("[data-record-status]")) {
      statusFilter = e.target.value;
      recordPage = 0;
      render();
    }
    if (e.target.matches("[data-record-sort]")) {
      sort = e.target.value;
      recordPage = 0;
      render();
    }
    if (e.target.matches("[data-department]")) {
      state = selectScope(state, "college", e.target.value);
      search = "";
      recordPage = 0;
      render();
    }
  });
  dialog.addEventListener("input", (e) => {
    if (e.target.matches("[data-student-search]")) {
      search = e.target.value;
      recordPage = 0;
      const start = e.target.selectionStart;
      const section = e.target.closest(".ma-records");
      const scopeTitle = section.querySelector(".ma-record-scope")?.textContent;
      section.outerHTML = studentTable(scopeTitle);
      const input = dialog.querySelector("[data-student-search]");
      input.focus();
      input.setSelectionRange(start, start);
    }
  });
  async function generate(mode, button) {
    const reportEvent = event,
      reportState = mode === "summary" ? {} : { ...state },
      reportNow = now,
      reportDetails = mode === "attendees" && details,
      reportSearch = search.trim().toLowerCase(),
      reportSort = sort;
    const msg = dialog.querySelector("[data-message]");
    button.disabled = true;
    try {
      const selected = scopeRows(rows, reportState),
        filters = Object.fromEntries(
          Object.entries({
            college: reportState.college || "",
            program: reportState.program || "",
            yearLevel: reportState.year ? selected[0]?.yearLevel || "" : "",
            section: reportState.section || "",
          }).filter(([, v]) => v),
        );
      const audit = await call("reportingExportAudit", {
        type: reportDetails ? "attendance" : "attendance-summary",
        filters,
        events: [{ source, eventId: reportEvent.id }],
        operationId: crypto.randomUUID(),
      });
      if (!globalThis.ExcelJS)
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = new URL(
            "../vendor/exceljs/exceljs-4.4.0.min.js",
            import.meta.url,
          );
          s.onload = resolve;
          s.onerror = () => reject(Error("Excel library could not load."));
          document.head.append(s);
        });
      const workbook = buildReportingWorkbook(globalThis.ExcelJS, {
          type: "attendance",
          rows: selected,
          reportEvents: [reportEvent],
          context: [
            reportEvent.title,
            reportState.college,
            reportState.program,
            reportState.year,
            reportState.section,
          ]
            .filter(Boolean)
            .join(" · "),
          actor: audit.generatedBy,
          atMs: audit.atMs,
          complete: false,
          closed: attendanceSummary(selected, reportEvent, reportNow).finalized,
          details: reportDetails,
          activityAttendance: { ...reportState, search: reportSearch, sort: reportSort },
        }),
        data = await workbook.xlsx.writeBuffer(),
        url = URL.createObjectURL(
          new Blob([data], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
        ),
        a = document.createElement("a");
      a.href = url;
      a.download = reportFilename(
        source,
        reportEvent.title +
          (mode === "summary" ? "_Overall_" : "_Attendees_") +
          (reportState.section || reportState.college || "All"),
      );
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      msg.textContent = "Report downloaded.";
    } catch (e) {
      msg.textContent = e.message;
    } finally {
      button.disabled = false;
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
  modal.innerHTML = `<header><h2>Participation Analytics</h2><button type="button" aria-label="Close data analytics">×</button></header>${parent ? '<button class="ma-report-back" type="button">Back to Detailed Report</button>' : ""}<div></div>`;
  document.body.append(modal);
  const panel = modal.lastElementChild;
  const controller = mountModuleAnalytics(source, canGenerate, panel);
  modal.querySelectorAll("header button, .ma-report-back").forEach((button) => {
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
