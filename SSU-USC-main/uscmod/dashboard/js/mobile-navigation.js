import { lockDrawerScroll } from "../../shared/drawer-scroll.js";

const media = window.matchMedia("(max-width: 820px)");
const sidebar = document.getElementById("dashboardSidebar");
const menu = document.querySelector(".student-mobile-menu");
const close = sidebar.querySelector(".officer-mobile-nav-close");
const backdrop = document.querySelector(".student-mobile-controls[data-sidebar-overlay]");
const search = document.querySelector(".student-mobile-search");
const input = search.querySelector("input");
const results = document.getElementById("studentMobileSearchResults");
const links = [...sidebar.querySelectorAll(".student-nav-link")];
let releaseScroll;

function updateSidebar() {
  const mobile = media.matches;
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
