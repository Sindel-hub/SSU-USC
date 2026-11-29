// Keep existing buttons and event handlers; the popover top layer prevents
// scroll containers and transformed modal panels from clipping the control.
const sheet = document.createElement('style');
sheet.textContent = `
@layer usc-floating-close {
html body button.usc-floating-close:popover-open {
 position:fixed !important; inset:auto !important; left:var(--usc-close-left) !important; top:var(--usc-close-top) !important;
 display:flex !important; align-items:center !important; justify-content:center !important;
 width:44px !important; height:44px !important; min-width:44px !important; min-height:44px !important;
 margin:0 !important; padding:0 !important; border:0 !important; border-radius:50% !important;
 background:#fff !important; color:#6b7280 !important; font-size:0 !important; line-height:1 !important;
 box-shadow:0 2px 10px #0002 !important; cursor:pointer !important; transform:none !important;
}
html body button.usc-floating-close:popover-open:hover {color:#dc2626 !important;}
html body button.usc-floating-close:popover-open:focus-visible {outline:3px solid #2563eb !important;outline-offset:2px !important;}
html body button.usc-floating-close:popover-open::before {content:"×";font:28px/1 Arial,sans-serif !important;color:inherit !important;}
html body button.usc-floating-close:popover-open > * {display:none !important;}
html body :is(.usc-profile-drawer,.usc-settings-drawer).usc-floating-panel {top:56px !important;}
}
`;
document.head.append(sheet);
const panels = 'dialog,[role="dialog"],[aria-modal="true"],.student-modal-panel,.announcement-modal-dialog,.success-dialog,.user-editor-modal-panel,.password-reset-result-card,.candidate-preview-dialog,.schedule-editor-dialog,.usc-profile-drawer,.usc-settings-drawer';
const controls = new Map();
const panelSizes = new ResizeObserver(schedule);
function visible(panel) {
 const modal = [...document.querySelectorAll('dialog:modal')].at(-1);
 if (modal && panel !== modal && !modal.contains(panel)) return false;
 return panel.isConnected && panel.getClientRects().length > 0 && !panel.closest('[hidden],.hidden,[aria-hidden="true"]') && getComputedStyle(panel).visibility !== 'hidden' && (!(panel instanceof HTMLDialogElement) || panel.open);
}
function refresh() {
 for (const button of document.querySelectorAll('button')) {
  if (controls.has(button) || !(/[×✕✖]/.test(button.textContent) || (button.closest('header,[class*="head"]') && /^close\b/i.test(button.textContent.trim())) || button.querySelector('.fa-xmark,.fa-times'))) continue;
  const panel = button.closest(panels);
  if (!panel || !button.showPopover) continue;
  controls.set(button, panel);
  panel.classList.add('usc-floating-panel');
  panelSizes.observe(panel);
  // Reserve a reachable close-button row even when page styles use !important.
  panel.style.setProperty('max-height','calc(100dvh - 112px)','important');
  panel.style.setProperty('overflow','auto','important');
  panel.style.setProperty('box-sizing','border-box','important');
  button.classList.add('usc-floating-close');
  button.setAttribute('popover','manual');
  if (!button.getAttribute('aria-label')) button.setAttribute('aria-label','Close window');
 }
 for (const [button,panel] of controls) {
  if (!button.isConnected) {
   controls.delete(button);
   if (!panel.isConnected) panelSizes.unobserve(panel);
   continue;
  }
  if (!visible(panel)) {
   if (button.matches(':popover-open')) button.hidePopover();
   continue;
  }
  const r = panel.getBoundingClientRect();
  const left = Math.max(8, Math.min(innerWidth - 52, r.right - 38));
  const top = Math.max(8, r.top - 50);
  button.style.setProperty('--usc-close-left',`${left}px`);
  button.style.setProperty('--usc-close-top',`${top}px`);
  if (!button.matches(':popover-open')) button.showPopover();
 }
}
let pending = false;
function schedule() {
 if (pending) return;
 pending = true;
 requestAnimationFrame(() => { pending = false; refresh(); });
}
new MutationObserver(schedule).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','open','hidden','aria-hidden']});
addEventListener('resize',schedule);
addEventListener('scroll',schedule,true);
document.addEventListener('transitionend',schedule,true);
document.addEventListener('animationend',schedule,true);
refresh();
