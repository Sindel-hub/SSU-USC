export function revealActivityComposer(composer, titleInput) {
  if (!composer) return;

  composer.open = true;
  titleInput.focus({ preventScroll: true });

  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
  const top = composer.getBoundingClientRect().top;
  const workspace = composer.closest(".main");
  const banner = document.querySelector(".top-banner");
  const headerBottom = banner && getComputedStyle(banner).position === "fixed"
    ? Math.max(0, banner.getBoundingClientRect().bottom)
    : 0;
  // Desktop uses an independent workspace. Mobile scrolls the document.
  if (workspace && ["auto", "scroll"].includes(getComputedStyle(workspace).overflowY)) {
    const workspaceTop = workspace.getBoundingClientRect().top + workspace.clientTop;
    workspace.scrollBy({ top: top - Math.max(workspaceTop, headerBottom), behavior });
  } else {
    window.scrollBy({ top: top - headerBottom, behavior });
  }
}
