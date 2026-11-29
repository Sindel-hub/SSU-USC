import { hostedManagementCall as call } from "./hosted-management-client.js";
import { allPages } from "./reporting-data.mjs";
import { attendanceRows, percentage } from "./reporting-model.mjs";
import {
  scopeRows,
  attendanceSummary,
  breakdown,
  yearBreakdown,
  selectScope,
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
function tooltip(g, total) {
  return `${g.label}: ${g.registered} registered; ${g.attended} attended; ${g.absent == null ? g.pending + " pending" : g.absent + " absent"}; attendance ${percentage(g.attendanceRate)}; share of attendees ${percentage(total ? (g.attended / total) * 100 : null)}`;
}
export function mountModuleAnalytics(source, canGenerate) {
  const dialog = document.createElement("dialog");
  dialog.className = "module-analytics-dialog";
  dialog.setAttribute("aria-label", "Detailed participation analytics");
  document.body.append(dialog);
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./module-analytics.css", import.meta.url);
  document.head.append(link);
  let state = {},
    event,
    rows = [],
    now = 0,
    complete = false,
    details = false,
    version = 0,
    focus,
    search = "",
    recordPage = 0,
    loading = false;
  dialog.addEventListener("close", () => {
    version++;
    focus?.focus();
  });
  async function open(id) {
    focus = document.activeElement;
    state = {};
    search = "";
    recordPage = 0;
    rows = [];
    loading = true;
    const current = ++version;
    dialog.innerHTML =
      '<p role="status">Loading event participation…</p><button data-close aria-label="Close analytics">×</button>';
    if (!dialog.open) dialog.showModal();
    try {
      if (!canGenerate())
        throw Error("Reporting is not included in your assigned permissions.");
      const population = await allPages(call, {
          section: "attendance",
          source,
          eventId: id,
          phase: "population",
        }),
        registrations = await allPages(call, {
          section: "attendance",
          source,
          eventId: id,
          phase: "registrations",
        });
      if (current !== version) return;
      event = registrations.event;
      now = registrations.nowMs;
      complete = population.complete;
      details = registrations.mayViewRecords;
      rows = attendanceRows(
        event,
        population.rows,
        registrations.rows,
        now,
        complete,
      );
      loading = false;
      render();
    } catch (e) {
      if (current === version) {
        loading = false;
        dialog.innerHTML = `<header><h2>Participation analytics</h2><button data-close aria-label="Close analytics">×</button></header><p role="alert">${esc(e.message)}</p>`;
      }
    }
  }
  function bars(groups, type, selected) {
    const width = Math.max(420, groups.length * 72),
      max = 100;
    return `<div class="ma-chart-scroll"><svg viewBox="0 0 ${width} 155" role="group" aria-label="${type} attendance rates">${groups
      .map((g, i) => {
        const x = (i * width) / groups.length + 16,
          w = Math.max(18, width / groups.length - 26),
          h = g.attendanceRate == null ? 0 : (g.attendanceRate / max) * 90;
        return `<g role="button" tabindex="0" data-${type}="${esc(g.value)}" aria-label="${esc(tooltip(g))}" ${g.available === false ? 'aria-disabled="true"' : ""} class="${selected && selected !== g.value ? "ma-faded" : ""}"><title>${esc(tooltip(g))}</title><rect x="${x}" y="${112 - Math.max(3, h)}" width="${w}" height="${Math.max(3, h)}" rx="3" fill="${selected === g.value ? "#205fd2" : "#68a7e8"}"/><text x="${x + w / 2}" y="${g.available === false ? 80 : 105 - Math.max(3, h)}" text-anchor="middle">${g.available === false ? "N/A" : g.registered === 0 ? "No registrations" : percentage(g.attendanceRate)}</text><text x="${x + w / 2}" y="135" text-anchor="middle">${esc(type === "year" ? g.label.replace(" Year", "") : g.label.length > 13 ? g.label.slice(0, 11) + "…" : g.label)}</text></g>`;
      })
      .join("")}</svg></div>`;
  }
  function pie(groups) {
    const total = groups.reduce((n, g) => n + g.attended, 0);
    let a = -Math.PI / 2;
    return `<div class="ma-pie-layout"><svg viewBox="0 0 140 140" role="group" aria-label="Program share of actual attendees">${
      !total
        ? '<circle cx="70" cy="70" r="58" fill="#e8eef5"/><text x="70" y="72" text-anchor="middle">No attendees</text>'
        : groups
            .map((g, i) => {
              if (!g.attended) return "";
              const start = a,
                end = a + (g.attended / total) * Math.PI * 2;
              a = end;
              const x = (t) => 70 + 58 * Math.cos(t),
                y = (t) => 70 + 58 * Math.sin(t),
                path =
                  g.attended === total
                    ? "M70 12 A58 58 0 1 1 70 128 A58 58 0 1 1 70 12"
                    : `M70 70 L${x(start)} ${y(start)} A58 58 0 ${end - start > Math.PI ? 1 : 0} 1 ${x(end)} ${y(end)} Z`;
              return `<path d="${path}" fill="${colors[i % colors.length]}" role="button" tabindex="0" data-program="${esc(g.value)}" aria-label="${esc(tooltip(g, total))}" class="${state.program && state.program !== g.value ? "ma-faded" : ""}"><title>${esc(tooltip(g, total))}</title></path>`;
            })
            .join("")
    }</svg><div class="ma-legend">${groups.map((g, i) => `<button data-program="${esc(g.value)}" aria-pressed="${state.program === g.value}" title="${esc(tooltip(g, total))}"><i style="background:${colors[i % colors.length]}"></i>${esc(g.label)} <strong>${percentage(total ? (g.attended / total) * 100 : null)}</strong></button>`).join("")}</div></div>`;
  }
  function render() {
    const collegeRows = scopeRows(rows, { college: state.college }),
      selectedRows = scopeRows(rows, {
        college: state.college,
        program: state.program,
        year: state.year,
      }),
      summary = attendanceSummary(collegeRows, event, now),
      depts = breakdown(rows, "college", event, now),
      programs = breakdown(collegeRows, "program", event, now),
      years = yearBreakdown(
        scopeRows(rows, { college: state.college, program: state.program }),
        event,
        now,
      );
    const status =
      event.status === "Cancelled"
        ? "Cancelled"
        : event.timeOutClosesAtMs && now >= event.timeOutClosesAtMs
          ? "Completed"
          : event.timeInOpensAtMs && now < event.timeInOpensAtMs
            ? "Upcoming"
            : "Active";
    dialog.innerHTML = `<header><div><small>${source === "events" ? "Event" : "Program"} participation analytics</small><h2>${esc(event.title)}</h2></div><span class="ma-status">${status}</span><button data-close aria-label="Close analytics">×</button></header><details class="ma-details"><summary>${source === "events" ? "Event" : "Program"} details</summary><p>${esc(event.eventDate || event.archivedEventDate)} · ${esc(event.venue || "Venue not recorded")}</p></details><div class="ma-summary"><article><span>Registered</span><strong>${summary.registered}</strong><small>${state.college ? esc(state.college) : "All departments"} registrations</small></article><article><span>Attended</span><strong>${summary.attended}</strong><small>${percentage(summary.attendanceRate)} of registered students</small></article><article><span>${summary.finalized ? "Absent" : "Pending Attendance"}</span><strong>${summary.absent ?? summary.pending}</strong><small>${summary.finalized ? percentage(summary.absenceRate) + " of registered students" : "Attendance not finalized"}</small></article></div><nav class="ma-breadcrumb" aria-label="Analytics hierarchy"><button data-crumb="all">All Departments</button>${[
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
      )}</nav><div class="ma-grid"><section><label>Department<select data-department><option value="">All Departments</option>${depts.map((g) => `<option value="${esc(g.value)}" ${state.college === g.value ? "selected" : ""}>${esc(g.label)}</option>`).join("")}</select></label>${bars(depts, "college", state.college)}</section><section><h3>Program Analytics</h3>${pie(programs)}</section><section class="${state.college ? "" : "ma-wide"}"><h3>Year Level Analytics</h3>${bars(years, "year", state.year)}</section>${
      state.college
        ? `<section><h3>Section Analytics${state.program ? " — " + esc(state.program) : ""}</h3>${
            !state.year
              ? "<p>Select a year level to continue.</p>"
              : !state.program
                ? `<p>Choose a program for the selected year.</p>${breakdown(
                    scopeRows(collegeRows, { year: state.year }),
                    "program",
                    event,
                    now,
                  )
                    .map(
                      (g) =>
                        `<button class="ma-program-choice" data-program="${esc(g.value)}">${esc(g.label)} · ${g.registered} registered · ${g.attended} attended · ${g.sections} sections</button>`,
                    )
                    .join("")}`
                : breakdown(selectedRows, "section", event, now)
                    .map(
                      (g) =>
                        `<button class="ma-section" data-section="${esc(g.value)}" title="${esc(tooltip(g))}"><span>${esc(g.label)}</span><span class="ma-stack"><i style="width:${g.registered ? (g.attended / g.registered) * 100 : 0}%"></i><b style="width:${g.registered ? (g.pending / g.registered) * 100 : 0}%" class="${g.finalized ? "ma-absent" : "ma-pending"}"></b></span><span>${percentage(g.attendanceRate)} attended · ${g.absent ?? g.pending} ${g.finalized ? "absent" : "pending"}</span></button>`,
                    )
                    .join("") || "<p>No sections recorded.</p>"
          }</section>`
        : ""
    }</div><p class="ma-note">${complete ? "Academic groups use the saved eligible population." : "Historical eligibility is unavailable; these analytics cover recorded registrations only."} Updated ${esc(manilaTime(now))}. Program slices show share of attendees; bars show attendance ÷ registered students.</p>${state.section && state.college ? studentTable() : ""}<footer><button data-reset>Reset Filters</button><button data-export>Generate Report — ${esc(state.section || event.title)}</button><p data-message role="status"></p></footer>`;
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
    const visible = selected.slice(recordPage * 50, recordPage * 50 + 50);
    return `<section class="ma-records"><h3>${esc(state.section)} attendance records</h3><label>Search student<input data-student-search type="search" value="${esc(search)}" placeholder="Student name or ID"></label><div class="ma-table-scroll"><table><thead><tr>${["Student ID", "Full name", "Department", "Program", "Year", "Section", "Registration", "Registered at", "Time-in", "Time-out", "Duration", "Status"].map((v) => `<th>${v}</th>`).join("")}</tr></thead><tbody>${visible.map((r) => `<tr>${[r.studentId, r.fullName, r.college, r.program, r.yearLevel, r.section, r.registered ? "Registered" : "Not Registered", manilaTime(r.registeredAtMs), manilaTime(r.timeInAtMs), manilaTime(r.timeOutAtMs), durationLabel(r.durationMs), r.status].map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="12">No matching students.</td></tr>'}</tbody></table></div><p>${selected.length} matching students · Page ${recordPage + 1} of ${Math.max(1, Math.ceil(selected.length / 50))}</p><button data-record-page="-1" ${recordPage === 0 ? "disabled" : ""}>Previous</button><button data-record-page="1" ${(recordPage + 1) * 50 >= selected.length ? "disabled" : ""}>Next</button><button data-back>Back to analytics</button></section>`;
  }
  dialog.addEventListener("click", async (e) => {
    const button = e.target.closest(
      "[data-close],[data-reset],[data-crumb],[data-college],[data-program],[data-year],[data-section],[data-back],[data-export],[data-record-page]",
    );
    if (!button) return;
    if (button.hasAttribute("data-close")) {
      dialog.close();
      return;
    }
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
      if (!state.college && type !== "college") {
        dialog.querySelector(".ma-note").textContent =
          button.getAttribute("aria-label") || button.title;
        return;
      }
      state = selectScope(state, type, button.dataset[type], rows);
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
    if (e.target.matches("[data-department]")) {
      state = selectScope(state, "college", e.target.value);
      search = "";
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
      reportComplete = complete,
      reportDetails = details;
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
          complete: reportComplete,
          closed: attendanceSummary(selected, reportEvent, reportNow).finalized,
          details: reportDetails,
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
  return { open };
}
