import { collection, getDocs, query, where } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";
import { db } from "../firebase/firebase-config.js";
import { trackedOfficerAction } from "./officer-activity-client.js";

export function mountArchivedActivities(header, portal, kind, hasPermission) {
  if (!header) return;
  const noun = kind === "events" ? "event" : "program";
  const heading = kind === "events" ? "Archived Events" : "Archived Programs";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "mini-btn archived-activities-trigger";
  trigger.textContent = heading;
  trigger.setAttribute("aria-haspopup", "dialog");
  header.append(trigger);

  const dialog = document.createElement("dialog");
  dialog.className = "engagement-report-dialog archived-activities-dialog";
  dialog.setAttribute("aria-label", heading);
  dialog.innerHTML = `<header class="engagement-report-head"><h2></h2>
    <button type="button" class="engagement-close" aria-label="Close archives">×</button></header>
    <div class="engagement-report-body"><p role="status"></p><ul></ul></div>`;
  dialog.querySelector("h2").textContent = heading;
  portal.append(dialog);
  const status = dialog.querySelector("[role=status]");
  const list = dialog.querySelector("ul");

  function syncPermission() {
    trigger.hidden = !hasPermission(kind + ".manage");
  }
  syncPermission();
  window.addEventListener("usc-officer-profile-updated", syncPermission);
  dialog.querySelector(".engagement-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => trigger.focus());

  async function refresh() {
    list.replaceChildren();
    status.textContent = "Loading archived records…";
    try {
      const snapshot = await getDocs(query(collection(db, kind), where("officerArchived", "==", true)));
      const records = snapshot.docs.filter(record => record.data().status === "Archived");
      status.textContent = records.length ? "" : `No archived ${noun}s.`;
      for (const record of records) {
        const { title, archivedEventDate } = record.data();
        const name = title || "Untitled " + noun;
        const row = document.createElement("li");
        const label = document.createElement("span");
        label.textContent = [name, archivedEventDate].filter(Boolean).join(" · ");
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "mini-btn danger";
        remove.textContent = "Delete Permanently";
        remove.setAttribute("aria-label", `Delete ${name} permanently`);
        remove.onclick = async () => {
          if (!hasPermission(kind + ".manage")) return;
          if (!window.confirm(`Permanently delete “${name}” and its registration and attendance records? This cannot be undone.`)) return;
          remove.disabled = true;
          try {
            const result = await trackedOfficerAction({ module: kind, action: "permanent-delete", recordId: record.id });
            if (!result) throw new Error("Sign in with an authorized officer account to permanently delete archived activities.");
            row.remove();
            status.textContent = list.childElementCount
              ? `Deleted ${name}.` : `Deleted ${name}. No archived ${noun}s remain.`;
          } catch (error) {
            status.textContent = error.message || "Unable to delete the archived record.";
            remove.disabled = false;
          }
        };
        row.append(label, remove);
        list.append(row);
      }
    } catch (error) {
      status.textContent = error.message || "Unable to load archived records.";
    }
  }
  trigger.onclick = () => {
    if (!hasPermission(kind + ".manage")) return;
    dialog.showModal();
    void refresh();
  };
}
