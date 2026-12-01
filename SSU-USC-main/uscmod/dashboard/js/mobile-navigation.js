import { lockDrawerScroll } from "../../shared/drawer-scroll.js";

const media = window.matchMedia("(max-width: 820px)");
const sidebar = document.querySelector(".student-sidebar");
const toolbar = document.querySelector(".student-module-toolbar");

sidebar.id ||= "studentModuleSidebar";
if (!sidebar.querySelector(".officer-mobile-nav-header")) {
  const header = document.createElement("header");
  header.className = "officer-mobile-nav-header";
  header.innerHTML = '<h2 id="studentMobileNavTitle">Student Portal</h2><button type="button" class="officer-mobile-nav-close" aria-label="Close student navigation">×</button>';
  sidebar.prepend(header);
}
const close = sidebar.querySelector(".officer-mobile-nav-close");
let backdrop = document.querySelector(".student-mobile-controls[data-sidebar-overlay]");
if (!backdrop) {
  backdrop = document.createElement("div");
  backdrop.className = "sidebar-overlay student-mobile-controls";
  backdrop.dataset.sidebarOverlay = "";
  sidebar.before(backdrop);
}
sidebar.querySelector(".student-nav").classList.add("officer-mobile-nav-links");
if (!toolbar.querySelector(".student-mobile-search-wrap")) {
  const controls = document.createElement("div");
  controls.className = "student-mobile-controls student-mobile-search-wrap";
  controls.innerHTML = `
    <button class="student-mobile-menu" type="button" aria-label="Open student navigation" aria-expanded="false">
      <i class="student-menu-icon" aria-hidden="true"></i>
    </button>
    <div class="student-mobile-search">
      <label><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input type="search" aria-label="Search student modules" aria-controls="studentMobileSearchResults" placeholder="Search modules" autocomplete="off"></label>
      <div id="studentMobileSearchResults" class="student-mobile-results" hidden></div>
    </div>`;
  toolbar.querySelector(".dashboard-user-area").before(controls);
}
const menu = toolbar.querySelector(".student-mobile-menu");
menu.setAttribute("aria-controls", sidebar.id);
const search = toolbar.querySelector(".student-mobile-search");
const input = search.querySelector("input");
const results = document.getElementById("studentMobileSearchResults");
const links = [...sidebar.querySelectorAll(".student-nav-link")];
const title = toolbar.closest("#dashboardHome") ? null : toolbar.querySelector("#studentModuleTitle");
const moduleTitle = title?.closest(".tracklist-toolbar-title") || title;
moduleTitle?.classList.add("student-mobile-module-title");
let releaseScroll;

function updateSidebar() {
  const mobile = media.matches;
  if (moduleTitle) {
    if (mobile) toolbar.after(moduleTitle);
    else toolbar.prepend(moduleTitle);
  }
  sidebar.inert = mobile && !releaseScroll;
  sidebar.setAttribute("aria-hidden", String(mobile && !releaseScroll));
  if (mobile) {
    sidebar.setAttribute("role", "dialog");
    sidebar.setAttribute("aria-modal", "true");
    sidebar.setAttribute("aria-labelledby", "studentMobileNavTitle");
  } else {
    for (const attr of ["role", "aria-modal", "aria-labelledby"]) sidebar.removeAttribute(attr);
  }
}

function toggleDrawer(open, restoreFocus = true) {
  if (open === Boolean(releaseScroll)) return;
  if (open) {
    releaseScroll = lockDrawerScroll();
    results.hidden = true;
  } else {
    releaseScroll();
    releaseScroll = undefined;
    if (restoreFocus && media.matches) menu.focus({ preventScroll: true });
  }
  sidebar.classList.toggle("open", open);
  backdrop.classList.toggle("open", open);
  menu.setAttribute("aria-expanded", String(open));
  updateSidebar();
  if (open) close.focus({ preventScroll: true });
}

menu.addEventListener("click", () => toggleDrawer(!releaseScroll));
close.addEventListener("click", () => toggleDrawer(false));
backdrop.addEventListener("click", () => toggleDrawer(false));
for (const link of links) link.addEventListener("click", () => toggleDrawer(false, false));
document.addEventListener("usc:settings-open", () => toggleDrawer(false, false));
media.addEventListener("change", () => {
  if (!media.matches) toggleDrawer(false);
  updateSidebar();
  results.hidden = true;
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!results.hidden && search.contains(event.target)) event.preventDefault();
    if (releaseScroll) toggleDrawer(false);
    results.hidden = true;
  }
  if (event.key !== "Tab" || !releaseScroll) return;
  const controls = [...sidebar.querySelectorAll("a[href], button")].filter(node => node.getClientRects().length);
  const first = controls[0], last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
});

function showMatches() {
  const value = input.value.trim().toLowerCase();
  const matches = links.filter(link => link.textContent.trim().toLowerCase().includes(value));
  const items = matches.map(link => {
    const item = document.createElement("a");
    item.href = link.href;
    if (link.target) {
      item.target = link.target;
      item.rel = "noopener noreferrer";
    }
    item.textContent = link.textContent.trim();
    item.addEventListener("click", () => { results.hidden = true; });
    return item;
  });
  results.replaceChildren(...items);
  if (!items.length) results.textContent = "No matching modules.";
  results.hidden = false;
}
input.addEventListener("input", showMatches);
input.addEventListener("focus", showMatches);
input.addEventListener("keydown", event => {
  if (event.key !== "Enter" || results.hidden) return;
  event.preventDefault();
  results.querySelector("a")?.click();
});
search.addEventListener("focusout", event => {
  if (!search.contains(event.relatedTarget)) results.hidden = true;
});
document.addEventListener("pointerdown", event => {
  if (!search.contains(event.target)) results.hidden = true;
});

document.body.classList.add("student-mobile-navigation");
updateSidebar();
