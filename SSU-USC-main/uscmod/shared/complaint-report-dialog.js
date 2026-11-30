export function openComplaintReports(url) {
  const dialog = document.createElement("dialog");
  dialog.className = "complaint-report-dialog";
  dialog.setAttribute("aria-label", "Complaint reports");
  dialog.innerHTML = '<button type="button" aria-label="Close complaint reports">Close ×</button><iframe title="Complaint reports and analytics"></iframe>';
  dialog.querySelector("iframe").src = url;
  dialog.querySelector("button").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
