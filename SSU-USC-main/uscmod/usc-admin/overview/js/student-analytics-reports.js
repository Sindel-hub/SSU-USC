import { narrativeFilters } from "../../../shared/reporting-narrative.mjs?v=official-template-1";
import { hostedManagementCall as call } from "../../../shared/hosted-management-client.js";
import { allPages } from "../../../shared/reporting-data.mjs";
import { day, matchesScope, REPORT_LEVELS } from "../../../shared/reporting-model.mjs";
import { downloadReportExcel, previewNarrativeReport } from "../../../shared/reporting-documents.js?v=official-template-1";
import { summarizeStudentSignIns } from "./student-signin-model.mjs";

export function mountStudentAnalyticsReports(button) {
  button.addEventListener("click", async () => {
    const dialog = document.createElement("dialog");
    dialog.className = "narrative-report-dialog";
    dialog.setAttribute("aria-label", "Student Analytics reports");
    dialog.innerHTML = `<header><h2>Student Analytics reports</h2></header>
      <div class="narrative-report-body">
        <p>Dates filter by the last recorded sign-in. Account sign-in totals cover all recorded sessions for those accounts.</p>
        <form class="report-filters">
          <label>Department<select name="college"></select></label>
          <label>Program<select name="program"></select></label>
          <label>Year level<select name="yearLevel"></select></label>
          <label>Section (Excel only)<select name="section"></select></label>
          <label>Last sign-in from<input type="date" name="from"></label>
          <label>Last sign-in until<input type="date" name="until"></label>
        </form>
        <p role="status">Loading authorized records…</p>
      </div>
      <footer><button type="button" data-report-close>Close</button>
        <button type="button" data-report="narrative" disabled>Generate Narrative Report</button>
        <button type="button" data-report="excel" disabled>Generate Excel Report</button></footer>`;
    const form = dialog.querySelector("form");
    const message = dialog.querySelector("[role=status]");
    const actions = [...dialog.querySelectorAll("[data-report]")];
    let busy = false, rows;
    const showError = error => { message.textContent = error.message; };
    const filters = () => Object.fromEntries([...new FormData(form)].filter(([, value]) => value));
    function scope(narrative = false) {
      const current = filters();
      const applied = narrative ? narrativeFilters(current) : current;
      if (applied.from && applied.until && applied.from > applied.until) throw Error("The date range is reversed.");
      const records = rows.filter(row => {
        const last = day(row.lastSignInAt);
        return matchesScope(row, applied) && (!applied.from || (last && last >= applied.from)) &&
          (!applied.until || (last && last <= applied.until));
      });
      return { records, summary: summarizeStudentSignIns(records), applied };
    }
    function populateFilters() {
      REPORT_LEVELS.forEach((field, index) => {
        const parent = Object.fromEntries(REPORT_LEVELS.slice(0, index).map(key => [key, form.elements[key].value]));
        const select = form.elements[field];
        const chosen = select.value;
        const values = [...new Set(rows.filter(row => matchesScope(row, parent)).map(row => row[field] || "__missing__"))].sort();
        select.replaceChildren(new Option("All", ""), ...values.map(value => new Option(value === "__missing__" ? "Not recorded" : value, value)));
        select.value = values.includes(chosen) ? chosen : "";
      });
      try {
        const { summary } = scope();
        message.textContent = `${summary.knownAccounts} accounts · ${summary.uniqueStudents} signed-in students · ${summary.sessions} lifetime sign-ins`;
        for (const action of actions) action.disabled = busy;
      } catch (error) {
        showError(error);
        for (const action of actions) action.disabled = true;
      }
    }
    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("input", () => { if (rows) populateFilters(); });
    dialog.querySelector("[data-report-close]").onclick = () => dialog.close();
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
    for (const action of actions) action.onclick = async () => {
      if (busy) return;
      busy = true;
      for (const control of actions) control.disabled = true;
      try {
        const { records, summary, applied } = scope(action.dataset.report === "narrative");
        const request = { type: "students", filters: applied, operationId: crypto.randomUUID() };
        const audit = await call("reportingExportAudit", request);
        if (!dialog.open) return;
        const report = {
          type: "students", context: "Student website sign-in history", rows: records,
          studentSummary: summary, actor: audit.generatedBy, actorPosition: audit.generatedByPosition, atMs: audit.atMs, filters: applied,
        };
        if (action.dataset.report === "narrative") {
          previewNarrativeReport(report, () => call("reportingExportAudit", request));
        } else await downloadReportExcel(report);
        busy = false;
        populateFilters();
      } catch (error) {
        showError(error);
      } finally {
        busy = false;
        for (const control of actions) control.disabled = false;
      }
    };
    try {
      rows = (await allPages(call, { section: "students" })).rows;
      if (dialog.open) populateFilters();
    } catch (error) {
      showError(error);
    }
  });
}
