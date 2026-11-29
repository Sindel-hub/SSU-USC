const confettiColors = ["#2689dc", "#ffbd39", "#ec5b87", "#30b895", "#8754da"];

function addConfetti(layer) {
  for (let index = 0; index < 24; index++) {
    const piece = document.createElement("span");
    const angle = index * Math.PI * 2 / 24;
    const distance = 44 + (index % 4) * 19;
    piece.style.setProperty("--x", `${Math.cos(angle) * distance}px`);
    piece.style.setProperty("--y", `${Math.sin(angle) * distance}px`);
    piece.style.setProperty("--spin", `${150 + index * 31}deg`);
    piece.style.setProperty("--color", confettiColors[index % confettiColors.length]);
    piece.style.animationDelay = `${index % 5 * 35}ms`;
    layer.append(piece);
  }
}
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
  dialog.setAttribute("aria-labelledby", "registrationSuccessTitle");
  dialog.innerHTML = `
    <button type="button" class="participation-close" aria-label="Close registration confirmation">×</button>
    <div class="registration-celebration" aria-hidden="true">
      <span class="registration-party-icon">🎉</span>
      <div class="registration-confetti"></div>
    </div>
    <h2 id="registrationSuccessTitle">Registration Successful!</h2>
    <p>You have successfully registered for this activity. Please present your personal QR code and student ID to the authorized USC officer during the activity for attendance verification.</p>
    <div class="registration-success-actions">
      <a class="events-detail-primary" href="tracklist.html?showQR=1">View My QR Code</a>
      <button type="button" data-dismiss>Close</button>
    </div>`;
  addConfetti(dialog.querySelector(".registration-confetti"));
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector(".participation-close").onclick = dialog.querySelector(
    "[data-dismiss]",
  ).onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
}
