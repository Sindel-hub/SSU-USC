import { departmentStyle } from "./department-styles.mjs";
import { announceAttendanceChange } from "./attendance-updates.js";
import { studentStatus } from "./student-participation.mjs";
import {
  styleParticipationDialog,
} from "./participation-ui.js";
import { hostedManagementCall as call } from "./hosted-management-client.js";
import {
  manilaTime,
  durationLabel,
  PARTICIPATION_STATUSES,
} from "./event-participation-model.mjs";
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ],
  );
export function mountParticipationOfficer(source, { root, portal }) {
  const dialog = document.createElement("dialog");
  dialog.className = "participation-dialog participation-monitor";
  dialog.setAttribute("aria-label", "Event Participation Monitoring");
  dialog.innerHTML = `
    <button type="button" class="participation-close" aria-label="Close attendance">×</button>
    <h2>Event Participation Monitoring</h2>
    <h3 data-event-title></h3>
    <div class="participation-message" role="status" aria-live="polite"></div>
    <div class="participation-stats"></div>
    <div class="participation-tabs">
      <button type="button" data-roster-tab aria-pressed="true">Participants</button>
      <button type="button" data-scanner-tab aria-pressed="false">Scan Attendance</button>
    </div>
    <section data-roster>
      <div class="participation-controls">
        <label>Search student<input type="search" data-search placeholder="Student ID or name"></label>
        <label>Department<select data-department aria-label="Department"><option value="">All departments</option></select></label>
        <label>Status<select data-status aria-label="Participation status">
          <option value="">All participation</option><option value="Attended">Attended</option>
          ${PARTICIPATION_STATUSES.filter(status => status !== "Not Registered").map(status => `<option>${status}</option>`).join("")}
        </select></label>
        <button type="button" data-refresh>Refresh</button>
      </div>
      <div class="participation-scroll" tabindex="0" role="region" aria-label="Participant records">
        <table class="participation-table">
          <thead><tr>${["Student Name and ID", "Department", "Registered", "Attended", "Time-in", "Time-out", "Completed"].map(label => `<th scope="col">${label}</th>`).join("")}</tr></thead>
          <tbody></tbody>
        </table>
      </div>
      <div class="participation-roster-footer"><span data-count aria-live="polite"></span><button type="button" data-more hidden>Load more</button></div>
    </section>
    <section class="participation-card" data-scanner hidden><h3>Attendance scanner</h3><div class="participation-controls"><label>Mode<select data-mode><option value="">Choose scanning mode</option><option value="in">Time-in</option><option value="out">Time-out</option></select></label><label>Camera<select data-camera></select></label><button type="button" data-start>Start camera</button><button type="button" data-stop>Stop camera</button></div><video class="participation-camera" autoplay muted playsinline hidden></video><canvas hidden></canvas><div data-identity></div><button type="button" data-confirm hidden>Confirm Identity and Record Attendance</button><button type="button" data-next>Scan next student</button><h4>Recent attendance activity</h4><ul data-recent></ul></section>
  `;
  styleParticipationDialog(dialog);
  portal.append(dialog);
  const cameraDialog = document.createElement("dialog");
  cameraDialog.className = "participation-dialog participation-camera-dialog";
  cameraDialog.innerHTML =
    '<button type="button" class="participation-close" aria-label="Close camera scanner">×</button><h2>Scan attendance</h2>';
  styleParticipationDialog(cameraDialog);
  portal.append(cameraDialog);
  const profileDialog = document.createElement("dialog");
  profileDialog.className = "participation-dialog";
  profileDialog.setAttribute("aria-label", "Confirm student identity");
  profileDialog.innerHTML = '<h2>Confirm student identity</h2><p data-identity-error role="status"></p><button type="button" data-cancel-profile autofocus>Cancel</button>';
  styleParticipationDialog(profileDialog);
  portal.append(profileDialog);
  const identityPanel = dialog.querySelector("[data-identity]");
  const confirmButton = dialog.querySelector("[data-confirm]");
  profileDialog.querySelector("[data-identity-error]").before(identityPanel);
  profileDialog.append(confirmButton);
  profileDialog.querySelector("[data-cancel-profile]").onclick = () => profileDialog.close();
  profileDialog.addEventListener("cancel", event => { if (confirmButton.disabled) event.preventDefault(); });
  profileDialog.addEventListener("close", () => {
    if (pending) {
      clearIdentity();
      message.textContent = "Scan the student again to confirm their identity.";
    }
  });
  const detailsDialog = document.createElement("dialog");
  detailsDialog.className = "participation-dialog participation-student-details";
  detailsDialog.setAttribute("aria-label", "Student participation details");
  detailsDialog.innerHTML = '<h2>Student participation details</h2><div data-student-details></div><button type="button" autofocus>Close</button>';
  detailsDialog.querySelector("button").onclick = () => detailsDialog.close();
  styleParticipationDialog(detailsDialog);
  portal.append(detailsDialog);
  const scannerSection = dialog.querySelector("[data-scanner]"),
    scannerAnchor = document.createComment("scanner card"),
    messageAnchor = document.createComment("scanner status");
  scannerSection.before(scannerAnchor);
  dialog.querySelector(".participation-message").before(messageAnchor);
  const get = (selector) =>
      dialog.querySelector(selector) || cameraDialog.querySelector(selector) || profileDialog.querySelector(selector),
    message = get('[role="status"]');
  const video = get("video");
  const canvas = get("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const videoFrames = typeof video.requestVideoFrameCallback === "function";
  let eventId = "",
    rows = [],
    next = null,
    totals = null,
    stream = null,
    frame = 0,
    lastScanAt = -Infinity,
    scanCount = 0,
    lastQr = null,
    missedFrames = 0,
    pending = null,
    requestVersion = 0,
    rosterVersion = 0,
    busy = false,
    cameraGeneration = 0;
  const request = (action, data = {}) =>
    call(action, { source, eventId, ...data });
  function openCameraCard() {
    if (cameraDialog.open) return;
    cameraDialog.append(message, scannerSection);
    cameraDialog.showModal();
    cameraDialog.scrollTop = 0;
  }
  function closeCameraCard() {
    requestVersion++;
    stop();
    clearIdentity();
    cameraDialog.close();
  }
  cameraDialog.querySelector(".participation-close").onclick = closeCameraCard;
  cameraDialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeCameraCard();
  });
  cameraDialog.addEventListener("close", () => {
    requestVersion++;
    stop();
    clearIdentity();
    scannerAnchor.after(scannerSection);
    messageAnchor.after(message);
    message.textContent = "Camera closed.";
  });
  function stop() {
    cameraGeneration++;
    if (videoFrames) video.cancelVideoFrameCallback(frame);
    else cancelAnimationFrame(frame);
    lastScanAt = -Infinity;
    scanCount = 0;
    lastQr = null;
    missedFrames = 0;
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.hidden = true;
    video.srcObject = null;
  }
  function clearIdentity() {
    pending = null;
    get("[data-identity]").replaceChildren();
    get("[data-confirm]").hidden = true;
    if (profileDialog.open) profileDialog.close();
  }
  function selectPanel(scanner) {
    get("[data-roster]").hidden = scanner;
    get("[data-scanner]").hidden = !scanner;
    get("[data-roster-tab]").setAttribute("aria-pressed", String(!scanner));
    get("[data-scanner-tab]").setAttribute("aria-pressed", String(scanner));
    if (!scanner) {
      if (pending || busy) requestVersion++;
      stop();
      clearIdentity();
    }
    message.textContent = "";
  }
  get("[data-roster-tab]").onclick = () => selectPanel(false);
  get("[data-scanner-tab]").onclick = () => selectPanel(true);
  dialog.querySelector(".participation-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    requestVersion++;
    rosterVersion++;
    if (cameraDialog.open) cameraDialog.close();
    if (detailsDialog.open) detailsDialog.close();
    stop();
    clearIdentity();
  });
  get("[data-mode]").addEventListener("change", () => {
    requestVersion++;
    lastQr = null;
    clearIdentity();
  });
  get("[data-camera]").addEventListener("change", () => {
    requestVersion++;
    stop();
    clearIdentity();
  });
  const attended = row => row.timeInAtMs != null;
  const completed = row => row.status === "Completed";
  const department = row => row.college ? departmentStyle(row.college).abbreviation : "Not recorded";
  const indicator = (value, label) => value
    ? `<span class="participation-check"><span aria-hidden="true">✓</span><span class="roster-visually-hidden">${label}</span></span>`
    : '<span class="participation-dash" aria-label="No">—</span>';

  function render() {
    const term = get("[data-search]").value.trim().toLowerCase();
    const status = get("[data-status]").value;
    const college = get("[data-department]").value;
    const shown = rows.map((row, index) => ({ row, index })).filter(({ row }) =>
      (!term || `${row.studentId} ${row.fullName}`.toLowerCase().includes(term)) &&
      (!college || college === department(row)) &&
      (!status || (status === "Attended" ? attended(row) : row.status === status)),
    );
    get("tbody").innerHTML = shown.length ? shown.map(({ row, index }) => `
      <tr>
        <td><button type="button" class="participation-student-link" data-roster-row="${index}" aria-haspopup="dialog">${escape(row.fullName || "Student")}</button><small>${escape(row.studentId || "—")}</small></td>
        <td><span title="${escape(row.college)}">${escape(department(row))}</span></td>
        <td>${indicator(true, "Registered")}</td>
        <td>${indicator(attended(row), "Attended")}</td>
        <td>${escape(manilaTime(row.timeInAtMs))}</td>
        <td>${escape(manilaTime(row.timeOutAtMs))}</td>
        <td>${indicator(completed(row), "Completed")}</td>
      </tr>`).join("") : '<tr><td colspan="7">No matching participants.</td></tr>';
    const filtered = term || status || college;
    const registered = totals?.registered ?? 0;
    get("[data-count]").textContent = totals ? (filtered ? `${shown.length} matching in ${rows.length} loaded`
      : `${registered} registered student${registered === 1 ? "" : "s"}${next ? ` · ${rows.length} loaded` : ""}`) : "";
    for (const control of dialog.querySelectorAll("[data-roster-metric]")) {
      control.setAttribute("aria-pressed", String(control.dataset.rosterMetric === status));
    }
  }

  get("tbody").onclick = event => {
    const button = event.target.closest("[data-roster-row]");
    if (!button) return;
    const row = rows[Number(button.dataset.rosterRow)];
    if (!row) return;
    detailsDialog.querySelector("[data-student-details]").innerHTML = `
      <h3>${escape(row.fullName || "Student")}</h3>
      <dl>${[
        ["Student ID", row.studentId], ["School email", row.schoolEmail], ["Department", row.college],
        ["Academic program", row.program], ["Year level", row.yearLevel], ["Section", row.section],
        ["Time-in", manilaTime(row.timeInAtMs)], ["Time-out", manilaTime(row.timeOutAtMs)],
        ["Attendance duration", durationLabel(row.durationMs)], ["Attendance status", row.status],
      ].map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value || "—")}</dd></div>`).join("")}</dl>`;
    detailsDialog.showModal();
  };
  get(".participation-stats").onclick = event => {
    const metric = event.target.closest("[data-roster-metric]");
    if (!metric) return;
    const status = get("[data-status]");
    status.value = status.value === metric.dataset.rosterMetric ? "" : metric.dataset.rosterMetric;
    selectPanel(false);
    render();
  };

  async function load(append = false) {
    const version = ++rosterVersion;
    requestVersion++;
    clearIdentity();
    get("[data-refresh]").disabled = true;
    get("[data-more]").disabled = true;
    try {
      const page = await request("participationRoster", { after: append ? next : null });
      if (version !== rosterVersion || !dialog.open) return;
      rows = append ? [...rows, ...page.rows] : page.rows;
      next = page.next;
      totals = page.totals;
      const college = get("[data-department]");
      const selectedCollege = college.value;
      college.replaceChildren(new Option("All departments", ""), ...[...new Set(rows.map(department))]
        .sort((a, b) => a.localeCompare(b)).map(value => new Option(value, value)));
      college.value = [...college.options].some(option => option.value === selectedCollege) ? selectedCollege : "";
      get("[data-event-title]").textContent = page.event.title;
      get(".participation-stats").innerHTML = [
        ["registered", "", "Registered", "fa-user-group"], ["attended", "Attended", "Attended", "fa-user-check"],
        ["completed", "Completed", "Completed", "fa-circle-check"],
      ].map(([key, filter, label, icon]) => `<button type="button" class="roster-metric ${key}" data-roster-metric="${filter}">
        <i class="fa-solid ${icon}" aria-hidden="true"></i><strong>${escape(totals[key])}</strong>${label}</button>`).join("");
      get("[data-more]").hidden = !next;
      get("[data-recent]").replaceChildren(
        ...page.recent.map((item) => {
          const entry = document.createElement("li");
          entry.textContent = `${item.studentName || item.studentId} — ${item.mode === "in" ? "Time-in" : "Time-out"} ${manilaTime(item.recordedAtMs)}`;
          return entry;
        }),
      );
      message.textContent = "";
      render();
    } catch (error) {
      if (version === rosterVersion) message.textContent = error.message;
    } finally {
      if (version === rosterVersion) {
        get("[data-refresh]").disabled = false;
        get("[data-more]").disabled = false;
      }
    }
  }
  get("[data-search]").oninput = render;
  get("[data-status]").onchange = render;
  get("[data-department]").onchange = render;
  get("[data-refresh]").onclick = () => load();
  get("[data-more]").onclick = () => load(true);
  get("[data-stop]").onclick = stop;
  get("[data-next]").onclick = () => {
    requestVersion++;
    lastQr = null;
    clearIdentity();
    message.textContent = "Ready for the next student.";
  };
  document.addEventListener("visibilitychange", () => {
    if (root.isConnected && document.hidden) {
      stop();
      clearIdentity();
      requestVersion++;
    }
  });
  function renderIdentity(result, mode, confirmed = false) {
    const p = result.student;
    get("[data-identity]").innerHTML =
      `<h4>${escape(p.fullName)}</h4><p>${escape(p.studentId)} · ${escape(p.college)}<br>${escape(p.program)} · ${escape(p.yearLevel)} · ${escape(p.section)}</p><p>${escape(result.registrationStatus)} · ${escape(studentStatus({ status: result.attendanceStatus }))}</p><p>Time-in: ${escape(manilaTime(result.timeInAtMs))} · Time-out: ${escape(manilaTime(result.timeOutAtMs))}</p>${confirmed ? "" : `<p>Compare the student’s physical school ID before confirming ${mode === "in" ? "time-in" : "time-out"}.</p>`}`;
    if (
      p.photoURL &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(p.photoURL)
    ) {
      const image = document.createElement("img");
      image.src = p.photoURL;
      image.alt = "Student profile";
      image.className = "participation-photo";
      get("[data-identity]").prepend(image);
    }
  }
  async function lookup(qr, generation) {
    if (busy || pending || !dialog.open) return;
    const mode = get("[data-mode]").value;
    if (!mode) {
      message.textContent = "Select Time-in or Time-out mode first.";
      return;
    }
    busy = true;
    const version = requestVersion;
    try {
      const result = await request("participationLookup", { qr, mode });
      if (version !== requestVersion || generation !== cameraGeneration || !dialog.open) return;
      pending = result;
      renderIdentity(result, mode);
      get("[data-confirm]").hidden = false;
      profileDialog.querySelector("[data-identity-error]").textContent = "";
      profileDialog.showModal();
      message.textContent = "Identity confirmation required.";
    } catch (error) {
      if (version === requestVersion && generation === cameraGeneration && dialog.open)
        message.textContent = error.message;
    } finally {
      busy = false;
    }
  }
  function scheduleScan(generation) {
    const scan = (now) => scanFrame(generation, now);
    frame = videoFrames ? video.requestVideoFrameCallback(scan) : requestAnimationFrame(scan);
  }
  function scanFrame(generation, now) {
    if (generation !== cameraGeneration || !stream || !dialog.open) return;
    try {
      if (!busy && !pending && get("[data-mode]").value && video.readyState >= 2 &&
        now - lastScanAt >= 65 && video.videoWidth && video.videoHeight) {
        lastScanAt = now;
        const width = video.videoWidth, height = video.videoHeight;
        const visibleSide = Math.min(width, height);
        // Prioritize small codes in the center. Periodically check the whole visible square and inverted codes.
        const wideScan = ++scanCount % 3 === 0;
        const side = wideScan ? visibleSide : Math.min(visibleSide, 720);
        const pixels = Math.min(side, 1024);
        if (canvas.width !== pixels || canvas.height !== pixels) {
          canvas.width = pixels;
          canvas.height = pixels;
        }
        context.drawImage(video, (width - side) / 2, (height - side) / 2, side, side, 0, 0, pixels, pixels);
        const image = context.getImageData(0, 0, pixels, pixels);
        const found = globalThis.jsQR(image.data, pixels, pixels, {
          inversionAttempts: wideScan ? "attemptBoth" : "dontInvert",
        });
        if (found?.data) {
          missedFrames = 0;
          if (found.data !== lastQr) {
            lastQr = found.data;
            void lookup(found.data, generation);
          }
        } else if (lastQr && ++missedFrames >= 3) {
          lastQr = null;
        }
      }
      scheduleScan(generation);
    } catch (error) {
      stop();
      message.textContent = "Unable to read the camera image. Stop and restart the camera.";
      console.warn("Attendance QR frame could not be read:", error.name);
    }
  }
  async function updateCameraChoices(generation, selectedDevice) {
    const devices = await (
      navigator.mediaDevices.enumerateDevices?.() || Promise.resolve([])
    ).catch(() => []);
    if (generation !== cameraGeneration || !stream || !cameraDialog.open || !devices.length) return;

    const select = get("[data-camera]");
    select.replaceChildren(...devices.filter(device => device.kind === "videoinput")
      .map((device, index) => new Option(device.label || `Camera ${index + 1}`, device.deviceId)));
    const active = stream.getVideoTracks()[0]?.getSettings?.().deviceId || selectedDevice;
    if (active && [...select.options].some(option => option.value === active)) select.value = active;
  }
  get("[data-start]").onclick = async () => {
    if (!get("[data-mode]").value) {
      message.textContent = "Choose a scanning mode first.";
      return;
    }
    stop();
    const generation = cameraGeneration;
    try {
      if (typeof globalThis.jsQR !== "function")
        throw Error(
          "The QR scanner could not load. Refresh the page and try again.",
        );
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error("Camera scanning requires a supported browser and HTTPS.");
      openCameraCard();
      const deviceId = get("[data-camera]").value;
      const requestedStream = await navigator.mediaDevices.getUserMedia({
        video: deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              facingMode: { ideal: "environment" },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
        audio: false,
      });
      if (
        !dialog.open ||
        !cameraDialog.open ||
        generation !== cameraGeneration
      ) {
        requestedStream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream = requestedStream;
      video.srcObject = stream;
      video.hidden = false;
      await video.play();
      if (generation !== cameraGeneration) return;
      message.textContent =
        "Camera ready. Hold the full QR code steady near the center, with its white border visible.";
      scheduleScan(generation);
      void updateCameraChoices(generation, deviceId);
    } catch (error) {
      if (generation !== cameraGeneration) return;
      stop();
      message.textContent =
        error.name === "NotAllowedError"
          ? "Camera permission was denied. Allow camera access in browser settings and try again."
          : error.message;
    }
  };
  get("[data-confirm]").onclick = async () => {
    if (!pending || busy) return;
    busy = true;
    get("[data-confirm]").disabled = true;
    profileDialog.querySelector("[data-cancel-profile]").disabled = true;
    const version = requestVersion;
    const identity = pending,
      activityId = eventId,
      mode = get("[data-mode]").value;
    try {
      const result = await request("participationConfirm", {
        confirmation: identity.confirmation,
        identityConfirmed: true,
      });
      announceAttendanceChange(source, activityId);
      if (version !== requestVersion || !dialog.open) return;
      const entry = document.createElement("li");
      entry.textContent = `${identity.student.fullName} — ${mode === "in" ? "Time-in" : "Time-out"} ${manilaTime(mode === "in" ? result.timeInAtMs : result.timeOutAtMs)}`;
      get("[data-recent]").prepend(entry);
      while (get("[data-recent]").children.length > 10)
        get("[data-recent]").lastElementChild.remove();
      clearIdentity();
      await load();
      message.textContent = entry.textContent;
    } catch (error) {
      profileDialog.querySelector("[data-identity-error]").textContent = error.message;
    } finally {
      busy = false;
      get("[data-confirm]").disabled = false;
      profileDialog.querySelector("[data-cancel-profile]").disabled = false;
    }
  };
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-manage-attendance]");
    if (!button) return;
    stop();
    rows = [];
    next = null;
    totals = null;
    get(".participation-stats").replaceChildren();
    get("[data-department]").replaceChildren(new Option("All departments", ""));
    get("[data-more]").hidden = true;
    eventId = button.dataset.manageAttendance;
    get("[data-search]").value = "";
    get("[data-status]").value = "";
    get("[data-recent]").replaceChildren();
    get("[data-mode]").value = "";
    selectPanel(false);
    render();
    dialog.showModal();
    load();
  });
}
