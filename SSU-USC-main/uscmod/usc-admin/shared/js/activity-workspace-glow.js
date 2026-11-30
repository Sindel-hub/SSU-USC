const workspace = document.querySelector(".governance-module, .main");
const sections = [
  ".hero:has(#engagementAnalytics)",
  ".engagement-chart-panel",
  ".complaint-management-page .main > .hero",
  ".complaint-chart-panel",
  ".module-management-grid > .card",
  ".event-list-toolbar",
  ".event-registration-config",
  ".participation-schedule-group",
  "#eventForm > .event-form-section",
  ".governance-module > .gov-section",
  ".governance-module .gov-cards > .gov-card",
].join(", ");

let hoveredSection;
function clearGlow() {
  hoveredSection?.classList.remove("workspace-pointer-glow");
  hoveredSection = null;
}

workspace?.addEventListener("pointermove", (event) => {
  if (event.pointerType !== "mouse") return;
  const section = event.target.closest(sections);
  if (section !== hoveredSection) {
    clearGlow();
    hoveredSection = section;
  }
  if (!section) return;
  const bounds = section.getBoundingClientRect();
  section.style.setProperty("--workspace-pointer-x", `${event.clientX - bounds.left - section.clientLeft}px`);
  section.style.setProperty("--workspace-pointer-y", `${event.clientY - bounds.top - section.clientTop}px`);
  section.classList.add("workspace-pointer-glow");
});

workspace?.addEventListener("pointerleave", clearGlow);
workspace?.addEventListener("scroll", clearGlow, { passive: true });
