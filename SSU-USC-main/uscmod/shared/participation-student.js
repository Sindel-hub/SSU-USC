import { moduleLoaded } from "./module-loading.js";
import { connectTracklistQr } from "./tracklist-qr.js?v=mobile-png-1";
import { listenAttendanceChanges } from "./attendance-updates.js";
import { loadStudentParticipation, participationTotals } from "./student-participation.mjs";
import { hostedManagementCall as call } from "./hosted-management-client.js";
import { auth } from "../firebase/firebase-config.js";
import { participationStatCards, showParticipationHistory } from "./participation-history.js?v=three-summary-cards-1";
const authorized = await (globalThis.USC_AUTH_READY || Promise.resolve(false));
const host = document.getElementById("myStudentQR");
const message = document.getElementById("studentQRMessage");
const stats = document.getElementById("trackParticipationStats");
const counters = [
  ["events", document.getElementById("overviewEventParticipation")],
  ["programs", document.getElementById("overviewProgramParticipation")],
].filter(([, counter]) => counter);
let overviewLoading = false;

async function loadParticipationOverview() {
  const uid = auth.currentUser?.uid;
  if (!uid || overviewLoading || document.hidden) return;
  overviewLoading = true;
  try {
    const rows = await loadStudentParticipation(call, uid);
    if (auth.currentUser?.uid !== uid) return;
    for (const [source, counter] of counters) {
      const { attended, registered } = participationTotals(rows, source);
      counter.textContent = `${attended} / ${registered}`;
    }
    if (stats) stats.innerHTML = participationStatCards(rows);
    moduleLoaded("participation");
  } catch (error) {
    if (auth.currentUser?.uid !== uid) return;
    for (const [, counter] of counters) counter.textContent = "Unavailable";
    if (stats) stats.textContent = "Participation summary unavailable.";
    moduleLoaded("participation", error);
  } finally {
    overviewLoading = false;
  }
}
if (authorized === true && (stats || counters.length)) {
  void loadParticipationOverview();
  setInterval(loadParticipationOverview, 30000);
  listenAttendanceChanges(loadParticipationOverview);
  document.addEventListener("visibilitychange", loadParticipationOverview);
}
if (authorized === true && host && auth.currentUser) {
  try {
    const uid = auth.currentUser.uid;
    const result = await call("participationQR");
    if (auth.currentUser?.uid !== uid)
      throw Error("Your account changed. Refresh to continue.");
    connectTracklistQr({
      payload: result.payload, label: "Student QR code", filename: "my-student-qr.svg",
      host, trigger: document.getElementById("expandStudentQR"),
      dialog: document.getElementById("expandedStudentQR"), download: document.getElementById("downloadStudentQR"),
    });
    const info = document.getElementById("studentQRIdentity");
    info.replaceChildren();
    for (const [key, label] of Object.entries({
      fullName: "Full name",
      studentId: "Student ID",
      college: "Department",
      program: "Program",
      yearLevel: "Year level",
      section: "Section",
    })) {
      const item = document.createElement("p");
      const title = document.createElement("strong");
      title.textContent = label + ": ";
      item.append(
        title,
        document.createTextNode(result.student[key] || "Not recorded"),
      );
      info.append(item);
    }
    message.textContent =
      "Present this code together with your physical school ID.";
  } catch (error) {
    if (message) message.textContent = error.message;
  }
}
document
  .getElementById("studentParticipationHistory")
  ?.addEventListener("click", () => showParticipationHistory(undefined, undefined, { tracklist: true }));
