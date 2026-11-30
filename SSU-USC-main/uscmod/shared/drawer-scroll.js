let lockCount = 0;
let previousStyles;

export function lockDrawerScroll() {
  const root = document.documentElement;
  if (lockCount++ === 0) {
    previousStyles = {
      overflowY: root.style.overflowY,
      scrollbarGutter: root.style.scrollbarGutter,
      overscrollBehavior: root.style.overscrollBehavior,
    };
    if (window.innerWidth > root.clientWidth) root.style.scrollbarGutter = "stable";
    root.style.overflowY = "hidden";
    root.style.overscrollBehavior = "none";
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--lockCount === 0) Object.assign(root.style, previousStyles);
  };
}
