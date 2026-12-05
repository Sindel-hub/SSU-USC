const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
const captures = process.env.SSU_LOADING_CAPTURE_DIR;
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript" };
const server = http.createServer((request, response) => {
  const file = path.resolve(root, "." + new URL(request.url, "http://localhost").pathname);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(response);
});

const firestore = `
  export const collection = (_, name) => name;
  export const query = (source) => source;
  export const doc = () => "";
  export const getDoc = async () => ({exists: () => false});
  export const limit = () => null, orderBy = () => null, where = () => null;
  export function onSnapshot(source, next) {
    next({docs: source === "complaints" ? [{id: "a"}, {id: "b"}] : []});
    return () => {};
  }`;

const managementClient = `
  export async function hostedManagementCall(action, options) {
    if (action === "enrollmentStatus") return {status: "unverified"};
    if (action !== "participationHistory") throw Error("Unexpected call: " + action);
    if (location.search === "?offline") throw Error("Synthetic outage");
    return options.after
      ? {rows: [{source: "events", eventId: "d", status: "Completed"}, {source: "programs", eventId: "p", status: globalThis.programAttended ? "Completed" : "Absent"}]}
      : {rows: [
          {source: "events", eventId: "a", status: "Completed"},
          {source: "events", eventId: "b", status: "Checked In"},
          {source: "events", eventId: "c", status: "Absent"},
        ], next: "next"};
  }`;

async function run() {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
  try {
    const context = await browser.newContext({viewport: {width: 1440, height: 920}});
    await context.addInitScript(() => {
      globalThis.USC_AUTH_READY = Promise.resolve(true);
      sessionStorage.setItem("activeSession", "true");
      sessionStorage.setItem("studentProfile", JSON.stringify({uid: "synthetic", fullName: "Synthetic Student"}));
    });
    let runDashboard = false;
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      const respond = body => route.fulfill({contentType: "text/javascript", body});
      if (url.hostname === "www.gstatic.com" && url.pathname.endsWith("/firebase-firestore.js")) return respond(firestore);
      if (url.hostname === "www.gstatic.com" && url.pathname.endsWith("/firebase-auth.js")) return respond("export const signOut = async () => {};");
      if (url.origin !== base) return route.abort();
      if (!runDashboard && /\.(?:js|mjs)$/.test(url.pathname)) return respond("");
      if (url.pathname === "/firebase/firebase-config.js") return respond('export const auth = {currentUser: {uid: "synthetic"}}, db = {};');
      if (url.pathname === "/shared/hosted-management-client.js") return respond(managementClient);
      if (url.pathname === "/shared/security-client.js") return respond("export const callSecure = async () => ({}), hydrateMediaImages = async () => {}, resolveMediaUrl = async value => value;");
      if (/auth-guard|profile-manager\.js|notifications\.js/.test(url.pathname)) return respond("");
      return route.continue();
    });

    const page = await context.newPage();
    for (const [name, route, shell] of [
      ["bulletin", "/usc-admin/announcements/announcements.html", ".top-nav"],
      ["needs-assessment", "/usc-admin/needs-assessment/needs-assessment.html", ".top-nav"],
      ["complaints", "/usc-admin/complaints/complaints.html", ".top-nav"],
      ["student-events", "/dashboard/events.html", ".student-module-toolbar"]
    ]) {
      await page.goto(base + route);
      const loader = page.locator("[data-module-loader]");
      assert.equal(await loader.isVisible(), true, name);
      assert.equal(await page.locator(shell).isVisible(), true, name);
      const pending = await loader.evaluate(el => ({
        background: getComputedStyle(el.parentElement).backgroundColor,
        visibleChildren: [...el.parentElement.children].filter(child => child !== el && child.getClientRects().length).length
      }));
      assert.deepEqual(pending, {background: "rgb(255, 255, 255)", visibleChildren: 0}, name);
      if (captures) await page.screenshot({path: path.join(captures, name + "-loading.png")});
      await loader.evaluate(el => { el.hidden = true; });
      const contentRestored = await loader.evaluate(el => [...el.parentElement.children]
        .some(child => child !== el && child.getClientRects().length));
      assert.equal(contentRestored, true, name);
    }

    runDashboard = true;
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({width, height: 920});
      await page.goto(base + "/dashboard/dashboard.html");
      const cards = page.locator("#tracklistSection a");
      await page.waitForFunction(() => document.getElementById("overviewEventParticipation").textContent === "2 / 4");
      assert.deepEqual(await cards.locator("strong").allTextContents(), ["02", "0 / 1", "2 / 4"]);
      assert.equal(await page.locator("[data-module-loader]").isVisible(), false);
      assert.equal(await cards.evaluateAll(links => links.every(link =>
        link.getBoundingClientRect().width > 0 && link.scrollWidth <= link.clientWidth)), true);
      if (captures && width !== 320) await page.locator("#tracklistSection")
        .screenshot({path: path.join(captures, "dashboard-tracklist-" + width + ".png")});
    }
    await page.evaluate(() => {
      globalThis.programAttended = true;
      window.dispatchEvent(new CustomEvent("usc-attendance-changed"));
    });
    await page.waitForFunction(() => document.getElementById("overviewProgramParticipation").textContent === "1 / 1");
    await Promise.all([page.waitForURL("**/dashboard/tracklist.html"), page.locator("#tracklistSection a").first().click()]);
    await page.goto(base + "/dashboard/dashboard.html?offline");
    await page.getByText("Unavailable", {exact: true}).first().waitFor();
    assert.deepEqual(await page.locator("#tracklistSection strong").allTextContents(), ["02", "Unavailable", "Unavailable"]);
    assert.equal(await page.locator("[data-module-loader]").isVisible(), false);
    console.log("PASS: four loading panels, restored content, paginated dashboard totals, responsive cards, and unavailable attendance.");
  } finally {
    await browser.close();
    server.close();
  }
}
run().catch(error => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
