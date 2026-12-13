const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");
const { historyFixture } = require("../helpers/officer-history-fixture.cjs");

const root = path.resolve(__dirname, "../..");
const origin = "http://portal.test";

async function run() {
  const fixture = historyFixture();
  await fixture.assign("first", "President");
  for (const kind of ["events", "programs"]) {
    fixture.records.set(kind + "/old", { title: "Synthetic archive", status: "Archived", officerArchived: true });
    fixture.records.set(kind + "/live", { title: "Synthetic completed", status: "Completed" });
    fixture.records.set(kind + "/unscheduled", { title: "Synthetic missing schedule", status: "Published" });
  }
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.exposeFunction("fixtureRows", kind => [...fixture.records.entries()]
      .filter(([key]) => key.split("/").length === 2 && key.startsWith(kind + "/"))
      .map(([key, entry]) => ({ ...entry, id: key.split("/")[1] })));
    await page.exposeFunction("fixtureDelete", data => fixture.h.officerModuleAction(fixture.req("first", {
      ...data, operationId: "browser-" + data.module,
    })));
    let kind = "events";
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      const script = body => route.fulfill({ contentType: "text/javascript", body });
      if (url.hostname === "www.gstatic.com" && url.pathname.endsWith("firebase-firestore.js")) return script(`
        export const collection = (db, kind) => ({kind});
        export const where = (field, op, expected) => ({field, expected});
        export const query = (ref, filter) => ({...ref, filter});
        export async function getDocs({kind, filter}) {
          const rows = await globalThis.fixtureRows(kind);
          return {docs: rows.filter(row => row[filter.field] === filter.expected)
            .map(row => ({id: row.id, data: () => row}))};
        }`);
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/firebase/firebase-config.js") return script("export const db = {};");
      if (url.pathname === "/shared/officer-activity-client.js") return script("export const trackedOfficerAction = data => globalThis.fixtureDelete(data);");
      if (url.pathname === "/shared/module-analytics.js") return script("export function openActivityAnalytics() {}");
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: `
        <link rel="stylesheet" href="/shared/engagement-analytics.css">
        <link rel="stylesheet" href="/usc-admin/overview/css/overview-unified.css">
        <header></header><div class="general-analytics-grid"><main class="overview-activity-chart"></main></div>
        <script type="module">
          import { mountArchivedActivities } from "/shared/archived-activities.js";
          import { mountEngagementAnalytics } from "/shared/engagement-analytics.js";
          const kind = ${JSON.stringify(kind)};
          mountArchivedActivities(document.querySelector("header"), document.body, kind, () => true);
          const chart = mountEngagementAnalytics(document.querySelector("main"), { kind, chartOnly: true, canGenerate: () => true });
          chart.update(await globalThis.fixtureRows(kind), new Map());
        </script>`
      });
      const file = path.resolve(root, "." + url.pathname);
      if (!file.startsWith(root + path.sep)) return route.abort();
      return route.fulfill({ contentType: url.pathname.endsWith(".css") ? "text/css" : "text/javascript", body: await fs.readFile(file) });
    });

    for (kind of ["events", "programs"]) {
      await page.goto(origin);
      await page.getByRole("button", { name: /Completed 1 100%/ }).waitFor();
      assert.equal(await page.locator(".engagement-legend [data-status='Unscheduled']").count(), 0);
      assert.equal(await page.locator("main [data-total]").count(), 0);
      assert.equal(await page.locator(".engagement-chart-panel").evaluate(node => getComputedStyle(node).display), "flex");
      assert.equal(await page.locator(".engagement-chart-panel h3").evaluate(node => getComputedStyle(node).fontSize), "15px");
      assert.equal(await page.locator(".engagement-feed-state").isHidden(), true);
      assert.equal(await page.locator(".engagement-feed-state").textContent(), "");
      await page.getByRole("button", { name: "View Detailed Analytics" }).click();
      await page.getByRole("dialog").locator("[data-report-items]").getByText("Synthetic completed", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: /Completed 1 100%/ }).click();
      await page.getByRole("dialog").locator("[data-report-items]").getByText("Synthetic completed", { exact: true }).waitFor();
      await page.keyboard.press("Escape");

      const title = kind === "events" ? "Archived Events" : "Archived Programs";
      await page.getByRole("button", { name: title }).click();
      const archive = page.getByRole("dialog", { name: title });
      const remove = archive.getByRole("button", { name: "Delete Synthetic archive permanently" });
      await remove.waitFor();
      assert.equal(await archive.getByText("Synthetic completed").count(), 0);
      if (process.env.SSU_ARCHIVE_CAPTURE && kind === "events") await page.screenshot({ path: process.env.SSU_ARCHIVE_CAPTURE });
      page.once("dialog", dialog => dialog.dismiss());
      await remove.click();
      assert(fixture.records.has(kind + "/old"));
      page.once("dialog", dialog => dialog.accept());
      await remove.click();
      await archive.getByText(/No archived .* remain/).waitFor();
      assert(!fixture.records.has(kind + "/old"));
      assert(fixture.records.has(kind + "/live"));
    }
    console.log("PASS chart counts, omitted Unscheduled segment, drill-down, archive dialogs, cancellation and authorized deletion in both modes.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
