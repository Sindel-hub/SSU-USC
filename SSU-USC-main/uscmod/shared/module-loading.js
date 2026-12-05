const overlay = document.querySelector("[data-module-loader]");
const pending = new Set((overlay?.dataset.moduleLoader || "").split(" ").filter(Boolean));
let deadline;

function fail() {
  if (!pending.size) return;
  overlay.setAttribute("role", "alert");
  overlay.querySelector("[data-module-message]").textContent = "This module could not load.";
  overlay.querySelector("button").hidden = false;
}

if (overlay) {
  overlay.querySelector("button").onclick = () => location.reload();
  deadline = setTimeout(fail, 20000);
}

export function moduleLoaded(part, error) {
  if (!pending.has(part)) return;
  if (error) { clearTimeout(deadline); fail(); return; }
  pending.delete(part);
  if (pending.size) return;
  clearTimeout(deadline);
  overlay.hidden = true;
  document.body.classList.remove("module-loading");
}
