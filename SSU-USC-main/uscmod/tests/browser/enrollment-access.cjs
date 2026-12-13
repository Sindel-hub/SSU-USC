const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
const origin = "http://portal.test";
const enrollmentPath = "/dashboard/student-access.html";
const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript" };
const allowedPageScripts = new Set([
  "/dashboard/js/student-access.js", "/shared/auth-guard.js", "/shared/app-config.js"
]);

async function run() {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    let status = "unverified", schoolProvisioned = false, requiresEnrollmentForPortal = true, unavailable = false;
    let requests = 0;
    await page.route("**/*", async route => {
      const url = new URL(route.request().url()), pathname = url.pathname;
      const js = body => route.fulfill({ contentType: "text/javascript", body });
      if (url.hostname === "www.gstatic.com" && pathname.endsWith("/firebase-auth.js")) {
        return js(`export const onAuthStateChanged = (auth, listener) => {
          queueMicrotask(() => listener(auth.currentUser)); return () => {};
        }; export const signOut = async () => {};`);
      }
      if (url.hostname === "www.gstatic.com" && pathname.endsWith("/firebase-firestore.js")) {
        return js(`const profile = {
          role: "student", studentId: "001234", accountStatus: "approved", isActive: true,
          studentStanding: "active", schoolProvisioned: ${schoolProvisioned}, selfRegistered: ${!schoolProvisioned}, requiresEnrollmentForPortal: ${requiresEnrollmentForPortal}
        };
        export const doc = (db, ...parts) => parts[0];
        export const getDoc = async name => ({ exists: () => name === "users", data: () => profile });
        export const onSnapshot = () => () => {};`);
      }
      if (url.origin !== origin) return route.abort();
      if (pathname === "/firebase/firebase-config.js") {
        return js(`export const db = {}, appCheck = null, functions = null;
          export const auth = {currentUser: {uid: "synthetic", getIdToken: async () => "synthetic",
          getIdTokenResult: async () => ({claims:{email_verified:true}})}};`);
      }
      if (pathname === "/api/management") {
        const { action } = route.request().postDataJSON();
        if (action === "participationHistory") return route.fulfill({ json: { data: { rows: [], next: null } } });
        if (action === "participationQR") return route.fulfill({ json: { data: { payload: "ssu-qr:" + "t".repeat(43) } } });
        assert.ok(["enrollmentStatus", "enrollmentEvidenceSubmit"].includes(action), action);
        requests++;
        if (unavailable) return route.fulfill({ status: 503, json: {} });
        if (action === "enrollmentEvidenceSubmit") status = "pending";
        return route.fulfill({ json: { data: {
          status, portalAccess: status === "verified" || !requiresEnrollmentForPortal,
          term: { academicYear: "2026-2027", semester: "1", endDate: "2027-01-31" }
        } } });
      }
      if (/^\/(dashboard|complaint|voting)\/.*\.js$/.test(pathname) && !allowedPageScripts.has(pathname)) return js("");
      if (pathname === "/shared/profile-manager.js") return js("");
      const file = path.resolve(root, "." + pathname);
      if (!file.startsWith(root + path.sep)) return route.fulfill({ status: 404 });
      try {
        return await route.fulfill({ contentType: types[path.extname(file)] || "application/octet-stream", body: await readFile(file) });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });

    for (const entry of ["/dashboard/dashboard.html", "/dashboard/events.html", "/dashboard/tracklist.html", "/complaint/complaint.html"]) {
      await page.goto(origin + entry);
      await page.waitForURL(origin + enrollmentPath);
      await page.locator("#enrollmentUpload").waitFor({ state: "visible" });
      assert.equal(await page.locator("#enrollmentAttendance").isVisible(), false);
      assert.equal(await page.locator("#enrollmentDashboardLink").isVisible(), false);
    }
    const sample = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==", "base64");
    await page.locator('input[name="evidence"]').setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: sample });
    await page.getByRole("button", { name: "Submit enrollment form" }).click();
    await page.getByText("Your form is in the Enrollment Review queue", { exact: false }).waitFor();
    if (process.env.SSU_ENROLLMENT_SCREENSHOT) await page.screenshot({ path: process.env.SSU_ENROLLMENT_SCREENSHOT });

    status = "verified";
    await page.getByRole("button", { name: "Refresh status" }).click();
    await page.getByRole("link", { name: "Dashboard" }).click();
    await page.waitForURL(origin + "/dashboard/dashboard.html");
    await page.waitForFunction(() => Boolean(globalThis.USC_AUTH_READY));
    assert.equal(await page.evaluate(() => globalThis.USC_AUTH_READY), true);
    assert.equal(page.url(), origin + "/dashboard/dashboard.html");

    unavailable = true;
    await page.goto(origin + "/dashboard/events.html");
    await page.waitForURL(origin + enrollmentPath);
    await page.getByText("Status unavailable", { exact: true }).waitFor();
    assert.equal(await page.locator("#enrollmentAttendance").isVisible(), false);

    requiresEnrollmentForPortal = false;
    status = "unverified";
    const countBefore = requests;
    await page.goto(origin + "/dashboard/tracklist.html");
    await page.waitForFunction(() => Boolean(globalThis.USC_AUTH_READY));
    assert.equal(await page.evaluate(() => globalThis.USC_AUTH_READY), true);
    assert.equal(page.url(), origin + "/dashboard/tracklist.html");
    assert.equal(requests, countBefore);

    schoolProvisioned = true;
    await page.goto(origin + "/dashboard/events.html");
    await page.waitForFunction(() => Boolean(globalThis.USC_AUTH_READY));
    assert.equal(await page.evaluate(() => globalThis.USC_AUTH_READY), true);
    assert.equal(page.url(), origin + "/dashboard/events.html");
    assert.equal(requests, countBefore);
    console.log("Passed: direct student routes, enrollment submission and review, verified access, outage, existing registrations and school accounts.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
