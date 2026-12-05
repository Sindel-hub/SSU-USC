export function createModuleLoader(panelStatus) {
  const message = panelStatus.querySelector("[data-module-message]");
  const retryButton = panelStatus.querySelector("button");
  let deadline;

  function fail() {
    clearTimeout(deadline);
    panelStatus.setAttribute("role", "alert");
    message.textContent = "This module could not load.";
    retryButton.hidden = false;
  }

  return {
    start(retry = () => location.reload()) {
      clearTimeout(deadline);
      panelStatus.setAttribute("role", "status");
      message.textContent = "Loading module…";
      retryButton.hidden = true;
      retryButton.onclick = retry;
      panelStatus.hidden = false;
      deadline = setTimeout(fail, 20000);
    },
    finish() {
      clearTimeout(deadline);
      panelStatus.hidden = true;
    },
    fail
  };
}

const panelStatus = document.querySelector("[data-module-loader]:not([data-activity-loader])");
const pending = new Set((panelStatus?.dataset.moduleLoader || "").split(" ").filter(Boolean));
const loader = panelStatus && createModuleLoader(panelStatus);
loader?.start();

export function moduleLoaded(part, error) {
  if (!pending.has(part)) return;
  if (error) {
    loader.fail();
    return;
  }
  pending.delete(part);
  if (!pending.size) loader.finish();
}
