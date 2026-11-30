// Exercise the live portal UI code against a local, synthetic account.
const { chromium } = require(process.env.USC_PLAYWRIGHT_MODULE || "playwright");
const { readFile, mkdir } = require("node:fs/promises");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const origin = "https://portal.test";
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".webp": "image/webp", ".png": "image/png" };
const student = { uid: "test-student", role: "student", fullName: "Synthetic Student", studentId: "123456", accountStatus: "approved" };

async function run() {
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--disable-features=OverlayScrollbar"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
    const errors = [];
    page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
    await page.addInitScript(student => {
      window.USC_AUTH_READY = Promise.resolve(true);
      sessionStorage.setItem("activeSession", "true");
      sessionStorage.setItem("studentProfile", JSON.stringify(student));
    }, student);
    await page.route("**/*", async route => {
      const { origin: base, pathname: url } = new URL(route.request().url());
      if (base === "https://www.gstatic.com")
        return route.fulfill({ contentType: "text/javascript", body: `
          export const signOut=()=>{},updatePassword=()=>{},doc=()=>{},updateDoc=()=>{},serverTimestamp=()=>null;
          export const getDoc=async()=>({exists:()=>true,data:()=>(${JSON.stringify(student)})});
        ` });
      if (base !== origin) return route.abort();
      const js = body => route.fulfill({ contentType: "text/javascript", body });
      if (url === "/firebase/firebase-config.js")
        return js("export const db={},auth={currentUser:{uid:'test-student',getIdToken:async()=>''}};");
      if (url === "/shared/email-settings.js") return js("export function initializeEmailSettings(element) {element.textContent='Email preferences fixture';}");
      if (url === "/shared/institutional-email-settings.js") return js("export function initializeInstitutionalEmailSettings(element) {element.textContent='Institutional email fixture';}");
      if (/(?:auth-guard|app-config|notifications|participation-student|\/dashboard\/js\/dashboard)\.js$/.test(url)) return js("");
      try {
        return route.fulfill({ contentType: types[path.extname(url)] || "application/octet-stream", body: await readFile(path.join(root, url)) });
      } catch {
        return route.fulfill({ status: 404 });
      }
    });
    await page.goto(origin + "/dashboard/dashboard.html");
    await page.addScriptTag({ url: origin + "/shared/floating-window-close.js" });
    await page.locator("#uscSettingsTrigger").waitFor({ timeout: 8000 });
    await page.locator("#uscSettingsDrawer").waitFor({ state: "hidden", timeout: 500 });
    const save = async name => {
      if (!process.env.USC_PORTAL_ARTIFACTS) return;
      await mkdir(process.env.USC_PORTAL_ARTIFACTS, { recursive: true });
      await page.screenshot({ path: path.join(process.env.USC_PORTAL_ARTIFACTS, name) });
    };
    const menu = page.getByRole("button", { name: "Open student navigation" });
    await menu.waitFor();
    await save("student-mobile-header.png");
    await menu.click();
    const sidebar = page.getByRole("dialog", { name: "Student Portal" });
    await sidebar.getByRole("link", { name: "Student Tracklist" }).waitFor();
    await page.waitForFunction(() => Math.abs(document.querySelector("#dashboardSidebar").getBoundingClientRect().x) < 1);
    await save("student-mobile-navigation.png");
    await page.keyboard.press("Escape");
    assert.equal(await menu.getAttribute("aria-expanded"), "false");
    const search = page.getByRole("searchbox", { name: "Search student modules" });
    await search.fill("tracklist");
    const match = page.locator("#studentMobileSearchResults").getByRole("link", { name: "Student Tracklist" });
    await match.waitFor();
    assert.equal(await match.getAttribute("href"), origin + "/dashboard/tracklist.html");
    await page.keyboard.press("Escape");
    assert.equal(await match.isVisible(), false);
    await page.setViewportSize({ width: 320, height: 770 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      await page.evaluate(() => {
        document.body.style.minHeight = "180vh";
        window.scrollTo(0, 100);
      });
      const dimensions = () => page.evaluate(() => {
        const rect = document.querySelector(".student-main").getBoundingClientRect();
        return { x: rect.x, width: rect.width, y: rect.y, scrollY, clientWidth: document.documentElement.clientWidth, position: document.body.style.position };
      });
      const baseline = await dimensions();
      for (const [trigger, drawer, close] of [
        ["#uscSettingsTrigger", "#uscSettingsDrawer", "#uscSettingsClose"],
        ["[data-usc-profile-trigger]", "#uscProfileDrawer", "#uscProfileClose"],
      ]) {
        await page.evaluate(({ trigger, drawer }) => {
          window.drawersMoved = 0;
          window.drawerMotion?.abort();
          window.drawerMotion = new AbortController();
          const panel = document.querySelector(drawer);
          panel.addEventListener("transitionrun", event => {
            if (event.target === panel && event.propertyName === "transform") window.drawersMoved++;
          }, { signal: window.drawerMotion.signal });
          document.querySelector(trigger).click();
        }, { trigger, drawer });
        const panel = page.locator(drawer);
        await page.waitForFunction(drawer => {
          const panel = document.querySelector(drawer);
          return panel.getBoundingClientRect().right <= innerWidth + 1 &&
            getComputedStyle(panel).visibility === "visible" && window.drawersMoved;
        }, drawer);
        assert.equal(await panel.evaluate(node => node.classList.contains("usc-floating-panel")), false);
        assert.equal(await panel.evaluate(node => node.getBoundingClientRect().top), 0);
        assert.deepEqual(await dimensions(), baseline);
        if (width === 390 && drawer === "#uscSettingsDrawer") await save("settings-drawer.png");
        await page.locator(close).click();
        await page.waitForFunction(drawer => getComputedStyle(document.querySelector(drawer)).visibility === "hidden", drawer);
        assert.equal(await page.evaluate(() => window.drawersMoved), 2);
        assert.deepEqual(await dimensions(), baseline);
      }
    }
    assert.deepEqual(errors, []);
    console.log("Mobile toolbar and drawer, module search, and settings/profile slide and scroll stability passed.");
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
