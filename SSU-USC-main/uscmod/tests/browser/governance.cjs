// Real governance pages and HTTP handlers with local synthetic users and records.
const { chromium } = require(process.env.USC_PLAYWRIGHT_MODULE || "playwright");
const { createServer } = require("node:http");
const { readFile, mkdir } = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createManagementHTTPHandler } = require("../../server/http.cjs");
const { governanceFixture } = require("../helpers/governance-fixture.cjs");
const { PDFDocument } = require("../../vendor/pdf-lib/pdf-lib-1.17.1.min.js");

const root = path.resolve(__dirname, "../..");
const chartPath = "/usc-admin/organizational-chart/organizational-chart.html";
const personalPath = "/usc-admin/officer-tracklist/officer-tracklist.html";
const studentPath = "/dashboard/organizational-chart.html";
const contentTypes = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const firebase = 'export const auth={currentUser:{uid:globalThis.TEST_UID,getIdToken:async()=>globalThis.TEST_UID}},db={},appCheck=null,functions={};';
const firestore = `
  const get = async path => (await fetch('/__fixture?path='+encodeURIComponent(path))).json();
  const snap = data => ({exists:()=>Boolean(data),data:()=>data});
  export const doc = (_, ...parts) => parts.join('/');
  export const getDoc = async ref => snap(await get(ref));
  export const onSnapshot = (ref, next) => { getDoc(ref).then(next); return ()=>{}; };
  export const setDoc = async () => {};
  export const serverTimestamp = () => new Date();
`;

async function main() {
  const f = await governanceFixture();
  const { president, secretary, pio, rep } = f;
  Object.assign(f.records.get("users/operator"), { fullName: "Legacy President", officePosition: "President" });
  await f.adminAuth.createUser({ uid: "operator", email: "operator@example.invalid" });
  f.records.set("events/assembly", { status: "Completed", title: "Student Leadership Summit",
    venue: "Training Hall", description: "Council leadership workshops and student consultations. ".repeat(32),
    eventDate: "2026-11-21", startTime: "08:00", endTime: "11:30" });
  f.records.set("events/unconfirmed", { status: "Published", title: "Past activity awaiting completion",
    eventDate: "2026-11-20", startTime: "08:00", endTime: "09:00", timeOutClosesAtMs: f.now - 5000 });
  f.records.set("events/assembly/registrations/synthetic-registration", {
    status: "Completed", timeInAtMs: f.now - 60000, timeOutAtMs: f.now,
  });

  let base;
  const api = createManagementHTTPHandler({
    hosted: false, log: () => {},
    getRuntime: () => ({
      settings: { allowedOrigins: new Set([base]), enforceAppCheck: false },
      handlers: { ...f.governance, ...f.history.handlers },
      verifyIdToken: async uid => {
        const profile = f.records.get("users/" + uid);
        if (!profile) throw Error("Unknown fixture user");
        return { uid, role: profile.role, email_verified: true, auth_time: f.now / 1000 };
      },
    }),
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, base);
    if (url.pathname === "/api/management") return api(req, res);
    function send(type, value) { res.setHeader("Content-Type", type); res.end(value); }
    if (url.pathname === "/__fixture") {
      const target = url.searchParams.get("path");
      const data = /^(users\/|organization_chart\/current$)/.test(target) ? f.records.get(target) : null;
      return send("application/json", JSON.stringify(data || null));
    }
    if (url.pathname === "/firebase/firebase-config.js") return send("text/javascript", firebase);
    const file = path.resolve(root, "." + url.pathname);
    if (!file.startsWith(root + path.sep)) return res.writeHead(404).end();
    try {
      let data = await readFile(file);
      const extension = path.extname(file);
      if (extension === ".html") data = data.toString()
        .replace(/<script[^>]*src="[^"]*(?:auth-guard|app-config|nav-active|admin-(?:only-)?auth|officer-rbac|profile-manager|notifications|student-shell|student-sidebar)[^"]*"[^>]*><\/script>/g, "")
        .replaceAll("usc-officer-access-pending", "usc-officer-access-ready");
      return send(contentTypes[extension] || "application/octet-stream", data);
    } catch (error) {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  f.records.get("events/assembly").imageUrl = base + "/usc-admin/shared/assets/SSUlogo.webp";
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.USC_CHROMIUM_PATH || "/usr/bin/chromium",
      args: ["--no-sandbox"] });
    const errors = [];
    async function open(uid, url, width = 1440) {
      const page = await browser.newPage({ viewport: { width, height: 1050 }, acceptDownloads: true });
      page.setDefaultTimeout(9000);
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(uid => {
        window.TEST_UID = uid;
        window.USC_AUTH_READY = Promise.resolve(true);
        if (uid === "admin") sessionStorage.setItem("studentProfile", JSON.stringify({ uid, role: "admin" }));
      }, uid);
      await page.route("**/*", route => {
        const url = route.request().url();
        if (url.startsWith("https://www.gstatic.com/")) return route.fulfill({ contentType: "text/javascript", body: firestore });
        if (!url.startsWith(base + "/")) return route.abort();
        return route.continue();
      });
      await page.goto(base + url);
      return page;
    }
    const topDialog = page => page.locator(".gov-dialog[open]").last();
    const click = (container, name) => container.getByRole("button", { name, exact: true }).click();
    const close = page => click(topDialog(page), "Close");
    const fill = async (page, values) => {
      for (const [name, value] of Object.entries(values)) await topDialog(page).getByLabel(name, { exact: true }).fill(value);
    };
    const find = (page, title) => page.locator(".gov-row").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
    const resultDir = process.env.USC_GOVERNANCE_ARTIFACTS;
    if (resultDir) await mkdir(resultDir, { recursive: true });
    const capture = async (page, filename) => {
      if (resultDir) await page.screenshot({ path: path.join(resultDir, filename) });
    };

    const secretaryPage = await open(secretary, chartPath);
    const syntheticChart = await secretaryPage.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 550;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#f2f8ff";
      ctx.fillRect(0, 0, 1280, 550);
      ctx.textAlign = "center";
      ctx.font = "22px sans-serif";
      ctx.fillStyle = "#56738e";
      ctx.fillText("ILLUSTRATIVE REVIEW DATA", 640, 100);
      ctx.strokeStyle = "#a6c2df";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(640, 250);
      ctx.lineTo(640, 330);
      ctx.moveTo(280, 330);
      ctx.lineTo(1000, 330);
      for (const x of [280, 640, 1000]) { ctx.moveTo(x, 330); ctx.lineTo(x, 375); }
      ctx.stroke();
      for (const [x, y, title] of [[640, 163, "President"], [280, 375, "Executive Secretary"],
        [640, 375, "Public Information Officer"], [1000, 375, "USC Representative"]]) {
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.roundRect(x - 155, y, 310, 85, 14);
        ctx.fill();
        ctx.stroke();
        ctx.font = "bold 22px sans-serif";
        ctx.fillStyle = "#215d96";
        ctx.fillText(title, x, y + 49);
      }
      return canvas.toDataURL("image/webp");
    });
    f.records.set("organization_chart/current", { imageData: syntheticChart });
    await secretaryPage.reload();
    await secretaryPage.locator("[data-org-image]").waitFor({ state: "visible" });
    assert.ok(await secretaryPage.locator("[data-org-update]").isHidden());
    await click(secretaryPage, "Create meeting");
    await fill(secretaryPage, { "Meeting title": "November council meeting", Date: "2026-11-21", "Start time": "08:00", Venue: "Training Hall" });
    await topDialog(secretaryPage).getByRole("heading", { name: "Council Officers" }).waitFor();
    await topDialog(secretaryPage).getByText("5 officers", { exact: true }).waitFor();
    const roster = topDialog(secretaryPage).getByRole("region", { name: "Council officer roster" });
    assert.deepEqual(await roster.getByRole("columnheader").allTextContents(), ["Officer Name", "Position"]);
    assert.deepEqual(await roster.locator("tbody tr").first().getByRole("cell").allTextContents(),
      ["Synthetic first", "President"]);
    assert.ok(await roster.evaluate(node => getComputedStyle(node).overflowY === "auto"));
    const submit = topDialog(secretaryPage).getByRole("button", { name: "Create Meeting", exact: true });
    assert.ok(await submit.evaluate(node => {
      const footer = node.parentElement.getBoundingClientRect();
      return Math.abs(footer.right - node.getBoundingClientRect().right) < 2;
    }));
    assert.equal(await topDialog(secretaryPage).getByRole("checkbox").count(), 0);
    assert.equal(await topDialog(secretaryPage).getByLabel("Meeting type").count(), 0);
    for (const width of [1440, 390]) {
      await secretaryPage.setViewportSize({ width, height: 1050 });
      await capture(secretaryPage, width === 390 ? "meeting-roster-mobile.png" : "meeting-roster.png");
    }
    await secretaryPage.setViewportSize({ width: 1440, height: 1050 });
    await click(topDialog(secretaryPage), "Create Meeting");
    await topDialog(secretaryPage).waitFor({ state: "hidden" }).catch(async error => {
      const message = await topDialog(secretaryPage).locator(".gov-status").textContent();
      throw new Error(`Meeting creation dialog remained open: ${message}`, { cause: error });
    });
    await click(secretaryPage, "November council meeting");
    await click(topDialog(secretaryPage), "Open session");
    await click(secretaryPage, "November council meeting");
    await click(topDialog(secretaryPage), "Open QR scanner");
    await topDialog(secretaryPage).getByLabel("QR scanner input").fill("invalid-code");
    await click(topDialog(secretaryPage), "Verify officer");
    await topDialog(secretaryPage).getByText("Invalid or unrecognized QR code.").waitFor();
    await secretaryPage.addScriptTag({ url: base + "/vendor/qr/qrcode.js" });
    await secretaryPage.evaluate(payload => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
        const qr = globalThis.qrcode(0, "M");
        qr.addData(payload);
        qr.make();
        const canvas = document.createElement("canvas");
        const offset = 4, pixel = 12, count = qr.getModuleCount();
        canvas.width = canvas.height = (count + 2 * offset) * pixel;
        const ctx = canvas.getContext("2d");
        const stream = canvas.captureStream(10);
        const paint = () => {
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.fillStyle = "#000";
          for (let row = 0; row < count; row++) for (let col = 0; col < count; col++)
            if (qr.isDark(row, col)) ctx.fillRect((col + offset) * pixel, (row + offset) * pixel, pixel, pixel);
        };
        paint();
        const timer = setInterval(() => {
          if (stream.getTracks().every(track => track.readyState === "ended")) clearInterval(timer);
          else paint();
        }, 100);
        return stream;
      } });
    }, f.studentQr[president]);
    await click(topDialog(secretaryPage), "Start camera");
    await topDialog(secretaryPage).getByText("Synthetic first", { exact: true }).waitFor({ state: "visible" });
    await click(topDialog(secretaryPage), "Confirm attendance");
    await topDialog(secretaryPage).getByText(/Attendance recorded/).waitFor({ state: "visible" });
    await capture(secretaryPage, "officer-scanner.png");
    await close(secretaryPage);
    await click(topDialog(secretaryPage), "Close session");

    for (const officer of ["Synthetic second", "Synthetic representative", "Synthetic other", "Synthetic another-rep"]) {
      await click(secretaryPage, "November council meeting");
      const rosterRow = topDialog(secretaryPage).getByRole("row").filter({ hasText: officer });
      await click(rosterRow, "Verify absence");
      await fill(secretaryPage, { "Private verification note": "Confidential test note." });
      await click(topDialog(secretaryPage), "Save verification");
      await secretaryPage.waitForFunction(() => !document.querySelector(".gov-dialog[open]"));
    }
    await click(secretaryPage, "November council meeting");
    await click(topDialog(secretaryPage), "Submit for approval");

    await secretaryPage.getByRole("tab", { name: "Council Accomplishments" }).click();
    await click(secretaryPage, "Prepare council report");
    const councilForm = topDialog(secretaryPage);
    await councilForm.getByLabel("Supporting PDF (optional and private)").waitFor();
    assert.deepEqual(await councilForm.locator(".gov-form [name]").evaluateAll(fields => fields.map(field => field.name)),
      ["event", "outcome", "upload"]);
    assert.equal(await councilForm.locator("select").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
    assert.deepEqual(await councilForm.locator("select option").evaluateAll(options => options.map(option => option.value)),
      ["", "events/assembly"]);
    await capture(secretaryPage, "council-accomplishment-form.png");
    await topDialog(secretaryPage).getByLabel("Completed event or program").selectOption("events/assembly");
    await fill(secretaryPage, { "Actual outcome": "The council delivered three leadership workshops." });
    await click(topDialog(secretaryPage), "Save draft");
    await click(secretaryPage, "Prepare council report");
    const emptyCouncilForm = topDialog(secretaryPage);
    await emptyCouncilForm.locator("select option").getByText("No completed activities available", { exact: true }).waitFor({ state: "attached" });
    assert(await emptyCouncilForm.getByRole("button", { name: "Save draft" }).isDisabled());
    await close(secretaryPage);
    await click(find(secretaryPage, "Student Leadership Summit"), "Review details");
    await click(topDialog(secretaryPage), "Edit draft");
    assert.equal(await topDialog(secretaryPage).locator("select").inputValue(), "events/assembly");
    await close(secretaryPage);
    await click(find(secretaryPage, "Student Leadership Summit"), "Review details");
    await click(topDialog(secretaryPage), "Submit for approval");

    await secretaryPage.getByRole("tab", { name: "Governance Documents" }).click();
    await click(secretaryPage, "Upload governance document");
    await fill(secretaryPage, { Title: "November Council Minutes", Date: "2026-11-21",
      "Description for publication": "The approved minutes record the council agenda.", "Reference number": "USC-MIN-11" });
    await topDialog(secretaryPage).getByLabel("Document category").selectOption("Meeting Minutes");
    const file = await PDFDocument.create();
    file.addPage();
    const pdf = Buffer.from(await file.save());
    await topDialog(secretaryPage).getByLabel("Official PDF").setInputFiles({
      name: "council-minutes.pdf", mimeType: "application/pdf", buffer: pdf,
    });
    await click(topDialog(secretaryPage), "Save draft");
    await click(find(secretaryPage, "November Council Minutes"), "Review details");
    await click(topDialog(secretaryPage), "Submit for approval");

    const representativePage = await open(rep, personalPath);
    await representativePage.locator("#myOfficerQR svg").waitFor();
    assert.equal(await representativePage.locator("[data-qr-retry]").isVisible(), false);
    await capture(representativePage, "officer-tracklist.png");
    await click(representativePage, "Expand QR Code");
    await representativePage.locator("#expandedOfficerQR[open] .participation-qr svg").waitFor();
    const qrDownload = representativePage.waitForEvent("download");
    await click(representativePage.locator("#expandedOfficerQR"), "Download QR Code");
    assert.equal((await qrDownload).suggestedFilename(), "my-officer-qr.png");
    await capture(representativePage, "officer-personal-qr.png");
    await click(representativePage.locator("#expandedOfficerQR"), "Close QR code");
    assert.equal(await representativePage.getByRole("button", { name: /Generate.*Report/ }).count(), 0);
    const legacyPage = await open("operator", personalPath);
    await legacyPage.locator("#myOfficerQR svg").waitFor();
    await legacyPage.getByText(/A verified appointment is required to scan/).waitFor();
    await legacyPage.getByRole("tabpanel", { name: "My Attendance" }).getByText(/Ask a system administrator to verify your term in Officer Management/).waitFor();
    assert.equal(await legacyPage.getByRole("button", { name: "Submit accomplishment" }).count(), 0);
    await legacyPage.close();
    assert.equal(await representativePage.getByRole("heading", { name: "My Accomplishments" }).count(), 0);
    assert.match(await representativePage.locator("[data-meeting-attendance]").innerText(), /^\d+ \/ \d+$/);

    const presidentPage = await open(president, chartPath);
    await presidentPage.locator("[data-org-image]").waitFor();
    assert.ok(await presidentPage.locator("[data-org-update]").isHidden());
    const workspace = presidentPage.locator("[data-governance-workspace]");
    assert.equal(await workspace.getByRole("tab").count(), 4);
    assert.equal(await workspace.getByLabel("Council term").count(), 0);
    assert.equal(await workspace.getByLabel("Meeting type").count(), 0);
    assert.deepEqual(await workspace.getByRole("columnheader").allTextContents(),
      ["Meeting", "Date", "Expected", "Attended", "Attendance Rate", "Approval Status"]);
    const attendancePanel = workspace.getByRole("tabpanel", { name: "Officer Attendance" });
    const controls = await attendancePanel.locator(".gov-filter").evaluate(group => {
      const [month, approval] = [...group.querySelectorAll("select")];
      const label = getComputedStyle(month.closest("label"));
      const value = getComputedStyle(month);
      const heading = getComputedStyle(group.parentElement.querySelector("th"));
      return {
        aligned: month.getBoundingClientRect().y === approval.getBoundingClientRect().y,
        width: month.getBoundingClientRect().width, filterWidth: group.getBoundingClientRect().width,
        labelSize: parseFloat(label.fontSize), valueSize: parseFloat(value.fontSize),
        labelWeight: label.fontWeight, valueWeight: value.fontWeight,
        headerTransform: heading.textTransform, headerWeight: heading.fontWeight,
      };
    });
    assert(controls.aligned && controls.width < controls.filterWidth / 2);
    assert(controls.valueSize < controls.labelSize);
    assert.equal(controls.labelWeight, "500");
    assert.equal(controls.valueWeight, "400");
    assert.equal(controls.headerTransform, "none");
    assert.equal(controls.headerWeight, "500");
    await attendancePanel.getByLabel("Approval status").selectOption("review");
    await presidentPage.setViewportSize({ width: 390, height: 950 });
    assert(await attendancePanel.locator(".gov-table-wrap").first().evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await workspace.evaluate(node => node.scrollIntoView({ block: "start" }));
    await capture(presidentPage, "governance-attendance-mobile.png");
    await presidentPage.setViewportSize({ width: 1440, height: 1050 });
    await click(presidentPage, "November council meeting");
    await click(topDialog(presidentPage), "Approve summary");
    await presidentPage.waitForFunction(() => !document.querySelector(".gov-dialog[open]"));
    await attendancePanel.getByLabel("Approval status").selectOption("approved");
    await attendancePanel.getByRole("heading", { name: "Attendance Summary by Officer" }).waitFor();
    assert.equal(await attendancePanel.getByRole("columnheader", { name: "Notified absences" }).count(), 0);
    await workspace.evaluate(node => node.scrollIntoView({ block: "start" }));
    await capture(presidentPage, "president-meeting-history.png");
    const previousMeeting = [...f.records.entries()].find(([key, row]) => key.startsWith("governance_meetings/") && row.title === "November council meeting")[1];
    f.records.set("officer_assignments/historical", { administration: "2025-2026", status: "completed" });
    f.records.set("governance_meetings/earlier-fixture", {
      ...previousMeeting, title: "Earlier council meeting", term: "2025-2026", date: "2025-11-21",
    });
    await presidentPage.reload();
    await attendancePanel.getByLabel("Reporting month").focus();
    await attendancePanel.getByLabel("Reporting month").selectOption("2025-2026|2025-11");
    await attendancePanel.getByRole("button", { name: "Earlier council meeting" }).waitFor();
    await attendancePanel.getByLabel("Reporting month").selectOption("");
    for (const title of ["Student Leadership Summit", "November Council Minutes"]) {
      await presidentPage.getByRole("tab", { name: title.includes("Minutes") ? "Governance Documents" : "Council Accomplishments" }).click();
      await click(find(presidentPage, title), "Review details");
      await click(topDialog(presidentPage), "Approve");
    }
    const studentPage = await open("student", studentPath);
    await click(studentPage, "View governance documents");
    await topDialog(studentPage).getByText("No published records match this view.").waitFor();
    await close(studentPage);

    const publisherPage = await open(pio, chartPath);
    await publisherPage.locator("[data-org-update]").waitFor({ state: "visible" });
    const november = page => page.locator("article.gov-publication-month").filter({
      has: page.getByRole("heading", { name: "November 2026", exact: true }),
    });
    await click(november(publisherPage), "Preview monthly attendance");
    await topDialog(publisherPage).getByText("In Progress", { exact: true }).waitFor();
    assert.equal(await topDialog(publisherPage).getByRole("button", { name: "Publish monthly attendance" }).count(), 0);
    assert.doesNotMatch(await topDialog(publisherPage).innerText(), /Confidential test note/);
    await close(publisherPage);
    f.advance(Date.parse("2026-12-01T00:00:00+08:00") - f.now);
    await publisherPage.reload();
    await click(november(publisherPage), "Preview monthly attendance");
    await capture(publisherPage, "pio-monthly-preview.png");
    await click(topDialog(publisherPage), "Publish monthly attendance");
    for (const title of ["Student Leadership Summit", "November Council Minutes"]) {
      await publisherPage.getByRole("tab", { name: title.includes("Minutes") ? "Governance Documents" : "Council Accomplishments" }).click();
      await click(find(publisherPage, title), "Preview record");
      await click(topDialog(publisherPage), "Publish record");
    }
    await publisherPage.getByText("0 ready to publish").waitFor();
    await publisherPage.getByRole("tab", { name: "Council Accomplishments" }).click();
    const accomplishments = publisherPage.getByRole("tabpanel", { name: "Council Accomplishments" });
    await accomplishments.getByLabel("Publication status").selectOption("unpublished");
    await accomplishments.getByText("No accomplishments match these filters.").waitFor();
    await accomplishments.getByLabel("Publication status").selectOption("published");
    await accomplishments.getByText("Student Leadership Summit", { exact: true }).waitFor();
    await capture(publisherPage, "governance-accomplishments.png");

    await representativePage.reload();
    await representativePage.getByRole("button", { name: /Recorded Activities/ }).click();
    await representativePage.getByRole("heading", { name: "Activities by Module" }).waitFor();
    await representativePage.getByRole("columnheader", { name: "Activity", exact: true }).waitFor();
    await representativePage.setViewportSize({ width: 390, height: 900 });
    assert(await representativePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await capture(representativePage, "activity-history-mobile.png");
    await representativePage.setViewportSize({ width: 1440, height: 1050 });
    await representativePage.getByRole("button", { name: /Activities This Month/ }).click();
    await representativePage.getByRole("tab", { name: "My Attendance" }).click();
    await representativePage.getByLabel("Reporting period").selectOption("2026-11");
    await representativePage.getByText("Attendance Rate", { exact: true }).waitFor();
    await capture(representativePage, "officer-monthly-attendance.png");
    await click(representativePage.getByRole("row").filter({ hasText: "November council meeting" }), "Request correction");
    await fill(representativePage, { Reason: "A correction was requested in the browser fixture." });
    await click(topDialog(representativePage), "Save");
    await representativePage.getByRole("tab", { name: "Correction Requests" }).click();
    await representativePage.getByText(/A correction was requested in the browser fixture/).waitFor();
    await presidentPage.reload();
    await presidentPage.getByRole("tab", { name: "Correction Requests" }).click();
    await click(presidentPage, "Review correction");
    await click(topDialog(presidentPage), "Approve correction");
    await topDialog(presidentPage).getByLabel("Corrected status").selectOption("Present");
    await fill(presidentPage, { Reason: "Verified in the fixture." });
    await click(topDialog(presidentPage), "Save");
    await presidentPage.waitForFunction(() => !document.querySelector(".gov-dialog[open]"));
    await presidentPage.getByLabel("Request status").selectOption("approved");
    await click(presidentPage, "View correction");
    await topDialog(presidentPage).getByText("Corrected status · Present", { exact: true }).waitFor();
    assert.equal(await topDialog(presidentPage).getByRole("button", { name: "Approve correction" }).count(), 0);
    await close(presidentPage);
    await publisherPage.reload();
    await click(november(publisherPage), "Preview monthly attendance");
    await topDialog(publisherPage).getByText("Revision Required", { exact: true }).waitFor();
    await click(topDialog(publisherPage), "Republish monthly attendance");
    await topDialog(publisherPage).waitFor({ state: "hidden" });
    await publisherPage.getByRole("heading", { name: "Attendance Publication History" }).waitFor();
    await click(publisherPage, "View November 2026 publication history");
    await click(topDialog(publisherPage), "View revision 1");
    await topDialog(publisherPage).getByText("20%", { exact: true }).first().waitFor();
    await close(publisherPage);
    await publisherPage.getByText("0 ready to publish").waitFor();
    await publisherPage.locator(".governance-module").evaluate(node => { node.scrollTop = 0; });
    await capture(publisherPage, "governance-header.png");
    await publisherPage.locator("[data-governance-workspace]").scrollIntoViewIfNeeded();
    await capture(publisherPage, "pio-workspace.png");

    await studentPage.reload();
    await click(studentPage, "View council accomplishments");
    await click(topDialog(studentPage), "View details");
    const showcase = topDialog(studentPage);
    await showcase.getByText("Published Council Accomplishment", { exact: true }).waitFor();
    assert.equal(await showcase.locator(".gov-showcase-stat").count(), 3);
    await studentPage.waitForFunction(() => document.querySelector(".gov-showcase-media img")?.naturalWidth > 0);
    assert(await showcase.locator(".gov-showcase-main").evaluate(node => {
      const media = node.querySelector(".gov-showcase-media");
      const description = node.querySelector(".gov-showcase-description");
      const original = description.textContent;
      const heights = [media.offsetHeight, description.offsetHeight];
      description.textContent = "A short description.";
      const stable = heights[0] === media.offsetHeight && heights[1] === description.offsetHeight;
      description.textContent = original;
      return stable;
    }));
    assert.equal(await showcase.locator(".gov-showcase-description").evaluate(node => node.scrollHeight > node.clientHeight), true);
    assert.equal(await showcase.locator(".gov-showcase-outcome").evaluate(node => getComputedStyle(node).overflowY), "visible");
    assert.equal(await showcase.getByText(/read more|show less|supporting pdf/i).count(), 0);
    await capture(studentPage, "council-accomplishment-showcase.png");
    await studentPage.setViewportSize({ width: 390, height: 900 });
    assert(await showcase.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await capture(studentPage, "council-accomplishment-showcase-mobile.png");
    await studentPage.setViewportSize({ width: 1440, height: 1050 });
    await close(studentPage);
    await close(studentPage);
    await click(studentPage, "View governance documents");
    await topDialog(studentPage).getByLabel("Search by title or reference").fill("USC-MIN-11");
    await topDialog(studentPage).getByLabel("Document category").selectOption("Council Resolutions");
    await topDialog(studentPage).getByText("No published records match this view.").waitFor();
    await topDialog(studentPage).getByLabel("Document category").selectOption("Meeting Minutes");
    await click(topDialog(studentPage), "View details");
    await click(topDialog(studentPage), "Load PDF");
    const download = studentPage.waitForEvent("download");
    await topDialog(studentPage).getByRole("link", { name: "Download PDF" }).click();
    const saved = await download;
    assert.equal(saved.suggestedFilename(), "council-minutes.pdf");
    assert.deepEqual(await readFile(await saved.path()), pdf);
    assert.match(await topDialog(studentPage).getByRole("link", { name: "View PDF" }).getAttribute("href"), /^blob:/);
    await capture(studentPage, "student-document.png");
    await close(studentPage);
    await close(studentPage);
    assert.equal(await studentPage.locator("[data-governance-public] .gov-card").count(), 3);
    assert.equal(await publisherPage.locator("[data-governance-public] .gov-card").count(), 3);
    await click(studentPage, "View officer attendance");
    await topDialog(studentPage).getByRole("cell", { name: "Synthetic first" }).waitFor();
    assert.doesNotMatch(await topDialog(studentPage).innerText(), /Confidential|private note|Included meeting records|Required meetings|Notified absences|November council meeting/i);
    await topDialog(studentPage).getByLabel("Reporting period").selectOption("2026-11");
    await topDialog(studentPage).getByText(/Reporting cutoff/).waitFor();
    await topDialog(studentPage).getByText("40%", { exact: true }).first().waitFor();
    await capture(studentPage, "student-monthly-attendance.png");
    await studentPage.setViewportSize({ width: 390, height: 900 });
    assert.ok(await studentPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture(studentPage, "student-monthly-attendance-mobile.png");
    await studentPage.setViewportSize({ width: 1440, height: 1050 });
    await close(studentPage);
    await studentPage.locator(".governance-module").evaluate(node => { node.scrollTop = 0; });
    await studentPage.locator("[data-governance-profile]").scrollIntoViewIfNeeded();
    await capture(studentPage, "student-organization.png");
    await studentPage.locator("[data-governance-public]").scrollIntoViewIfNeeded();
    await capture(studentPage, "student-transparency.png");

    const repChart = await open(rep, chartPath, 390);
    await repChart.getByRole("button", { name: "View governance documents" }).waitFor();
    await repChart.locator("[data-governance-workspace]").waitFor({ state: "hidden" });
    assert.ok(await repChart.locator("[data-org-update]").isHidden());
    assert.ok(await repChart.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await repChart.locator("[data-governance-public]").scrollIntoViewIfNeeded();
    await capture(repChart, "representative-mobile.png");

    const outgoing = f.records.get("users/" + president).officerAssignmentId;
    await f.history.handlers.officerAssignmentManage(f.req("admin", {
      action: "complete", assignmentId: outgoing, reason: "Synthetic council turnover",
    }));
    const adminPage = await open("admin", "/usc-admin/admin-dashboard/officer-management.html");
    const legacyRow = adminPage.getByRole("row").filter({ hasText: "Legacy President" });
    await legacyRow.getByText("No term recorded", { exact: false }).waitFor();
    await legacyRow.scrollIntoViewIfNeeded();
    await capture(adminPage, "legacy-president-directory.png");
    await click(legacyRow, "Record appointment");
    assert.equal(await adminPage.locator("#assignmentPosition").inputValue(), "President");
    assert.equal(await adminPage.locator("#candidateStudentId").inputValue(), "");
    await adminPage.getByLabel("Academic year", { exact: true }).fill("2026-2027");
    await adminPage.getByLabel("Authorization reference").fill("Synthetic appointment resolution");
    await adminPage.locator("#termStart").fill("2026-11-20T10:00");
    await adminPage.locator("#appointmentConfirmed").check();
    await capture(adminPage, "record-president-appointment.png");
    await click(adminPage, "Create officer assignment");
    await adminPage.getByText(/Assignment created/).waitFor();
    await legacyRow.getByText("2026-2027", { exact: true }).waitFor();
    assert.equal(await legacyRow.getByRole("button", { name: "Record appointment" }).count(), 0);

    const appointed = await open("operator", personalPath);
    await appointed.locator("#myOfficerQR svg").waitFor();
    assert.equal(await appointed.getByRole("button", { name: "Submit accomplishment" }).count(), 0);
    await appointed.route("**/api/management", route => {
      if (route.request().postDataJSON()?.data?.command !== "personalQr") return route.continue();
      return route.fulfill({ status: 503, json: { error: { code: "unavailable", message: "QR service unavailable in fixture." } } });
    });
    await appointed.reload();
    await appointed.getByText("QR service unavailable in fixture.", { exact: true }).waitFor();
    await appointed.getByRole("tab", { name: "My Attendance" }).waitFor();
    await appointed.getByRole("heading", { name: "Regular Council Meeting Attendance" }).waitFor();
    assert.deepEqual(errors, []);
    console.log("Governance roles, monthly attendance publication and revision, automatic meeting roster, and legacy President appointment passed with isolated synthetic accounts.");
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
