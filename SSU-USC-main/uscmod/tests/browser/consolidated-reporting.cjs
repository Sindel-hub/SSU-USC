const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
let origin;
const reports = [];
let failureHistory = false;
let appliedFilters, saved, revision = false, failure = false, extraAnnouncement = 0;
let archive = [], unresolvedAttendance = false, restrictAttendanceDetails = false;
const start = Date.parse("2026-11-01T00:00:00+08:00"), end = Date.parse("2026-12-01T00:00:00+08:00");
const cas = "College of Arts and Sciences", ed = "College of Education";
const program = "Bachelor of Information Technology";
function attendance(registered, checkIns, completed, absent, incomplete) {
  return { registered, checkIns, completed, absent, incomplete, pending: 0, checkedIn: 0,
    checkInRate: registered ? checkIns / registered * 100 : null, rate: registered ? completed / registered * 100 : null,
    uniqueRegistered: registered, uniqueAttending: checkIns };
}
const samples = [
  { source: "events", id: "synthetic-event", title: "Student wellness seminar", date: start, status: "Completed",
    basis: "Recorded completion", ...attendance(80, 73, 66, 7, 7) },
  { source: "programs", id: "synthetic-program", title: "Peer mentoring sessions", date: start + 86400000, status: "Completed",
    basis: "Recorded completion", ...attendance(40, 35, 34, 5, 1) },
];
const complaintGroups = [
  { department: cas, status: "Submitted", count: 4 },
  { department: ed, status: "Under Review", count: 2 },
  { department: "CIT", status: "Resolved", count: 2 },
  { department: "COED", status: "Submitted", count: 5 },
  { department: "Not Recorded", status: "Closed", count: 1 },
];
function payload(filters) {
  const result = { start, end, cutoff: end, generatedBy: "Synthetic officer", organization: "SSU-USC",
    role: "President", councilTerm: "2026-2027", limits: ["Example figures from synthetic data."], filters };
  const dashboard = { warnings: [] };
  const multi = filters.period === "custom";
  if (multi) {
    result.start = Date.parse(filters.from + "T00:00:00+08:00");
    result.end = result.cutoff = Date.parse(filters.until + "T00:00:00+08:00");
  }
  const isHistorical = filters.month === "2026-10" || (failureHistory && filters.type === "general" && filters.period === "monthly");
  if (isHistorical) {
    result.end = result.cutoff = start;
    result.start = Date.parse("2026-10-01T00:00:00+08:00");
  }
  if (["general", "participation"].includes(filters.type)) {
    const activities = unresolvedAttendance ? [
      { ...samples[0], ...attendance(14, 13, 11, 1, 2) },
      { ...samples[1], ...attendance(1, 0, 0, 0, 0), pending: 1 },
    ] : samples;
    const filtered = activities.filter(row => (!filters.activities || filters.activities.split(",").includes(row.source + "/" + row.id)) && (!filters.source || row.source === filters.source) && (!filters.activity || row.id === filters.activity));
    const totals = attendance(...["registered", "checkIns", "completed", "absent", "incomplete"]
      .map(key => filtered.reduce((sum, item) => sum + item[key], 0)));
    totals.pending = filtered.reduce((sum, item) => sum + item.pending, 0);
    totals.events = filtered.filter(row => row.source === "events").length;
    totals.programs = filtered.filter(row => row.source === "programs").length;
    totals.uniqueRegistered = totals.registered === 120 ? 103 : totals.registered;
    totals.uniqueAttending = totals.checkIns === 108 ? 94 : totals.checkIns;
    result.participation = {
      totals, trend: multi ? [
        { month: "2026-08", ...attendance(18, 14, 13, 4, 1), events: 1, programs: 0 },
        { month: "2026-09", ...attendance(21, 20, 18, 1, 2), events: 0, programs: 1 },
        { month: "2026-10", ...attendance(32, 29, 28, 3, 1), events: 1, programs: 0 },
        { month: "2026-11", ...attendance(49, 45, 41, 4, 4), events: 0, programs: 0 },
      ] : [{ month: "2026-11", ...totals }],
      groups: {
        program: [{ label: program, registered: 68, checkIns: 60, completed: 55 }],
        yearLevel: [
          { label: "Third Year", registered: 68, checkIns: 60, completed: 55 },
          ...(!filters.college ? [{ label: "Fourth Year", registered: 52, checkIns: 48, completed: 45 }] : []),
        ],
        section: [{ label: "A", registered: 68, checkIns: 60, completed: 55 }],
        college: [{ label: cas, registered: 68, checkIns: 60, completed: 55 }, { label: ed, registered: 35, checkIns: 34, completed: 31 },
          { label: "College of Engineering", registered: 17, checkIns: 14, completed: 14 }],
      },
      details: filters.type === "general" || restrictAttendanceDetails ? [] : [{
        studentId: "TEST-01", name: "Sample Student", college: cas, program, yearLevel: "Third Year", section: "A",
        activity: "Student wellness seminar", registration: "Registered", timeIn: start, timeOut: start + 100, status: "Completed",
      }],
      catalog: filtered.map(({ id, source, title, date, status, basis }) => ({ id, source, title, date, status, basis })),
    };
    dashboard.participation = { bySource: filtered, byActivity: filtered };
  }
  if (["general", "complaints"].includes(filters.type)) {
    const groups = complaintGroups.filter(row => !filters.complaintStatus || row.status === filters.complaintStatus);
    const counts = { Submitted: 0, "Under Review": 0, "In Progress": 0, Resolved: 0, Closed: 0 };
    for (const row of groups) counts[row.status] += row.count;
    result.complaints = {
      snapshotOnly: ["overall", "current-term"].includes(filters.period),
      totals: { received: 8, opening: 7, resolved: 3, closed: 2, closedWithoutResolution: 1, reopened: 1, ending: 12 },
      counts: isHistorical ? Object.fromEntries(Object.keys(counts).map(key => [key, null])) : counts,
      currentSummary: isHistorical ? null : { total: groups.reduce((n, row) => n + row.count, 0), verifiedResolutionRate: 14.29 },
      departments: groups,
      details: filters.type === "general" ? [] : groups.map((row, i) => ({ ...row, id: "internal-" + i, reference: "CASE-" + i, subject: "Synthetic subject " + i, description: "Synthetic complaint details", received: start })),
      trend: multi ? [{ month: "2026-08", received: 1, resolved: null, closed: null },
        { month: "2026-09", received: 2, resolved: 1, closed: 0 }, { month: "2026-10", received: 1, resolved: null, closed: null },
        { month: "2026-11", received: 4, resolved: 2, closed: 2 }] : [],
    };
    if (isHistorical) {
      result.complaints.cutoffSummary = { total: 14, verifiedResolutionRate: null };
      for (const key of ["opening", "resolved", "closed", "closedWithoutResolution", "reopened", "ending"]) result.complaints.totals[key] = null;
      dashboard.warnings.push("Complaint histories are incomplete. Status totals are unavailable.");
      result.limits.push(...dashboard.warnings);
    } else dashboard.complaints = { verifiedResolved: 2, recordDescriptions: Object.fromEntries(result.complaints.details.map(row => [row.id, row.description])) };
  }
  if (["general", "council"].includes(filters.type)) result.council = {
    totals: { meetings: 2, council: 4, announcements: 3 + extraAnnouncement, documents: 1, surveys: 1,
      attendance: { required: 6, attended: 4, notified: 1, unnotified: 1, unclassified: 0, rate: 66.67 } },
    records: [{ kind: "council", title: "Student wellness initiative", category: "Student welfare", status: "published", date: start }],
    officers: [{ name: "Officer A", position: "Executive Secretary", required: 3, attended: 3, notified: 0, unnotified: 0, rate: 100 },
      { name: "Officer B", position: "President", required: 3, attended: 1, notified: 1, unnotified: 1, rate: 33.33 }],
    meetings: [{ title: "Council session", date: start, required: 3, attended: 2, notified: 1, unnotified: 0, rate: 66.67 }],
    announcements: [], surveys: [],
    trend: multi ? [{ month: "2026-08", attendance: { rate: 100 } }, { month: "2026-09", attendance: { rate: 50 } },
      { month: "2026-10", attendance: null }, { month: "2026-11", attendance: { rate: 50 } }] : [],
  };
  if (multi) {
    for (const key of ["participation", "complaints", "council"]) {
      if (result[key]) result[key].trend = result[key].trend.filter(row => row.month < filters.until.slice(0, 7));
    }
  }
  return { report: result, dashboard };
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === "/api/management") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { action, data } = JSON.parse(Buffer.concat(chunks));
      assert.equal(action, "consolidatedReport");
      assert.equal(req.headers.authorization, "Bearer synthetic-officer");
      const metadata = { key: "scope", type: "general", start, end, version: revision ? 2 : 1,
        status: revision ? "Revised" : data.finalize ? "Finalized" : "Preliminary", generatedAt: end };
      let result;
      if (data.action === "preview") {
        appliedFilters = data.filters;
        if (failure) {
          res.statusCode = 503;
          res.setHeader("Content-Type", "application/json");
          return res.end(JSON.stringify({ error: { message: "Fixture preview failed" } }));
        }
        result = { ...payload(data.filters), signature: "synthetic-" + extraAnnouncement, canSave: true,
          canFinalize: data.filters.month !== "2026-10" && !failureHistory,
          exportIssues: failureHistory ? ["Complaint histories are incomplete."] : [], reportStatus: revision ? "Revision Required" : archive[0]?.status || "Preliminary" };
      } else if (data.action === "save") {
        saved = data;
        if (archive.length && !revision) {
          result = { id: archive[0].id, unchanged: true };
        } else {
          revision = false;
          archive = [{ id: "snapshot-" + metadata.version, ...metadata }, ...archive];
          result = { id: archive[0].id, metadata };
        }
      } else if (data.action === "activityCatalog") result = { rows: [
        ...samples.map(row => ({ ...row, conducted: true })),
        { ...samples[0], id: "long-title", title: "Student Leadership, Community Service, and Volunteer Development Workshop for Campus Organizations", conducted: true },
        { ...samples[0], id: "scheduled", title: "Upcoming workshop", conducted: false },
      ] };
      else if (data.action === "download") result = { report: payload({ type: "general" }).report, metadata };
      else if (data.action === "capabilities") result = { canExport: true };
      else result = { rows: archive.filter(row => row.type === data.type) };
      reports.push(data.action);
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: result }));
    }
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep)) throw Error("Invalid asset");
    const mime = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".webp": "image/webp" };
    const bytes = await readFile(file);
    res.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
    res.end(bytes);
  } catch {
    res.statusCode = 404;
    res.end();
  }
});
async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 1000 } });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const module = code => route.fulfill({ contentType: "text/javascript", body: code });
      if (url.pathname.endsWith("/auth-guard.js")) return module("globalThis.USC_AUTH_READY = new Promise(resolve => { globalThis.finishReportAuth = resolve; });document.documentElement.classList.remove('usc-officer-access-pending');");
      if (url.pathname.endsWith("/firebase-config.js")) return module("export const auth = { currentUser:{ getIdToken:async()=> 'synthetic-officer' } }; export const functions = {}; export const appCheck = null;");
      if (/\/(profile-manager|officer-rbac|admin-auth|nav-active)\.js$/.test(url.pathname)) return module("");
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.clock.setFixedTime(new Date("2026-12-05T03:00:00Z"));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/usc-admin/reports-analytics/reports-analytics.html");
    const loader = page.locator(".reports-workspace > [data-module-loader]");
    assert(await loader.isVisible());
    assert(await page.locator(".top-nav").isVisible());
    assert(await page.locator(".officer-module-nav").getByRole("link", { name: "Dashboard", exact: true }).isVisible());
    assert(!await page.locator(".reports-tabs").isVisible());
    const toolbar = await page.locator(".top-nav").boundingBox();
    const loadingPanel = await loader.boundingBox();
    assert(loadingPanel.y >= toolbar.y + toolbar.height);
    if (process.env.SSU_REPORTS_CAPTURE_DIR) await page.screenshot({
      path: path.join(process.env.SSU_REPORTS_CAPTURE_DIR, "module-loading.png"),
    });
    assert(!await page.getByLabel("Activity type").isVisible());
    assert(!await page.getByLabel("Complaint status").isVisible());
    assert(!await page.getByLabel("Reporting period").isVisible());
    await page.evaluate(() => globalThis.finishReportAuth(true));
    const busy = () => page.waitForFunction(() => document.querySelector("#reportsContent")?.getAttribute("aria-busy") === "false");
    const capture = async (name, fullPage = false) => {
      if (!process.env.SSU_REPORTS_CAPTURE_DIR) return;
      await page.locator(".reports-workspace").evaluate(node => node.scrollTo(0, 0));
      await page.screenshot({ path: path.join(process.env.SSU_REPORTS_CAPTURE_DIR, name + ".png"), fullPage });
    };
    const open = async (name, heading) => {
      await page.getByRole("button", { name, exact: true }).click();
      await page.getByRole("heading", { name: heading, exact: true }).waitFor();
      await busy();
    };
    const assertFullWidthTabs = async () => {
      const layout = await page.locator(".reports-tabs").evaluate(nav => {
        const { left, right, width } = nav.getBoundingClientRect();
        const tabs = Array.from(nav.querySelectorAll("button"), tab => {
          const bounds = tab.getBoundingClientRect();
          return { left: bounds.left, right: bounds.right, top: bounds.top, width: bounds.width,
            fits: tab.scrollWidth <= tab.clientWidth + 1 };
        });
        return { left, right, width, filterWidth: document.querySelector("#reportFilters").getBoundingClientRect().width, tabs };
      });
      assert.equal(layout.tabs.length, 4);
      if (layout.filterWidth) assert(Math.abs(layout.width - layout.filterWidth) <= 1);
      assert(layout.tabs.every(tab => tab.fits && Math.abs(tab.width - layout.tabs[0].width) <= 1 && tab.top === layout.tabs[0].top));
      assert(Math.abs(layout.tabs[0].left - layout.left) < 2, JSON.stringify(layout));
      assert(Math.abs(layout.tabs.at(-1).right - layout.right) < 2, JSON.stringify(layout));
    };
    const scoped = name => page.getByRole("heading", { name, exact: true }).locator("../..");
    await busy();
    await assertFullWidthTabs();
    assert(await page.locator("[data-module-loader]").isHidden());
    assert.equal(await page.getByText("Preliminary report", { exact: true }).count(), 0);
    assert.equal(await page.locator(".reports-metric").count(), 8);
    assert(await page.evaluate(async () => {
      const inter = await document.fonts.load("500 16px Inter");
      return inter.some(face => face.status === "loaded");
    }));
    const metricStyle = await page.locator(".reports-metric dd strong").first().evaluate(node => {
      const style = getComputedStyle(node);
      return { font: style.fontFamily.split(",")[0].trim(), weight: style.fontWeight };
    });
    assert.deepEqual(metricStyle, { font: "Inter", weight: "500" });
    assert.equal(await page.locator(".reports-panel h2").first().evaluate(node => getComputedStyle(node).fontWeight), "600");
    assert.equal(await page.locator(".reports-donut").count(), 3);
    await page.getByText("100 of 120 registrations", { exact: true }).waitFor();
    const attendanceOutcomes = scoped("Student attendance outcomes");
    await attendanceOutcomes.getByText("120", { exact: true }).waitFor();
    await attendanceOutcomes.getByRole("button", {name:/Completed/}).click();
    assert.equal(await attendanceOutcomes.locator(".reports-donut strong").innerText(), "100");
    const slices = attendanceOutcomes.locator(".reports-donut-slices");
    assert.equal(await slices.locator(".is-selected").count(), 1);
    assert.equal(await slices.locator(".is-faded").count(), await slices.locator("circle").count() - 1);
    await page.waitForFunction(() => {
      const slice = document.querySelector(".reports-donut-slices .is-selected");
      return slice && getComputedStyle(slice).translate !== "none";
    });
    await attendanceOutcomes.getByRole("button", { name: /Completed/ }).click();
    assert.equal(await attendanceOutcomes.locator(".reports-donut strong").innerText(), "120");
    assert.equal(await slices.locator(".is-faded").count(), 0);
    await scoped("Current complaint status").getByText("14", { exact: true }).waitFor();
    await scoped("Officer attendance outcomes").getByText("6", { exact: true }).waitFor();
    for (const [heading, count, label, secondCount] of [
      ["Current complaint status", "9", "Submitted", "2"],
      ["Officer attendance outcomes", "4", "Attended", "2"],
    ]) {
      const ring = scoped(heading).locator(".reports-donut");
      const bounds = await ring.boundingBox();
      await ring.click({ position: { x: bounds.width * .56, y: 8 } });
      assert.equal(await ring.locator("strong").innerText(), count);
      assert.equal(await ring.locator("span").innerText(), label);
      const angle = heading === "Current complaint status" ? .71 : .83;
      await ring.click({ position: {
        x: bounds.width * (.5 + .42 * Math.sin(angle * 2 * Math.PI)),
        y: bounds.height * (.5 - .42 * Math.cos(angle * 2 * Math.PI)),
      } });
      assert.equal(await ring.locator("strong").innerText(), secondCount);
    }
    await capture("donut-selection");
    assert(!await page.getByLabel("Report view").isVisible());
    assert.equal(await page.getByText("Data notes", { exact: false }).count(), 0);
    assert.equal(await page.getByRole("heading", { name: "Monthly trends" }).count(), 0);
    assert(await page.locator(".officer-shared-footer").isVisible());
    await capture("general");

    assert.equal(appliedFilters.period, "current-term");
    assert(await page.locator("#reportFilters").isHidden());
    const requestCount = reports.length;
    extraAnnouncement = 1;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => document.querySelector("#reportsContent")?.textContent.includes("Key performance indicators"));
    for (let attempts = 0; reports.length === requestCount && attempts < 30; attempts++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert(reports.length > requestCount);


    await open("Events/Programs & Participation", "Participation Overview");
    const comparison = scoped("Participation by activity type").locator(".reports-bars-vertical");
    assert.equal(await comparison.locator(".reports-axis span").count(), 5);
    const barsBounds = await comparison.locator(".reports-bar-group").first()
      .locator(".reports-bar-fill").evaluateAll(bars => bars.map(bar => bar.getBoundingClientRect().toJSON()));
    assert.equal(barsBounds.length, 3);
    assert(barsBounds.every((bar, index) => index === 0 ||
      (bar.left >= barsBounds[index - 1].right && Math.abs(bar.bottom - barsBounds[0].bottom) < 1)));
    const series = await page.locator(".reports-bar-fill[data-series]").evaluateAll(bars =>
      bars.map(bar => [bar.dataset.series, getComputedStyle(bar).backgroundColor, getComputedStyle(bar).backgroundImage]));
    assert(series.some(([id]) => id === "2"));
    assert(series.every(([, , backgroundImage]) => backgroundImage === "none"));
    assert(new Set(series.map(([, color]) => color)).size >= 3);
    const { chartColor } = await import("../../shared/chart-colors.mjs");
    for (const [label, hex] of Object.entries({
      Registered: "#A5D5E8", Attended: "#2382B8", Completed: "#8BC464",
      Incomplete: "#F4CA64", Absent: "#EF8585", Submitted: "#2382B8",
      "Under Review": "#38BDF8", "In Progress": "#F4CA64", Resolved: "#8BC464", Closed: "#94A3B8",
    })) assert.equal(chartColor(label), hex);
    for (const [index, label] of ["Registered", "Attended", "Completed"].entries()) {
      const swatch = page.locator(`.reports-legend .reports-swatch[data-series="${index}"]`).first();
      assert.equal(await swatch.evaluate(node => node.style.getPropertyValue("--series")), label === "Completed" ? "#ADDC82" : chartColor(label));
    }
    const outcomes = scoped("Student attendance outcomes");
    for (const label of ["Completed", "Incomplete", "Absent"]) {
      const row = outcomes.locator(".reports-donut-legend li").filter({ hasText: label });
      assert.equal(await row.locator(".reports-swatch").evaluate(node =>
        node.style.getPropertyValue("--series")), label === "Completed" ? "#ADDC82" : chartColor(label));
    }
    await capture("participation");
    const controls = await page.locator("#reportFilters > .reports-filters").evaluate(row =>
      [...row.querySelectorAll("fieldset label span, select, button")].filter(control => control.getClientRects().length)
        .map(control => {
          const { top, bottom } = control.getBoundingClientRect();
          return { top, bottom };
        }));
    for (const edge of ["top", "bottom"]) {
      const positions = controls.map(bounds => bounds[edge]);
      assert(Math.max(...positions) - Math.min(...positions) <= 2,
        "Participation controls must align on desktop: " + JSON.stringify(controls));
    }
    assert.equal(await page.getByRole("button", { name: "Apply filters" }).isVisible(), false);
    assert.equal(await page.locator(".reports-participation-kpis .reports-metric").count(), 6);
    await page.locator(".reports-participation-kpis").evaluate(node => node.dataset.scopeTest = "unchanged");
    assert.equal(appliedFilters.period, "overall");
    const department = page.getByLabel("Academic department");
    await department.waitFor();
    await scoped("Program Analytics").getByText("Select a department to display program participation.").waitFor();
    await page.getByRole("heading", { name: "Year Level Analytics" }).waitFor();
    assert(await scoped("Department Analytics").locator(".reports-bars-vertical").isVisible());
    await scoped("Year Level Analytics").getByText("Fourth Year", { exact: true }).waitFor();
    await department.selectOption(cas);
    await scoped("Program Analytics").getByText(program, { exact: true }).waitFor();
    assert.equal(appliedFilters.college, cas);
    assert.equal(await scoped("Year Level Analytics").getByText("Fourth Year", { exact: true }).count(), 0);
    assert.equal(await department.inputValue(), cas);
    await page.locator('[data-academic-field=program]').selectOption(program);
    await busy();
    assert.equal(appliedFilters.program, program);
    await page.locator('[data-academic-field=yearLevel]').selectOption("Third Year");
    await page.getByRole("heading", { name: "Section Analytics & Student Records" }).waitFor();
    await scoped("Section Analytics & Student Records").getByText("Sample Student", { exact: true }).waitFor();
    assert.equal(await page.locator(".reports-participation-kpis").getAttribute("data-scope-test"), "unchanged");
    await page.locator('[data-academic-field=section]').selectOption("A");
    await busy();
    assert.equal(appliedFilters.section, "A");
    await page.getByRole("button", { name: "Generate Report" }).click();
    const academicGenerator = page.getByRole("dialog", { name: /Generate report/ });
    await academicGenerator.getByText(/Academic scope: College of Arts and Sciences/).waitFor();
    await academicGenerator.getByRole("checkbox", { name: /Student wellness seminar/ }).check();
    await academicGenerator.getByRole("button", { name: "Preview report" }).click();
    await academicGenerator.getByRole("heading", { name: "Report preview" }).waitFor();
    assert.equal(appliedFilters.college, cas);
    assert.equal(appliedFilters.section, "A");
    await page.keyboard.press("Escape");

    if (process.env.SSU_REPORTS_CAPTURE_DIR) await page.locator(".reports-academic-grid").screenshot({
      path: path.join(process.env.SSU_REPORTS_CAPTURE_DIR, "academic-breakdown.png"),
    });
    await department.selectOption("");
    await scoped("Program Analytics").getByText("Select a department to display program participation.").waitFor();
    assert.equal(await page.getByRole("heading", { name: "Section Analytics & Student Records" }).count(), 0);
    await page.locator("#reportFilters").getByText("Programs", { exact: true }).click();
    await busy();
    assert.equal(appliedFilters.source, "programs");
    await scoped("Participation by activity type").getByLabel("Registered 40", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Specific activity").locator("option").filter({ hasText:"Upcoming workshop" }).count(), 0);
    unresolvedAttendance = true;
    await page.locator("#reportFilters").getByText("All Activities", { exact: true }).click();
    await busy();
    await outcomes.getByText("14 of 15 registrations have known outcomes. 1 registration has unresolved attendance.", { exact: true }).waitFor();
    assert.equal(await outcomes.locator(".reports-donut strong").innerText(), "14");
    assert.equal(await outcomes.locator(".reports-donut span").innerText(), "Known outcomes");
    for (const [label, value] of [["Completed", "11"], ["Incomplete", "2"], ["Absent", "1"]]) {
      const row = outcomes.locator(".reports-donut-legend li").filter({ hasText: label });
      assert.equal(await row.locator("strong").innerText(), value);
    }
    assert.equal(await outcomes.locator(".reports-donut-slices circle").count(), 3);
    assert.equal(await outcomes.getByText("Provisional", { exact: true }).count(), 0);
    await capture("participation-known-outcomes");
    await page.locator("#reportFilters").getByText("Events", { exact: true }).click();
    await busy();
    await outcomes.locator(".reports-donut").getByText("Registrations", { exact: true }).waitFor();
    assert.equal(await outcomes.getByText(/unresolved attendance/).count(), 0);
    await page.locator("#reportFilters").getByText("Programs", { exact: true }).click();
    await busy();
    await page.getByLabel("Specific activity").selectOption("programs/synthetic-program");
    await busy();
    assert.equal(appliedFilters.activity, "synthetic-program");
    await outcomes.getByText("0 of 1 registrations have known outcomes. 1 registration has unresolved attendance.", { exact: true }).waitFor();
    await outcomes.getByText("No known attendance outcomes for this selection.", { exact: true }).waitFor();
    assert.equal(await outcomes.locator(".reports-donut-slices").count(), 0);
    unresolvedAttendance = false;
    const activityTable = scoped("Activity participation summary");
    await activityTable.getByRole("searchbox", { name: "Search records" }).fill("non-matching");
    await activityTable.getByText("No matching records").waitFor();
    await activityTable.getByRole("searchbox", { name: "Search records" }).clear();
    await activityTable.getByRole("button", { name: "Registered", exact: true }).click();
    assert.equal(await activityTable.locator("th[aria-sort]").getAttribute("aria-sort"), "ascending");

    await open("Complaints & Feedback", "Complaint indicators");
    for (const label of ["Submitted", "Under Review", "In Progress", "Resolved", "Closed"]) {
      const swatch = scoped("Current complaint status").getByText(label, { exact: true })
        .locator("..").locator(".reports-swatch");
      assert.equal(await swatch.evaluate(node => node.style.getPropertyValue("--series")), chartColor(label));
    }
    const complaint = await scoped("Current complaint status").boundingBox();
    assert.equal(await page.getByRole("heading", { name: "Unresolved complaint reconciliation" }).count(), 0);
    const donut = await scoped("Current complaint status").locator(".reports-donut").boundingBox();
    assert(complaint.width > 0);
    assert(!await page.locator('#reportMonth [name="month"]').isVisible());
    assert(donut.width > 0 && donut.width >= 170 && donut.height === donut.width);
    await capture("complaints");
    await scoped("Complaints by department").getByRole("button", {name:"CIT · Cases 2"}).click();
    await scoped("Complaint Records").getByText("CASE-2", { exact: true }).waitFor();
    const departmentSummary = scoped("Complaint Status by Department");
    assert.equal(await departmentSummary.getByText("Not Recorded", { exact: true }).count(), 0);
    assert.equal(await scoped("Complaints by department").getByText("Not Recorded", { exact: true }).count(), 0);
    await departmentSummary.getByRole("row", {name:/Verified department total/}).getByRole("cell", {name:"13", exact:true}).waitFor();
    await scoped("Current complaint status").getByRole("button", { name: /Resolved/ }).click();
    const records = scoped("Complaint Records");
    await records.getByText("CASE-2").waitFor();
    assert(!await records.getByText("CASE-0").isVisible());
    await records.getByLabel("Status").selectOption("");
    await records.getByLabel("Search records").fill("SYNTHETIC SUBJECT 0");
    assert(await records.getByText("CASE-0").isVisible());
    await records.getByRole("button", {name: "Synthetic subject 0"}).click();
    const caseDialog = page.getByRole("dialog", {name:"Complaint details"});
    await caseDialog.getByText("Synthetic complaint details").waitFor();
    assert.equal(await caseDialog.getByRole("button", {name:/Save|Resolve|Feedback/}).count(), 0);
    await page.keyboard.press("Escape");

    await open("Student Council Activities", "Council activity indicators");
    await capture("council");
    await scoped("Officer attendance by position").getByText("1 of 3 expected meetings").waitFor();
    assert.equal(await page.getByRole("heading", { name: "Officer contributions by category", exact: true }).count(), 0);
    assert.equal(appliedFilters.period, "overall");
    await page.getByRole("button", {name:"Meeting attendance", exact:true}).click();
    const councilDialog = page.getByRole("dialog", {name:"Meeting attendance"});
    await councilDialog.getByText("Council session", {exact:true}).waitFor();
    await councilDialog.getByRole("button", {name:"Close", exact:true}).click();
    await page.getByText("Monthly", {exact:true}).click();
    await page.getByRole("button", { name: "Apply filters" }).click();
    await busy();
    assert.equal(appliedFilters.period, "monthly");
    const generator = page.locator("#reportGenerator");
    const launch = () => page.getByRole("button", { name: "Generate Report", exact: true }).click();
    const closeGenerator = () => generator.getByRole("button", { name: "Close report generator" }).click();
    const month = generator.getByLabel("Month", { exact: true });
    const previewButton = generator.getByRole("button", { name: "Preview report" });
    const previewReady = async () => {
      await generator.locator("#reportGeneration").waitFor();
      await generator.locator("#reportPreview").evaluate(preview => {
        const visible = [...preview.children].filter(node => node.getClientRects().length);
        const layouts = visible.map(node => node.getBoundingClientRect());
        const sections = [...preview.parentElement.children].filter(node => node.getClientRects().length);
        const previous = sections[sections.indexOf(preview) - 1].getBoundingClientRect();
        const exportPanel = preview.nextElementSibling.getBoundingClientRect();
        if (!layouts.length || layouts[0].top - previous.bottom < 10 ||
            exportPanel.top - layouts.at(-1).bottom < 10 ||
            layouts.some((layout, i) => i > 0 && layout.top - layouts[i - 1].bottom < 10)) {
          throw Error("Report preview sections need visible vertical spacing.");
        }
      });
    };
    await launch();
    assert(await month.isVisible());
    await month.fill("2026-11");
    await previewButton.click();
    await previewReady();
    await generator.getByText("Report Ready for Export", { exact: true }).waitFor();
    assert.equal(appliedFilters.type, "council");
    assert.equal(appliedFilters.period, "monthly");
    await closeGenerator();
    await open("Events/Programs & Participation", "Participation Overview");
    await launch();
    assert(!await month.isVisible());
    const checklist = generator.getByRole("group", { name: "Completed activities" });
    await checklist.getByText("0 of 20 selected").waitFor();
    await previewButton.click();
    await generator.getByText("Select between one and twenty completed activities.").waitFor();
    await checklist.getByRole("checkbox", { name: /Student wellness seminar/ }).check();
    await checklist.getByRole("checkbox", { name: /Peer mentoring sessions/ }).check();
    await checklist.getByText("2 of 20 selected").waitFor();
    assert.equal(await checklist.getByRole("checkbox", { name: /Upcoming workshop/ }).count(), 0);
    await capture("activity-checklist");
    await page.setViewportSize({ width: 390, height: 920 });
    const longTitle = checklist.getByText(/Student Leadership, Community Service/);
    const titleLayout = await longTitle.evaluate(title => ({
      width: title.clientWidth, content: title.scrollWidth, height: title.offsetHeight,
    }));
    assert(titleLayout.content <= titleLayout.width + 1 && titleLayout.height > 24);
    assert(await checklist.getByText("2 of 20 selected").isVisible());
    const rowLayout = await checklist.locator(".reports-activity-choice").first().evaluate(row => {
      const check = row.querySelector("input").getBoundingClientRect();
      const detail = row.querySelector(".reports-activity-detail").getBoundingClientRect();
      return { checkWidth: check.width, checkRight: check.right, textLeft: detail.left };
    });
    assert(rowLayout.checkWidth <= 20 && rowLayout.checkRight < rowLayout.textLeft);
    await capture("activity-checklist-mobile");
    await page.setViewportSize({ width: 1440, height: 920 });
    await previewButton.click();
    await previewReady();
    await generator.getByText("Report Ready for Export", { exact: true }).waitFor();
    assert.equal(appliedFilters.period, "activities");
    assert.deepEqual(appliedFilters.activities.split(",").sort(), ["events/synthetic-event", "programs/synthetic-program"]);
    const studentAttendance = generator.locator("#reportPreview section").filter({
      has: page.getByRole("heading", { name: "Student Attendance", exact: true }),
    });
    await studentAttendance.getByRole("row", { name: /TEST-01.*Sample Student.*Completed/ }).waitFor();
    await studentAttendance.getByRole("searchbox").fill("no matching student");
    await studentAttendance.getByText("No matching records", { exact: true }).waitFor();
    restrictAttendanceDetails = true;
    await previewButton.click();
    await previewReady();
    assert.equal(await studentAttendance.count(), 0);
    await generator.getByRole("heading", { name: "Student attendance outcomes" }).waitFor();
    restrictAttendanceDetails = false;

    await closeGenerator();
    await open("Complaints & Feedback", "Complaint indicators");
    await launch();
    assert(!await month.isVisible());
    assert(!await generator.locator("#reportActivitySelection").isVisible());
    await previewButton.click();
    await previewReady();
    await generator.getByText("Report Ready for Export", { exact: true }).waitFor();
    assert.equal(appliedFilters.period, "overall");
    await capture("complaint-report-preview");
    await page.setViewportSize({ width: 390, height: 920 });
    await previewReady();
    await page.setViewportSize({ width: 1440, height: 920 });
    await closeGenerator();
    await open("General Analytics", "Key performance indicators");
    assert(!await page.locator("#reportMonth").isVisible());
    await launch();
    assert(!await month.isVisible());
    await previewButton.click();
    await previewReady();
    assert.equal(appliedFilters.period, "current-term");
    await generator.locator('[name="generalPeriod"]').selectOption("monthly");
    assert(await month.isVisible());
    failureHistory = true;
    await previewButton.click();
    await previewReady();
    await generator.getByText("Complaint histories are incomplete.", { exact: true }).waitFor();
    for (const control of await generator.locator("[data-report-export]").all()) assert(await control.isDisabled());
    await page.getByText("Status distribution is unavailable for this cutoff.").waitFor();
    const cutoffTotal = page.getByText("Total complaints at cutoff", { exact: true }).locator("..");
    assert.match(await cutoffTotal.innerText(), /14/);
    const receivedDuringPeriod = page.getByText("New complaints received", { exact: true }).locator("..");
    assert.match(await receivedDuringPeriod.innerText(), /8/);
    failureHistory = false;
    await previewButton.click();
    await previewReady();
    assert.equal(appliedFilters.month, "2026-11");
    assert(!await page.getByLabel("Revision reason").isVisible());
    await generator.getByText("Report Ready for Export", { exact: true }).waitFor();
    for (const control of await generator.locator("[data-report-export]").all()) assert(await control.isEnabled());
    await generator.locator("#reportGeneration").scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(process.env.SSU_REPORTS_CAPTURE_DIR || "/tmp", "report-export-review.png") });
    assert.equal(await generator.locator("[data-report-export]").count(), 1);
    for (let attempt = 0; attempt < 2; attempt++) {
      const downloaded = page.waitForEvent("download");
      await generator.getByRole("button", { name: "Download Excel", exact: true }).click();
      assert.equal((await readFile(await (await downloaded).path())).subarray(0, 2).toString(), "PK");
      await generator.getByText("Report downloaded.", { exact: true }).waitFor();
      assert(saved.finalize);
      assert.equal(archive.length, 1);
    }
    revision = true;
    await page.getByRole("button", { name: "Preview report" }).click();
    await page.getByText("Revision required", { exact: true }).waitFor();
    assert(await page.getByRole("button", { name: "Download Excel" }).isDisabled());
    await page.getByLabel("Revision reason").fill("Late approval");
    await page.getByRole("button", { name: "Download Excel" }).click();
    await generator.getByText("Report downloaded.", { exact: true }).waitFor();
    await closeGenerator();
    const history = page.locator("#reportArchive");
    await page.getByRole("button", { name: "Report History", exact: true }).click();
    await history.getByRole("cell", { name: "Revised", exact: true }).waitFor();
    assert.equal(saved.reason, "Late approval");
    assert(await history.getByText("Superseded", { exact: true }).isVisible());
    await history.getByLabel("Statuses").selectOption("Finalized");
    assert(!await history.getByRole("cell", { name: "Revised", exact: true }).isVisible());
    assert.equal(await history.getByLabel("File format").count(), 0);
    const historicalDownload = page.waitForEvent("download");
    await history.getByRole("button", { name: "Download General Consolidated Report version 1" }).click();
    assert.match((await historicalDownload).suggestedFilename(), /^SSU-USC_General-Consolidated_.*_v[0-9]+[.]xlsx$/);
    await history.getByRole("button", { name: "Close report history" }).click();
    await open("Complaints & Feedback", "Complaint indicators");
    await page.getByRole("button", { name: "Report History", exact: true }).click();
    await history.getByText("No reports have been generated in your current scope.").waitFor();
    await history.getByRole("button", { name: "Close report history" }).click();

    await open("General Analytics", "Key performance indicators");
    for (const width of [1024, 720, 390]) {
      await page.setViewportSize({ width, height: 920 });
      if (width > 540) await assertFullWidthTabs();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    assert.equal(await page.getByLabel("Report view").inputValue(), "general");
    assert(!await page.getByRole("navigation", { name: "Reporting sections" }).isVisible());
    await capture("mobile", true);
    failure = true;
    await page.getByLabel("Report view").selectOption("complaints");
    await page.getByText("Could not load this report.").waitFor();
    failure = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("heading", { name: "Complaint indicators" }).waitFor();
    const mobileDonut = await scoped("Current complaint status").locator(".reports-donut").boundingBox();
    assert(mobileDonut.width > 0 && mobileDonut.width >= 140 && mobileDonut.height === mobileDonut.width);
    await capture("mobile-complaints", true);
    assert(reports.includes("save") && reports.includes("download"));
    await page.setViewportSize({ width: 1440, height: 920 });
    failure = true;
    await page.reload();
    await page.evaluate(() => globalThis.finishReportAuth(true));
    await loader.getByRole("button", { name: "Reload module" }).waitFor();
    assert(await page.locator(".top-nav").isVisible());
    await page.locator(".officer-module-nav").getByRole("link", { name: "Dashboard", exact: true }).click({ trial: true });
    await capture("module-loading-error");
    failure = false;
    await loader.getByRole("button", { name: "Reload module" }).click();
    await page.waitForFunction(() => typeof globalThis.finishReportAuth === "function");
    await page.evaluate(() => globalThis.finishReportAuth(true));
    await page.getByRole("heading", { name: "Key performance indicators", exact: true }).waitFor();
    assert(await loader.isHidden());
    assert.deepEqual(errors, []);
    console.log("PASS all four analytics tabs, chart drilldowns, historical gaps, filters, export, revision, and responsive layout.");
  } finally {
    await browser.close();
    server.close();
  }
}
run().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
