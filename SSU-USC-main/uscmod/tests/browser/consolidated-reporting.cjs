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
  const totals = { events: 1, programs: 1, registered: 120, completed: 100, absent: 20, incomplete: 0, rate: 100 / 120 * 100 };
  return { start, end, cutoff: end, generatedBy: "Synthetic officer", organization: "SSU-USC",
    role: "President", councilTerm: "2026-2027", limits: [], filters,
    participation: { totals, trend: [], groups: { program: [], yearLevel: [], section: [],
      college: [{ label: "CAS", registered: 120, completed: 100, rate: totals.rate }] },
    details: [], catalog: [{ id: "synthetic", source: "events", title: "Synthetic event", date: start, completion: start, status: "Completed" }] } };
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
async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 900 } });
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const module = code => route.fulfill({ contentType: "text/javascript", body: code });
      if (url.pathname.endsWith("/auth-guard.js")) return module("globalThis.USC_AUTH_READY = Promise.resolve(true);document.documentElement.classList.remove('usc-officer-access-pending');");
      if (url.pathname.endsWith("/firebase-config.js")) return module("export const auth = { currentUser:{ getIdToken:async()=> 'synthetic-officer' } }; export const functions = {}; export const appCheck = null;");
      if (/\/(profile-manager|officer-rbac|admin-auth|nav-active)\.js$/.test(url.pathname)) return module("");
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/usc-admin/reports-analytics/reports-analytics.html");
    await page.getByText("83.33%", { exact: true }).first().waitFor();
    const links = await page.locator(".officer-module-nav a").allTextContents();
    assert(links.indexOf("Reports & Analytics") === links.indexOf("My O-Tracklists") - 1);
    await page.getByRole("button", { name: "Events & Participation", exact: true }).click();
    await page.getByRole("heading", { name: "Activities" }).waitFor();
    await page.getByLabel("Specific activity").selectOption("events/synthetic");
    await page.getByRole("button", { name: "Preview report" }).click();
    await page.getByRole("heading", { name: "Activities" }).waitFor();
    await page.setViewportSize({ width: 390, height: 840 });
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
