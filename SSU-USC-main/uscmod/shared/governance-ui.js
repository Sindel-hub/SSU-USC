import { moduleLoaded } from "./module-loading.js";
import { DOCUMENT_CATEGORIES, RECORD_LABELS } from "./governance-model.mjs";
import { act, button, dateAndTerm, dateLabel, dialog, el, empty, field, labelStatus, listItem, metric,
  options, read, requestReason, run, status, table, timeLabel } from "./governance-controls.js";
import { attendanceRate, publicAttendanceReport, monthLabel } from "./governance-attendance-ui.js?v=private-publication-1";
import { recordDetails } from "./governance-record-ui.js?v=monitoring-scope-1";
import { connectTracklistQr } from "./tracklist-qr.js?v=mobile-png-1";
import { auth } from "../firebase/firebase-config.js";

const labels = [
  ["council", "fa-trophy"],
  ["attendance", "fa-calendar-check"],
  ["document", "fa-file-lines"],
];

function attendanceDetails(initial) {
  const { body } = dialog(RECORD_LABELS.attendance);
  const termField = field("Council term", "term", { options: options(initial.attendanceTerms), value: initial.attendanceTerm });
  const periodField = field("Reporting period", "month", { options: [["", "Overall Attendance"]] });
  const term = termField.querySelector("select");
  const period = periodField.querySelector("select");
  const results = el("div", "gov-disclosure-list");
  const message = status();
  body.append(el("div", "gov-filter", termField, periodField), message, results);
  function render(data) {
    const currentUnpublished = !data.attendancePeriods.some(row => row.month === data.currentMonth) &&
      data.profile.terms.includes(data.attendanceTerm);
    period.replaceChildren(new Option("Overall Attendance", ""),
      ...data.attendancePeriods.map(row => new Option(monthLabel(row.month), row.month)));
    if (currentUnpublished) {
      const notice = new Option(monthLabel(data.currentMonth) + " · Not Yet Published", data.currentMonth);
      notice.disabled = true;
      period.append(notice);
    }
    period.value = data.attendance.month || "";
    results.replaceChildren(publicAttendanceReport(data.attendance));
  }
  const load = (control, month) => {
    const other = control === term ? period : term;
    other.disabled = true;
    results.replaceChildren();
    void run(control, message, async () => {
      try { render(await read("public", { term: term.value, month })); }
      finally { other.disabled = false; }
    });
  };
  term.addEventListener("change", () => load(term, ""));
  period.addEventListener("change", () => load(period, period.value));
  render(initial);
}

function recordList(kind, records) {
  const { body } = dialog(RECORD_LABELS[kind]);
  const search = field("Search by title or reference", "search", { type: "search" });
  const category = field("Document category", "category", { options: [["", "All categories"], ...options(DOCUMENT_CATEGORIES)] });
  const query = search.querySelector("input");
  const select = category.querySelector("select");
  if (kind === "document") body.append(el("div", "gov-filter", search, category));
  const list = el("div", "gov-disclosure-list");
  body.append(list);
  function update() {
    const scope = records.filter(row => (!select.value || row.category === select.value) &&
      [row.title, row.reference].filter(Boolean).join(" ").toLowerCase().includes(query.value.trim().toLowerCase()));
    list.replaceChildren(...(scope.length ? scope.map(row => listItem(row.title,
      [dateAndTerm(row), row.category, row.officerPosition].filter(Boolean).join(" · "),
      [button("View details", () => recordDetails(row))])) : [empty("No published records match this view.")]));
  }
  select.addEventListener("change", update);
  query.addEventListener("input", update);
  update();
}

async function mountDisclosures(profile, host) {
  const logo = el("img", "gov-logo");
  logo.src = profile.dataset.logo;
  logo.alt = "Samar State University Student Council seal";
  const headline = el("div", "gov-profile-copy", el("h2", "", "SSU-USC Organization Profile"),
    el("p", "", "The University Student Council represents the students of Samar State University and leads council programs, services, and campus initiatives."));
  const content = el("div", "gov-metrics");
  profile.replaceChildren(el("div", "gov-profile-lead", logo, headline), content);
  const message = status();
  const heading = el("h2", "", "Governance & Transparency");
  const grid = el("div", "gov-cards");
  host.replaceChildren(heading, message, grid);
  async function load() {
    message.textContent = "Loading published records…";
    try {
      const data = await read("public");
      headline.querySelector(".gov-badge")?.remove();
      if (data.profile.terms.length) headline.prepend(el("span", "gov-badge", data.profile.terms.join(" · ")));
      content.replaceChildren(metric(data.profile.officers, "Appointed officers"),
        metric(data.profile.councilAccomplishments, "Council accomplishments"),
        metric(data.attendance.rate == null ? "—" : attendanceRate(data.attendance.rate), "Published attendance rate"), metric(data.profile.documents, "Published documents"));
      grid.replaceChildren(...labels.map(([kind, icon]) => {
        const rows = data.records.filter(row => row.kind === kind);
        const count = kind === "attendance" ? data.attendance.publishedMeetings : rows.length;
        const symbol = el("i", "fa-solid " + icon);
        symbol.setAttribute("aria-hidden", "true");
        return el("article", "gov-card", el("span", "gov-card-icon", symbol), el("h3", "", RECORD_LABELS[kind]),
          el("div", "gov-card-bottom", el("span", "gov-count", count + " published"),
            button("View " + RECORD_LABELS[kind].toLowerCase(), () => kind === "attendance"
              ? attendanceDetails(data) : recordList(kind, rows), "gov-link")));
      }));
      message.textContent = "";
      moduleLoaded("public");
    } catch (error) {
      moduleLoaded("public", error);
      message.replaceChildren(error.message, " ", button("Try again", load));
    }
  }
  document.addEventListener("governance-published", load);
  await load();
}

async function mountPersonal(host, uid) {
  const message = status();
  const attendance = el("div", "gov-disclosure-list");
  let selectedMonth = "";
  const requests = document.querySelector("[data-governance-corrections]");
  let state;
  host.replaceChildren(message);
  async function load() {
    const personalState = await read("personal");
    if (auth.currentUser?.uid !== uid) throw Error("Your account changed. Refresh to continue.");
    state = personalState;
    const tally = state.totals;
    const summaryCard = document.querySelector("[data-meeting-attendance]");
    if (summaryCard) summaryCard.textContent = (tally?.attended ?? 0) + " / " + (tally?.required ?? 0);
    const openRequests = new Set(state.corrections.filter(row => row.status === "review").map(row => row.meetingId));
    const filter = field("Reporting period", "month", { value: selectedMonth,
      options: [["", "Overall Attendance"], ...state.months.map(row => [row.month, monthLabel(row.month)])] });
    const select = filter.querySelector("select");
    filter.firstElementChild?.classList.add("track-period-label");
    const history = el("div", "gov-disclosure-list");
    function renderAttendance() {
      selectedMonth = select.value;
      const summary = state.months.find(row => row.month === selectedMonth) || tally;
      const meetings = state.meetings.filter(row => !selectedMonth ||
        (row.currentAppointment && row.term === state.term && row.date.startsWith(selectedMonth)));
      const labels = ["Meeting", "Date", "Attendance", "Status"];
      const records = table(labels, meetings.map(row => [
        row.title, dateLabel(row.date), labelStatus(row.status),
        el("div", "track-attendance-status", el("span", "", row.finalized ? "Finalized" : "Pending"),
          row.finalized && row.currentAppointment && row.term === state.term && !openRequests.has(row.id)
            ? button("Request correction", () => requestReason("Request attendance correction", "meetingCorrectionRequest",
                { id: row.id, operationId: crypto.randomUUID() }, load)) : null),
      ]));
      records.querySelectorAll("tbody tr").forEach(row => [...row.children].forEach((cell, i) => { cell.dataset.label = labels[i]; }));
      history.replaceChildren(el("div", "track-attendance-summary",
        metric(summary?.required ?? 0, "Expected Meetings"), metric(summary?.attended ?? 0, "Meetings Attended"),
        metric(attendanceRate(summary?.rate), "Attendance Rate")),
        el("section", "track-attendance-history", el("h3", "", "Attendance History"), records,
          meetings.length ? null : el("div", "track-attendance-empty",
            el("i", "fa-regular fa-calendar-check"), el("p", "", "No attendance records available."))));
    }
    select.addEventListener("change", renderAttendance);
    renderAttendance();
    attendance.replaceChildren(el("div", "track-attendance-toolbar", el("h2", "", "Regular Council Meeting Attendance"), filter), history);
    requests?.replaceChildren(el("h2", "", "Attendance Correction Requests"), ...(state.corrections.length ? state.corrections.map(row => listItem(row.title,
      [timeLabel(row.requestedAtMs), row.reason, row.reviewReason].filter(Boolean).join(" · "), [], row.status))
      : [empty("You have no attendance correction requests.")]));
    host.replaceChildren(attendance);
    message.textContent = "";
  }

  async function initialize() {
    message.textContent = "Loading personal attendance…";
    try {
      await load();
    } catch (error) {
      if (error.code === "permission-denied") {
        message.textContent = "A verified appointment is required to see meeting attendance and correction requests. Ask a system administrator to verify your term in Officer Management.";
      } else {
        message.replaceChildren(error.message, " ", button("Try again", initialize));
      }
      if (requests) requests.replaceChildren(empty(message.textContent));
    }
  }
  await initialize();
}

const profile = document.querySelector("[data-governance-profile]");
const personal = document.querySelector("[data-governance-personal]");
if (await globalThis.USC_AUTH_READY === true) {
  if (profile) void mountDisclosures(profile, document.querySelector("[data-governance-public]"));
  if (personal) {
    const qr = document.querySelector("#officerQRCard");
    const message = qr.querySelector("[data-qr-message]");
    const retry = qr.querySelector("[data-qr-retry]");
    const uid = auth.currentUser?.uid;
    void mountPersonal(personal, uid);
    async function loadQr() {
      retry.hidden = true;
      message.textContent = "Loading your QR code…";
      try {
        if (!uid || auth.currentUser?.uid !== uid) throw Error("Sign in again to load your QR code.");
        const result = await act("personalQr");
        if (auth.currentUser?.uid !== uid) throw Error("Your account changed. Refresh to continue.");
        const info = document.querySelector("#officerQRIdentity");
        for (const [label, value] of [["Full name", result.name], ["Position", result.position], ["Council term", result.term]]) {
          info.append(el("p", "", el("strong", "", label), " ", value || "Not recorded"));
        }
        connectTracklistQr({
          payload: result.payload, label: "Officer QR code", filename: "my-officer-qr.svg",
          host: document.querySelector("#myOfficerQR"), trigger: document.querySelector("#expandOfficerQR"),
          dialog: document.querySelector("#expandedOfficerQR"), download: document.querySelector("#downloadOfficerQR"),
        });
        message.textContent = result.meetingEligible
          ? "Present this code together with your school ID."
          : "A verified appointment is required to scan this code at council meetings.";
      } catch (error) {
        message.textContent = error.message;
        retry.hidden = false;
      }
    }
    retry.addEventListener("click", loadQr);
    void loadQr();
  }
}
