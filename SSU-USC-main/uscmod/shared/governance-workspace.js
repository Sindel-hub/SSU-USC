import { moduleLoaded } from "./module-loading.js";
import "./governance-ui.js";
import { ABSENT, ATTENDED, MEETING_TYPES, PENDING, ROLES } from "./governance-model.mjs";
import { act, button, choices, dateAndTerm, dateLabel, dialog, el, empty, field, formDialog, labelStatus, listItem,
  mutate, options, read, requestReason, run, status, table, timeLabel } from "./governance-controls.js";
import { attendanceMetrics, attendanceRate, monthLabel, monthlyReports, publicationLabel } from "./governance-attendance-ui.js";
import { editRecord, recordDetails } from "./governance-record-ui.js";

function createMeeting(refresh) {
  const operationId = crypto.randomUUID();
  const date = field("Date", "date", { type: "date", required: true });
  const time = field("Start time", "time", { type: "time", required: true });
  const roster = el("div", "gov-full", empty("Select the date and time to see the officers."));
  roster.setAttribute("aria-live", "polite");
  let request = 0;
  const showRoster = async () => {
    const revision = ++request;
    const day = date.querySelector("input").value;
    const start = time.querySelector("input").value;
    roster.replaceChildren(empty(day && start ? "Loading officers…" : "Select the date and time to see the officers."));
    if (!day || !start) return;
    try {
      const { officers } = await read("meeting-roster", { date: day, time: start });
      if (revision !== request) return;
      roster.replaceChildren(el("strong", "", "Officers (" + officers.length + ")"),
        el("ul", "", ...officers.map(officer => el("li", "", officer.name + " · " + officer.position))),
        empty("The roster is confirmed and locked when attendance opens."));
    } catch (error) {
      if (revision === request) roster.replaceChildren(empty(error.message));
    }
  };
  date.addEventListener("change", showRoster);
  time.addEventListener("change", showRoster);
  formDialog("Create Regular Council Meeting", [
    field("Meeting title", "title", { required: true }),
    date, time,
    field("Late after (optional)", "lateAfter", { type: "time" }),
    field("Venue", "venue", { required: true }),
    roster,
  ], "Create meeting", form => act("meetingCreate", { ...Object.fromEntries(form), operationId }), refresh);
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

const meetingStatus = row => row.approvedAtMs ? "Approved" : row.status === "review" ? "Pending Approval" : labelStatus(row.status);

function meetingDetails(meeting, role, refresh) {
  const { panel, body } = dialog(meeting.title);
  const secretary = role === ROLES.secretary;
  const president = role === ROLES.president;
  const message = status();
  const change = async () => {
    await refresh();
    panel.close();
  };
  const base = { id: meeting.id };
  const command = (name, label) => mutate(name, base, change, message, label);
  const actions = [];
  if (secretary && meeting.status === "scheduled") actions.push(command("meetingOpen", "Open session"),
    button("Cancel meeting", () => requestReason("Cancel meeting", "meetingCancel", base, change)));
  if (meeting.status === "open" && (secretary || president))
    actions.push(button("Open QR scanner", () => scanMeeting(meeting, refresh), "gov-primary"));
  if (secretary && meeting.status === "open") actions.push(command("meetingClose", "Close session"));
  const absenceReview = secretary && !meeting.approvedAtMs && ["closed", "returned"].includes(meeting.status);
  if (absenceReview && meeting.roster.every(row => ATTENDED.includes(row.status) || ABSENT.includes(row.status)))
    actions.push(command("meetingSubmit", "Submit for approval"));
  if (president && meeting.status === "review") actions.push(command("meetingApprove", "Approve summary"),
    button("Return for revision", () => requestReason("Return attendance summary", "meetingReturn", base, change)));
  body.append(el("p", "gov-muted", [dateAndTerm(meeting), meeting.meetingType, meeting.time, meeting.venue].filter(Boolean).join(" · ")),
    el("span", "gov-badge", meetingStatus(meeting)));
  if (meeting.cancelReason) body.append(empty("Cancellation reason · " + meeting.cancelReason));
  if (meeting.returnReason) body.append(empty("Review note · " + meeting.returnReason));
  if (meeting.roster) body.append(el("p", "gov-muted",
    "Required officers (" + meeting.roster.length + ")" + (meeting.rosterLockedAtMs ? " · Locked" : "")), table(["Officer", "Position", "Status", "Recorded", "Verification"],
    meeting.roster.map(row => [
      row.name, row.position, row.includedInAttendance === false ? "Outside active service" : labelStatus(row.status), timeLabel(row.recordedAtMs) || "—",
      absenceReview && !ATTENDED.includes(row.status) ? button(row.status === PENDING ? "Verify absence" : "Update verification", () => {
        formDialog("Verify absence · " + row.name, [
          field("Absence status", "status", { options: options(ABSENT), value: ABSENT.includes(row.status) ? row.status : ABSENT[0] }),
          field("Private verification note", "reason", { type: "textarea", required: true, value: row.absenceReason, max: 1000 }),
        ], "Save verification", form => act("meetingAbsence", {
          ...base, assignmentId: row.assignmentId, ...Object.fromEntries(form),
        }), change);
      }) : row.absenceReason || "—",
    ])));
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

function attendanceHistory(state, refresh) {
  const section = el("section", "gov-section", el("h3", "", "Meeting Attendance History"));
  const filters = el("div", "gov-filter",
    field("Council term", "term", { value: state.term, options: options(state.attendanceTerms) }),
    field("Reporting month", "month", { options: [["", "All months"]] }),
    field("Meeting type", "type", { options: choices("All meeting types", options(MEETING_TYPES)) }),
    field("Approval status", "approval", { options: choices("All statuses", [
      ["approved", "Approved"], ["review", "Pending Approval"], ["returned", "Returned"], ["scheduled", "Scheduled"],
      ["open", "Scanning open"], ["closed", "Absence review"], ["cancelled", "Cancelled"],
    ]) }));
  const [term, month, type, approval] = filters.querySelectorAll("select");
  const message = status();
  const results = el("div", "gov-disclosure-list");
  let scope = state;
  section.append(filters, message, results);

  function render() {
    const cards = new Map(scope.attendance.map(row => [row.month, row]));
    const rows = scope.meetings.filter(row => (!month.value || row.date.startsWith(month.value)) &&
      (!type.value || row.meetingType === type.value) &&
      (!approval.value || (row.approvedAtMs ? "approved" : row.status) === approval.value));
    const selected = month.value ? cards.get(month.value) : scope.summaries;
    results.replaceChildren();
    if (selected) results.append(attendanceMetrics(selected, month.value ? "Internal monthly attendance rate" : "Internal overall attendance rate"));
    results.append(rows.length ? table(["Meeting", "Type", "Date", "Required", "Attended", "Attendance rate", "Approval", "Reporting month", "Monthly publication"],
      rows.map(row => {
        const key = row.date.slice(0, 7);
        const card = cards.get(key);
        const counts = row.counts;
        const reportState = row.status === "cancelled" ? "Excluded" :
          row.legacyPublished && !card?.version ? "Previously published" : publicationLabel(card?.state);
        return [button(row.title, () => meetingDetails(row, term.value === state.term ? state.role : null, refresh), "gov-link"),
          row.meetingType, dateLabel(row.date), counts.required, counts.attended, row.approvedAtMs ? attendanceRate(counts.rate) : "—", meetingStatus(row),
          monthLabel(key), reportState];
      })) : empty("No meetings match these filters."));
    if (selected?.officers?.length) results.append(el("details", "gov-worklist", el("summary", "", "Finalized totals by officer"),
      table(["Officer", "Position", "Required meetings", "Attended", "Notified absences", "Unnotified absences", "Rate"],
        selected.officers.map(row => [row.name, row.position, row.required, row.attended,
          row.notified, row.unnotified, attendanceRate(row.rate)]))));
  }

  function loadMonths() {
    month.replaceChildren(new Option("All months", ""), ...scope.attendance.map(row => new Option(monthLabel(row.month), row.month)));
    render();
  }
  term.addEventListener("change", () => {
    for (const input of [month, type, approval]) input.disabled = true;
    results.replaceChildren();
    void run(term, message, async () => {
      try {
        scope = term.value === state.term ? state : await read("attendance-history", { term: term.value });
        loadMonths();
      } finally {
        for (const input of [month, type, approval]) input.disabled = false;
      }
    });
  });
  for (const input of [month, type, approval]) input.addEventListener("change", render);
  loadMonths();
  return section;
}

async function mount(host) {
  const message = status();
  const root = el("div", "gov-workspace");
  host.replaceChildren(message, root);
  async function refresh() {
    const state = await read("workspace");
    const { role, alerts, delegated, corrections } = state;
    const secretary = role === ROLES.secretary;
    const president = role === ROLES.president;
    const pio = role === ROLES.pio;
    if (role === ROLES.representative && !delegated.length) {
      host.hidden = true;
      return;
    }
    const meetings = state.meetings;
    const records = state.records.filter(row => row.status !== "published");
    const pending = president ? [...meetings.filter(row => row.status === "review"), ...records.filter(row =>
      row.status === "review" && (row.kind !== "officer" || row.ownerPosition !== ROLES.president)), ...corrections, ...delegated]
      : [];
    const ready = pio ? records.filter(row => row.status === "approved").length +
      state.attendance.filter(row => ["ready", "revision-required"].includes(row.state)).length : 0;
    const renderRecord = row => listItem(row.title, [dateAndTerm(row), row.category].filter(Boolean).join(" · "),
      [button(pio ? "Preview record" : "Review details", () => recordDetails(row, panel => recordActions(row, state, refresh, panel)))], row.status);
    const renderCorrection = row => listItem(row.title, row.ownerName + " · " + row.ownerPosition,
      [button("Review correction", () => correctionDetails(row, refresh))], row.status);
    const prepare = secretary ? el("div", "gov-actions",
      button("Prepare council report", () => editRecord("council", state, null, refresh)),
      button("Upload governance document", () => editRecord("document", state, null, refresh))) : null;
    root.replaceChildren(el("div", "gov-bar", el("h2", "", "Governance Workspace"),
      president || pio ? el("span", "gov-badge", pio ? ready + " ready to publish" : pending.length + " pending approval") : null),
      empty([role, state.term].filter(Boolean).join(" · ")));
    if (prepare) root.append(prepare);
    if (president && alerts.length) root.append(el("section", "gov-alert",
      el("h3", "", "Internal CBL attendance alerts"),
      empty("Three consecutive unnotified absences in required regular council meetings are flagged for authorized review."),
      ...alerts.map(row => el("p", "", row.name + " · " + row.position + " · " + row.streak + " consecutive unnotified absences · " + dateLabel(row.date)))));
    if (role !== ROLES.representative) {
      const attendance = el("section", "gov-section", el("div", "gov-bar", el("h2", "", "Officer Attendance"),
        secretary ? button("Create meeting", () => createMeeting(refresh), "gov-primary") : null));
      const monthly = monthlyReports(state.attendance, refresh, pio);
      if (pio) attendance.append(monthly);
      else {
        const history = attendanceHistory(state, refresh);
        const modes = el("div", "gov-attendance-modes");
        const selectMode = showMonthly => {
          history.hidden = showMonthly;
          monthly.hidden = !showMonthly;
          meetingsButton.setAttribute("aria-pressed", String(!showMonthly));
          monthlyButton.setAttribute("aria-pressed", String(showMonthly));
        };
        const meetingsButton = button("Officer Attendance", () => selectMode(false));
        const monthlyButton = button("Monthly Attendance Reports", () => selectMode(true));
        modes.append(meetingsButton, monthlyButton);
        attendance.append(modes, history, monthly);
        selectMode(false);
      }
      const recordList = workspaceRows(pio ? "Approved records" : "Accomplishments and governance documents", records, renderRecord, "No records awaiting action.");
      recordList.open = Boolean(records.length);
      root.append(attendance, recordList);
    }
    if (president) root.append(workspaceRows("Attendance correction requests", corrections, renderCorrection, "No corrections awaiting review."));
    if (delegated.length) root.append(workspaceRows("Council-authorized independent review", delegated,
      row => row.scope === "attendance-correction" ? renderCorrection(row) : renderRecord(row), ""));
    if (role !== ROLES.representative) {
      const history = state.records.filter(row => row.status === "published");
      root.append(workspaceRows("Published accomplishments and documents", history, renderRecord, "No records have been published for this term."));
    }
  }
  message.textContent = "Loading governance workspace…";
  try {
    await refresh();
    message.textContent = "";
    moduleLoaded("workspace");
  } catch (error) {
    if (error.code === "permission-denied") { host.hidden = true; moduleLoaded("workspace"); }
    else { message.textContent = error.message; moduleLoaded("workspace", error); }
  }
}

const host = document.querySelector("[data-governance-workspace]");
if (host && await globalThis.USC_AUTH_READY === true) void mount(host);
