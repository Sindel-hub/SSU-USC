// Actual pages + actual authenticated HTTP handlers, using synthetic database/Auth fixtures.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
const {
  participationFixture,
} = require("../helpers/participation-fixture.cjs");
const { createManagementHTTPHandler } = require("../../server/http.cjs");
const f = participationFixture(),
  root = process.env.USC_ACTIVITY_BASELINE_ROOT || path.resolve(__dirname, "../..");
const activityModesTest = process.argv.includes("--activity-modes");
const delta = Date.now() - f.now;
f.advance(delta);
for (const key of ["events/assembly", "programs/service"]) {
  const event = f.records.get(key);
  for (const field of Object.keys(event))
    if (field.endsWith("AtMs")) event[field] += delta;
  Object.assign(event, {
    eventDate: new Date(f.now).toISOString().slice(0, 10),
    publishedAtMs: f.now,
    venue: "Synthetic Hall",
    description: "Synthetic participation test",
    startTime: "08:00",
    endTime: "18:00",
    category: "Assembly",
  });
  event.registrationClosesAtMs = f.now + 300000;
  event.timeInClosesAtMs = f.now + 600000;
  event.timeOutClosesAtMs = f.now + 900000;
}
let base, api, browser;
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};
const firebaseModule = `export const auth={currentUser:{uid:globalThis.TEST_UID,getIdToken:async()=>globalThis.TEST_UID,getIdTokenResult:async()=>({claims:{role:globalThis.TEST_UID==='operator'?'officer':'student'}})}},db={},appCheck=null,functions={};`;
const sdk = `const read=async path=>(await fetch('/__fixture?path='+encodeURIComponent(path))).json();const snap=(path,data)=>({id:path.split('/').at(-1),exists:()=>!!data,data:()=>data});export const collection=(_, ...parts)=>({path:parts.join('/')}),doc=(_, ...parts)=>({path:parts.join('/')}),collectionGroup=(_, name)=>({path:name}),documentId=()=>"__name__",query=(ref,...filters)=>({...ref,filters}),orderBy=(...args)=>({kind:'order',args}),where=(...args)=>({kind:'where',args}),limit=n=>({kind:'limit',n}),startAfter=()=>({}),Timestamp={fromDate:date=>({toMillis:()=>date.getTime(),toDate:()=>date})},serverTimestamp=()=>null;export async function getDoc(ref){return snap(ref.path,await read(ref.path));}export async function getDocs(ref){const values=await read(ref.path);const docs=(Array.isArray(values)?values:[]).map(row=>snap(ref.path+'/'+row.id,row));return {docs,size:docs.length};}export function onSnapshot(ref,...args){const [success,error]=typeof args[0]==='object'?args.slice(1):args;const tracked=globalThis.TEST_FEED_SUBSCRIPTIONS ??= {};tracked[ref.path]=(tracked[ref.path]||0)+1;let last,stopped=false;const tick=async()=>{try{const data=await getDocs(ref),signature=JSON.stringify(data.docs.map(doc=>doc.data()));if(!stopped&&signature!==last){last=signature;success(data);}}catch(e){error?.(e);}};tick();const timer=setInterval(tick,150);return()=>{if(stopped)return;stopped=true;tracked[ref.path]--;clearInterval(timer);};}export const getCountFromServer=async()=>({data:()=>({count:0})});export const addDoc=async()=>{},updateDoc=async()=>{},deleteDoc=async()=>{},setDoc=async()=>{};`;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, base || "http://localhost");
  if (url.pathname === "/api/management") return api(req, res);
  if (url.pathname === "/__fixture") {
    const key = url.searchParams.get("path");
    let value = f.records.get(key);
    if (!value && key.split("/").length % 2 === 1)
      value = [...f.records.entries()]
        .filter(
          ([p]) =>
            p.startsWith(key + "/") &&
            p.split("/").length === key.split("/").length + 1,
        )
        .map(([p, data]) => ({ ...data, id: p.split("/").at(-1) }));
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify(value || null));
  }
  if (url.pathname === "/firebase/firebase-config.js") {
    res.setHeader("Content-Type", "text/javascript");
    return res.end(firebaseModule);
  }
  const file = path.resolve(root, "." + url.pathname);
  if (
    !file.startsWith(root + path.sep) ||
    !fs.existsSync(file) ||
    !fs.statSync(file).isFile()
  ) {
    res.statusCode = 404;
    return res.end();
  }
  let content = fs.readFileSync(file);
  if (path.extname(file) === ".html")
    content = content
      .toString()
      .replace(
        /<script[^>]*src="[^"]*(?:auth-guard|nav-active|admin-auth|officer-rbac|profile-manager|notifications|student-sidebar|events-scroll|events-section)[^"]*"[^>]*><\/script>/g,
        tag => activityModesTest && tag.includes("nav-active.js") ? tag : "",
      );
  res.setHeader(
    "Content-Type",
    types[path.extname(file)] || "application/octet-stream",
  );
  res.end(content);
});
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  api = createManagementHTTPHandler({
    hosted: false,
    log: () => {},
    getRuntime: () => ({
      settings: { allowedOrigins: new Set([base]), enforceAppCheck: false },
      handlers: { ...f.h, ...f.h },
      verifyIdToken: async (uid) => ({
        uid,
        role: f.records.get("users/" + uid)?.role,
        email_verified: true,
        auth_time: f.now / 1000,
      }),
    }),
  });
  // Include actual publication handler along with participation handlers.
  // Publication and attendance share the real authorization layer.
  const {
    createOfficerModuleHandlers,
  } = require("../../server/officer-modules.cjs");
  const published = createOfficerModuleHandlers({
    db: f.db,
    history: f.history,
    ...f.authorization,
    Timestamp: { fromMillis: (n) => n },
    clock: () => f.now,
  });
  api = createManagementHTTPHandler({
    hosted: false,
    log: () => {},
    getRuntime: () => ({
      settings: { allowedOrigins: new Set([base]), enforceAppCheck: false },
      handlers: {
        ...f.h,
        ...f.history.handlers,
        ...published,
        ...require("../../server/reporting.cjs").createReportingHandlers({
          db: f.db,
          history: f.history,
          ...f.authorization,
          clock: () => f.now,
        }),
        ...require("../../server/reporting-eligibility.cjs").createEligibilityHandlers(
          {
            db: f.db,
            history: f.history,
            ...f.authorization,
            clock: () => f.now,
          },
        ),
      },
      verifyIdToken: async (uid) => ({
        uid,
        role: f.records.get("users/" + uid)?.role,
        email_verified: true,
        auth_time: f.now / 1000,
      }),
    }),
  });
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  const errors = [];
  async function pageFor(uid, url, viewport = { width: 1440, height: 1000 }) {
    if (uid === "operator") f.enableReportingAssignment();
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on("dialog", async (dialog) => {
      console.log("UI notice:", dialog.message());
      await dialog.accept();
    });
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.log("PAGE ERROR", error.stack);
    });
    await page.addInitScript(
      ({ uid, profile }) => {
        globalThis.TEST_UID = uid;
        globalThis.USC_AUTH_READY = Promise.resolve(true);
        sessionStorage.setItem(
          "studentProfile",
          JSON.stringify({ ...profile, uid }),
        );
        sessionStorage.setItem("activeSession", "true");
      },
      { uid, profile: f.records.get("users/" + uid) },
    );
    await page.route("https://www.gstatic.com/firebasejs/**", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: route.request().url().includes("firestore")
          ? sdk
          : "export const signOut=async()=>{};",
      }),
    );
    await page.route("**/shared/security-client.js*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "export const hydrateMediaImages=async()=>{},resolveMediaUrl=async value=>value,secureUpload=async()=>{},callSecure=async()=>({});",
      }),
    );
    await page.route("**/shared/engagement-analytics.js*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "export const mountEngagementAnalytics=()=>({setRecords(){},setError(){},update(){}});",
      }),
    );
    await page.route("**/shared/js/officer-rbac.js*", (route) => {
      const pageUrl = new URL(route.request().frame().url());
      // The real permission module reveals the initially hidden activity forms and buttons.
      if (["/usc-admin/events/events.html", "/usc-admin/programs/programs.html"].includes(pageUrl.pathname)) {
        return route.continue();
      }
      return route.fulfill({
        contentType: "text/javascript",
        body: "export const hasOfficerPermission=()=>true;",
      });
    });
    await page.route("https://cdnjs.cloudflare.com/**", (route) =>
      route.abort(),
    );
    await page.route("https://fonts.googleapis.com/**", (route) =>
      route.abort(),
    );
    await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
    await page.goto(base + url);
    await page.evaluate(() =>
      document.documentElement.classList.remove("usc-officer-access-pending"),
    );
    return page;
  }
  if (activityModesTest) {
    const fixtures = [
      { mode: "events", count: 2, registrations: 14, noun: "Events", record: "assembly" },
      { mode: "programs", count: 3, registrations: 25, noun: "Programs", record: "service" },
    ];
    for (const { mode, count, registrations, noun, record } of fixtures) {
      const activity = f.records.get(mode + "/" + record);
      Object.assign(activity, {
        eventDate: "2025-01-01",
        timeOutClosesAtMs: f.now - 1000,
        completedAtMs: f.now - 500,
        timeInClosesAtMs: f.now - 2000,
      });
      for (let index = 1; index < count; index++) {
        f.records.set(mode + "/shared-id-" + index, {
          ...activity, title: "Synthetic " + noun + " shared ID " + index,
        });
      }
      for (let index = 0; index < registrations; index++) {
        const uid = "test-" + index;
        f.records.set(mode + "/" + record + "/registrations/" + uid, {
          studentUid: uid, registeredAtMs: f.now - 10000,
          attendanceClosesAtMs: f.now - 1000, schemaVersion: 1,
          academicSnapshot: {
            studentId: String(11000 + index), fullName: "Synthetic attendee " + index,
            college: "CAS", program: "BSIT", yearLevel: "2nd Year", section: "A",
          },
          timeInAtMs: index === 0 ? f.now - 5000 : null,
        });
      }
    }
    const assertMode = async (page, { noun, count, registrations, mode }, unified = true) => {
      await page.getByRole("heading", { name: noun, exact: true }).waitFor();
      await page.waitForFunction(({ registrations, count }) =>
        document.querySelector("#confirmedAttendanceCount")?.textContent === String(registrations) &&
        document.querySelector('[data-count="Completed"]')?.textContent === String(count),
      { registrations, count });
      await page.getByRole("heading", { name: "Active " + noun, exact: true }).waitFor();
      await page.getByRole("heading", { name: "Published " + mode, exact: true }).waitFor();
      await page.locator(".event-summary-title").getByText("Synthetic " + noun + " shared ID 1", { exact: true }).waitFor();
      assert.equal(await page.locator(".event-published-card").count(), count);
      if (unified) {
        assert.equal(await page.locator(".nav-btn[data-activity-home]").count(), 1);
        assert.equal(await page.locator(".nav-btn[data-activity-home]").getAttribute("aria-current"), "page");
        assert.equal(await page.locator(".sidebar .nav-btn.active").count(), 1);
        assert.equal(await page.locator('.sidebar a[href$="overview.html"]').evaluate(
          (link) => getComputedStyle(link).backgroundImage), "none");
        assert.equal(await page.locator("[data-activity-mode][aria-current=page]").innerText(), noun);
        assert.equal(await page.locator(".officer-activity-dialogs").count(), 1);
        assert.equal(await page.locator(".event-workspace-header .hero-actions").count(), 0);
        assert.equal(await page.locator(".event-workspace-header [data-activity-mode]").count(), 2);
        const subscriptions = await page.evaluate(() => globalThis.TEST_FEED_SUBSCRIPTIONS);
        assert.equal(subscriptions[mode], 1);
        assert.ok(Object.entries(subscriptions).every(([key, value]) =>
          key === mode || key.startsWith(mode + "/") ? value === 1 : value === 0));
      }
    };
    const officer = f.records.get("users/operator");
    officer.officerPermissions.push("reports.generate");
    const getPage = async (mode, viewport) => {
      const url = "/usc-admin/" + mode + "/" + mode + ".html";
      const page = await pageFor("operator", url, viewport);
      await page.unroute("**/shared/engagement-analytics.js*");
      await page.reload();
      return page;
    };
    const assertDetailed = async (page, fixture) => {
      await page.locator(".engagement-open").click();
      const report = page.locator("dialog.engagement-report-dialog[open]");
      await report.getByRole("heading", { name: fixture.noun + " detailed report" }).waitFor();
      assert.equal(await report.locator("[data-report-id]").count(), fixture.count);
      await report.getByRole("button", { name: "Close detailed report" }).click();
      await page.locator('[data-record-id="' + fixture.record + '"] [data-open-analytics]').click();
      const analytics = page.locator("dialog.ma-modal[open]");
      const summary = analytics.locator(".ma-summary article strong");
      await analytics.locator(".ma-summary").waitFor();
      assert.deepEqual(await summary.allTextContents(), [
        String(fixture.registrations), "1", String(fixture.registrations - 1),
      ]);
      await analytics.locator("[data-record-status]").selectOption("Absent");
      const count = await analytics.locator(".ma-record-pagination p").innerText();
      assert.match(count, new RegExp("^" + (fixture.registrations - 1) + " matching"));
      await page.keyboard.press("Escape");
    };
    if (process.env.USC_ACTIVITY_BASELINE_ROOT) {
      for (const fixture of fixtures) {
        const page = await getPage(fixture.mode);
        await assertMode(page, fixture, false);
        await assertDetailed(page, fixture);
        await page.close();
      }
      console.log("Baseline verified: 2 completed Events / 14 registrations; 3 completed Programs / 25 registrations.");
      return;
    }

    const page = await getPage("events");
    await assertMode(page, fixtures[0]);
    const sidebar = await page.locator(".sidebar").elementHandle();
    let alternateRequested, releaseAlternate;
    const requested = new Promise((resolve) => { alternateRequested = resolve; });
    const release = new Promise((resolve) => { releaseAlternate = resolve; });
    await page.route("**/usc-admin/programs/programs.html", async (route) => {
      alternateRequested();
      await release;
      await route.continue();
    }, { times: 1 });
    await page.locator('[data-activity-mode="programs"]').click();
    await requested;
    await page.locator('main > .main > [data-module-loader]').getByText("Loading module…").waitFor();
    assert.equal(await page.locator(".top-nav").isVisible(), true);
    assert.equal(await page.locator(".event-workspace-header").isVisible(), false);
    await page.locator(".sidebar [data-activity-home]").click();
    releaseAlternate();
    await page.waitForFunction(() =>
      Array.from(document.styleSheets).some((sheet) => sheet.href?.includes("/programs/css/programs-modern.css")));
    await assertMode(page, fixtures[0]);
    await page.locator(".event-composer > summary").click();
    await page.locator("#eventTitle").fill("Unfinished event");
    await page.locator('[data-activity-mode="programs"]').click();
    await assertMode(page, fixtures[1]);
    assert.equal(await page.locator("#programHostOrganization").count(), 1);
    await page.locator(".event-composer > summary").click();
    await page.locator("#eventTitle").fill("Unfinished program");
    await page.goBack();
    await assertMode(page, fixtures[0]);
    assert.equal(await page.locator("#eventTitle").inputValue(), "Unfinished event");
    await page.goForward();
    await assertMode(page, fixtures[1]);
    assert.equal(await page.locator("#eventTitle").inputValue(), "Unfinished program");
    assert.equal(await sidebar.evaluate((node) => node === document.querySelector(".sidebar")), true);

    for (const fixture of fixtures) {
      await page.locator('[data-activity-mode="' + fixture.mode + '"]').click();
      await assertMode(page, fixture);
      await assertDetailed(page, fixture);
    }
    await page.locator("#officerQuickSearch").fill("Programs");
    await page.locator("#officerQuickSearch").press("Enter");
    await assertMode(page, fixtures[1]);
    assert.equal(await page.locator("#officerSearchResults").isVisible(), false);
    await page.goto(base + "/usc-admin/events/events.html?mode=last");
    await assertMode(page, fixtures[1]);

    const output = "/workspace/review-artifacts/officer-events-programs";
    fs.mkdirSync(output, { recursive: true });
    await page.screenshot({ path: path.join(output, "programs-desktop.png") });
    await page.locator('[data-activity-mode="events"]').click();
    await assertMode(page, fixtures[0]);
    await page.screenshot({ path: path.join(output, "events-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-activity-mode="programs"]').click();
    await assertMode(page, fixtures[1]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(output, "programs-mobile.png") });
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (const fixture of fixtures) {
      await page.locator('[data-activity-mode="' + fixture.mode + '"]').click();
      await assertMode(page, fixture);
      await page.locator(".event-composer > summary").click();
      const form = page.locator("#eventForm");
      const title = "Browser activity in " + fixture.noun;
      await form.locator("#eventTitle").fill(title);
      await form.locator("#eventDate").fill(new Date(f.now + 32 * 3600000).toISOString().slice(0, 10));
      await form.locator("#eventVenue").fill("Synthetic Hall");
      await form.locator("#eventStartTime").fill("08:00");
      await form.locator("#eventEndTime").fill("18:00");
      await form.locator("#eventDescription").fill("Synthetic activity for mode switching.");
      if (fixture.mode === "programs")
        await form.locator("#programHostOrganization").fill("Synthetic partner");
      for (const [field, value] of Object.entries({
        registrationOpensAtMs: new Date(f.now + 7 * 3600000).toISOString().slice(0, 16),
        registrationClosesAtMs: new Date(f.now + 9 * 3600000).toISOString().slice(0, 16),
        timeInOpensAtMs: "08:00", timeInClosesAtMs: "09:00",
        timeOutOpensAtMs: "17:00", timeOutClosesAtMs: "18:00",
      })) await form.locator('[data-participation-schedule="' + field + '"]').fill(value);

      await form.locator('[type="submit"]').click();
      const card = page.locator(".event-published-card").filter({ hasText: title });
      await card.waitFor();
      const id = await card.getAttribute("data-record-id");
      const path = fixture.mode + "/" + id;
      assert.equal(f.records.get(path).title, title);
      await card.locator("[data-view-details]").click();
      await page.locator("dialog.event-full-detail-dialog[open]").getByText(title, { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await card.locator("[data-edit-event]").click();
      await form.locator("#eventTitle").fill(title + " edited");
      const other = fixtures.find(({ mode }) => mode !== fixture.mode);
      await page.locator('[data-activity-mode="' + other.mode + '"]').click();
      await page.getByRole("heading", { name: other.noun, exact: true }).waitFor();
      await page.locator('[data-activity-mode="' + fixture.mode + '"]').click();
      await page.waitForFunction((text) => document.querySelector("#eventTitle")?.value === text, title + " edited");
      await form.locator('[type="submit"]').click();
      const editedCard = page.locator(".event-published-card").filter({ hasText: title + " edited" });
      await editedCard.waitFor();
      assert.equal(f.records.get(path).title, title + " edited");
      await editedCard.locator("[data-delete-event]").click();
      await editedCard.waitFor({ state: "detached" });
      assert.equal(f.records.get(path).officerArchived, true);
    }
    await page.close();

    const retryPage = await getPage("events");
    await retryPage.route("**/usc-admin/programs/programs.html",
      route => route.fulfill({ status: 503, body: "Synthetic workspace failure" }), { times: 1 });
    await retryPage.locator('[data-activity-mode="programs"]').click();
    const retryPanel = retryPage.locator('main > .main > [data-module-loader]');
    await retryPanel.getByText("This module could not load.").waitFor();
    assert.equal(await retryPage.locator(".top-nav").isVisible(), true);
    await retryPage.locator(".sidebar [data-activity-home]").click({ trial: true });
    await retryPanel.getByRole("button", { name: "Reload module" }).click();
    await assertMode(retryPage, fixtures[1]);
    await retryPage.close();

    for (const [position, allowed] of [
      ["President", ["events.manage", "programs.manage", "reports.generate"]],
      ["Executive Secretary", []],
      ["Public Information Officer", []],
      ["USC Representative", []],
      ["Events-only custom office", ["events.manage"]],
      ["Programs-only custom office", ["programs.manage"]],
    ]) {
      Object.assign(officer, { officePosition: position, officerPermissions: allowed });
      const rolePage = await getPage("programs");
      for (const fixture of fixtures) {
        await rolePage.locator('[data-activity-mode="' + fixture.mode + '"]').click();
        await assertMode(rolePage, fixture);
        const manages = allowed.includes(fixture.mode + ".manage");
        assert.equal(await rolePage.locator(".event-composer").isVisible(), manages);
        assert.equal(await rolePage.locator("[data-manage-attendance]").count() > 0, manages);
        assert.equal(await rolePage.locator("[data-edit-event]").count() > 0, manages);
      }
      await rolePage.close();
    }
    assert.deepEqual(errors, []);
    console.log("Unified officer activities passed mode-specific totals, detail reports, drafts, legacy URLs, search, mobile layout, permissions, history and listener cleanup.");
    return;
  }
  if (process.argv.includes("--completed-exports")) {
    const output = "/workspace/review-artifacts/completed-activity-exports";
    fs.mkdirSync(output, { recursive: true });
    f.records.get("users/operator").officerPermissions.push("reports.generate");
    for (const [source, eventId] of [["events", "assembly"], ["programs", "service"]]) {
      await f.h.participationRegister(f.req("first", { source, eventId }));
      const activity = f.records.get(source + "/" + eventId);
      const page = await pageFor("operator", "/usc-admin/" + source + "/" + source + ".html");
      await page.locator('[data-record-id="' + eventId + '"] [data-open-analytics]').click();
      const panel = page.locator(".module-analytics-panel:visible");
      const notice = panel.getByText("Reports are available once the activity is completed and attendance records are finalized.", { exact: true });
      await notice.waitFor();
      assert.equal(await panel.locator("[data-export]:disabled").count(), 3);
      await panel.locator(".ma-records tbody tr").first().waitFor();
      await panel.locator("footer").screenshot({ path: path.join(output, source + "-locked.png") });

      const registration = f.records.get(source + "/" + eventId + "/registrations/first");
      activity.timeOutClosesAtMs = registration.attendanceClosesAtMs = f.now - 1;
      registration.reportUpdatedAtMs = f.now;
      const refresh = () => page.evaluate(({ source, eventId }) => {
        window.dispatchEvent(new CustomEvent("usc-attendance-changed", { detail: { source, eventId } }));
      }, { source, eventId });
      await refresh();
      await panel.getByRole("cell", { name: "Absent", exact: true }).waitFor();
      assert.equal(await panel.locator("[data-export]:disabled").count(), 3);
      activity.completedAtMs = f.now;
      const updated = page.waitForResponse(response => response.url().endsWith("/api/management") &&
        response.request().postDataJSON()?.action === "reportingPage");
      await refresh();
      const payload = (await (await updated).json()).data;
      assert.equal(payload.event.completedAtMs, f.now);
      await notice.waitFor({ state: "hidden" });
      assert.equal(await panel.locator("[data-export]:enabled").count(), 3);

      const download = page.waitForEvent("download");
      await panel.getByRole("button", { name: "Download Overall Report" }).click();
      assert.match((await download).suggestedFilename(), /\.xlsx$/);
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log("PASS: Events and Programs preserve records and unlock all three Excel downloads after official completion and finalization.");
    return;
  }
  if (process.argv.includes("--monitoring-roster")) {
    const output = "/workspace/review-artifacts/participation-monitoring";
    fs.mkdirSync(output, { recursive: true });
    for (const [source, eventId] of [["events", "assembly"], ["programs", "service"]]) {
      const prefix = source + "/" + eventId + "/registrations/";
      for (const [index, uid] of ["first", "second", "other"].entries()) {
        await f.h.participationRegister(f.req(uid, { source, eventId }));
        const row = f.records.get(prefix + uid);
        Object.assign(row.academicSnapshot, { college: index === 2 ? "College of Education" : "College of Arts and Sciences",
          program: "Synthetic degree", yearLevel: "4th Year", section: "4A" });
        if (index < 2) row.timeInAtMs = f.now - 60000;
        if (index === 0) row.timeOutAtMs = f.now;
      }
      for (let index = 0; index < 48; index++) {
        const uid = "zz-" + index.toString().padStart(2, "0");
        f.records.set(prefix + uid, { studentUid: uid, fullName: "Extra participant " + index, schemaVersion: 1 });
      }
      const page = await pageFor("operator", "/usc-admin/" + source + "/" + source + ".html");
      await page.getByRole("button", { name: "Manage Participation" }).click();
      const modal = page.getByRole("dialog", { name: "Event Participation Monitoring" });
      const first = modal.getByRole("button", { name: "Synthetic first", exact: true });
      await first.waitFor();
      assert.deepEqual(await modal.getByRole("columnheader").allTextContents(),
        ["Student Name and ID", "Department", "Registered", "Attended", "Time-in", "Time-out", "Completed"]);
      assert.deepEqual(await modal.locator(".roster-metric strong").allTextContents(), ["51", "2", "1"]);
      assert.equal(await modal.getByRole("button", { name: /eligible unregistered/i }).count(), 0);
      assert.equal(await modal.locator("tbody tr").count(), 50);
      await modal.getByRole("button", { name: "Load more", exact: true }).click();
      await modal.getByRole("button", { name: "Extra participant 47", exact: true }).waitFor();
      assert.equal(await modal.locator("tbody tr").count(), 51);

      await modal.getByLabel("Department", { exact: true }).selectOption("COED");
      assert.equal(await modal.locator("tbody tr").count(), 1);
      await modal.getByLabel("Department", { exact: true }).selectOption("");
      await modal.getByRole("button", { name: /2 Attended/ }).click();
      assert.equal(await modal.locator("tbody tr").count(), 2);
      await modal.getByRole("button", { name: /1 Completed/ }).click();
      assert.equal(await modal.locator("tbody tr").count(), 1);
      assert.equal(await modal.locator("tbody .participation-check").count(), 3);
      await first.click();
      const details = page.getByRole("dialog", { name: "Student participation details" });
      for (const label of ["Synthetic degree", "4th Year", "4A", "0h 1m", "Completed"]) {
        await details.getByText(label, { exact: true }).waitFor();
      }
      await details.getByRole("button", { name: "Close", exact: true }).click();
      assert(await first.evaluate(button => document.activeElement === button));

      await modal.getByRole("button", { name: /51 Registered/ }).click();
      await modal.getByRole("searchbox").fill("synthetic");
      assert.equal(await modal.locator("tbody tr").count(), 3);
      assert.equal(await modal.locator("tbody .participation-dash").count(), 3);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert(await modal.evaluate(node => node.getBoundingClientRect().width <= innerWidth));
        await modal.screenshot({ path: path.join(output, source + "-" + width + ".png") });
      }
      await page.context().close();
    }
    assert.deepEqual(errors, []);
    console.log("PASS: Events and Programs Manage Participation rendering, indicators, filters, roster pagination, student details and mobile layout.");
    return;
  }
  if (process.argv.includes("--card-actions")) {
    const output = "/workspace/review-artifacts/participation-card-layout";
    fs.mkdirSync(output, { recursive: true });
    f.records.get("users/operator").officerPermissions.push("reports.generate");
    for (const [source, eventId] of [["events", "assembly"], ["programs", "service"]]) {
      await f.h.participationRegister(f.req("first", { source, eventId }));
      const page = await pageFor("operator", "/usc-admin/" + source + "/" + source + ".html");
      const card = page.locator('[data-record-id="' + eventId + '"]');
      await card.getByText("1 registered student", { exact: true }).waitFor();
      const manage = card.getByRole("button", { name: "Manage Participation" });
      const analytics = card.getByRole("button", { name: "Data Analytics" });
      assert.equal(await card.getByRole("button", { name: /More actions|^Participants/ }).count(), 0);
      assert.deepEqual((await card.locator(".event-secondary-actions button").allTextContents()).map(text => text.trim()),
        ["View Details", "Edit", "Archive"]);
      await card.getByRole("button", { name: "View Details", exact: true }).click();
      await page.locator(".event-full-detail-dialog[open]").waitFor();
      await page.keyboard.press("Escape");
      await manage.click();
      const roster = page.locator("dialog.participation-dialog[open]");
      await roster.getByText(/Synthetic first/i).waitFor();
      assert(await roster.getByRole("button", { name: "Scan Attendance" }).isVisible());
      await roster.getByRole("button", { name: "Close attendance" }).click();
      await analytics.click();
      await page.locator(".module-analytics-panel:visible").getByText("Student Participation Records").waitFor();
      await page.keyboard.press("Escape");

      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        const left = await manage.boundingBox();
        const right = await analytics.boundingBox();
        assert(Math.abs(left.y - right.y) < 1 && right.x > left.x);
        assert(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        await card.screenshot({ path: path.join(output, source + "-" + width + ".png") });
      }
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log("PASS: Events and Programs card actions, live registration counts, participation roster, analytics, details and responsive layout.");
    return;
  }
  if (process.argv.includes("--absence")) {
    const output = "/workspace/review-artifacts/event-program-composer-scroll";
    fs.mkdirSync(output, { recursive: true });
    f.records.get("users/operator").officerPermissions.push("reports.generate");
    const activities = [["events", "assembly"], ["programs", "service"]];
    const views = [];
    for (const [source, eventId] of activities) {
      for (const uid of ["first", "second", "other"]) {
        await f.h.participationRegister(f.req(uid, { source, eventId }));
      }
      const registration = (uid) => f.records.get(source + "/" + eventId + "/registrations/" + uid);
      delete registration("first").schemaVersion;
      delete registration("first").attendanceClosesAtMs;
      if (source === "programs") registration("first").registeredAtMs = f.schedule.registrationOpensAtMs - 1;
      registration("second").timeInAtMs = f.now;
      Object.assign(registration("other"), { timeInAtMs: f.now - 500, timeOutAtMs: f.now });

      const page = await pageFor("operator", "/usc-admin/" + source + "/" + source + ".html");
      await page.locator('[data-record-id="' + eventId + '"] [data-open-analytics]').click();
      const panel = page.locator(".module-analytics-panel:visible");
      const count = (label) => panel.locator(".ma-summary article", { hasText: label }).locator("strong");
      await count("Attended").waitFor();
      assert.equal(await count("Registered").innerText(), "3");
      assert.equal(await count("Attended").innerText(), "2");
      assert.equal(await count("Pending attendance").innerText(), "2");
      await panel.locator("[data-record-status]").selectOption("Absent");
      await panel.getByText("No matching students.").waitFor();
      views.push({ source, eventId, page, panel, count });
    }
    f.advance(900000);
    f.records.get("programs/service").completedAtMs = f.now;
    for (const { source, eventId, page, panel, count } of views) {
      await page.bringToFront();
      await page.evaluate(({ source, eventId }) => {
        window.dispatchEvent(new CustomEvent("usc-attendance-changed", { detail: { source, eventId } }));
      }, { source, eventId });
      await count("Absent").waitFor({ timeout: 20000 });
      const records = panel.locator(".ma-records tbody");
      assert.equal(await count("Absent").innerText(), "1");
      assert.equal(await count("Attended").innerText(), "2");
      assert.equal(await records.locator("tr").count(), 1);
      assert.match(await records.innerText(), /Synthetic first/i);
      await panel.locator(".ma-records").screenshot({ path: path.join(output, source + "-absent-records.png") });
      await panel.locator(".ma-summary").screenshot({ path: path.join(output, source + "-attendance-summary.png") });
      await panel.locator("[data-record-status]").selectOption("Incomplete");
      assert.match(await records.innerText(), /Synthetic second/i);
      await page.close();
    }
    assert.deepEqual(errors, []);
    console.log("PASS: Events and Programs list registered no-shows under Absent after window closure or official completion.");
    return;
  }
  if (process.argv.includes("--complaint-feedback") || process.argv.includes("--complaint-exports")) {
    const output = "/workspace/review-artifacts/event-program-composer-scroll";
    fs.mkdirSync(output, { recursive: true });
    f.records.get("users/operator").officerPermissions.push(
      "complaints.view", "complaints.review", "complaints.classify", "complaints.status", "complaints.feedback", "complaints.report", "reports.generate",
    );
    f.records.set("complaints/proof-case", {
      studentUid: "first", studentName: "Synthetic first", identityMode: "account",
      complaintRef: "PROOF-01", subject: "Synthetic classroom repair", details: "A loose fixture needs repair.",
      studentDepartment: "College of Education", program: "Bachelor of Elementary Education",
      category: "Facilities and Infrastructure", status: "Under Review", classification: "Student Level",
      createdAt: f.now, thread: [],
    });
    if (process.argv.includes("--complaint-exports")) {
      const reports = await pageFor("operator", "/usc-admin/complaints/complaint-reports.html");
      await reports.getByRole("heading", { name: "Complaint status", exact: true }).waitFor();
      assert.equal(await reports.getByRole("heading", { name: "Complaint Status by Department" }).count(), 0);
      assert.equal(await reports.getByText("Verified resolution rate", { exact: true }).count(), 0);
      assert.equal(await reports.getByRole("button", { name: "Generate Narrative Report" }).count(), 0);
      const completed = reports.waitForEvent("download");
      await reports.getByRole("button", { name: "Generate Excel Report" }).click();
      assert.match((await completed).suggestedFilename(), /\.xlsx$/);
      await reports.close();
      console.log("PASS: Complaint reports show Excel export and omit the requested dashboard sections.");
      return;
    }
    const review = await pageFor("operator", "/usc-admin/complaints/complaints.html");
    await review.unroute("**/shared/security-client.js*");
    await review.route("**/shared/security-client.js*", route => route.fulfill({
      contentType: "text/javascript",
      body: `import { hostedManagementCall } from "/shared/hosted-management-client.js";
        export const callSecure = (name, input) => hostedManagementCall("officerModuleAction", {
          module: "complaints", action: "review", recordId: input.complaintId, input, operationId: crypto.randomUUID(),
        });`,
    }));
    await review.reload();
    await review.evaluate(() => document.documentElement.classList.remove("usc-officer-access-pending"));
    await review.getByLabel("Reference ID or Subject").fill("CLASSROOM REPAIR");
    await review.locator("#complaintDepartmentFilter").selectOption("COED");
    await review.locator("#complaintStatusFilter").selectOption("Under Review");
    await review.getByRole("row", { name: /PROOF-01.*COED/ }).waitFor();
    await review.getByRole("button", { name: "PROOF-01" }).click();
    await review.locator("#detailStatus").selectOption("Resolved");
    await review.getByRole("button", { name: "Save Review" }).click();
    await review.locator("#caseFeedbackMessage").filter({ hasText: /proof photo/ }).waitFor();
    await review.locator("#detailReply").fill("The fixture has been secured.");
    await review.getByRole("button", { name: "Send Feedback" }).click();
    await review.locator("#caseFeedbackMessage").filter({ hasText: /Attach a proof photo/ }).waitFor();
    await review.locator("#detailFeedbackPhoto").setInputFiles({
      name: "synthetic-proof.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAADAAAAAYCAIAAAAzn+mLAAAAN0lEQVR4nO3OMQHAIADAMMDOJCIGq/v39GRHoiDz2Wf8ybod+BIqQkWoCBWhIlSEilARKkJFqLyT4AF1BKvk7gAAAABJRU5ErkJggg==", "base64"),
    });
    await review.locator(".case-feedback").screenshot({ path: path.join(output, "officer-complaint-feedback.png") });
    await review.getByRole("button", { name: "Send Feedback" }).click();
    await review.locator("#caseFeedbackMessage").filter({ hasText: /Feedback sent/ }).waitFor();
    const saved = f.records.get("complaints/proof-case");
    assert.equal(saved.status, "Resolved");
    const { photoId } = saved.thread[0];
    const proof = f.records.get(`complaints/proof-case/feedbackPhotos/${photoId}`);
    assert.match(proof.image, /^\/9j\//);

    await review.evaluate(() => document.querySelector("#complaintCaseDialog")?.close());
    await review.getByRole("button", { name: "Complaint Reports", exact: true }).click();
    const detailed = review.frameLocator('iframe[title="Complaint reports and analytics"]');
    await detailed.getByRole("heading", { name: "Complaint status", exact: true }).waitFor();
    assert.equal(await detailed.getByRole("heading", { name: "Complaint Status by Department" }).count(), 0);
    assert.equal(await detailed.getByText("Verified resolution rate", { exact: true }).count(), 0);
    assert.equal(await detailed.getByRole("button", { name: "Generate Narrative Report" }).count(), 0);
    assert(await detailed.getByRole("button", { name: "Generate Excel Report" }).isVisible());
    assert(!await detailed.locator('input[name="from"]').isVisible());
    const departmentChart = detailed.getByRole("heading", {name:"Complaints by department", exact:true}).locator("..");
    await departmentChart.getByRole("button", {name:/COED/}).click();
    await detailed.getByText("PROOF-01", {exact:true}).waitFor();
    await detailed.getByRole("button", {name:"Synthetic classroom repair"}).click();
    await detailed.getByRole("dialog", {name:"Complaint details"}).getByText("PROOF-01", {exact:true}).waitFor();
    await detailed.getByRole("button", {name:"Close", exact:true}).click();
    await review.getByRole("button", {name:"Close complaint reports", exact:true}).click();

    const student = await pageFor("first", "/dashboard/tracklist.html", { width: 390, height: 844 });
    await student.locator('.track-card-link[data-open-modal="trackComplaintsModal"]').click();
    await student.locator('[data-view-complaint="proof-case"]').click();
    await student.getByRole("button", { name: "View proof photo" }).click();
    await student.locator(".complaint-proof-image").waitFor();
    assert.equal(await student.locator(".complaint-proof-image").evaluate(image => image.decode().then(() => image.naturalWidth)), 48);
    await student.locator(".officer-reply-content").screenshot({ path: path.join(output, "student-complaint-proof.png") });
    assert.deepEqual(errors, []);
    console.log("Complaint review requires a photo, saves it with the officer response, and shows it in the student Tracklist.");
    return;
  }

  async function checkAttendanceScanner(source, eventId) {
    const output = "/workspace/review-artifacts/event-program-composer-scroll";
    fs.mkdirSync(output, { recursive: true });
    const students = ["first", "second"];
    const payloads = await Promise.all(students.map(async uid => {
      const request = f.req(uid, { source, eventId });
      await f.h.participationRegister(request);
      return (await f.h.participationQR(request)).payload;
    }));
    const page = await pageFor("operator", `/usc-admin/${source}/${source}.html`, { width: 390, height: 844 });
    if (source === "programs") {
      await page.addInitScript(() => {
        Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", { value: undefined });
      });
      await page.reload();
    }
    let lookups = 0;
    page.on("request", request => {
      if (request.url().endsWith("/api/management") &&
        request.postDataJSON()?.action === "participationLookup") lookups++;
    });
    await page.locator(`[data-manage-attendance="${eventId}"]`).click();
    await page.locator("[data-scanner-tab]").click();
    await page.locator("[data-mode]").selectOption("in");
    await page.addScriptTag({ url: base + "/vendor/qr/qrcode.js" });
    await page.evaluate(({ payloads, portrait }) => {
      const width = portrait ? 1080 : 1920;
      const height = portrait ? 1920 : 1080;
      const cameraFrame = Object.assign(document.createElement("canvas"), { width, height });
      const context = cameraFrame.getContext("2d");
      globalThis.paintScannerFrame = (index, offCenter = false) => {
        context.fillStyle = "#aaa";
        context.fillRect(0, 0, width, height);
        if (index == null) return;
        const qr = globalThis.qrcode(0, "M");
        qr.addData(payloads[index]);
        qr.make();
        const size = qr.getModuleCount();
        const cell = 4, side = (size + 8) * cell;
        const x = (width - side) / 2 + (offCenter && !portrait ? 405 : 0);
        const y = (height - side) / 2 + (offCenter && portrait ? 405 : 0);
        context.fillStyle = "#fff";
        context.fillRect(x, y, side, side);
        context.fillStyle = "#000";
        for (let row = 0; row < size; row++)
          for (let col = 0; col < size; col++)
            if (qr.isDark(row, col)) context.fillRect(x + (col + 4) * cell, y + (row + 4) * cell, cell, cell);
      };
      globalThis.paintScannerFrame(null);
      globalThis.decodeCalls = 0;
      const decode = globalThis.jsQR;
      globalThis.jsQR = (...args) => {
        globalThis.decodeCalls++;
        return decode(...args);
      };
      setInterval(() => context.clearRect(0, 0, 1, 1), 33);
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        value: async () => cameraFrame.captureStream(30),
      });
      Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
        value: () => new Promise(resolve => {
          globalThis.finishDeviceList = () => resolve([{ kind: "videoinput", deviceId: "test-camera", label: "Synthetic camera" }]);
        }),
      });
    }, { payloads, portrait: source === "programs" });

    await page.locator("[data-start]").click();
    const scanner = page.locator(".participation-camera-dialog");
    const video = scanner.locator("video");
    await scanner.getByText(/Camera ready/).waitFor();
    await page.waitForFunction(() => globalThis.decodeCalls >= 2);
    const checkSquare = async () => {
      const { width, height } = await video.boundingBox();
      assert.ok(width > 100 && Math.abs(width - height) <= 1);
    };
    await checkSquare();
    await scanner.screenshot({ path: path.join(output, `${source}-scanner-square-mobile.png`) });
    await page.setViewportSize({ width: 1440, height: 900 });
    await checkSquare();
    await page.evaluate(() => globalThis.paintScannerFrame(0));

    const profile = page.getByRole("dialog", { name: "Confirm student identity" });
    const first = f.records.get("users/first").fullName;
    const second = f.records.get("users/second").fullName;
    await profile.getByRole("heading", { name: first, exact: true }).waitFor();
    const firstRegistration = () => f.records.get(`${source}/${eventId}/registrations/first`);
    assert.equal(firstRegistration().timeInAtMs, undefined);
    // The scan and lookup completed even though the delayed camera list was still unresolved.
    assert.equal(await page.locator("[data-camera] option").count(), 0);
    await page.evaluate(() => globalThis.finishDeviceList());
    await page.locator("[data-camera] option").waitFor({ state: "attached" });
    await profile.locator("[data-confirm]").click();
    await scanner.getByRole("status").filter({ hasText: first + " — Time-in" }).waitFor();
    assert.equal(firstRegistration().timeInOfficerUid, "operator");

    const count = await page.evaluate(() => globalThis.decodeCalls);
    await page.waitForFunction(count => globalThis.decodeCalls >= count + 6, count);
    assert.equal(lookups, 1, "Holding the same QR in view must not start another lookup");
    await page.evaluate(() => globalThis.paintScannerFrame(1, true));
    await profile.getByRole("heading", { name: second, exact: true }).waitFor();
    assert.equal(lookups, 2);
    assert.equal(f.records.get(`${source}/${eventId}/registrations/second`).timeInAtMs, undefined);
    await profile.locator("[data-confirm]").click();
    await scanner.getByRole("status").filter({ hasText: second + " — Time-in" }).waitFor();
    assert.equal(f.records.get(`${source}/${eventId}/registrations/second`).timeInOfficerUid, "operator");
    const track = await video.evaluateHandle(video => video.srcObject.getVideoTracks()[0]);
    await scanner.getByLabel("Close camera scanner").click();
    assert.equal(await track.evaluate(track => track.readyState), "ended");
    const roster = page.getByRole("dialog", { name: "Event Participation Monitoring" });
    await roster.getByRole("button", { name: "Participants", exact: true }).click();
    await roster.getByRole("button", { name: /2 Attended/ }).waitFor();
    assert.equal(await roster.locator("tbody .participation-check").count(), 4);
    console.log(`PASS: ${source} square scanner, nonblocking camera list, small and off-center QR detection, and consecutive confirmations.`);
    await page.context().close();
  }

  if (process.argv.includes("--attendance-scanner")) {
    await checkAttendanceScanner("events", "assembly");
    await checkAttendanceScanner("programs", "service");
    assert.deepEqual(errors, []);
    return;
  }

  async function checkComposerScroll(source, recordId, viewport) {
    const page = await pageFor("operator", `/usc-admin/${source}/${source}.html`, viewport);
    await page.unroute("**/shared/engagement-analytics.js*");
    await page.reload();
    await page.locator("#engagementAnalytics .engagement-open").waitFor();

    const summary = page.locator(".event-composer > summary");
    const measurePage = () => page.evaluate(() => ({
      height: document.scrollingElement.scrollHeight,
      footer: Math.round(document.querySelector(".officer-shared-footer").getBoundingClientRect().bottom + scrollY),
    }));
    const resetScroll = () => page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: "instant" });
      document.querySelector(".main").scrollTop = 0;
    });
    const waitForForm = () => page.waitForFunction(() => {
      const workspace = document.querySelector(".main");
      const title = document.querySelector("#eventTitle");
      if (document.activeElement !== title) return false;
      const bounds = title.getBoundingClientRect();
      const desktop = getComputedStyle(workspace).overflowY === "auto";
      return desktop
        ? window.scrollY === 0 && workspace.scrollTop > 0 && bounds.top >= workspace.getBoundingClientRect().top &&
          bounds.bottom <= workspace.getBoundingClientRect().bottom
        : window.scrollY > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight;
    });

    const collapsed = await measurePage();
    assert.equal(collapsed.height, collapsed.footer);

    await summary.click();
    assert.equal(await page.locator(".event-composer").getAttribute("open"), "");
    const expanded = await measurePage();
    assert.equal(expanded.height, expanded.footer);
    if (viewport.width > 820) assert.deepEqual(expanded, collapsed);

    await summary.click();
    await resetScroll();
    await page.locator(`[data-edit-event="${recordId}"]`).click();
    await waitForForm();
    const editing = await measurePage();
    assert.equal(editing.height, editing.footer);
    if (viewport.width > 820) assert.deepEqual(editing, collapsed);
    await page.close();
  }

  for (const [source, recordId] of [["events", "assembly"], ["programs", "service"]]) {
    for (const viewport of [{ width: 1440, height: 820 }, { width: 390, height: 844 }]) {
      await checkComposerScroll(source, recordId, viewport);
    }
  }
  console.log("PASS: Opening Create and Edit forms keeps the footer at the page end in Events and Programs.");
  assert.deepEqual(errors, []);
  if (process.argv.includes("--composer-scroll")) return;

  f.records.set("complaints/qr-layout", {studentUid:"first",subject:"Synthetic Tracklist concern",complaintRef:"QR-LAYOUT-001",status:"Submitted",createdAt:new Date(f.now).toISOString(),studentDepartment:"College of Arts and Sciences"});
  const student = await pageFor("first", "/dashboard/my-qr.html");
  await student
    .locator("#myStudentQR svg")
    .waitFor()
    .catch(async (error) => {
      console.log(
        "QR message",
        await student.locator("#studentQRMessage").textContent(),
      );
      throw error;
    });
  assert.match(student.url(), /tracklist\.html$/);
  assert.equal(await student.locator('.track-hero-top #myStudentQR svg').count(),1);
  assert.equal(await student.locator('.track-overview-illustration').count(),0);
  assert.equal(await student.getByRole('link',{name:'My QR Code',exact:true}).count(),0);
  await student.waitForFunction(()=>document.querySelector('#overviewTotalComplaints').textContent==='01');
  await student.locator('.track-card-link[data-open-modal="trackComplaintsModal"]').click();
  assert.ok((await student.locator('#complaintTableBody').innerText()).includes('Synthetic Tracklist concern'));
  await student.locator('[data-view-complaint="qr-layout"]').click();
  assert.ok(await student.locator('#trackComplaintsModal').evaluate(el=>el.classList.contains('hidden')));
  await student.locator('#complaintDetailClose').click();
  assert.ok(await student.locator('#trackComplaintsModal').isVisible());
  await student.locator('#trackComplaintsModal .modal-btn[data-close-modal]').click();
  await student.addScriptTag({url:base+'/vendor/qr/jsQR.js'});
  const decodedHeroQR=await student.evaluate(async()=>{
    const img=new Image();img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(document.querySelector('#myStudentQR').innerHTML);
    await img.decode();const canvas=document.createElement('canvas');canvas.width=192;canvas.height=192;const context=canvas.getContext('2d');context.drawImage(img,0,0,192,192);const pixels=context.getImageData(0,0,192,192);return globalThis.jsQR(pixels.data,192,192)?.data;
  });
  assert.equal(decodedHeroQR,(await f.h.participationQR(f.req('first'))).payload);
  fs.mkdirSync("/workspace/review-artifacts/participation-ui", {
    recursive: true,
  });
  for(const [width,name] of [[1440,'desktop'],[768,'tablet'],[390,'mobile']]) {
    await student.setViewportSize({width,height:1000});
    await student.evaluate(()=>{window.scrollTo(0,0);document.querySelector('.student-page-main').scrollTop=0;});
    const qrBounds=await student.locator('#myStudentQR').boundingBox();
    assert.ok(qrBounds.width>=190 && qrBounds.height>=190);
    assert.ok(await student.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await student.screenshot({path:'/workspace/review-artifacts/participation-ui/tracklist-qr-'+name+'.png',fullPage:true});
  }
  await student.setViewportSize({width:1440,height:1000});
  const firstQR = await student.locator("#myStudentQR").innerHTML();
  await student.reload();
  await student.locator("#myStudentQR svg").waitFor();
  assert.equal(await student.locator("#myStudentQR").innerHTML(), firstQR);
  await student
    .getByRole("button", { name: "Expand QR Code", exact: true })
    .click();
  await student.locator("#expandedStudentQR[open] svg").waitFor();
  await student.keyboard.press("Escape");
  assert.equal(
    await student.locator("#expandedStudentQR").evaluate((el) => el.open),
    false,
  );
  await student.getByRole("button", {name:"Expand QR Code",exact:true}).click();
  await student.locator('#expandedStudentQR[open] svg').waitFor();
  assert.ok((await student.locator('#expandedStudentQR #studentQRIdentity').innerText()).includes('990001'));
  const modalBounds=await student.locator('#expandedStudentQR').boundingBox();
  assert.ok(modalBounds.width<=850 && modalBounds.width>=700);
  assert.ok(Math.abs(modalBounds.x+modalBounds.width/2-720)<2);
  assert.ok(Math.abs(modalBounds.y+modalBounds.height/2-500)<2);
  assert.ok(await student.locator('#expandedStudentQR').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
  await student.screenshot({path:'/workspace/review-artifacts/participation-ui/compact-qr-modal-desktop.png'});
  await student.setViewportSize({width:390,height:844});
  const expandedBounds=await student.locator('#expandedStudentQR .participation-qr').boundingBox();
  assert.ok(expandedBounds.width<=320 && expandedBounds.width>200);
  await student.locator('#expandedStudentQR .participation-qr').scrollIntoViewIfNeeded();
  await student.screenshot({path:'/workspace/review-artifacts/participation-ui/compact-qr-modal-mobile.png'});
  const downloadPromise = student.waitForEvent("download");
  await student
    .getByRole("button", { name: "Download QR Code", exact: true })
    .click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), "my-student-qr.png");
  const png = fs.readFileSync(await download.path());
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  await student.addScriptTag({ url: base + "/vendor/qr/jsQR.js" });
  const decodedPng = await student.evaluate(async data => {
    const image = new Image();
    image.src = "data:image/png;base64," + data;
    await image.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height);
    return globalThis.jsQR(pixels.data, pixels.width, pixels.height)?.data;
  }, png.toString("base64"));
  assert.equal(decodedPng, (await f.h.participationQR(f.req("first"))).payload);
  await student.getByText("Save image manually", { exact: true }).click();
  assert.ok(await student.locator(".qr-save-fallback img").isVisible());
  if (process.argv.includes("--mobile-qr")) {
    const output = "/workspace/review-artifacts/event-program-composer-scroll";
    fs.mkdirSync(output, { recursive: true });
    await student.locator(".qr-save-fallback").screenshot({ path: path.join(output, "mobile-qr-save.png") });
  }
  await student.keyboard.press("Escape");
  f.records.delete("complaints/qr-layout");
  if (process.argv.includes("--mobile-qr")) {
    assert.deepEqual(errors, []);
    console.log("Mobile student QR downloaded as a scannable PNG, and the manual save image was visible.");
    return;
  }
  const events = await pageFor("first", "/dashboard/events.html");
  await events.locator('[data-participate-event="assembly"]').click();
  await events.locator('[data-register-event="assembly"]').click();
  await events.waitForFunction(() =>
    document
      .querySelector("#eventsRegistrationState")
      ?.textContent.includes("Registered"),
  );
  assert.equal(
    f.records.get("events/assembly/registrations/first").timeInAtMs,
    undefined,
  );
  await events.getByRole('heading',{name:'Registration Successful!',exact:true}).waitFor();
  assert.ok(await events.getByRole('link',{name:'View My QR Code',exact:true}).isVisible());
  await events.locator('[data-dismiss]').click();
  await events.locator('#eventsDetailClose').click();
  await events.locator('[data-activity-type="program"]').click();
  await events.locator('[data-participate-event="service"]').click();
  await events.locator('[data-register-event="service"]').click();
  await events.getByRole('heading',{name:'Registration Successful!',exact:true}).waitFor();
  assert.equal(f.records.get('programs/service/registrations/first').timeInAtMs,undefined);
  await events.locator('dialog[open]').screenshot({path:'/workspace/review-artifacts/participation-ui/registration-success.png'});
  await events.getByRole('link',{name:'View My QR Code',exact:true}).click();
  await events.locator('#expandedStudentQR[open]').waitFor();
  assert.equal(await events.locator('#myStudentQR').innerHTML(), await student.locator('#myStudentQR').innerHTML());
  await events.close();
  f.records.delete('programs/service/registrations/first');
  const officer = await pageFor("operator", "/usc-admin/events/events.html");
  await officer.locator('[data-manage-attendance="assembly"]').waitFor();
  await officer.locator('[data-manage-attendance="assembly"]').click();
  const dialog = officer
    .locator(".participation-dialog")
    .filter({ hasText: "Event Participation Monitoring" });
  await dialog.getByText("Synthetic first", { exact: true }).waitFor();
  await dialog.locator("[data-scanner-tab]").click();
  await officer.locator("[data-mode]").selectOption("in");
  const qr = await f.h.participationQR(f.req("first"));
  await officer.addScriptTag({ url: base + "/vendor/qr/qrcode.js" });
  await officer.evaluate((payload) => {
    const code = globalThis.qrcode(0, "M");
    code.addData(payload);
    code.make();
    const size = code.getModuleCount(),
      scale = 24,
      margin = 4,
      canvas = document.createElement("canvas");
    globalThis.TEST_QR_CANVAS = canvas;
    canvas.width = canvas.height = (size + margin * 2) * scale;
    const c = canvas.getContext("2d");
    c.fillStyle = "white";
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = "black";
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++)
        if (code.isDark(y, x))
          c.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
    const fullFrame = document.createElement("canvas");
    fullFrame.width = 1920;
    fullFrame.height = 1080;
    const frameContext = fullFrame.getContext("2d");
    frameContext.fillStyle = "#aaa";
    frameContext.fillRect(0, 0, 1920, 1080);
    frameContext.drawImage(canvas, 900, 480, 120, 120);
    globalThis.TEST_QR_CANVAS = fullFrame;
    const legacy = document.createElement("canvas");
    legacy.width = 640;
    legacy.height = 360;
    const legacyContext = legacy.getContext("2d");
    legacyContext.drawImage(fullFrame, 0, 0, 640, 360);
    const legacyPixels = legacyContext.getImageData(0, 0, 640, 360);
    globalThis.TEST_LEGACY_DECODE =
      globalThis.jsQR(legacyPixels.data, 640, 360)?.data || null;
    setInterval(() => frameContext.fillRect(0, 0, 1, 1), 100);
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => globalThis.TEST_QR_CANVAS.captureStream(5),
    });
    Object.defineProperty(navigator.mediaDevices, "enumerateDevices", {
      configurable: true,
      value: async () => [
        {
          kind: "videoinput",
          deviceId: "synthetic",
          label: "Synthetic QR camera",
        },
      ],
    });
  }, qr.payload);
  assert.equal(
    await officer.evaluate(() => globalThis.TEST_LEGACY_DECODE),
    null,
    "Old 640px scan misses this small QR in a 1080p frame",
  );
  await officer.locator("[data-start]").click();
  await officer.locator(".participation-camera-dialog[open]").waitFor();
  await officer.locator("[data-confirm]").waitFor();
  await officer.setViewportSize({ width: 390, height: 844 });
  await officer.locator(".participation-camera-dialog").screenshot({
    path: "/workspace/review-artifacts/participation-ui/camera-popup-mobile.png",
  });
  assert.ok(
    await officer
      .locator(".participation-camera-dialog")
      .evaluate((el) => el.getBoundingClientRect().width <= window.innerWidth),
  );
  await officer.setViewportSize({ width: 1440, height: 1000 });
  await officer.locator(".participation-camera-dialog").screenshot({
    path: "/workspace/review-artifacts/participation-ui/scanner-identity.png",
  });
  assert.equal(
    f.records.get("events/assembly/registrations/first").timeInAtMs,
    undefined,
  );
  await officer.locator("[data-confirm]").click();
  await officer.waitForFunction(() =>
    document
      .querySelector(".participation-message")
      .textContent.includes("Time-in"),
  );
  assert.equal(
    f.records.get("events/assembly/registrations/first").timeInOfficerUid,
    "operator",
  );
  await officer
    .locator(".participation-camera-dialog video")
    .evaluate(
      (video) =>
        (globalThis.TEST_CAMERA_TRACK = video.srcObject.getVideoTracks()[0]),
    );
  await officer.keyboard.press("Escape");
  await officer.waitForFunction(
    () => !document.querySelector(".participation-camera-dialog").open,
  );
  assert.equal(
    await officer.evaluate(() => globalThis.TEST_CAMERA_TRACK.readyState),
    "ended",
  );
  f.advance(60000);
  await officer.locator("[data-mode]").selectOption("out");
  await officer.locator("[data-start]").click();
  await officer.locator("[data-confirm]").waitFor();
  assert.equal(
    f.records.get("events/assembly/registrations/first").timeOutAtMs,
    undefined,
  );
  await officer.locator("[data-confirm]").click();
  await officer.waitForFunction(() =>
    document
      .querySelector(".participation-message")
      .textContent.includes("Time-out"),
  );
  await officer.locator("[data-stop]").click();
  if (
    await officer
      .locator(".participation-camera-dialog")
      .evaluate((el) => el.open)
  )
    await officer.getByLabel("Close camera scanner").click();
  await dialog.locator("[data-roster-tab]").click();
  await dialog.locator("[data-refresh]").click();
  await dialog.getByText("Completed", { exact: true }).last().waitFor();
  assert.equal(await dialog.getByRole("columnheader", { name: "Record", exact: true }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "View Record" }).count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Excel analytics" }).count(), 0);
  f.records.set('programs/service/registrations/first', {studentUid:'first', registeredAtMs:f.now, status:'Registered'});
  await student.reload();
  await student.waitForFunction(()=>document.querySelector('#overviewEventParticipation').textContent==='1 / 1' && document.querySelector('#overviewProgramParticipation').textContent==='0 / 1');
  await student.locator('#studentParticipationHistory').click();
  const studentHistory=student.locator('.student-participation-history');
  await studentHistory.locator('tbody tr').filter({hasText:'Synthetic General Assembly'}).waitFor();
  await studentHistory.locator('[data-type]').selectOption('programs');
  assert.equal(await studentHistory.locator('tbody tr').count(),1);
  await studentHistory.locator('[data-type]').selectOption('events');
  assert.ok((await studentHistory.locator('tbody').innerText()).includes('Attended'));
  await studentHistory.locator('[data-sort]').selectOption('oldest');
  await studentHistory.locator('[data-details]').click();
  await student.getByLabel('Close activity details').click();
  await student.setViewportSize({width:1440,height:1000});
  await studentHistory.locator('.participation-scroll').evaluate(el=>el.scrollLeft=0);
  await studentHistory.screenshot({path:'/workspace/review-artifacts/participation-ui/student-history-desktop.png'});
  await student.setViewportSize({width:390,height:900});
  await studentHistory.screenshot({path:'/workspace/review-artifacts/participation-ui/student-history-filters.png'});
  await student.getByLabel('Close participation history').click();
  f.records.delete('programs/service/registrations/first');
  await dialog.locator("[data-scanner-tab]").click();
  await officer.locator("[data-start]").evaluate((button) => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        throw new DOMException("Denied", "NotAllowedError");
      },
    });
  });
  await officer.locator("[data-start]").click();
  await officer.getByText(/Camera permission was denied/).waitFor();
  if (
    await officer
      .locator(".participation-camera-dialog")
      .evaluate((el) => el.open)
  )
    await officer.getByLabel("Close camera scanner").click();
  await dialog.locator("[data-roster-tab]").click();
  const output = "/workspace/review-artifacts/event-participation";
  fs.mkdirSync(output, { recursive: true });
  await dialog.screenshot({ path: path.join(output, "desktop-monitor.png") });
  await officer.setViewportSize({ width: 768, height: 1024 });
  await dialog.screenshot({ path: path.join(output, "tablet-monitor.png") });
  assert.ok(
    await dialog.evaluate(
      (el) => el.getBoundingClientRect().width <= window.innerWidth,
    ),
  );
  await officer.setViewportSize({ width: 390, height: 844 });
  await dialog.screenshot({ path: path.join(output, "mobile-monitor.png") });
  const ExcelJS = require("../../vendor/exceljs/exceljs-4.4.0.min.js");
  await dialog.getByLabel("Close attendance").click();
  assert.equal(await officer.getByRole("button", {name:"Student Participation Tracklist",exact:true}).count(), 0);
  await officer.setViewportSize({ width: 1440, height: 1000 });
  await officer.locator(".event-composer > summary").click();
  const form = officer.locator("#eventForm");
  await form.locator("#eventTitle").fill("Browser Published Assembly");
  await form
    .locator("#eventDate")
    .fill(new Date(f.now + 86400000).toISOString().slice(0, 10));
  await form.locator("#eventVenue").fill("Synthetic hall");
  await form.locator("#eventStartTime").fill("08:00");
  await form.locator("#eventEndTime").fill("18:00");
  await form
    .locator("#eventDescription")
    .fill("Synthetic full browser publication");
  const times = {
    registrationOpensAtMs: new Date(f.now - 3600000 + 8 * 3600000).toISOString().slice(0, 16),
    registrationClosesAtMs: new Date(f.now + 3600000 + 8 * 3600000).toISOString().slice(0, 16),
    timeInOpensAtMs: "08:00",
    timeInClosesAtMs: "09:00",
    timeOutOpensAtMs: "17:00",
    timeOutClosesAtMs: "18:00",
  };
  for (const [field, value] of Object.entries(times))
    await form.locator(`[data-participation-schedule="${field}"]`).fill(value);
  assert.equal(await form.locator("[data-reporting-term]").count(), 0);
  await form
    .locator(".activity-schedule")
    .screenshot({ path: path.join(output, "event-form.png") });
  await form.locator('[type="submit"]').click();
  await officer.waitForFunction(
    () => document.querySelector("#eventTitle").value === "",
  );
  assert.ok(
    [...f.records.entries()].some(
      ([key, value]) =>
        key.startsWith("events/") &&
        value.title === "Browser Published Assembly" &&
        value.reminderEnabled === true &&
        value.participationVersion === 1,
    ),
  );
  const created = [...f.records.entries()].find(
    ([key, value]) =>
      key.startsWith("events/") &&
      key.split("/").length === 2 &&
      value.title === "Browser Published Assembly",
  );
  const createdId = created[0].split("/")[1];
  await officer.locator(`[data-edit-event="${createdId}"]`).click();
  await form.locator("#eventTitle").fill("Browser Edited Assembly");
  await form.locator('[type="submit"]').click();
  await officer.waitForFunction(
    () => document.querySelector("#eventTitle").value === "",
  );
  assert.equal(f.records.get(created[0]).title, "Browser Edited Assembly");
  assert.equal(f.records.get(created[0]).eligibilitySnapshotState, "ready");
  const newPolicyStudent = await pageFor("first", "/dashboard/events.html");
  const newActivity = newPolicyStudent.locator(`[data-participate-event="${createdId}"]`);
  await newPolicyStudent.locator('[data-participate-event="assembly"]').or(newActivity).first().waitFor();
  if (!(await newActivity.count())) await newPolicyStudent.locator("#eventsCalendarNext").click();
  await newPolicyStudent
    .locator(`[data-participate-event="${createdId}"]`)
    .click();
  await newPolicyStudent
    .locator(`[data-register-event="${createdId}"]`)
    .click();
  await newPolicyStudent.waitForFunction(() =>
    document
      .querySelector("#eventsRegistrationState")
      .textContent.includes("Registered"),
  );
  assert.equal(
    f.records.get("events/" + createdId + "/registrations/first")
      .academicSnapshot.section,
    "4A",
  );
  if (process.argv.includes("--participation-workflow")) {
    assert.deepEqual(errors, []);
    console.log("Student registration and QR, officer attendance, participation history, and event publish/edit passed.");
    return;
  }
  Object.assign(f.records.get("users/operator"), {
    officerPermissions: [
      "events.manage",
      "programs.manage",
      "reports.generate",
      "complaints.view",
      "complaints.review",
      "complaints.report",
    ],
  });
  f.enableReportingAssignment();
  f.records.set("complaints/report-case", {
    complaintRef: "USC-REPORT-001",
    subject: "Synthetic reporting concern",
    studentDepartment: "College of Arts and Sciences",
    status: "In Progress",
    createdAt: f.now - 60000,
    updatedAt: f.now,
    details: "PRIVATE student text",
    academicYear: "2026-2027",
    semester: "First",
  });
  f.records.set("officer_records/report-case-audit", {
    officerUid: "operator",
    module: "Complaints",
    action: "Status updated",
    recordId: "report-case",
    createdAtMs: f.now,
  });
  const reportActivity = f.records.get("events/" + createdId);
  Object.assign(reportActivity, { completedAtMs: f.now, timeOutClosesAtMs: f.now - 1 });
  for (const [key, row] of f.records) {
    if (key.startsWith("events/" + createdId + "/registrations/")) row.attendanceClosesAtMs = f.now - 1;
  }
  await officer.goto(base + "/tests/fixtures/reporting-harness.html");
  await officer.evaluate(() =>
    document.documentElement.classList.remove("usc-officer-access-pending"),
  );
  await officer.waitForFunction(() =>
    document.querySelector("#reportMessage").textContent.startsWith("Updated"),
  );
  await officer.locator("#reportEvents").selectOption("events/" + createdId);
  await officer.waitForFunction(() =>
    document.querySelector("#reportMessage").textContent.startsWith("Updated"),
  );
  assert.ok(
    (await officer.locator("#reportStats").innerText()).includes("Eligible"),
  );
  for (let level = 0; level < 4; level++)
    await officer.locator("#reportTable [data-group]").first().click();
  await officer.locator("#reportTable [data-student]").first().click();
  assert.equal(await officer.locator("dialog.report-detail").count(), 1);
  await officer.keyboard.press("Escape");
  const reportDownload = officer.waitForEvent("download");
  await officer.locator("#reportExport").click();
  const downloaded = await reportDownload;
  const reportPath = path.join(output, "reporting-attendance.xlsx");
  await downloaded.saveAs(reportPath);
  const reportingBook = new ExcelJS.Workbook();
  await reportingBook.xlsx.load(fs.readFileSync(reportPath));
  assert.ok(reportingBook.getWorksheet("Summary"));
  assert.ok(reportingBook.getWorksheet("Individual Attendance Records"));
  const eventDetails = reportingBook.getWorksheet("Event Details");
  assert.equal(eventDetails.getCell("C7").value, "Synthetic hall");
  assert.ok(eventDetails.getCell("B7").value instanceof Date);

  await officer.locator('[data-tab="complaints"]').click();
  await officer.waitForFunction(() =>
    document.querySelector("#reportMessage").textContent.startsWith("Updated"),
  );
  await officer.locator('[name="search"]').fill("USC-REPORT-001");
  await officer.waitForFunction(() =>
    document
      .querySelector("#reportTable")
      .textContent.includes("Synthetic reporting concern"),
  );
  await officer.locator('[name="search"]').fill("nonexistent-ref");
  await officer.waitForFunction(() =>
    document
      .querySelector("#reportTable")
      .textContent.includes("No complaints found"),
  );
  await officer.locator('[data-tab="activities"]').click();
  await officer.waitForFunction(() =>
    document.querySelector("#reportMessage").textContent.startsWith("Updated"),
  );
  assert.ok(
    (await officer.locator("#reportTable").innerText()).includes(
      "Report export authorized",
    ),
  );
  assert.equal(await officer.locator("#reportEvents").inputValue(), "__all__");
  await officer
    .locator('[name="activityType"]')
    .selectOption("module:Reporting");
  await officer.waitForFunction(
    () =>
      document.querySelector("#reportingRoot").getAttribute("aria-busy") ===
        "false" &&
      document
        .querySelector("#reportTable")
        .textContent.includes("Report export authorized"),
  );
  assert.ok(
    !(await officer.locator("#reportTable").innerText()).includes(
      "Status updated",
    ),
  );
  const activityDownload = officer.waitForEvent("download");
  await officer.locator("#reportExport").click();
  const activityFile = await activityDownload;
  await activityFile.saveAs(
    path.join(output, "reporting-filtered-activity.xlsx"),
  );
  const activityBook = new ExcelJS.Workbook();
  await activityBook.xlsx.load(
    fs.readFileSync(path.join(output, "reporting-filtered-activity.xlsx")),
  );
  const activitySheet = activityBook.getWorksheet("Activity Records");
  assert.equal(activitySheet.getCell("D7").value, "Reporting");
  assert.equal(
    activityBook.getWorksheet("Events and Participation").rowCount,
    6,
  );
  await officer
    .locator('[name="activityType"]')
    .selectOption("module:Complaints");
  await officer.locator('[name="academicYear"]').fill("2026-2027");
  await officer.locator('[name="semester"]').fill("First");
  await officer
    .locator('[name="college"]')
    .selectOption("College of Arts and Sciences");
  await officer.waitForFunction(
    () =>
      document.querySelector("#reportingRoot").getAttribute("aria-busy") ===
        "false" &&
      document
        .querySelector("#reportTable")
        .textContent.includes("Status updated"),
  );
  assert.ok(
    !(await officer.locator("#reportTable").innerText()).includes(
      "Report export authorized",
    ),
  );
  await officer.locator("#reportEvents").selectOption("events/" + createdId);
  await officer.waitForFunction(
    () =>
      document.querySelector("#reportingRoot").getAttribute("aria-busy") ===
        "false" &&
      document
        .querySelector("#reportTable")
        .textContent.includes("No records found"),
  );
  await officer.locator('#reportFilters [type="reset"]').click();
  await officer.waitForFunction(
    () =>
      document.querySelector("#reportingRoot").getAttribute("aria-busy") ===
        "false" &&
      document
        .querySelector("#reportTable")
        .textContent.includes("Report export authorized"),
  );
  for (const [width, name] of [
    [1440, "desktop"],
    [768, "tablet"],
    [390, "mobile"],
  ]) {
    await officer.setViewportSize({ width, height: 1000 });
    await officer.screenshot({
      path: path.join(output, "reporting-" + name + ".png"),
      fullPage: true,
    });
    assert.ok(
      await officer.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
  }
  console.log(
    "PASS: reporting drill-down, student modal, real Excel download, complaint search/empty state, activity audit, responsive layouts. Synthetic database/Auth only.",
  );
  await officer.setViewportSize({width:1440,height:1000});
  const departments = [
    ["College of Arts and Sciences","CAS"],
    ["College of Nursing and Health Sciences","CONHS"],
    ["College of Engineering","COENG"],
    ["College of Education","COED"],
    ["College of Industrial Technology","CIT"],
  ];
  for (const [college, abbreviation] of departments.slice(1)) f.records.set("events/assembly/registrations/chart-"+abbreviation, {
    studentUid:"chart-"+abbreviation, fullName:"Synthetic "+abbreviation,studentId:"CHART-"+abbreviation,college,program:"Synthetic "+abbreviation,yearLevel:"Fourth Year",section:"4A",registeredAtMs:f.now-500,timeInAtMs:f.now-100,
  });
  const landscapeImage='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="450"><rect width="600" height="450" fill="#dceefa"/><text x="40" y="220" fill="#245b91" font-size="32">Synthetic event poster</text></svg>');
  await officer.unroute('**/shared/engagement-analytics.js*');
  for(const [source,id] of [['events','assembly'],['programs','service']]) {
    f.records.get(source+'/'+id).imageUrl=landscapeImage;
    f.records.set(source + '/layout-peer', {
      ...f.records.get(source+'/'+id),
      title: 'Short title',
      imageUrl: '',
      publishedAtMs: f.now + 1000,
    });
    await officer.setViewportSize({width:1440,height:1000});
    await officer.goto(base+'/usc-admin/'+source+'/'+source+'.html');
    await officer.evaluate(()=>document.documentElement.classList.remove('usc-officer-access-pending'));
    const card = officer.locator(`[data-record-id="${id}"]`);
    const peer = officer.locator('[data-record-id="layout-peer"]');
    await card.waitFor();
    await peer.waitFor();
    const workspace = officer.locator('.main');
    const workspaceStyles = await workspace.evaluate((main) => {
      const wrappers = [main, ...main.querySelectorAll(
        '.hero, .engagement-chart-panel, .event-composer, .event-library, .module-card-head, .event-list-toolbar',
      )];
      const boxes = () => wrappers.map((node) => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return [x, y, width, height];
      });
      const flattened = wrappers.every((node) => {
        const style = getComputedStyle(node);
        const divider = node.matches('.hero, .engagement-chart-panel, .event-composer, .event-library, .event-list-toolbar');
        return style.borderTopColor === 'rgba(0, 0, 0, 0)'
          && (divider ? style.boxShadow.includes('0px -1px 0px 0px inset') : style.boxShadow === 'none')
          && (node === main || style.backgroundColor === 'rgba(0, 0, 0, 0)')
          && style.backgroundImage === 'none';
      });
      const after = boxes();
      const sheet = document.querySelector('link[href*="activity-workspace.css"]').sheet;
      sheet.disabled = true;
      const before = boxes();
      sheet.disabled = false;
      return { flattened, before, after };
    });
    assert.ok(workspaceStyles.flattened);
    assert.deepEqual(workspaceStyles.before, workspaceStyles.after);
    assert.notEqual(await card.evaluate((node) => getComputedStyle(node).borderTopColor), 'rgba(0, 0, 0, 0)');
    await workspace.evaluate((node) => { node.scrollTop = 0; });
    const library = workspace.locator(".event-library");
    const libraryHeading = library.locator(".module-card-head");
    await libraryHeading.hover({ position: { x: 180, y: 25 } });
    const glow = () => library.evaluate((node) => getComputedStyle(node).backgroundImage);
    const firstGlow = await glow();
    assert.match(firstGlow, /radial-gradient/);
    await libraryHeading.hover({ position: { x: 260, y: 25 } });
    assert.notEqual(await glow(), firstGlow);
    await workspace.screenshot({ path: path.join(output, source + "-workspace-glow.png") });
    await officer.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await glow(), "none");
    await officer.emulateMedia({ reducedMotion: "no-preference" });
    await libraryHeading.hover({ position: { x: 280, y: 25 } });
    assert.match(await glow(), /radial-gradient/);
    await officer.mouse.move(1, 1);
    assert.equal(await glow(), "none");
    const composer = workspace.locator(".event-composer > summary");
    await composer.click();
    assert.equal(await workspace.locator(".event-composer").getAttribute("open"), "");
    const formSurface = await workspace.locator(".participation-schedule-group").first()
      .evaluate((node) => getComputedStyle(node).borderTopColor);
    assert.equal(formSurface, 'rgba(0, 0, 0, 0)');
    await composer.click();
    assert.equal(await card.getByRole("button", { name: "View Details", exact: true }).count(), 1);
    assert.equal(await card.getByRole("link", { name: "Activity history" }).count(), 0);
    const cardSize = await card.boundingBox();
    const peerSize = await peer.boundingBox();
    assert.ok(Math.abs(cardSize.height - peerSize.height) < 1);
    assert.ok(Math.abs(cardSize.width - peerSize.width) < 1);
    const status = card.locator(".event-summary-status");
    const label = (await status.innerText()).trim();
    const { STATUS_DEFINITIONS } = await import("../../shared/engagement-report-model.mjs");
    const chartColor = STATUS_DEFINITIONS.find((entry) => entry.name === label).color;
    assert.equal(
      await status.evaluate((node) => getComputedStyle(node).getPropertyValue("--activity-status-color").trim()),
      chartColor,
    );
    assert.equal(await card.getByRole("button", { name: "More actions" }).count(), 0);
    const actions = card.locator(".event-secondary-actions");
    assert.deepEqual((await actions.getByRole("button").allTextContents()).map(label => label.trim()), ["View Details", "Edit", "Archive"]);
    await card.screenshot({ path: path.join(output, source + "-inline-actions.png") });
    await card.locator('[data-view-details]').click();
    const detail=officer.locator('.event-full-detail-dialog[open]');
    assert.ok((await detail.locator('.event-full-detail-info').innerText()).includes('Synthetic'));
    assert.equal(await detail.locator('.event-full-detail-media img').count(),1);
    assert.deepEqual(await detail.locator('.event-attendance-schedule dt').allTextContents(), ['Time-in', 'Time-out']);
    assert.ok((await detail.locator('.event-attendance-schedule dd').first().innerText()).includes(' – '));
    const bounds=await detail.boundingBox();assert.ok(bounds.width>900);assert.ok(Math.abs(bounds.x+bounds.width/2-720)<2);assert.ok(Math.abs(bounds.y+bounds.height/2-500)<2);
    assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await detail.screenshot({path:'/workspace/review-artifacts/event-participation/'+source+'-landscape-details.png'});
    await officer.setViewportSize({width:390,height:844});
    assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await detail.screenshot({path:'/workspace/review-artifacts/event-participation/'+source+'-mobile-details.png'});
    await officer.keyboard.press('Escape');assert.equal(await officer.locator('.event-full-detail-dialog[open]').count(),0);
    assert.ok(await card.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
    f.records.delete(source + '/layout-peer');
  }
  await officer.setViewportSize({width:1440,height:1000});
  await officer.goto(base+'/usc-admin/events/events.html');await officer.evaluate(()=>document.documentElement.classList.remove('usc-officer-access-pending'));
  await officer.locator('#engagementAnalytics .engagement-open').click();
  const analyticsModal=officer.locator('.engagement-report-dialog');
  await analyticsModal.locator('details.engagement-record').first().waitFor();
  assert.equal(await analyticsModal.locator('details.engagement-record[open]').count(),0);
  assert.equal(await officer.locator('dialog[open]').count(),1);
  assert.equal(await officer.locator('[data-detailed-analytics]').count(),0);
  const assemblyCard=analyticsModal.locator('[data-report-id="assembly"]');
  await assemblyCard.locator(':scope > summary').click();
  assert.equal(await assemblyCard.locator(".module-analytics-panel,table").count(), 0);
  const reportBounds = await analyticsModal.boundingBox();
  assert.ok(Math.abs(reportBounds.x + reportBounds.width / 2 - 720) < 2);
  assert.ok(reportBounds.width >= 1440 * .89 && reportBounds.height <= 1000 * .91);
  await assemblyCard.locator("[data-view-analytics]").click();
  const phaseAnalytics = officer.getByRole("dialog", { name: "Activity data analytics" });
  await phaseAnalytics.locator("[data-department]").waitFor();
  const exportNotice = "Reports are available once the activity is completed and attendance records are finalized.";
  await phaseAnalytics.getByText(exportNotice, { exact: true }).waitFor();
  for (const control of await phaseAnalytics.locator("[data-export]").all()) assert(await control.isDisabled());
  await phaseAnalytics.locator(".ma-records tbody tr").first().waitFor();
  const assembly = f.records.get("events/assembly");
  Object.assign(assembly, { completedAtMs: f.now, timeOutClosesAtMs: f.now - 1 });
  for (const [key, row] of f.records) {
    if (key.startsWith("events/assembly/registrations/")) {
      row.attendanceClosesAtMs = f.now - 1;
      row.reportUpdatedAtMs = f.now;
    }
  }
  await phaseAnalytics.getByText(exportNotice, { exact: true }).waitFor({ state: "hidden", timeout: 25000 });

  await phaseAnalytics.evaluate(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const analyticsBounds = await phaseAnalytics.boundingBox();
  assert.ok(Math.abs(analyticsBounds.x + analyticsBounds.width / 2 - 720) < 2);
  assert.ok(Math.abs(analyticsBounds.y + analyticsBounds.height / 2 - 500) < 2);
  assert.equal(await phaseAnalytics.locator("[data-program]").count(), 0);
  assert.equal(await phaseAnalytics.locator("[data-section]").count(), 0);
  const { chartColor } = await import("../../shared/chart-colors.mjs");
  for (const [college, abbreviation] of departments) {
    const group = phaseAnalytics.locator(`button[data-college="${college}"]`);
    assert.equal(await group.locator(".ma-pair > span").count(), 2);
    for (const [index, label] of ["Registered", "Attended"].entries()) {
      assert.ok((await group.locator(".ma-pair > span").nth(index).getAttribute("style")).includes(chartColor(label)));
    }
    assert.ok((await group.textContent()).includes(abbreviation));
  }
  await phaseAnalytics.locator('[data-college="College of Arts and Sciences"]').click();
  await phaseAnalytics.locator("[data-program]").first().click();
  await phaseAnalytics.locator('[data-year="4"]').click();
  await phaseAnalytics.locator("[data-section]").first().click();
  assert.equal(await phaseAnalytics.getByRole("button", { name: "Generate Narrative Report" }).count(), 0);
  const records = phaseAnalytics.locator(".ma-records");
  assert.equal(await records.locator('[data-academic-filter="college"]').inputValue(), "");
  await records.locator('[data-academic-filter="college"]').selectOption("College of Arts and Sciences");
  assert.ok((await records.innerText()).includes("990001"));
  const scopedDownload = officer.waitForEvent("download");
  await phaseAnalytics.locator('[data-export="attendees"]').click();
  const scopedBook = new ExcelJS.Workbook();
  await scopedBook.xlsx.load(fs.readFileSync(await (await scopedDownload).path()));
  assert.ok(scopedBook.getWorksheet("Individual Attendance Records"));
  const scopedContents = JSON.stringify(scopedBook.model);
  assert.ok(scopedContents.includes("990001"));
  assert.ok(!scopedContents.includes("Service Program"));
  assert.ok(!scopedContents.includes("CHART-COENG"));
  await phaseAnalytics.locator("[data-student-search]").fill("not-a-student");
  assert.ok((await records.innerText()).includes("No matching students"));
  await phaseAnalytics.locator("[data-reset]").click();
  assert.equal(await phaseAnalytics.locator("[data-department]").inputValue(), "");
  assert.equal(await records.locator('[data-academic-filter="college"]').inputValue(), "College of Arts and Sciences");
  await records.locator("[data-clear-records]").click();
  assert.equal(await phaseAnalytics.locator("[data-section]").count(), 0);
  await phaseAnalytics.evaluate(dialog => { dialog.scrollTop = 0; });
  await phaseAnalytics.screenshot({ path: path.join(output, "participation-analytics-desktop.png") });
  await officer.setViewportSize({width:390,height:844});
  const mobileBounds = await phaseAnalytics.boundingBox();
  assert.ok(mobileBounds.x >= 0 && mobileBounds.x + mobileBounds.width <= 391);
  assert.ok(Math.abs(mobileBounds.x + mobileBounds.width / 2 - 195) < 2);
  assert.ok(Math.abs(mobileBounds.y + mobileBounds.height / 2 - 422) < 2);
  assert.ok(await phaseAnalytics.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await phaseAnalytics.screenshot({ path: path.join(output, "participation-analytics-mobile.png") });
  await phaseAnalytics.getByRole("button", { name: "Back to Detailed Report" }).click();
  assert.equal(await assemblyCard.getAttribute("open"), "");
  await analyticsModal.locator(".engagement-close").click();
  await officer.locator("#engagementAnalytics .engagement-open").click();
  assert.equal(await analyticsModal.locator("details.engagement-record[open]").count(), 0);
  await analyticsModal.locator(".engagement-close").click();
  await officer.goto(base+'/usc-admin/programs/programs.html');
  await officer.evaluate(()=>document.documentElement.classList.remove('usc-officer-access-pending'));
  await officer.locator("#engagementAnalytics .engagement-open").click();
  assert.equal(await officer.getByRole("button", {name:"Student Participation Tracklist",exact:true}).count(), 0);
  const serviceCard = officer.locator('[data-report-id="service"]');
  await serviceCard.locator("summary").click();
  assert.equal(await serviceCard.locator(".module-analytics-panel,table").count(), 0);
  await serviceCard.locator("[data-view-analytics]").click();
  await phaseAnalytics.locator("[data-department]").waitFor();
  await phaseAnalytics.getByText(exportNotice, { exact: true }).waitFor();
  for (const control of await phaseAnalytics.locator("[data-export]").all()) assert(await control.isDisabled());
  assert.ok(!(await phaseAnalytics.innerText()).includes("General Assembly"));
  assert.equal(await officer.getByRole("dialog").count(), 1);
  await phaseAnalytics.getByRole("button", { name: "Back to Detailed Report" }).click();
  await officer.locator(".engagement-close").click();
  for (let i = 0; i < 12; i++) {
    f.records.set("complaints/chart-fixture-" + i, {
      ...f.records.get("complaints/report-case"),
      college: "Synthetic department with a long name " + i,
      studentDepartment: "Synthetic department with a long name " + i,
    });
  }
  await officer.setViewportSize({ width: 1440, height: 1000 });
  await officer.goto(base+'/usc-admin/complaints/complaints.html');await officer.evaluate(()=>document.documentElement.classList.remove('usc-officer-access-pending'));
  const inbox = officer.getByRole("table", { name: "Complaint Records" });
  await inbox.locator("tbody tr[data-complaint-row]").first().waitFor();
  const borders = await inbox.evaluate(table => {
    const header = [...table.tHead.rows[0].cells].map(cell => getComputedStyle(cell));
    const rows = [...table.tBodies[0].rows].map(row => [...row.cells].map(cell => getComputedStyle(cell)));
    return {
      insideColumns: [header, ...rows].every(row => row.slice(1).every(cell => cell.borderInlineStartWidth === "1px")),
      insideRows: [header, ...rows.slice(0, -1)].every(row => row.every(cell => cell.borderBottomWidth === "1px")),
      outerEdges: [header, ...rows].every(row => row[0].borderInlineStartWidth === "0px" && row.at(-1).borderInlineEndWidth === "0px")
        && header.every(cell => cell.borderTopWidth === "0px")
        && rows.at(-1).every(cell => cell.borderBottomWidth === "0px"),
    };
  });
  assert.deepEqual(borders, { insideColumns: true, insideRows: true, outerEdges: true });
  await inbox.locator("thead").scrollIntoViewIfNeeded();
  const inboxBounds = await inbox.boundingBox();
  await officer.screenshot({
    path: path.join(output, "complaint-inbox-gridlines.png"),
    clip: { ...inboxBounds, height: Math.min(330, inboxBounds.height) },
  });
  const statusChart = officer.locator("#complaintStatusChart");
  await statusChart.getByText("Submitted", { exact: true }).waitFor();
  assert.equal(await officer.locator("#academicBreakdownDialog").count(), 0);
  assert.equal(await officer.getByText("Academic Breakdown", { exact: true }).count(), 0);
  await officer.getByRole('button',{name:'Complaint Reports',exact:true}).click();
  const reportFrame=officer.frameLocator('.complaint-report-dialog iframe');
  const complaintDialog = officer.getByRole("dialog", { name: "Complaint reports" });
  await reportFrame.locator('#reportMessage').filter({hasText:'Updated'}).waitFor();
  assert.equal(await reportFrame.locator('[data-tab="attendance"]').count(),0);assert.ok((await reportFrame.locator('#reportTable').innerText()).includes('Synthetic reporting concern'));
  assert.equal(await reportFrame.locator('#reportEvents option').count(),0);
  const downloadButton = reportFrame.locator(".report-export-footer #reportExport");
  const complaintCharts = reportFrame.locator("#reportCharts > .report-card");
  const departmentList = complaintCharts.nth(1).locator(".report-breakdown-list");
  await departmentList.getByRole("button", { name: /Not Recorded/ }).waitFor();
  assert.equal(await departmentList.getByRole("button", { name: /Synthetic department/ }).count(), 0);
  const swatches = await departmentList.locator(".report-chart-swatch").evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).backgroundColor));
  assert.ok(new Set(swatches).size > 1);
  const checkReportPosition = async () => {
    const { width, height } = officer.viewportSize();
    const dialogBox = await complaintDialog.boundingBox();
    assert.ok(Math.abs(dialogBox.x + dialogBox.width / 2 - width / 2) < 2);
    assert.ok(Math.abs(dialogBox.y + dialogBox.height / 2 - height / 2) < 2);
    const downloadBox = await downloadButton.boundingBox();
    const frameBox = await complaintDialog.locator("iframe").boundingBox();
    assert.ok(frameBox.y + frameBox.height - downloadBox.y - downloadBox.height <= 26);
    assert.ok(downloadBox.y + downloadBox.height <= frameBox.y + frameBox.height);
  };
  await checkReportPosition();
  const boundsByChart = await Promise.all([0, 1, 2, 3].map((index) => complaintCharts.nth(index).boundingBox()));
  assert.equal(boundsByChart[0].y, boundsByChart[1].y);
  assert.equal(boundsByChart[2].y, boundsByChart[3].y);
  assert.ok(boundsByChart[1].x > boundsByChart[0].x);
  await officer.screenshot({ path: path.join(output, "complaint-reports-centered.png") });
  await reportFrame.locator("#reportCharts").evaluate((node) => node.scrollIntoView({ block: "start" }));
  await checkReportPosition();
  await officer.screenshot({ path: path.join(output, "complaint-reports-charts.png") });
  assert.equal(await reportFrame.getByRole("button", { name: "Generate Narrative Report" }).count(), 0);
  assert.equal(await reportFrame.getByText("Verified resolution rate", { exact: true }).count(), 0);
  assert.equal(await reportFrame.getByRole("heading", { name: "Complaint Status by Department" }).count(), 0);
  const complaintDownload = officer.waitForEvent("download");
  await downloadButton.click();
  assert.match((await complaintDownload).suggestedFilename(), /\.xlsx$/);
  await officer.setViewportSize({ width: 390, height: 844 });
  await checkReportPosition();
  const [firstChart, secondChart] = await Promise.all([complaintCharts.first().boundingBox(), complaintCharts.nth(1).boundingBox()]);
  assert.equal(firstChart.x, secondChart.x);
  assert.ok(secondChart.y > firstChart.y);
  await officer.screenshot({ path: path.join(output, "complaint-reports-mobile.png") });
  await officer.setViewportSize({ width: 1440, height: 1000 });
  await officer.goto(base + "/usc-admin/overview/overview.html");
  await officer.evaluate(() => document.documentElement.classList.remove("usc-officer-access-pending"));
  const dashboardUrl = officer.url();
  for (const [key, title] of [["event", "Events detailed report"], ["program", "Programs detailed report"], ["complaint", "Complaint reports"]]) {
    const tile = officer.locator(`.general-analytics-item[data-summary="${key}"]`);
    await tile.click();
    const dialog = officer.getByRole("dialog", { name: title, exact: true });
    await dialog.waitFor();
    assert.equal(officer.url(), dashboardUrl);
    if (key === "complaint") {
      await dialog.frameLocator("iframe").getByRole("heading", { name: "Complaint status", exact: true }).waitFor();
      await officer.screenshot({ path: path.join(output, "dashboard-complaints-analytics.png") });
    } else {
      await dialog.locator(".engagement-record").first().waitFor();
    }
    await dialog.getByRole("button", { name: /close/i }).click();
    await dialog.waitFor({ state: "hidden" });
  }
  assert.match(await officer.locator('[data-summary="student"]').getAttribute("href"), /student-analytics\.html/);
  f.db.getAll = async (...args) => Promise.all(args.slice(0, -1).map(async ref => ({
    id: ref.path.split("/").at(-1), data: (await ref.get()).data,
  })));
  const studentAccount = f.records.get("users/first");
  f.records.set("student_signin_stats/first", {
    department: studentAccount.college, program: studentAccount.program,
    signInCount: 3, firstSignInAt: f.now - 3600000, lastSignInAt: f.now,
  });
  await officer.goto(base + "/usc-admin/overview/student-analytics.html");
  await officer.evaluate(() => document.documentElement.classList.remove("usc-officer-access-pending"));
  await officer.getByRole("button", { name: "Generate Student Analytics Reports" }).click();
  const studentReports = officer.getByRole("dialog", { name: "Student Analytics reports" });
  await studentReports.getByText("1 accounts · 1 signed-in students · 3 lifetime sign-ins").waitFor();
  await studentReports.getByLabel("Department").selectOption(studentAccount.college);
  const studentReportDownload = officer.waitForEvent("download");
  await studentReports.getByRole("button", { name: "Generate Excel Report" }).click();
  const studentReportBook = new ExcelJS.Workbook();
  await studentReportBook.xlsx.load(fs.readFileSync(await (await studentReportDownload).path()));
  assert.equal(studentReportBook.getWorksheet("Student Activity Records").getCell("A7").value, "Restricted");
  await studentReports.getByRole("button", { name: "Close", exact: true }).click();
  await officer.goto(base + "/usc-admin/officer-tracklist/officer-tracklist.html");
  await officer.evaluate(() => document.documentElement.classList.remove("usc-officer-access-pending"));
  const activityReportDownload = officer.waitForEvent("download");
  await officer.getByRole("button", { name: "Generate Excel Report" }).click();
  const officerBook = new ExcelJS.Workbook();
  await officerBook.xlsx.load(fs.readFileSync(await (await activityReportDownload).path()));
  assert.ok(officerBook.getWorksheet("Activity Records").rowCount > 6);
  console.log('PASS: dedicated analytics modal, accordion state restoration, actual department colors/labels, Events and Programs navigation, scoped export, responsive layouts and module-owned complaint reports.');
  console.log("Browser errors:", errors);
  assert.deepEqual(errors, []);
  await browser.close();
  console.log(
    "PASS: stable QR, expand/download, UI registration, identity preview before confirm, high-resolution QR camera decode, time-in/out, history, removed module tracklist entry points, camera denial, event publishing/editing, desktop/tablet/mobile. Hardware cameras and live data not used.",
  );
})()
  .catch(async (error) => {
    console.error(error);

    for (const context of browser?.contexts() || [])
      for (const page of context.pages())
        await page.screenshot({
          path:
            "/tmp/participation-failure-" +
            context.pages().indexOf(page) +
            "-" +
            browser.contexts().indexOf(context) +
            ".png",
        });
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    server.close();
  });
