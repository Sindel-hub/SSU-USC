import { styleParticipationDialog } from "./participation-ui.js";
export function showRegistrationSuccess() {
  if (!document.querySelector("link[data-registration-style]")) {
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.dataset.registrationStyle = "";
    style.href = new URL("./participation.css", import.meta.url).href;
    document.head.append(style);
  }
  const dialog = document.createElement("dialog");
  dialog.className = "participation-dialog registration-success-dialog";
  dialog.innerHTML = `<button type="button" class="participation-close" aria-label="Close registration confirmation">×</button><h2>Registration Successful!</h2><p>You have successfully registered for this activity. Please present your personal QR code and student ID to the authorized USC officer during the activity for attendance verification.</p><div class="participation-controls"><a class="events-detail-primary" href="tracklist.html?showQR=1">View My QR Code</a><button type="button" data-dismiss>Close</button></div>`;
  styleParticipationDialog(dialog);
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".participation-close").onclick = dialog.querySelector(
    "[data-dismiss]",
  ).onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
}
