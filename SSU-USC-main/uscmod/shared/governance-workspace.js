import "./governance-ui.js";
import { ABSENT, ATTENDED, MEETING_TYPES, PENDING, ROLES } from "./governance-model.mjs";
import { act, button, choices, dateAndTerm, dateLabel, dialog, el, empty, field, formDialog, labelStatus, listItem,
  metric, mutate, options, percent, read, requestReason, run, status, table, timeLabel } from "./governance-controls.js";
import { editRecord, recordDetails } from "./governance-record-ui.js";

function createMeeting(state, refresh) {
  const checkboxes = state.appointments.map(officer => {
    const box = el("input");
    Object.assign(box, { type: "checkbox", name: "required", value: officer.id, checked: true });
    return el("label", "gov-check", box, officer.name + " · " + officer.position);
  });
  const operationId = crypto.randomUUID();
  formDialog("Create meeting", [
    field("Meeting title", "title", { required: true }),
    field("Meeting type", "meetingType", { options: options(MEETING_TYPES), value: MEETING_TYPES[0] }),
    field("Date", "date", { type: "date", required: true }),
    field("Start time", "time", { type: "time", required: true }),
    field("Late after (optional)", "lateAfter", { type: "time" }),
    field("Venue", "venue", { required: true }),
    el("fieldset", "gov-full", el("legend", "", "Required officers"),
      ...checkboxes, checkboxes.length ? null : empty("No verified USC officers are assigned to this term.")),
  ], "Create meeting", form => act("meetingCreate", { ...Object.fromEntries(form), operationId, required: form.getAll("required") }), refresh);
}

function scanMeeting(meeting, refresh) {
  const { panel, body } = dialog("Scan attendance · " + meeting.title);
  const video = el("video", "gov-video");
  Object.assign(video, { muted: true, playsInline: true, hidden: true });
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const message = status();
  const identity = el("div", "gov-confirm");
  const manual = field("QR scanner input", "code", { max: 300, placeholder: "Use a connected QR reader or paste the code" });
  const input = manual.querySelector("input");
  let stream, frame, looking = false;
  function stop() {
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    video.hidden = true;
  }
  async function identify(qr) {
    if (!qr.trim() || looking) return;
    looking = true;
    stop();
    identity.replaceChildren();
    input.value = "";
    message.textContent = "Verifying officer…";
    try {
      const officer = await act("meetingLookup", { id: meeting.id, qr: qr.trim() });
      if (!panel.open) return;
      message.textContent = "";
      const confirm = button("Confirm attendance", event => run(event.currentTarget, message, async () => {
        await act("meetingScan", { id: meeting.id, qr: qr.trim(), confirmation: officer.confirmation, identityConfirmed: true });
        identity.replaceChildren();
        await refresh();
        message.textContent = "Attendance recorded for " + officer.name + ".";
      }), "gov-primary");
      identity.append(el("strong", "", officer.name), empty(officer.position), confirm);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      looking = false;
    }
  }
  function scanFrame() {
    if (!stream) return;
    if (video.readyState >= 2 && video.videoWidth) {
      canvas.width = Math.min(video.videoWidth, 640);
      canvas.height = Math.max(1, Math.round(video.videoHeight * canvas.width / video.videoWidth));
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = globalThis.jsQR(image.data, image.width, image.height);
      if (found?.data) {
        void identify(found.data);
        return;
      }
    }
    frame = requestAnimationFrame(scanFrame);
  }
  const camera = button("Start camera", event => run(event.currentTarget, message, async () => {
    if (stream) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof globalThis.jsQR !== "function")
      throw Error("The camera scanner is unavailable. Use a connected QR reader.");
    const acquired = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (!panel.open) {
      acquired.getTracks().forEach(track => track.stop());
      return;
    }
    stream = acquired;
    identity.replaceChildren();
    video.srcObject = stream;
    video.hidden = false;
    try {
      await video.play();
      if (stream) frame = requestAnimationFrame(scanFrame);
    } catch (error) {
      stop();
      throw error;
    }
  }), "gov-primary");
  const submit = el("button", "gov-button", "Verify officer");
  const form = el("form", "gov-filter", manual, submit);
  form.addEventListener("submit", event => {
    event.preventDefault();
    void identify(input.value);
  });
  panel.addEventListener("close", stop, { once: true });
  body.append(empty("Verify the displayed officer before recording attendance."), camera, video, form, message, identity);
}

function meetingDetails(meeting, role, refresh) {
  const { panel, body } = dialog(meeting.title);
  const secretary = role === ROLES.secretary;
  const president = role === ROLES.president;
  const message = status();
  const change = async () => {
    await refresh();
    panel.close();
    if (role === ROLES.pio) document.dispatchEvent(new Event("governance-published"));
  };
  const base = { id: meeting.id };
  const command = (name, label) => mutate(name, base, change, message, label);
  const actions = [];
  if (secretary && meeting.status === "scheduled") actions.push(command("meetingOpen", "Open session"));
  if (meeting.status === "open" && (secretary || president))
    actions.push(button("Open QR scanner", () => scanMeeting(meeting, refresh), "gov-primary"));
  if (secretary && meeting.status === "open") actions.push(command("meetingClose", "Close session"));
  const absenceReview = secretary && !meeting.approvedAtMs && ["closed", "returned"].includes(meeting.status);
  if (absenceReview && meeting.roster.every(row => ATTENDED.includes(row.status) || ABSENT.includes(row.status)))
    actions.push(command("meetingSubmit", "Submit for approval"));
  if (president && meeting.status === "review") actions.push(command("meetingApprove", "Approve summary"),
    button("Return for revision", () => requestReason("Return attendance summary", "meetingReturn", base, change)));
  if (role === ROLES.pio && meeting.status === "approved") actions.push(command("meetingPublish", "Publish summary"));
  body.append(el("p", "gov-muted", [dateAndTerm(meeting), meeting.meetingType, meeting.time, meeting.venue].filter(Boolean).join(" · ")),
    el("span", "gov-badge", labelStatus(meeting.status)));
  if (meeting.returnReason) body.append(empty("Review note · " + meeting.returnReason));
  if (meeting.roster) body.append(table(["Officer", "Position", "Status", "Recorded", "Verification"],
    meeting.roster.map(row => [
      row.name, row.position, labelStatus(row.status), timeLabel(row.recordedAtMs) || "—",
      absenceReview && !ATTENDED.includes(row.status) ? button(row.status === PENDING ? "Verify absence" : "Update verification", () => {
        formDialog("Verify absence · " + row.name, [
          field("Absence status", "status", { options: options(ABSENT), value: ABSENT.includes(row.status) ? row.status : ABSENT[0] }),
          field("Private verification note", "reason", { type: "textarea", required: true, value: row.absenceReason, max: 1000 }),
        ], "Save verification", form => act("meetingAbsence", {
          ...base, assignmentId: row.assignmentId, ...Object.fromEntries(form),
        }), change);
      }) : row.absenceReason || "—",
    ])));
  if (meeting.preview?.length) body.append(table(["Officer", "Position", "Attended"],
    meeting.preview.map(row => [row.name, row.position, row.attended ? "Present" : "Absent"])));
  body.append(message, el("div", "gov-actions", ...actions));
}

function correctionDetails(row, refresh) {
  const { panel, body } = dialog("Review correction · " + row.title);
  const data = { id: row.id };
  const change = async () => { await refresh(); panel.close(); };
  body.append(el("p", "", row.ownerName + " · " + row.ownerPosition),
    empty("Recorded status · " + labelStatus(row.original.status)), el("p", "gov-copy", row.reason),
    el("div", "gov-actions",
      button("Approve correction", () => requestReason("Approve attendance correction", "correctionApprove", data, change, [
        field("Corrected status", "status", { options: choices("Choose a status",
          options([...ATTENDED, ...ABSENT].filter(value => value !== row.original.status))), required: true }),
      ]), "gov-primary"),
      button("Return request", () => requestReason("Return attendance correction", "correctionReturn", data, change))));
}

function recordActions(row, state, refresh, panel) {
  const message = status();
  const close = async () => {
    await refresh();
    panel.close();
    if (state.role === ROLES.pio) document.dispatchEvent(new Event("governance-published"));
  };
  const command = (name, label, complete = close) => mutate(name, { id: row.id }, complete, message, label);
  const actions = [];
  if (state.role === ROLES.secretary) {
    if (row.kind !== "officer" && ["draft", "returned"].includes(row.status))
      actions.push(button("Edit draft", () => { panel.close(); editRecord(row.kind, state, row, refresh); }),
        command("recordSubmit", "Submit for approval"));
    if (row.status === "consolidation") actions.push(command("recordConsolidate", "Consolidate and submit"));
  }
  if (row.status === "review" && (row.delegated || state.role === ROLES.president &&
      (row.kind !== "officer" || row.ownerPosition !== ROLES.president))) {
    actions.push(command("recordApprove", "Approve"),
      button("Return for revision", () => requestReason("Return record", "recordReturn", { id: row.id }, close)));
  }
  if (state.role === ROLES.pio && row.status === "approved") actions.push(command("recordPublish", "Publish record"));
  return el("div", "", message, el("div", "gov-actions", ...actions));
}

function workspaceRows(title, items, render, vacant, note) {
  return el("details", "gov-worklist", el("summary", "", el("span", "", title), el("span", "gov-badge", items.length)),
    note ? empty(note) : null, ...(items.length ? items.map(render) : [empty(vacant)]));
}

async function mount(host) {
  const message = status();
  const root = el("div", "gov-workspace");
  host.replaceChildren(message, root);
  async function refresh() {
    const state = await read("workspace");
    const { role, alerts, delegated, corrections, summaries } = state;
    const secretary = role === ROLES.secretary;
    const president = role === ROLES.president;
    const pio = role === ROLES.pio;
    if (role === ROLES.representative && !delegated.length) {
      host.hidden = true;
      return;
    }
    const meetings = state.meetings.filter(row => row.status !== "published");
    const records = state.records.filter(row => row.status !== "published");
    const pending = president ? [...meetings.filter(row => row.status === "review"), ...records.filter(row =>
      row.status === "review" && (row.kind !== "officer" || row.ownerPosition !== ROLES.president)), ...corrections, ...delegated]
      : pio ? [...meetings, ...records].filter(row => row.status === "approved") : [];
    const renderMeeting = row => listItem(row.title, dateAndTerm(row),
      [button(pio ? "Preview summary" : "View meeting", () => meetingDetails(row, role, refresh))], row.status);
    const renderRecord = row => listItem(row.title, [dateAndTerm(row), row.category].filter(Boolean).join(" · "),
      [button(pio ? "Preview record" : "Review details", () => recordDetails(row, panel => recordActions(row, state, refresh, panel)))], row.status);
    const renderCorrection = row => listItem(row.title, row.ownerName + " · " + row.ownerPosition,
      [button("Review correction", () => correctionDetails(row, refresh))], row.status);
    const prepare = secretary ? el("div", "gov-actions",
      button("Create meeting", () => createMeeting(state, refresh), "gov-primary"),
      button("Prepare council report", () => editRecord("council", state, null, refresh)),
      button("Upload governance document", () => editRecord("document", state, null, refresh))) : null;
    root.replaceChildren(el("div", "gov-bar", el("h2", "", "Governance Workspace"),
      president || pio ? el("span", "gov-badge", pending.length + (pio ? " ready to publish" : " pending approval")) : null),
      empty([role, state.term].filter(Boolean).join(" · ")));
    if (prepare) root.append(prepare);
    if (summaries?.required) root.append(el("details", "gov-worklist",
      el("summary", "", "Finalized attendance totals"),
      el("div", "gov-metrics", metric(summaries.required, "Required finalized attendances"),
        metric(summaries.attended, "Attendances recorded"), metric(percent(summaries.rate), "Internal attendance rate")),
      table(["Officer", "Position", "Required", "Attended", "Rate"], summaries.officers.map(row =>
        [row.name, row.position, row.required, row.attended, percent(row.rate)]))));
    if (president && alerts.length) root.append(el("section", "gov-alert",
      el("h3", "", "Internal CBL attendance alerts"),
      empty("Three consecutive unnotified absences in required regular council meetings are flagged for authorized review."),
      ...alerts.map(row => el("p", "", row.name + " · " + row.position + " · " + row.streak + " consecutive unnotified absences · " + dateLabel(row.date)))));
    if (role !== ROLES.representative) {
      const meetingList = workspaceRows(pio ? "Approved attendance summaries" : "Meeting attendance", meetings, renderMeeting, "No meetings awaiting action.");
      const recordList = workspaceRows(pio ? "Approved records" : "Accomplishments and governance documents", records, renderRecord, "No records awaiting action.");
      meetingList.open = Boolean(meetings.length);
      recordList.open = Boolean(records.length);
      root.append(meetingList, recordList);
    }
    if (president) root.append(workspaceRows("Attendance correction requests", corrections, renderCorrection, "No corrections awaiting review."));
    if (delegated.length) root.append(workspaceRows("Council-authorized independent review", delegated,
      row => row.scope === "attendance-correction" ? renderCorrection(row) : renderRecord(row), ""));
    if (role !== ROLES.representative) {
      const history = [...state.meetings.filter(row => row.status === "published").map(renderMeeting),
        ...state.records.filter(row => row.status === "published").map(renderRecord)];
      root.append(workspaceRows("Publication history", history, item => item, "No records have been published for this term."));
    }
  }
  message.textContent = "Loading governance workspace…";
  try {
    await refresh();
    message.textContent = "";
  } catch (error) {
    if (error.code === "permission-denied") host.hidden = true;
    else message.textContent = error.message;
  }
}

const host = document.querySelector("[data-governance-workspace]");
if (host && await globalThis.USC_AUTH_READY === true) void mount(host);
