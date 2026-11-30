// Real browser modules with isolated, paginated registration fixtures.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const ExcelJS = require("../../vendor/exceljs/exceljs-4.4.0.min.js");

const root = path.resolve(__dirname, "../..");
const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://localhost").pathname;
  if (name === "/")
    return res.end(
      "<!doctype html><body style='font-family:Arial,sans-serif'><main id='report'></main><div id='form'></div>",
    );
  const file = path.join(root, name);
  if (
    !file.startsWith(root + "/") ||
    !fs.existsSync(file) ||
    !fs.statSync(file).isFile()
  ) {
    res.writeHead(404).end();
    return;
  }
  const type = path.extname(name);
  res.setHeader(
    "Content-Type",
    [".js", ".mjs"].includes(type)
      ? "text/javascript"
      : type === ".css"
        ? "text/css"
        : "text/html",
  );
  res.end(fs.readFileSync(file));
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    args: ["--no-sandbox"],
  });
  try {
    for (const source of ["events", "programs"]) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 960 },
        acceptDownloads: true,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        route.request().url().startsWith(base)
          ? route.continue()
          : route.abort(),
      );
      await page.route("**/shared/hosted-management-client.js", (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: `export async function hostedManagementCall(action, args) {
          if (action === "reportingExportAudit") return { generatedBy: "Test Officer", atMs: Date.now() };
          if (action !== "reportingPage" || args.source !== "${source}" || !["selected", "other"].includes(args.eventId))
            throw Error("Wrong activity");
          globalThis.analyticsReads++;
          const out = args.eventId === "other" ? globalThis.otherRows :
            args.since != null ? globalThis.deltaRows : globalThis.fixtureRows;
          const offset = Number(args.after || 0);
          return { rows: out.slice(offset, offset + 40), next: offset+40 < out.length ? String(offset+40) : null,
            event: { id: args.eventId, source: args.source, title: args.eventId === "other" ? "Other Activity" : "Selected Activity", venue: "USC Hall",
              eventDate: "2026-11-29", timeOutClosesAtMs: Date.now()+3600000 }, nowMs: Date.now(), mayViewRecords: true };
        }`,
        }),
      );
      await page.goto(base);
      await page.evaluate(async (source) => {
        const { mountEngagementAnalytics } =
          await import("/shared/engagement-analytics.js");
        const { bindParticipationForm } =
          await import("/shared/participation-form.js");
        await Promise.all(
          ["/shared/engagement-analytics.css", "/shared/participation.css"].map(
            (href) =>
              new Promise((resolve) => {
                const link = Object.assign(document.createElement("link"), {
                  href,
                  rel: "stylesheet",
                  onload: resolve,
                });
                document.head.append(link);
              }),
          ),
        );
        globalThis.analyticsReads = 0;
        const sampleTime = Date.now() - 300000;
        globalThis.deltaRows = [];
        globalThis.fixtureRows = Array.from({ length: 55 }, (_, i) => ({
          uid: "student" + i,
          registeredAtMs: sampleTime - 1000,
          timeInAtMs: i ? sampleTime : null,
          timeOutAtMs: i ? sampleTime + 1000 : null,
          academicSnapshot: {
            fullName: i === 1 ? "A Sample Student" : "Sample Student " + i,
            studentId: String(i).padStart(5, "0"),
            college: i === 51 ? "College of Education" : "College of Arts and Sciences",
            program: i === 51 ? "BSEd" : i === 52 ? "BS Psychology" : "BSIT",
            yearLevel: i === 51 || i === 53 ? "Second Year" : i === 52 ? "Third Year" : "Fourth Year",
            section: ({51: "2A", 52: "3A", 53: "2A", 54: "4B"})[i] || "4A",
          },
        }));
        globalThis.otherRows = [fixtureRows[51]];
        mountEngagementAnalytics(document.querySelector("#report"), {
          kind: source,
          canGenerate: () => true,
        }).update(
          [
            {
              id: "selected",
              title: "Selected Activity",
              eventDate: "2026-11-29",
              venue: "USC Hall",
              category: "Test",
              audience: "All Students",
              registrationMode: "internal",
              status: "Published",
              startTime: "08:00",
              endTime: "18:00",
            },
            { id: "other", title: "Other Activity", eventDate: "2026-11-30", status: "Published", registrationMode: "internal" },
          ],
          new Map([
            ["selected", { state: "ready", records: fixtureRows.map((row) => row.academicSnapshot) }],
            ["other", { state: "ready", records: otherRows.map((row) => row.academicSnapshot) }],
          ]),
        );
        const real = new DOMParser().parseFromString(
          await fetch(`/usc-admin/${source}/${source}.html`).then((response) =>
            response.text(),
          ),
          "text/html",
        );
        const form = real.querySelector("form#eventForm");
        document.querySelector("#form").append(form);
        globalThis.formBinding = bindParticipationForm(form);
      }, source);
      const form = page.locator("#eventForm");
      assert.equal(await form.getByText("Registration Method", { exact: true }).count(), 0);
      assert.equal(
        await form
          .locator("#eventRegistrationMode,[data-reporting-term]")
          .count(),
        0,
      );
      await form.locator("#eventDate").fill("2026-12-05");
      const registration = form.locator(
        '[data-participation-schedule="registrationOpensAtMs"]',
      );
      assert.equal(await registration.inputValue(), "");
      await registration.fill("2026-11-29T09:00");
      await form
        .locator('[data-participation-schedule="registrationClosesAtMs"]')
        .fill("2026-12-04T09:00");
      const timeIn = form.locator(
        '[data-participation-schedule="timeInOpensAtMs"]',
      );
      assert.equal(await form.locator("[data-attendance-date], #eventReminderEnabled").count(), 0);
      const schedule = form.locator(".activity-schedule");
      assert.deepEqual(await schedule.locator("legend").allTextContents(), ["Registration", "Attendance time-in", "Attendance time-out"]);
      assert.match(await schedule.locator(":scope > :last-child").textContent(), /Require current enrollment verification/);
      await timeIn.fill("07:00");
      await form.locator("#eventDate").fill("2026-12-06");
      assert.equal(await registration.inputValue(), "2026-11-29T09:00");
      assert.equal(await timeIn.inputValue(), "07:00");
      for (const [key, time] of [
        ["timeInClosesAtMs", "08:45"],
        ["timeOutOpensAtMs", "16:00"],
        ["timeOutClosesAtMs", "18:00"],
      ])
        await form.locator(`[data-participation-schedule="${key}"]`).fill(time);
      const audience = form.getByLabel("Audience");
      assert.deepEqual(await audience.locator("option").allTextContents(), ["All Departments", "Selected Group"]);
      assert.equal(await form.locator("#eventParticipationNotes").count(), 0);
      await audience.selectOption("Selected Group");
      await assert.rejects(page.evaluate(() => formBinding.read()), /at least one department/);
      await form.getByRole("checkbox", { name: "College of Education", exact: true }).check();
      await form.getByRole("checkbox", { name: "College of Arts and Sciences", exact: true }).check();
      await form.getByRole("checkbox", { name: "Bachelor of Science in Information Technology", exact: true }).check();
      assert.equal(await form.getByRole("group", { name: "Programs in College of Education" }).isVisible(), true);
      assert.equal(await form.getByRole("group", { name: "Programs in College of Engineering" }).count(), 0);
      assert.equal(await form.locator(".activity-audience-grid").evaluate(grid =>
        getComputedStyle(grid).gridTemplateColumns.split(" ").length), 2);
      const artifactDirectory = process.env.SSU_REVIEW_ARTIFACTS;
      if (artifactDirectory) {
        await form.locator(".activity-audience-groups").screenshot({ path: path.join(artifactDirectory, `two-column-audience-${source}.png`) });
        await form.locator(".activity-schedule").screenshot({ path: path.join(artifactDirectory, `time-only-attendance-${source}.png`) });
      }
      const selected = await page.evaluate(() => formBinding.read());
      assert.deepEqual(selected.targetParticipants.programsByCollege, {
        "College of Education": [],
        "College of Arts and Sciences": ["Bachelor of Science in Information Technology"],
      });
      await audience.selectOption("All Departments");
      assert.equal(await form.getByRole("group", { name: "Target departments" }).count(), 0);
      await audience.selectOption("Selected Group");
      const saved = await page.evaluate(() => formBinding.read());
      assert.equal(saved.registrationMode, "internal");
      assert.equal(saved.timeInOpensAtMs, Date.parse("2026-12-06T07:00+08:00"));
      assert.equal(
        saved.timeOutClosesAtMs,
        Date.parse("2026-12-06T18:00+08:00"),
      );
      await page.evaluate(
        (config) =>
          formBinding.fill({
            id: "saved",
            eventDate: "2026-12-06",
            participationStarted: true,
            ...config,
          }),
        saved,
      );
      assert.deepEqual(await page.evaluate(() => formBinding.read()), saved);

      await page
        .getByRole("button", { name: "View Detailed Analytics" })
        .click();
      const report = page.locator(".engagement-report-dialog");
      const card = report.locator('[data-report-id="selected"]');
      const other = report.locator('[data-report-id="other"]');
      await card.locator("summary").click();
      if (process.env.SSU_REVIEW_ARTIFACTS)
        await report.screenshot({ path: path.join(process.env.SSU_REVIEW_ARTIFACTS, `centered-analytics-${source}-details.png`) });
      await other.locator("summary").click();
      assert.equal(await card.getAttribute("open"), null);
      assert.equal(await page.evaluate(() => analyticsReads), 0);
      await other.getByRole("button", { name: "View Analytics" }).click();
      await page.locator(".ma-report-heading h3").filter({ hasText: "Other Activity" }).waitFor();
      assert.equal(await page.locator(".ma-summary article").first().locator("strong").innerText(), "1");
      await page.keyboard.press("Escape");
      await other.getByRole("button", { name: "View Analytics" }).waitFor();
      assert.equal(await other.getAttribute("open"), "");
      assert.equal(await other.getByRole("button", { name: "View Analytics" }).evaluate((button) => button === document.activeElement), true);
      await report.locator("[data-record]").selectOption("selected");
      await card.locator("summary").click();
      assert.equal(await card.getByRole("heading", { name: source === "events" ? "Event Details" : "Program Details" }).count(), 1);
      assert.equal(await card.locator("dl").getByText("USC Hall", { exact: true }).count(), 1);
      assert.equal(
        await card.locator(".module-analytics-panel,table").count(),
        0,
      );
      assert.equal(await page.evaluate(() => analyticsReads), 1);
      await card.getByRole("button", { name: "View Analytics" }).click();
      const analytics = page.getByRole("dialog", {
        name: "Activity data analytics",
      });
      await analytics.locator(".ma-program-pie").waitFor();
      const centered = async () => {
        const bounds = await analytics.boundingBox();
        const { width, height } = page.viewportSize();
        assert.ok(Math.abs(bounds.x + bounds.width / 2 - width / 2) < 2);
        assert.ok(Math.abs(bounds.y + bounds.height / 2 - height / 2) < 2);
      };
      await centered();
      assert.equal(await analytics.locator(".ma-report-heading h3").innerText(), "Selected Activity");
      assert.equal(await analytics.locator(".ma-breadcrumb [aria-current]").innerText(), "University-wide");
      assert.equal(await analytics.getByRole("heading", { name: "Year Level Analytics", exact: true }).count(), 1);
      assert.equal(await analytics.getByRole("heading", { name: "Live Attendance Records" }).count(), 0);
      assert.equal(await analytics.locator('[data-year="4"] .ma-pair b').innerText(), "98.08%");
      assert.equal(await analytics.locator("[data-section]").count(), 0);
      assert.equal(await analytics.locator(".ma-program-legend").getByText("BSEd", { exact: true }).count(), 1);
      assert.equal(await analytics.locator("[data-program]").count(), 0);
      assert.equal(
        await analytics
          .locator(".ma-summary article")
          .first()
          .locator("strong")
          .innerText(),
        "55",
      );
      assert.equal(
        await analytics
          .locator(".ma-summary article")
          .nth(1)
          .locator("strong")
          .innerText(),
        "54",
      );
      await analytics
        .locator("[data-department]")
        .selectOption("College of Arts and Sciences");
      const registered = analytics.locator(".ma-summary article").first().locator("strong");
      assert.equal(await registered.innerText(), "54");
      assert.equal(await analytics.locator(".ma-program-legend").getByText("BSEd", { exact: true }).count(), 0);
      await analytics.locator('[data-program="BSIT"]').click();
      assert.equal(await registered.innerText(), "53");
      assert.equal(await analytics.locator('[data-year="3"]').isDisabled(), true);
      assert.equal(await analytics.locator("[data-section]").count(), 0);
      assert.equal(await page.getByRole("dialog").count(), 1);
      await analytics.locator('[data-year="4"]').click();
      assert.equal(await registered.innerText(), "52");
      await analytics.locator('[data-section="4A"]').click();
      assert.equal(await registered.innerText(), "51");
      assert.equal(await analytics.locator(".ma-breadcrumb [aria-current]").innerText(), "4A");
      const records = analytics.locator(".ma-records");
      const collegeFilter = records.locator('[data-academic-filter="college"]');
      assert.equal(await collegeFilter.inputValue(), "");
      const charts = analytics.locator(".ma-charts");
      const scopedCharts = await charts.innerHTML();
      await collegeFilter.selectOption("College of Education");
      await records.locator('[data-academic-filter="program"]').selectOption("BSEd");
      await records.locator('[data-academic-filter="year"]').selectOption("2");
      await records.locator('[data-academic-filter="section"]').selectOption("2A");
      assert.equal(await records.locator("tbody tr").count(), 1);
      assert.match(await records.locator("tbody").innerText(), /00051/);
      assert.equal(await charts.innerHTML(), scopedCharts);
      if (process.env.SSU_REVIEW_ARTIFACTS) {
        await analytics.evaluate((node) => { node.scrollTop = 0; });
        await analytics.screenshot({ path: path.join(process.env.SSU_REVIEW_ARTIFACTS, `centered-analytics-${source}-department.png`) });
      }
      await analytics.getByRole("button", { name: "University-wide" }).click();
      assert.equal(await registered.innerText(), "55");
      assert.equal(await analytics.locator("[data-section]").count(), 0);
      assert.equal(await collegeFilter.inputValue(), "College of Education");
      await records.getByRole("button", { name: "Clear Filters" }).click();
      assert.equal(await collegeFilter.inputValue(), "");
      const universityCharts = await charts.innerHTML();
      await records.getByRole("button", { name: "Next" }).click();
      assert.match(await records.getByRole("status").innerText(), /Page 2 of 3/);
      await records.getByRole("button", { name: "Previous" }).click();
      assert.equal(await charts.innerHTML(), universityCharts);
      await analytics
        .locator("[data-record-status]")
        .selectOption("Registered");
      assert.equal(
        await records.locator("tbody tr").count(),
        1,
      );
      await records.locator("[data-record-sort]").selectOption("fullName");
      await records.locator("[data-student-search]").fill("00000");
      assert.equal(await charts.innerHTML(), universityCharts);
      assert.match(await records.locator("tbody").innerText(), /00000/);
      await records.getByRole("button", { name: "Clear Filters" }).click();
      await page.evaluate(async (source) => {
        const { announceAttendanceChange } =
          await import("/shared/attendance-updates.js");
        fixtureRows[0].timeInAtMs = Date.now() - 1000;
        deltaRows = [fixtureRows[0]];
        announceAttendanceChange(source, "selected");
      }, source);
      await records.locator("tbody").getByText("Checked In", { exact: true }).waitFor();
      assert.equal(
        await analytics
          .locator(".ma-summary article")
          .nth(1)
          .locator("strong")
          .innerText(),
        "54",
      );
      await page.evaluate(async (source) => {
        const { announceAttendanceChange } =
          await import("/shared/attendance-updates.js");
        fixtureRows[0].timeOutAtMs = Date.now();
        announceAttendanceChange(source, "selected");
      }, source);
      await analytics
        .locator(".ma-summary article")
        .nth(1)
        .getByText("55", { exact: true })
        .waitFor();
      assert.equal(
        await analytics
          .locator(".ma-summary article")
          .first()
          .locator("strong")
          .innerText(),
        "55",
      );
      assert.equal(
        await records.locator("tbody").getByText("00000", { exact: true }).count(),
        1,
      );
      await analytics.locator("[data-record-sort]").selectOption("fullName");
      assert.equal(
        await records.locator("tbody tr").first().locator('th[scope="row"] small').textContent(),
        "00001",
      );
      for (const [kind, sheetName] of [
        ["summary", "By Year Level"],
        ["attendees", "Individual Attendance Records"],
      ]) {
        const download = page.waitForEvent("download");
        await analytics.locator(`[data-export="${kind}"]`).click();
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(fs.readFileSync(await (await download).path()));
        const sheet = book.getWorksheet(sheetName);
        assert(sheet);
        if (kind === "summary")
          assert(!book.getWorksheet("Individual Attendance Records"));
        else {
          assert.equal(sheet.rowCount, 61);
          assert.equal(sheet.getCell("B7").value, "00001");
        }
      }
      if (process.env.SSU_REVIEW_ARTIFACTS) {
        await analytics.evaluate((node) => {
          node.scrollTop = 0;
        });
        await page.screenshot({
          path: path.join(
            process.env.SSU_REVIEW_ARTIFACTS,
            `centered-analytics-${source}.png`,
          ),
        });
        await analytics.evaluate((modal) => {
          modal.scrollTop = modal.querySelector(".ma-records").getBoundingClientRect().top - modal.getBoundingClientRect().top - 14;
        });
        await analytics.screenshot({ path: path.join(process.env.SSU_REVIEW_ARTIFACTS, `centered-analytics-${source}-records.png`) });
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await centered();
      await analytics
        .getByRole("button", { name: "Back to Detailed Report" })
        .click();
      assert.equal(
        await report.locator("[data-record]").inputValue(),
        "selected",
      );
      assert.equal(await card.getAttribute("open"), "");
      assert.deepEqual(errors, []);
      await page.close();
      console.log(
        source +
          ": forms, report navigation, centered analytics, independent records filters, check-in/out and Excel passed",
      );
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
