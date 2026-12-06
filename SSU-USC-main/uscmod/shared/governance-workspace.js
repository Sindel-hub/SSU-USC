import { moduleLoaded } from "./module-loading.js";
import "./governance-ui.js?v=council-showcase-1";
import { ABSENT, ATTENDED, attendanceTotals, isFinalized, MEETING_TYPES, PENDING, ROLES } from "./governance-model.mjs";
import { act, button, choices, dateAndTerm, dateLabel, dialog, el, empty, field, formDialog, labelStatus, listItem,
  metric, mutate, options, read, requestReason, run, status, table, timeLabel } from "./governance-controls.js";
import { attendanceRate, monthLabel, monthlyReports, publishedAttendanceHistory } from "./governance-attendance-ui.js?v=private-publication-1";
import { editRecord, recordDetails } from "./governance-record-ui.js?v=council-showcase-1";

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
    el("span", "gov-badge", labelStatus(row.status)),
    empty("Recorded status · " + labelStatus(row.original.status)), el("p", "gov-copy", row.reason));
  if (row.corrected) body.append(empty("Corrected status · " + labelStatus(row.corrected.status)));
  if (row.reviewedAtMs) body.append(empty("Reviewed · " + timeLabel(row.reviewedAtMs)));
  if (row.reviewReason) body.append(el("p", "gov-copy", row.reviewReason));
  if (row.status === "review") body.append(el("div", "gov-actions",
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
  if (state.role === ROLES.pio && row.kind !== "officer" && row.status === "approved") actions.push(command("recordPublish", "Publish record"));
  return el("div", "", message, el("div", "gov-actions", ...actions));
}

function recordList(title, rows, render, vacant, filters, actions) {
  const section = el("section", "gov-workspace-card", el("div", "gov-bar", el("h3", "", title), actions));
  const fields = filters.map(({ label, name, choices: values }) => field(label, name, { options: values }));
  const inputs = fields.map(node => node.querySelector("select"));
  const results = el("div", "gov-workspace-list");
  function renderRows() {
    const matches = rows.filter(row => filters.every(({ matches }, index) =>
      !inputs[index].value || matches(row, inputs[index].value)));
    results.replaceChildren(...(matches.length ? matches.map(render) : [empty(vacant)]));
  }
  for (const input of inputs) input.addEventListener("change", renderRows);
  if (fields.length) section.append(el("div", "gov-filter", ...fields));
  section.append(results);
  renderRows();
  return section;
}

function attendanceTable(headings, rows) {
  const wrap = table(headings, rows);
  wrap.classList.add("gov-compact-attendance");
  wrap.querySelector("table").setAttribute("role", "table");
  for (const group of wrap.querySelectorAll("thead, tbody")) group.setAttribute("role", "rowgroup");
  for (const row of wrap.querySelectorAll("tr")) row.setAttribute("role", "row");
  for (const header of wrap.querySelectorAll("th")) header.setAttribute("role", "columnheader");
  for (const row of wrap.querySelectorAll("tbody tr")) {
    [...row.cells].forEach((cell, i) => {
      cell.setAttribute("role", "cell");
      const label = el("span", "gov-mobile-cell-label", headings[i]);
      label.setAttribute("aria-hidden", "true");
      cell.prepend(label);
    });
  }
  return wrap;
}

function attendanceHistory(state, refresh, selection, earlierAttendance) {
  const section = el("section", "gov-workspace-card", el("h3", "", "Meeting Attendance History"));
  const monthsIn = scope => [...new Set([...scope.meetings.map(row => row.date.slice(0, 7)), ...scope.attendance.map(row => row.month)])].sort().reverse();
  const currentMonths = monthsIn(state);
  const filters = el("div", "gov-filter",
    field("Reporting month", "month", { value: selection.month, options: choices("All months", currentMonths.map(month => [month, monthLabel(month)])) }),
    field("Approval status", "approval", { value: selection.approval, options: choices("All statuses", [
      ["approved", "Approved"], ["review", "Pending Approval"], ["returned", "Returned"], ["scheduled", "Scheduled"],
      ["open", "Scanning open"], ["closed", "Absence review"], ["cancelled", "Cancelled"],
    ]) }));
  const [month, approval] = filters.querySelectorAll("select");
  const results = el("div", "gov-attendance-results");
  const historyStatus = status();
  const previousTerms = state.attendanceTerms.filter(term => term !== state.term);
  const historical = new Map();
  let loaded = false;
  async function loadEarlierMonths() {
    if (loaded || !previousTerms.length) return;
    loaded = true;
    const initial = selection.month;
    const outcomes = await Promise.allSettled(previousTerms.map(term => earlierAttendance(term)));
    const groups = outcomes.flatMap((outcome, index) => {
      if (outcome.status !== "fulfilled") return [];
      const term = previousTerms[index];
      const scope = outcome.value;
      const entries = monthsIn(scope).map(key => {
        const option = new Option(monthLabel(key), term + "|" + key);
        historical.set(option.value, { scope, key });
        return option;
      });
      if (!entries.length) return [];
      const group = el("optgroup", "", ...entries);
      group.label = term;
      return [group];
    });
    month.append(...groups);
    if (historical.has(initial) && !month.value) month.value = initial;
    if (outcomes.some(outcome => outcome.status === "rejected")) historyStatus.textContent = "Some earlier attendance months could not be loaded.";
    render();
  }
  section.append(filters, historyStatus, results);

  function render() {
    selection.month = month.value;
    selection.approval = approval.value;
    const earlier = historical.get(month.value);
    const scope = earlier?.scope || state;
    const selectedMonth = earlier?.key || month.value;
    const monthRows = scope.meetings.filter(row => !selectedMonth || row.date.startsWith(selectedMonth));
    const rows = monthRows.filter(row => !approval.value || (row.approvedAtMs ? "approved" : row.status) === approval.value);
    const card = scope.attendance.find(row => row.month === selectedMonth);
    const calculationRows = selectedMonth && card?.regularOnly ? rows.filter(row => row.meetingType === MEETING_TYPES[0]) : rows;
    const selected = (!approval.value && (selectedMonth ? card : scope.summaries)) ||
      attendanceTotals(calculationRows.filter(isFinalized));
    const conducted = selectedMonth && card && !approval.value ? card.conducted :
      calculationRows.filter(row => !["scheduled", "cancelled"].includes(row.status)).length;
    results.replaceChildren(el("div", "gov-metrics",
      metric(conducted, "Meetings Conducted"), metric(selected.required, "Expected Attendances"),
      metric(selected.attended, "Recorded Attendances"), metric(attendanceRate(selected.rate), "Attendance Rate")),
    rows.length ? attendanceTable(["Meeting", "Date", "Expected", "Attended", "Attendance Rate", "Approval Status"],
      rows.map(row => [button(row.title, () => meetingDetails(row, earlier ? null : state.role, refresh), "gov-link"),
        dateLabel(row.date), row.counts.required, row.counts.attended, row.approvedAtMs ? attendanceRate(row.counts.rate) : "—", meetingStatus(row)]))
      : empty("No meetings match these filters."),
    el("h3", "", "Attendance Summary by Officer"),
    selected.officers?.length ? attendanceTable(["Officer", "Position", "Expected", "Attended", "Attendance Rate"],
      selected.officers.map(row => [row.name, row.position, row.required, row.attended, attendanceRate(row.rate)]))
      : empty("No finalized attendance matches these filters."));
  }

  for (const input of [month, approval]) input.addEventListener("change", render);
  month.addEventListener("focus", () => void loadEarlierMonths(), { once: true });
  if (selection.month.includes("|")) void loadEarlierMonths();
  else render();
  return section;
}

function workspaceTabs(tabs, selection) {
  const nav = el("div", "gov-workspace-tabs");
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", "Governance Workspace sections");
  const panels = el("div", "gov-workspace-panels");
  const controls = new Map();
  function select(key) {
    selection.tab = key;
    for (const [id, { control, panel }] of controls) {
      control.setAttribute("aria-selected", String(id === key));
      control.tabIndex = id === key ? 0 : -1;
      panel.hidden = id !== key;
    }
  }
  for (const [key, label, contents] of tabs) {
    const control = button(label, () => select(key));
    control.id = "gov-tab-" + key;
    control.setAttribute("role", "tab");
    const panel = el("div", "gov-workspace-panel", ...contents);
    panel.id = "gov-panel-" + key;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", control.id);
    control.setAttribute("aria-controls", panel.id);
    nav.append(control);
    panels.append(panel);
    controls.set(key, { control, panel });
  }
  nav.addEventListener("keydown", event => {
    const keys = [...controls.keys()];
    const index = keys.indexOf(selection.tab);
    const target = {
      ArrowLeft: (index + keys.length - 1) % keys.length, ArrowRight: (index + 1) % keys.length,
      Home: 0, End: keys.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(keys[target]);
    controls.get(keys[target]).control.focus();
  });
  if (tabs.length) select(controls.has(selection.tab) ? selection.tab : tabs[0][0]);
  return [nav, panels];
}

async function mount(host) {
  const message = status();
  const root = el("div", "gov-workspace");
  const selection = { tab: "attendance", month: "", approval: "" };
  const historicalAttendance = new Map();
  const earlierAttendance = term => {
    if (!historicalAttendance.has(term)) {
      historicalAttendance.set(term, read("attendance-history", { term }).catch(error => {
        historicalAttendance.delete(term);
        throw error;
      }));
    }
    return historicalAttendance.get(term);
  };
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
    const records = [...state.records, ...delegated.filter(row => row.scope !== "attendance-correction")];
    const requests = [...corrections, ...delegated.filter(row => row.scope === "attendance-correction")];
    const pending = president ? meetings.filter(row => row.status === "review").length + records.filter(row =>
      row.status === "review" && (row.kind !== "officer" || row.ownerPosition !== ROLES.president)).length +
      requests.filter(row => row.status === "review").length : 0;
    const ready = pio ? records.filter(row => row.status === "approved").length +
      state.attendance.filter(row => ["ready", "revision-required"].includes(row.state)).length : 0;
    const renderRecord = row => listItem(row.title, [dateLabel(row.date), row.category].filter(Boolean).join(" · "),
      [button(pio ? "Preview record" : "Review details", () => recordDetails(row, panel => recordActions(row, state, refresh, panel)))], row.status);
    const renderCorrection = row => listItem(row.title, [row.ownerName, row.ownerPosition, timeLabel(row.requestedAtMs)].filter(Boolean).join(" · "),
      [button(row.status === "review" ? "Review correction" : "View correction", () => correctionDetails(row, refresh))],
      row.status === "approved" ? "Approved" : row.status);
    const approval = {
      label: "Approval status", name: "approval",
      choices: choices("All statuses", [["draft", "Draft"], ["consolidation", "For consolidation"], ["review", "Pending approval"],
        ["returned", "Returned"], ["approved", "Approved"]]),
      matches: (row, value) => row.status === value || (value === "approved" && row.status === "published"),
    };
    const publication = {
      label: "Publication status", name: "publication",
      choices: choices("All publication statuses", [["published", "Published"], ["unpublished", "Unpublished"]]),
      matches: (row, value) => (row.status === "published") === (value === "published"),
    };
    const accomplishment = {
      label: "Accomplishment type", name: "kind",
      choices: choices("All accomplishments", [["council", "Council"], ["officer", "Individual officer"]]),
      matches: (row, value) => row.kind === value,
    };
    const tabs = [];
    if (role !== ROLES.representative) {
      const attendance = [];
      if (pio) attendance.push(monthlyReports(state.attendance, refresh, true));
      else {
        if (secretary) attendance.push(el("div", "gov-actions", button("Create meeting", () => createMeeting(refresh), "gov-primary")));
        if (president && alerts.length) attendance.push(el("section", "gov-alert", el("h3", "", "Internal CBL attendance alerts"),
          ...alerts.map(row => el("p", "", row.name + " · " + row.position + " · " + row.streak + " consecutive unnotified absences · " + dateLabel(row.date)))));
        attendance.push(attendanceHistory(state, refresh, selection, earlierAttendance), publishedAttendanceHistory(state.attendance));
      }
      tabs.push(["attendance", "Officer Attendance", attendance]);
    }
    if (role !== ROLES.representative || records.some(row => row.kind !== "document")) tabs.push(["accomplishments", "Accomplishments", [
      recordList("Accomplishments", records.filter(row => row.kind !== "document"), renderRecord, "No accomplishments match these filters.",
        pio ? [approval, publication] : [accomplishment, approval], secretary ? button("Prepare council report", () => editRecord("council", state, null, refresh), "gov-primary") : null),
    ]]);
    if (role !== ROLES.representative) tabs.push(["documents", "Governance Documents", [
      recordList("Governance Documents", records.filter(row => row.kind === "document"), renderRecord, "No documents match these filters.",
        [approval, publication], secretary ? button("Upload governance document", () => editRecord("document", state, null, refresh), "gov-primary") : null),
    ]]);
    if (president || requests.length) tabs.push(["corrections", "Correction Requests", [
      recordList("Attendance Correction Requests", requests, renderCorrection, "No requests match these filters.", [{
        label: "Request status", name: "request-status",
        choices: choices("All requests", [["review", "Pending"], ["approved", "Approved"], ["returned", "Returned"]]),
        matches: (row, value) => row.status === value,
      }]),
    ]]);
    host.hidden = false;
    root.replaceChildren(el("div", "gov-bar", el("h2", "", "Governance Workspace"),
      president || pio ? el("span", "gov-badge", pio ? ready + " ready to publish" : pending + " pending approval") : null),
      ...workspaceTabs(tabs, selection));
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
