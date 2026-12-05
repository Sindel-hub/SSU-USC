const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
let origin;
const reports = [];
const start = Date.parse("2026-11-01T00:00:00+08:00"), end = Date.parse("2026-12-01T00:00:00+08:00");
function payload(filters) {
  const totals = { events: 1, programs: 1, registered: 120, checkIns: 108, completed: 100, absent: 12, incomplete: 8, checkInRate: 90, rate: 100 / 120 * 100 };
  const result = { start, end, cutoff: end, generatedBy: "Synthetic officer", organization: "SSU-USC",
    role: "President", councilTerm: "2026-2027", limits: ["Example figures from synthetic data."], filters };
  if (["general", "participation"].includes(filters.type)) result.participation = {
    totals, trend: [{ month: "2026-11", ...totals }], groups: { program: [], yearLevel: [], section: [], college: [
      { label: "College of Arts and Sciences", registered: 68, completed: 55, rate: 55 / 68 * 100 },
      { label: "College of Education", registered: 35, completed: 31, rate: 31 / 35 * 100 },
      { label: "College of Engineering", registered: 17, completed: 14, rate: 14 / 17 * 100 },
    ] }, details: [],
    catalog: [{ id: "synthetic", source: "events", title: "Synthetic event", date: start, completion: start, status: "Completed" }],
  };
  if (["general", "complaints"].includes(filters.type)) result.complaints = {
    totals: { received: 8, opening: null, closed: null }, counts: { Submitted: 6, "Under Review": 3, "In Progress": 3, Resolved: 2, Closed: 0 },
    currentSummary: { total: 14, verifiedResolutionRate: 14.29 }, departments: [], details: [], trend: [],
  };
  if (["general", "council"].includes(filters.type)) result.council = {
    totals: { meetings: 2, council: 4, officer: 2, announcements: 3, documents: 1, surveys: 0,
      attendance: { required: 6, attended: 4, notified: 1, unnotified: 1, unclassified: 0, rate: 66.67 } },
    records: [], meetings: [], officers: [], announcements: [], surveys: [], trend: [],
  };
  return result;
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
      const metadata = { key: "scope", type: "general", start, end, version: 1, status: "Finalized", generatedAt: end };
      const result = data.action === "preview" ? { report: payload(data.filters), signature: "synthetic", canSave: true,
        canFinalize: true, reportStatus: "Preliminary" } : data.action === "save"
        ? { id: "snapshot", metadata } : data.action === "download" ? { report: payload({ type: "general" }), metadata } : { rows: [] };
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
async function assertCompactControls(page, selectors, aligned = true) {
  const controls = await page.evaluate(selectors => selectors.map(selector => {
    const node = document.querySelector(selector);
    const bounds = node.getBoundingClientRect();
    return { height: bounds.height, bottom: bounds.bottom, fontSize: getComputedStyle(node).fontSize };
  }), selectors);
  assert(controls.every(control => control.height === 36 && control.fontSize === "14px"), JSON.stringify(controls));
  if (aligned) assert(Math.max(...controls.map(control => control.bottom)) - Math.min(...controls.map(control => control.bottom)) <= 1);
}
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
    await page.clock.setFixedTime(new Date("2026-11-25T03:00:00Z"));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/usc-admin/reports-analytics/reports-analytics.html");
    assert(!await page.getByLabel("Activity type").isVisible());
    assert(!await page.getByLabel("Complaint status").isVisible());
    assert(!await page.getByLabel("Reporting period").isVisible());
    await page.evaluate(() => globalThis.finishReportAuth(true));
    await page.getByText("83.33%", { exact: true }).first().waitFor();
    const overview = page.locator(".reports-overview");
    await overview.getByText("Check-in Attendance Rate", { exact: true }).waitFor();
    await overview.getByText("Completed Attendance Rate", { exact: true }).waitFor();
    await overview.getByText("90.00%", { exact: true }).waitFor();
    assert(await page.getByLabel("Reporting period").isVisible());
    const filters = ['[name="period"]', '[name="month"]', '#reportFilters button[type="submit"]'];
    await assertCompactControls(page, filters);
    assert.equal(await page.locator(".reports-workspace").evaluate(node => getComputedStyle(node).borderTopWidth), "0px");
    for (const selector of [".reports-filter-panel", ".reports-overview", ".reports-context", ".reports-panel", ".reports-chart-card"]) {
      const cards = page.locator(selector);
      assert(await cards.count() > 0, selector);
      assert.deepEqual(await cards.evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).borderTopWidth))]), ["1px"], selector);
    }
    assert(!await page.getByLabel("Activity type").isVisible());
    assert.equal(await page.locator(".reports-column").count(), 1);
    assert.equal(await page.locator(".reports-donut").count(), 1);
    assert(await page.getByRole("heading", { name: "Officer attendance" }).isVisible());
    assert(!await page.getByText("Example figures from synthetic data.").isVisible());
    await page.getByText("Data notes (1)", { exact: true }).click();
    assert(await page.getByText("Example figures from synthetic data.").isVisible());
    await page.getByText("Data notes (1)", { exact: true }).click();
    await page.locator(".reports-workspace").evaluate(node => node.scrollTo(0, 0));
    if (process.env.SSU_REPORTS_SCREENSHOT) await page.screenshot({ path: process.env.SSU_REPORTS_SCREENSHOT });
    const links = await page.locator(".officer-module-nav a").allTextContents();
    assert(links.indexOf("Reports & Analytics") === links.indexOf("My O-Tracklists") - 1);
    await page.getByRole("button", { name: "Events & Participation", exact: true }).click();
    await page.getByRole("heading", { name: "Activities" }).waitFor();
    assert(!await page.getByLabel("Specific activity").isVisible());
    await page.locator("#reportAdvanced summary").click();
    await page.getByLabel("Specific activity").selectOption("events/synthetic");
    await page.getByRole("button", { name: "Preview report" }).click();
    await page.getByRole("heading", { name: "Activities" }).waitFor();
    await page.getByRole("button", { name: "Complaints & Feedback", exact: true }).click();
    await page.getByRole("heading", { name: "Complaint status" }).waitFor();
    await page.getByRole("button", { name: "Student Council Activities", exact: true }).click();
    await page.getByRole("heading", { name: "Officer attendance", exact: true }).waitFor();
    await page.getByRole("button", { name: "General Analytics", exact: true }).click();
    await page.getByRole("heading", { name: "Participation by month" }).waitFor();
    await page.getByRole("button", { name: "Report Generation", exact: true }).click();
    await assertCompactControls(page, ['[name="type"]', ...filters]);
    assert(!await page.getByLabel("Start date").isVisible());
    assert(!await page.getByLabel("End date (exclusive)").isVisible());
    assert(!await page.getByLabel("Revision reason").isVisible());
    await assertCompactControls(page, ["#reportFormat", "#reportGenerate"]);
    const checkbox = await page.locator("#reportFinalize").boundingBox();
    const format = await page.locator("#reportFormat").boundingBox();
    assert.equal(checkbox.width, 16);
    assert.equal(checkbox.height, 16);
    assert(Math.abs(checkbox.y + 8 - (format.y + 18)) <= 1, JSON.stringify({ checkbox, format,
      inline: await page.locator(".reports-inline").boundingBox() }));
    if (process.env.SSU_REPORTS_GENERATION_SCREENSHOT) await page.screenshot({ path: process.env.SSU_REPORTS_GENERATION_SCREENSHOT });
    await page.getByRole("button", { name: "General Analytics", exact: true }).click();
    await page.getByRole("heading", { name: "Participation by month" }).waitFor();
    await page.setViewportSize({ width: 390, height: 840 });
    await page.waitForFunction(() => document.querySelector(".officer-reference-sidebar").getBoundingClientRect().right <= 0);
    await assertCompactControls(page, filters, false);
    if (process.env.SSU_REPORTS_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.SSU_REPORTS_MOBILE_SCREENSHOT });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.getByRole("button", { name: "Report Generation", exact: true }).click();
    await page.locator("#reportFormat").selectOption("both");
    const received = [];
    page.on("download", download => received.push(download));
    await page.getByRole("button", { name: "Generate and download" }).click();
    await page.getByText("Report downloaded.", { exact: true }).waitFor();
    for (let i = 0; i < 25 && received.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(received.length, 2);
    const files = await Promise.all(received.map(async download => (await readFile(await download.path())).subarray(0, 5).toString()));
    assert(files.some(value => value.startsWith("%PDF-")));
    assert(files.some(value => value.startsWith("PK")));
    assert(reports.includes("save") && reports.includes("download"));
    assert.deepEqual(errors, []);
    console.log("PASS reporting navigation, filters, monthly preview, mobile layout and PDF/XLSX downloads from one snapshot.");
  } finally {
    await browser.close();
    server.close();
  }
}
run().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
