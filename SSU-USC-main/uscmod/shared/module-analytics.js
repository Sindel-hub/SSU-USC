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
const colors = ["#2474c9", "#1aa99b", "#9461d8", "#e6a11b", "#d55097", "#607d94"];
function tooltip(g, total) {
  return `${g.label}: ${g.registered} registered; ${g.attended} attended; ${g.absent == null ? g.pending + " pending" : g.absent + " absent"}; attendance ${percentage(g.attendanceRate)}; share of attendees ${percentage(total ? (g.attended / total) * 100 : null)}`;
}
export function mountModuleAnalytics(
  source,
  canGenerate,
  dialog,
  focused = false,
) {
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
    sort = "academic";
  async function open(id) {
    state = {};
    search = "";
    recordPage = 0;
    rows = [];
    loading = true;
    const current = ++version;
    dialog.innerHTML = '<p role="status">Loading participation analytics…</p>';
    try {
      if (!canGenerate())
        throw Error("Reporting is not included in your assigned permissions.");
      const registrations = await allPages(call, {
        section: "attendance",
        source,
        eventId: id,
        phase: "registrations",
      });
      if (current !== version) return;
      event = registrations.event;
      now = registrations.nowMs;
      details = registrations.mayViewRecords;
      rows = attendanceRows(event, [], registrations.rows, now, false);
      loading = false;
      render();
    } catch (e) {
      if (current === version) {
        loading = false;
        dialog.innerHTML = `<p role="alert">${esc(e.message)}</p>`;
      }
    }
  }
  function bars(groups, type, selected) {
    const isDepartment = type === "college";
    const max = Math.max(1, ...groups.map((group) => group.registered));
    const buttons = groups.map((g) => {
      const department = departmentStyle(g.value);
      const label = isDepartment ? department.abbreviation : g.value === "__missing__" ? g.label : g.value;
      const color = isDepartment ? department.color : selected && selected !== g.value ? "#aabdd3" : "#337dd4";
      const counts = isDepartment ? [g.registered, g.attended] : [g.registered];
      const columns = counts.map((count, i) =>
        `<span style="height:${count / max * 82}%;background:${isDepartment && i === 0 ? color + "66" : color}"><b>${count}</b></span>`
      ).join("");
      return `<button data-${type}="${esc(g.value)}" aria-pressed="${selected === g.value}" aria-label="${esc(tooltip(g))}" ${g.available === false ? "disabled" : ""} title="${esc(tooltip(g))}"><span class="ma-pair" aria-hidden="true">${columns}</span>${esc(label)}${isDepartment ? `<small>${percentage(g.attendanceRate)}</small>` : ""}</button>`;
    }).join("");
    return `<div class="ma-count-chart" aria-label="${isDepartment ? "Registrations and attendance by department" : "Registrations by year level"}">${buttons}</div>${isDepartment ? '<small>Light: Registered · Dark: Attended</small>' : ""}`;
  }

  function programPie(groups) {
    const total = groups.reduce((sum, group) => sum + group.registered, 0);
    if (!total) return "<p>No registrations.</p>";
    let start = 0;
    const entries = groups.map((group, i) => {
      const color = colors[i % colors.length];
      const end = start + 100 * group.registered / total;
      const slice = `${color} ${start}% ${end}%`;
      start = end;
      return { group, color, slice };
    });
    return `<div class="ma-program-pie" role="img" aria-label="Share of registrations by academic program" style="background:conic-gradient(${entries.map(entry => entry.slice).join(",")})"></div>
      <div class="ma-program-legend">${entries.map(({ group, color }) =>
        `<button data-program="${esc(group.value)}" ${state.college ? "" : "disabled"} aria-pressed="${state.program === group.value}" title="${esc(tooltip(group))}"><i style="background:${color}"></i><span>${esc(group.label)}</span><strong>${group.registered}</strong></button>`
      ).join("")}</div>`;
  }
  function render() {
    const collegeRows = scopeRows(rows, { college: state.college }),
      selectedRows = scopeRows(rows, {
        college: state.college,
        program: state.program,
        year: state.year,
      }),
      summary = attendanceSummary(scopeRows(rows, state), event, now),
      depts = breakdown(rows, "college", event, now).map((group) => ({
        ...group,
        label: departmentStyle(group.value).name,
      })),
      programs = breakdown(collegeRows, "program", event, now),
      years = yearBreakdown(
        scopeRows(rows, { college: state.college, program: state.program }),
        event,
        now,
      );
    dialog.innerHTML = `<div class="ma-report-heading"><h3>${esc(event.title)}</h3></div><div class="ma-summary">${[
      ["Registered", summary.registered],
      ["Attended", summary.attended],
      summary.finalized ? ["Absent", summary.absent] : ["Pending", summary.pending],
    ]
      .map(
        ([label, count]) =>
          `<article><span>${label}</span><strong>${count}</strong></article>`,
      )
      .join(
        "",
      )}</div><nav class="ma-breadcrumb" aria-label="Analytics hierarchy">${state.college || state.year ? '<button data-crumb="all">Overview</button>' : ""}${[
      "college",
      "program",
      "year",
      "section",
    ]
      .filter((k) => state[k])
      .map(
        (k) =>
          `<span>›</span><button data-crumb="${k}">${esc(k === "year" ? years.find((y) => y.value === state.year)?.label || state.year : state[k])}</button>`,
      )
      .join(
        "",
      )}</nav><div class="ma-grid ma-reference-grid">
      <section><h3>Departments</h3><select data-department aria-label="Department"><option value="">All Departments</option>${depts.map((g) => `<option value="${esc(g.value)}" ${state.college === g.value ? "selected" : ""}>${esc(g.label)}</option>`).join("")}</select>${bars(depts, "college", state.college)}</section>
      <section><h3>Programs</h3>${programPie(programs)}</section>
      <section class="${state.program && state.year ? "" : "ma-wide"}"><h3>Year Levels</h3>${bars(years, "year", state.year)}</section>
      ${state.program && state.year ? `<section><h3>Sections</h3>${breakdown(selectedRows, "section", event, now).map((g) => `<button class="ma-section-bar" data-section="${esc(g.value)}" aria-pressed="${state.section === g.value}"><span>${esc(g.label)}</span><span class="ma-progress"><i style="width:${g.attendanceRate || 0}%"></i></span><strong>${percentage(g.attendanceRate)}</strong></button>`).join("") || "<p>No sections recorded.</p>"}</section>` : ""}
    </div><p class="ma-note">Totals cover recorded registrations. Attended means attendance completed. Updated ${esc(manilaTime(now))}.</p>${details ? studentTable() : ""}<footer><button data-reset>Reset Filters</button><button data-export>Generate Report</button><p data-message role="status"></p></footer>`;
  }
  function studentTable() {
    if (!details)
      return "<p>Individual attendance records are not included in your assigned permissions.</p>";
    const selected = scopeRows(rows, state).filter(
      (r) =>
        !search ||
        `${r.fullName} ${r.studentId}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    );
    selected.sort((a, b) => {
      const keys =
        sort === "name"
          ? ["fullName", "studentId"]
          : ["college", "program", "yearLevel", "section", "fullName"];
      return (
        keys
          .map((key) =>
            String(a[key] || "").localeCompare(
              String(b[key] || ""),
              undefined,
              { numeric: true },
            ),
          )
          .find(Boolean) || 0
      );
    });
    const visible = selected.slice(recordPage * 50, recordPage * 50 + 50);
    return `<section class="ma-records"><h3>${esc(state.section || state.program || "Student")} participation records</h3><label>Search student<input data-student-search type="search" value="${esc(search)}" placeholder="Student name or ID"></label><label>Sort records<select data-record-sort><option value="academic" ${sort === "academic" ? "selected" : ""}>Academic classification</option><option value="name" ${sort === "name" ? "selected" : ""}>Student name</option></select></label><div class="ma-table-scroll"><table><thead><tr>${["Student ID", "Full name", "Department", "Program", "Year", "Section", "Registration", "Registered at", "Time-in", "Time-out", "Duration", "Status"].map((v) => `<th>${v}</th>`).join("")}</tr></thead><tbody>${visible.map((r) => `<tr>${[r.studentId, r.fullName, r.college, r.program, r.yearLevel, r.section, r.registered ? "Registered" : "Not Registered", manilaTime(r.registeredAtMs), manilaTime(r.timeInAtMs), manilaTime(r.timeOutAtMs), durationLabel(r.durationMs), r.status].map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="12">No matching students.</td></tr>'}</tbody></table></div><p>${selected.length} matching students · Page ${recordPage + 1} of ${Math.max(1, Math.ceil(selected.length / 50))}</p><button data-record-page="-1" ${recordPage === 0 ? "disabled" : ""}>Previous</button><button data-record-page="1" ${(recordPage + 1) * 50 >= selected.length ? "disabled" : ""}>Next</button>${state.section ? "<button data-back>Back to analytics</button>" : ""}</section>`;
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
      await generate();
      return;
    }
    if (button.hasAttribute("data-reset")) state = {};
    else if (button.hasAttribute("data-back"))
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
      const next = selectScope(state, type, button.dataset[type], rows);
      const parent = dialog.closest("dialog.ma-modal");
      if (type === "program" && parent && !focused) {
        const modal = document.createElement("dialog");
        modal.className = "ma-modal";
        modal.setAttribute(
          "aria-label",
          next.program === "__missing__"
            ? "Unrecorded program analytics"
            : next.program,
        );
        modal.innerHTML =
          '<header><button type="button" aria-label="Close program analytics">×</button><h2>Program Analytics</h2></header><div></div>';
        document.body.append(modal);
        const controller = mountModuleAnalytics(
          source,
          canGenerate,
          modal.lastElementChild,
          true,
        );
        modal.querySelector("button").onclick = () => modal.close();
        modal.addEventListener(
          "close",
          () => {
            controller.dispose();
            parent?.classList.remove("ma-suspended");
            modal.remove();
            button.focus({ preventScroll: true });
          },
          { once: true },
        );
        modal.showModal();
        parent.classList.add("ma-suspended");
        controller.showSnapshot({ state: next, event, rows, now, details });
        return;
      }
      state = next;
    }
    search = "";
    recordPage = 0;
    render();
  });
  dialog.addEventListener("keydown", (e) => {
    if (
      ["Enter", " "].includes(e.key) &&
      e.target.matches('svg [role="button"]')
    ) {
      e.preventDefault();
      e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  dialog.addEventListener("change", (e) => {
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
      const section = dialog.querySelector(".ma-records");
      section.outerHTML = studentTable();
      const input = dialog.querySelector("[data-student-search]");
      input.focus();
      input.setSelectionRange(start, start);
    }
  });
  async function generate() {
    const reportEvent = event,
      reportState = { ...state },
      reportNow = now,
      reportDetails = details,
      reportSearch = search.trim().toLowerCase();
    const msg = dialog.querySelector("[data-message]"),
      button = dialog.querySelector("[data-export]");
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
          activityAttendance: { ...reportState, search: reportSearch },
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
          "_" +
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
    showSnapshot(snapshot) {
      ({ state, event, rows, now, details } = snapshot);
      render();
    },
    dispose() {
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
) {
  const modal = document.createElement("dialog");
  modal.className = "ma-modal";
  modal.setAttribute("aria-label", "Activity data analytics");
  modal.innerHTML =
    '<header><button type="button" aria-label="Close data analytics">×</button><h2>Data Analytics</h2></header><div></div>';
  document.body.append(modal);
  const panel = modal.lastElementChild;
  const controller = mountModuleAnalytics(source, canGenerate, panel);
  modal.querySelector("button").onclick = () => modal.close();
  modal.addEventListener(
    "close",
    () => {
      controller.dispose();
      parent?.classList.remove("ma-suspended");
      modal.remove();
      trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  modal.showModal();
  parent?.classList.add("ma-suspended");
  controller.open(id);
}
