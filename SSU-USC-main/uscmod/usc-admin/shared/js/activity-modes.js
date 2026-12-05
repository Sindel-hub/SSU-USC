import { createModuleLoader } from "../../../shared/module-loading.js";
import { hasOfficerPermission } from "./officer-rbac.js?v=combined-activities-1";

const modes = {
  events: { label: "Events", load: () => import("../../events/js/events.js?v=combined-1") },
  programs: { label: "Programs", load: () => import("../../programs/js/programs.js?v=combined-1") },
};
const urlFor = (mode) => new URL(`../../${mode}/${mode}.html`, import.meta.url);
const modeFor = (url) => Object.keys(modes).find((mode) => url.pathname === urlFor(mode).pathname);
const storageKey = "usc-officer-activity-mode";
const views = new Map();

function savedMode() {
  try { return sessionStorage.getItem(storageKey); }
  catch { return null; }
}

function chooseMode() {
  const saved = savedMode();
  if (Object.hasOwn(modes, saved)) return saved;
  return !hasOfficerPermission("events.manage") && hasOfficerPermission("programs.manage")
    ? "programs" : "events";
}

function prepareView(page, mode) {
  const root = page.querySelector("main > .main");
  const portal = document.createElement("div");
  portal.className = "officer-activity-dialogs";
  portal.append(page.querySelector("#eventParticipantsModal"));
  const navigation = document.createElement("nav");
  navigation.className = "activity-mode-switch";
  navigation.setAttribute("aria-label", "Events and Programs mode");
  for (const [key, { label }] of Object.entries(modes)) {
    const link = document.createElement("a");
    link.href = urlFor(key);
    link.dataset.activityMode = key;
    link.textContent = label;
    if (key === mode) link.setAttribute("aria-current", "page");
    navigation.append(link);
  }
  root.querySelector(".event-workspace-header").append(navigation);
  const loader = createModuleLoader(root.querySelector("[data-activity-loader]"));
  return { root, portal, loader };
}

const initialMode = modeFor(new URL(location.href));
const initialStyles = Array.from(document.querySelectorAll("[data-activity-style]"));
initialStyles.forEach((link) => { link.href = link.href; });
const initial = prepareView(document, initialMode);
document.body.append(initial.portal);
views.set(initialMode, Promise.resolve(initial));

async function prepareStyles(page, mode) {
  const pageStyles = Array.from(page.querySelectorAll("[data-activity-style]"));
  const styles = [];
  try {
    await Promise.all(pageStyles.map((source) => new Promise((resolve, reject) => {
      const style = document.createElement("link");
      styles.push(style);
      style.rel = "stylesheet";
      style.media = "not all";
      style.href = new URL(source.getAttribute("href"), urlFor(mode));
      style.addEventListener("load", resolve, { once: true });
      style.addEventListener("error", () => reject(new Error("Unable to load the activity styles.")), { once: true });
      initialStyles.find((link) => link.dataset.activityStyle === source.dataset.activityStyle).after(style);
    })));
    return styles;
  } catch (error) {
    styles.forEach((style) => style.remove());
    throw error;
  }
}

function getView(mode) {
  if (!views.has(mode)) {
    const next = (async () => {
      const response = await fetch(urlFor(mode));
      if (!response.ok) throw new Error("Unable to load the activity workspace.");
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const view = prepareView(page, mode);
      view.styles = await prepareStyles(page, mode);
      return view;
    })().catch((error) => {
      views.delete(mode);
      throw error;
    });
    views.set(mode, next);
  }
  return views.get(mode);
}

initial.styles = initialStyles;
let active = initial;
let revision = 0;
let currentMode = initialMode;
let currentUrl = location.href;

function updateNavigation(mode) {
  currentMode = mode;
  try { sessionStorage.setItem(storageKey, mode); } catch {}
  document.title = `USC ${modes[mode].label} | Events & Programs`;
  document.dispatchEvent(new Event("usc-activity-mode-change"));
}

async function showMode(url, navigation = "push", reload = false) {
  const mode = url.searchParams.get("mode") === "last" ? chooseMode() : modeFor(url);
  if (!mode) return;
  const resolvedUrl = new URL(url);
  if (url.searchParams.get("mode") === "last") {
    resolvedUrl.pathname = urlFor(mode).pathname;
    resolvedUrl.searchParams.delete("mode");
  }
  const request = ++revision;
  const retry = () => {
    void showMode(resolvedUrl, navigation, true);
  };
  if (mode === currentMode && active.controller && resolvedUrl.href === currentUrl && !reload && active.ready) {
    active.loader.finish();
    return;
  }
  active.loader.start(retry);
  try {
    const [view, module] = await Promise.all([getView(mode), modes[mode].load()]);
    if (request !== revision) return;
    if (view !== active) {
      // Top-layer dialogs must close before their owning workspace is detached.
      document.querySelectorAll(".officer-activity-dialogs dialog[open], dialog.ma-modal[open]")
        .forEach((dialog) => dialog.close());
      active.controller?.suspend();
      active.loader.finish();
      active.styles.forEach((style) => { style.media = "not all"; });
      view.styles.forEach((style) => { style.media = "all"; });
      active.root.replaceWith(view.root);
      active.portal.replaceWith(view.portal);
      active = view;
      active.loader.start(retry);
      document.body.classList.toggle("event-management-page", mode === "events");
      document.body.classList.toggle("program-management-page", mode === "programs");
    }
    if (navigation === "push" && resolvedUrl.href !== location.href)
      history.pushState(null, "", resolvedUrl);
    else if (navigation === "replace" && resolvedUrl.href !== location.href)
      history.replaceState(null, "", resolvedUrl);
    currentUrl = resolvedUrl.href;
    updateNavigation(mode);
    active.controller ??= module.mountActivityWorkspace(active.root, active.portal);
    if (reload) active.controller.suspend();
    active.ready = false;
    active.controller.resume((error) => {
      if (request !== revision || active.ready) return;
      active.ready = !error;
      if (error) {
        active.loader.fail();
        return;
      }
      active.loader.finish();
      if (navigation === "push")
        active.root.querySelector('[data-activity-mode][aria-current="page"]')?.focus({ preventScroll: true });
    });
  } catch (error) {
    if (request !== revision) return;
    if (navigation === "pop") {
      location.reload();
      return;
    }
    console.error(error);
    active.loader.fail();
  }
}

document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey ||
      event.ctrlKey || event.shiftKey || event.altKey || link.target || link.hasAttribute("download")) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || !modeFor(url)) return;
  event.preventDefault();
  void showMode(url);
});

window.addEventListener("popstate", () => void showMode(new URL(location.href), "pop"));
void showMode(new URL(location.href), "replace");
