export function mountActivityCardActions(list) {
  if (!list) return;

  function setExpanded(toggle, expanded) {
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.nextElementSibling.inert = !expanded;
  }

  list.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-toggle-card-actions]");
    if (!toggle) return;
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    for (const previous of list.querySelectorAll('[data-toggle-card-actions][aria-expanded="true"]'))
      setExpanded(previous, false);
    if (!expanded) setExpanded(toggle, true);
  });

  list.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const toggle = event.target.closest(".event-card-menu")
      ?.querySelector('[data-toggle-card-actions][aria-expanded="true"]');
    if (!toggle) return;
    event.preventDefault();
    setExpanded(toggle, false);
    toggle.focus();
  });
}
