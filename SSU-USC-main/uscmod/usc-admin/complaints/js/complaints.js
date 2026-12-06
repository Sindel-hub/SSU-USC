import { effectiveOfficerPermissions } from "../../../shared/officer-permissions.js";
import { moduleLoaded } from "../../../shared/module-loading.js";
import { COMPLAINT_STATUS_COLORS, complaintDepartmentSummary, complaintStatusKey, day } from "../../../shared/reporting-model.mjs";
import { departmentStyle } from "../../../shared/department-styles.mjs";
import { bars, panel } from "../../reports-analytics/report-charts.js?v=outcome-selection-1";
import { complaintSummaryTable } from "../../reports-analytics/report-dashboard.js?v=complaint-records-1";
import { pieGradient } from "../../overview/js/overview-charts.js?v=complaint-status-1";
import { openComplaintReports } from "../../../shared/complaint-report-dialog.js";
import { activityHistoryHref, trackedOfficerAction } from '../../../shared/officer-activity-client.js';
import { hostedManagementCall } from '../../../shared/hosted-management-client.js';
import { suggestedComplaintOffice } from "../../../shared/complaint-categories.js";
import { COMPLAINT_DEPARTMENTS, COMPLAINT_STATUSES, UNKNOWN_COMPLAINT_DEPARTMENT, complaintTimestamp } from "../../../shared/reporting-model.mjs";
import { departmentName, sortComplaints } from "./complaint-inbox-model.mjs";
import { auth, db } from "../../../firebase/firebase-config.js";
import { callSecure } from "../../../shared/security-client.js?v=feedback-proof-1";
import { appendComplaintFeedbackPhoto, complaintAttachmentMeta, downloadBlob, isImageAttachment, loadComplaintAttachmentBlob, prepareComplaintFeedbackPhoto } from "../../../shared/complaint-attachments.js?v=feedback-proof-1";
import {
  collection,
  doc,
  getDoc,
  getCountFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  startAfter,
  where
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

const uscAuthAllowed = await (globalThis.USC_AUTH_READY || Promise.resolve(false));
if (uscAuthAllowed !== true) await new Promise(() => {});


const STATUS_FLOW = ["Submitted", "Under Review", "In Progress", "Resolved", "Closed"];

const COMPLAINT_CLASSIFICATIONS = ["Student Level", "Administrative Level", "Crisis Level"];
const CLASSIFICATION_HELP = {
  "": "Assign after reviewing the complaint.",
  "Student Level": "Handled primarily through student/USC support channels.",
  "Administrative Level": "Requires coordination with a university office, department, or administrator.",
  "Crisis Level": "Urgent safety, welfare, or serious-risk concern that requires immediate escalation."
};

function normalizeClassification(value = "") {
  const classification = safeText(value);
  return COMPLAINT_CLASSIFICATIONS.includes(classification) ? classification : "";
}

function complaintClassificationForRecord(record = {}) {
  const direct = normalizeClassification(record?.classification);
  if (direct) return direct;
  const thread = Array.isArray(record?.thread) ? record.thread : [];
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const fromThread = normalizeClassification(thread[index]?.classification);
    if (fromThread) return fromThread;
  }
  return "";
}

function normalizeComplaintRecord(record = {}) {
  const classification = complaintClassificationForRecord(record);
  return classification ? { ...record, classification } : record;
}

function classificationClass(value = "") {
  const classification = normalizeClassification(value);
  if (classification === "Student Level") return "student";
  if (classification === "Administrative Level") return "administrative";
  if (classification === "Crisis Level") return "crisis";
  return "pending";
}

function syncClassificationUI(value = "") {
  const classification = normalizeClassification(value);
  if (detailClassification) {
    detailClassification.value = classification;
    detailClassification.dataset.level = classificationClass(classification);
  }
  if (classificationHelp) classificationHelp.textContent = CLASSIFICATION_HELP[classification] || CLASSIFICATION_HELP[""];
}

const inboxContainer = document.getElementById("complaintInbox");
const emptyState = document.getElementById("complaintEmptyState");
const detailPanel = document.getElementById("complaintDetailPanel");

const detailReference = document.getElementById("detailReference");
const detailStatus = document.getElementById("detailStatus");
const detailClassification = document.getElementById("detailClassification");
const classificationHelp = document.getElementById("classificationHelp");
const detailCategory = document.getElementById("detailCategory");
const detailStudent = document.getElementById("detailStudent");
const detailSubject = document.getElementById("detailSubject");
const detailComplaintText = document.getElementById("detailComplaintText");
const detailReply = document.getElementById("detailReply");
const complaintThread = document.getElementById("complaintThread");
const detailAttachmentPreview = document.getElementById("detailAttachmentPreview");

const feedbackPhoto = document.getElementById("detailFeedbackPhoto");
const feedbackMessage = document.getElementById("caseFeedbackMessage");
const updateStatusBtn = document.getElementById("updateStatusBtn");
const sendReplyBtn = document.getElementById("sendReplyBtn");
const deleteComplaintBtn = document.getElementById("deleteComplaintBtn");
let complaintOperator;
const operator = auth.currentUser;
if (operator) {
  void getDoc(doc(db, "users", operator.uid)).then(snapshot => {
    if (auth.currentUser?.uid !== operator.uid) return;
    complaintOperator = snapshot.data();
    renderDeleteAction(getSelectedComplaint());
    renderInbox();
  }).catch(error => console.warn("Could not check complaint retention.", error));
}
const timelineSteps = Array.from(document.querySelectorAll(".timeline-step"));
const loadOlderComplaintsBtn = document.getElementById("loadOlderComplaints");
const complaintInboxScope = document.getElementById("complaintInboxScope");

const LIVE_PAGE_SIZE = 100;
let complaintsCache = [];
let liveComplaints = [];
let olderComplaints = [];
let paginationCursor = null;
let hasMoreOlderComplaints = true;
let selectedComplaintId = null;
let countRefreshTimer = 0;
let attachmentPreviewUrl = "";
let attachmentPreviewToken = 0;
let analyticsComplaints = [];
let referenceSearch = '', monthFilter = '', yearFilter = '', referenceReady = false, referenceFailed = false, referenceCached = false;
const referenceInput = document.getElementById('complaintReferenceInput');
const monthSelect = document.getElementById('complaintMonthFilter');
const yearSelect = document.getElementById('complaintYearFilter');
const referenceMessage = document.getElementById('complaintReferenceMessage');
const referenceClear = document.getElementById('clearComplaintReference');
const departmentFilter = document.getElementById("complaintDepartmentFilter");
const statusFilter = document.getElementById("complaintStatusFilter");
for (const label of [...COMPLAINT_DEPARTMENTS, UNKNOWN_COMPLAINT_DEPARTMENT]) departmentFilter?.add(new Option(label, label));
for (const label of [...COMPLAINT_STATUSES, "Other"]) statusFilter?.add(new Option(label, label));
let inboxPage = 0, inboxSort = "date", inboxDescending = true;
const hasComplaintFilters = () => !!(referenceSearch || monthFilter || yearFilter || departmentFilter?.value || statusFilter?.value);
const dateFormatter = new Intl.DateTimeFormat('en-PH', {timeZone:'Asia/Manila',year:'numeric',month:'numeric'});
function submissionDateParts(value) {
  if (value == null) return null;
  try {
    const d = value?.toDate?.() || (typeof value?.toMillis === 'function' ? new Date(value.toMillis()) : new Date(value));
    if (!Number.isFinite(d.getTime())) return null;
    const parts = Object.fromEntries(dateFormatter.formatToParts(d).map(p=>[p.type,p.value]));
    return {year:parts.year,month:String(Number(parts.month))};
  } catch { return null; }
}
function populateComplaintYears() {
  if (!yearSelect) return;
  const selected = yearSelect.value;
  const years = new Set([submissionDateParts(new Date()).year, ...analyticsComplaints.map(item=>submissionDateParts(item.createdAt)?.year).filter(Boolean)]);
  if(selected) years.add(selected);
  yearSelect.replaceChildren(new Option('All years',''), ...[...years].sort((a,b)=>Number(b)-Number(a)).map(y=>new Option(y,y)));
  yearSelect.value = selected;
}
const visibleComplaints = () => !hasComplaintFilters() ? complaintsCache : referenceFailed ? [] : analyticsComplaints.filter(item => {
  if (referenceSearch && ![item.complaintRef, item.subject].some(value => String(value || "").toUpperCase().includes(referenceSearch))) return false;
  if (departmentFilter?.value && departmentName(item) !== departmentFilter.value) return false;
  if (statusFilter?.value && complaintStatusKey(item.status || "Submitted") !== statusFilter.value) return false;
  if(!monthFilter && !yearFilter) return true;
  const date = submissionDateParts(item.createdAt);
  return !!date && (!monthFilter || date.month===monthFilter) && (!yearFilter || date.year===yearFilter);
});
function updateReferenceUI() {
  const active = hasComplaintFilters();
  if(referenceClear) referenceClear.hidden = !active;
  if(loadOlderComplaintsBtn) loadOlderComplaintsBtn.hidden = active;
  if(!active) {
    if(referenceMessage) referenceMessage.textContent = 'Search by reference ID or subject.';
    if(complaintInboxScope) complaintInboxScope.textContent = 'Showing '+complaintsCache.length+' loaded complaint(s). Newest records update live.';
    return;
  }
  const count = visibleComplaints().length;
  const message = referenceFailed ? 'Unable to search all records. Refresh and try again.' : !referenceReady ? 'Loading complaint records…' : count ? count+' matching complaint'+(count===1?'':'s')+'. Select a case to view its details.' : 'No matching complaints. Try another reference or date.';
  if(referenceMessage) referenceMessage.textContent = message + (referenceCached && !referenceFailed ? ' Results may be incomplete while offline.' : '');
  if(complaintInboxScope) complaintInboxScope.textContent = referenceFailed ? 'Search unavailable' : !referenceReady ? 'Loading records…' : count+' matching complaint'+(count===1?'':'s');
}
function applyReferenceSearch() {
  inboxPage = 0;
  referenceSearch = String(referenceInput?.value || '').trim().toUpperCase();
  monthFilter = monthSelect?.value || ''; yearFilter = yearSelect?.value || '';
  if(selectedComplaintId && !visibleComplaints().some(item=>item.id===selectedComplaintId)) { selectedComplaintId=null; document.getElementById('complaintCaseDialog')?.close(); }
  updateReferenceUI(); renderInbox(); renderDetails();
}
referenceInput?.addEventListener('input', applyReferenceSearch);
monthSelect?.addEventListener('change',applyReferenceSearch);
yearSelect?.addEventListener('change',applyReferenceSearch);
departmentFilter?.addEventListener('change', applyReferenceSearch);
statusFilter?.addEventListener('change', applyReferenceSearch);
document.getElementById('complaintReferenceSearch')?.addEventListener('submit', event => {event.preventDefault();applyReferenceSearch();});
referenceClear?.addEventListener('click',()=>{referenceInput.value='';monthSelect.value='';yearSelect.value='';departmentFilter.value='';statusFilter.value='';applyReferenceSearch();referenceInput.focus();});
function setQuickDate(month) {
  const now = submissionDateParts(new Date());
  yearSelect.value = now.year; monthSelect.value = month ? now.month : '';
  applyReferenceSearch();
}
document.getElementById('complaintThisMonth')?.addEventListener('click',()=>setQuickDate(true));
document.getElementById('complaintThisYear')?.addEventListener('click',()=>setQuickDate(false));
populateComplaintYears();

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeText(value, fallback = "") {
  return String(value || fallback).trim();
}

function getBadgeClass(status) {
  const map = {
    Submitted: "live",
    "Under Review": "review",
    "In Progress": "progress",
    Resolved: "good",
    Closed: "closed"
  };

  return map[safeText(status, "Submitted")] || "live";
}

function formatDate(value) {
  if (!value) return "-";

  if (value.toDate) {
    return value.toDate().toLocaleString();
  }

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}

function getAnonymousComplainantLabel() {
  return "Anonymous Student";
}

function getSelectedComplaint() {
  const records = hasComplaintFilters() && referenceReady ? analyticsComplaints : complaintsCache;
  return records.find(item => item.id === selectedComplaintId) || null;
}

function selectComplaint(id) {
  if (detailReply && selectedComplaintId !== id) detailReply.value = "";
  if (feedbackPhoto) feedbackPhoto.value = "";
  if (feedbackMessage) feedbackMessage.textContent = "";
  selectedComplaintId = id;
  renderInbox();
  renderDetails();
  const dialog = document.getElementById("complaintCaseDialog");
  if (getSelectedComplaint() && dialog && !dialog.open) dialog.showModal();
}

window.selectComplaint = selectComplaint;

function updateStatusFlow(status) {
  const activeIndex = STATUS_FLOW.indexOf(safeText(status, "Submitted"));

  timelineSteps.forEach((step, index) => {
    step.classList.remove("active", "completed");

    if (index < activeIndex) {
      step.classList.add("completed");
    } else if (index === activeIndex) {
      step.classList.add("active");
    }
  });
}

function setButtonLoading(button, isLoading, loadingText, idleText) {
  if (!button) return;

  button.disabled = isLoading;
  button.textContent = isLoading ? loadingText : idleText;
}

function setCount(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = String(value ?? 0);
}


function complaintStudentKey(record = {}) {
  return safeText(record.studentUid)
    || safeText(record.studentId)
    || safeText(record.studentEmail).toLowerCase()
    || `complaint:${safeText(record.id || record.complaintRef)}`;
}



function renderComplaintAnalytics() {
  const source = analyticsComplaints.length ? analyticsComplaints : complaintsCache;
  const normalized = source.map(normalizeComplaintRecord);
  const allStudents = new Set(normalized.map(complaintStudentKey).filter(Boolean));
  const classificationStats = new Map(COMPLAINT_CLASSIFICATIONS.map(level => [level, new Set()]));
  const counts = Object.fromEntries(Object.keys(COMPLAINT_STATUS_COLORS).map(status => [status, 0]));
  for (const item of normalized) {
    const student = complaintStudentKey(item);
    if (student) classificationStats.get(complaintClassificationForRecord(item))?.add(student);
    counts[complaintStatusKey(item.status)]++;
  }
  const summary = document.getElementById("complaintDepartmentSummary");
  if (summary) {
    summary.replaceChildren();
    const groups = normalized.map(item => ({
      department: departmentName(item), status: item.status || "Submitted", count: 1,
    }));
    const selectRecords = (department, status) => {
      referenceInput.value = "";
      monthSelect.value = yearSelect.value = "";
      departmentFilter.value = department;
      statusFilter.value = status;
      applyReferenceSearch();
      referenceInput.focus();
    };
    const chart = panel("Complaints by department");
    bars(chart, complaintDepartmentSummary(groups).rows.map(row => ({
      label: row.department, count: row.total, color: departmentStyle(row.department).color,
    })), [{ key: "count", label: "Cases" }], { integer: true, onSelect: row => selectRecords(row.label, "") });
    summary.append(chart);
    complaintSummaryTable(summary, groups, selectRecords);
  }

  setCount("analyticsUniqueStudents", allStudents.size);
  document.getElementById("analyticsTotalComplaints").textContent =
    `${normalized.length} total complaint${normalized.length === 1 ? "" : "s"}`;
  setCount("analyticsStudentLevelStudentsMain", classificationStats.get("Student Level").size);
  setCount("analyticsAdministrativeStudentsMain", classificationStats.get("Administrative Level").size);
  setCount("analyticsCrisisStudentsMain", classificationStats.get("Crisis Level").size);

  const slices = Object.entries(counts)
    .filter(([label, value]) => label !== "Other" || value)
    .map(([label, value]) => ({ label, value, color: COMPLAINT_STATUS_COLORS[label] }));
  document.getElementById("complaintStatusChart").innerHTML =
    `<span class="complaint-pie" aria-hidden="true" style="background:${pieGradient(slices)}"></span>
    <span class="complaint-pie-legend">${slices.map(({label, value, color}) => `<span><i aria-hidden="true" style="background:${color}"></i><span>${label}</span><strong>${value}</strong></span>`).join("")}</span>`;
}

function bindComplaintAnalytics() {
  onSnapshot(
    collection(db, "complaints"),
    {includeMetadataChanges:true},
    (snapshot) => {
      referenceReady = true; referenceFailed = false; referenceCached = snapshot.metadata?.fromCache === true;
      analyticsComplaints = snapshot.docs.map((docSnap) => normalizeComplaintRecord({ id: docSnap.id, ...docSnap.data() }));
      populateComplaintYears();
      renderComplaintAnalytics();
      if (hasComplaintFilters()) { updateReferenceUI(); renderInbox(); }
    },
    (error) => {
      console.warn("Complaint analytics listener unavailable:", error);
      analyticsComplaints = []; referenceFailed = true; referenceReady = false;
      renderComplaintAnalytics();
      if (hasComplaintFilters()) { updateReferenceUI(); renderInbox(); }
    }
  );
}

async function refreshComplaintCounts() {
  try {
    const base = collection(db, "complaints");
    const [submitted, review, progress, resolved] = await Promise.all([
      getCountFromServer(query(base, where("status", "==", "Submitted"))),
      getCountFromServer(query(base, where("status", "==", "Under Review"))),
      getCountFromServer(query(base, where("status", "==", "In Progress"))),
      getCountFromServer(query(base, where("status", "in", ["Resolved", "Closed"])))
    ]);
    setCount("submittedCount", submitted.data().count);
    setCount("reviewCount", review.data().count);
    setCount("progressCount", progress.data().count);
    setCount("resolvedCount", resolved.data().count);
  } catch (error) {
    console.warn("Complaint aggregate counts unavailable:", error);
    // The visible page still receives a local count fallback.
    setCount("submittedCount", complaintsCache.filter((c) => c.status === "Submitted").length);
    setCount("reviewCount", complaintsCache.filter((c) => c.status === "Under Review").length);
    setCount("progressCount", complaintsCache.filter((c) => c.status === "In Progress").length);
    setCount("resolvedCount", complaintsCache.filter((c) => ["Resolved", "Closed"].includes(c.status)).length);
  }
}

function scheduleCountRefresh() {
  clearTimeout(countRefreshTimer);
  countRefreshTimer = setTimeout(refreshComplaintCounts, 650);
}

function mergeComplaintPages() {
  const byId = new Map();
  [...liveComplaints, ...olderComplaints].forEach((item) => byId.set(item.id, item));
  complaintsCache = Array.from(byId.values()).sort((a, b) => {
    const toMs = (value) => value?.toMillis?.() || value?.toDate?.()?.getTime?.() || new Date(value || 0).getTime() || 0;
    return toMs(b.createdAt || b.updatedAt) - toMs(a.createdAt || a.updatedAt);
  });
  if (complaintInboxScope && !hasComplaintFilters()) {
    complaintInboxScope.textContent = `Showing ${complaintsCache.length} loaded complaint${complaintsCache.length === 1 ? "" : "s"}. Newest records update live.`;
  }
  if (!analyticsComplaints.length) renderComplaintAnalytics();
}

const bulkSelection = new Map();
let bulkDeleting = false;
let bulkMessage = "";

function canBulkDeleteComplaints() {
  if (complaintOperator?.role !== "officer" || complaintOperator.officePosition !== "President") return false;
  const permissions = effectiveOfficerPermissions(complaintOperator, { legacyFullAccess: !complaintOperator.officerAssignmentId });
  return permissions.includes("complaints.review") && permissions.includes("complaints.status");
}

function updateBulkSelection() {
  const rows = [...inboxContainer.querySelectorAll("[data-select-complaint]")];
  const count = rows.filter(row => row.checked).length;
  const selectAll = inboxContainer.querySelector("[data-select-complaint-page]");
  if (selectAll) {
    selectAll.checked = count > 0 && count === rows.length;
    selectAll.indeterminate = count > 0 && count < rows.length;
    selectAll.disabled = !rows.length || bulkDeleting;
  }
  const remove = inboxContainer.querySelector("[data-delete-selected-complaints]");
  if (remove) {
    remove.disabled = !count || bulkDeleting;
    remove.textContent = bulkDeleting ? "Deleting…" : count ? `Delete selected (${count})` : "Delete selected";
  }
}

function renderInbox() {
  if (!inboxContainer) return;
  const columns = [["reference", "Reference ID"], ["subject", "Subject"], ["department", "College Department"],
    ["date", "Date Submitted"], ["status", "Status"]];
  const sortValue = (row, key) => ({
    reference: row.complaintRef, subject: row.subject, department: departmentName(row),
    date: complaintTimestamp(row.createdAt) || 0, status: complaintStatusKey(row.status || "Submitted"),
  })[key];
  const records = sortComplaints(visibleComplaints(), document.getElementById("complaintSort")?.value);
  if (inboxSort) records.sort((a, b) =>
    String(sortValue(a, inboxSort) ?? "").localeCompare(String(sortValue(b, inboxSort) ?? ""), undefined, { numeric: true }) *
      (inboxDescending ? -1 : 1));
  const pages = Math.max(1, Math.ceil(records.length / 20));
  inboxPage = Math.min(pages - 1, inboxPage);
  const page = records.slice(inboxPage * 20, inboxPage * 20 + 20);
  const bulk = canBulkDeleteComplaints();
  const pageIds = new Set(page.map(item => item.id));
  for (const id of bulkSelection.keys()) if (!pageIds.has(id)) bulkSelection.delete(id);
  const headings = columns.map(([key, label]) =>
    `<th scope="col"${key === inboxSort ? ` aria-sort="${inboxDescending ? "descending" : "ascending"}"` : ""}><button type="button" data-inbox-sort="${key}">${label}</button></th>`).join("");
  const body = page.map(item => `<tr data-complaint-row="${escapeHtml(item.id)}" class="${item.id === selectedComplaintId ? "is-selected" : ""}">
    ${bulk ? `<td class="complaint-select-cell"><input type="checkbox" data-select-complaint="${escapeHtml(item.id)}"
      data-reference="${escapeHtml(safeText(item.complaintRef, item.id))}"
      aria-label="Select complaint ${escapeHtml(safeText(item.complaintRef, item.id))}"
      ${bulkSelection.has(item.id) ? "checked" : ""} ${bulkDeleting ? "disabled" : ""}></td>` : ""}
    <td><button class="complaint-case-link" type="button" data-case-id="${escapeHtml(item.id)}">${escapeHtml(safeText(item.complaintRef, "Not Recorded"))}</button></td>
    <td>${escapeHtml(safeText(item.subject, "Untitled complaint"))}</td><td>${escapeHtml(departmentName(item))}</td>
    <td>${escapeHtml(complaintTimestamp(item.createdAt) ? day(item.createdAt) : "Not Recorded")}</td>
    <td><span class="badge ${getBadgeClass(item.status)}">${escapeHtml(complaintStatusKey(item.status || "Submitted"))}</span></td>
  </tr>`).join("");
  inboxContainer.innerHTML = `${bulk ? `<div class="complaint-bulk-actions">
    <button class="mini-btn danger" type="button" data-delete-selected-complaints disabled>Delete selected</button>
    <span role="status">${escapeHtml(bulkMessage)}</span></div>` : ""}
    <div class="complaint-table-scroll"><table class="complaint-inbox-table">
    <caption class="sr-only">Complaint Records</caption><thead><tr>${bulk ? '<th scope="col" class="complaint-select-cell"><input type="checkbox" data-select-complaint-page aria-label="Select all complaints on this page"></th>' : ""}${headings}</tr></thead>
    <tbody>${body || `<tr><td colspan="${bulk ? 6 : 5}" class="complaint-empty">${referenceFailed ? "Search unavailable" : hasComplaintFilters() && !referenceReady ? "Loading records…" : "No matching complaints"}</td></tr>`}</tbody></table></div>
    ${pages > 1 ? `<div class="complaint-inbox-footer"><button type="button" class="mini-btn light" data-inbox-page="-1" ${inboxPage === 0 ? "disabled" : ""}>Previous</button>
      <span>Page ${inboxPage + 1} of ${pages} · ${records.length} records</span><button type="button" class="mini-btn light" data-inbox-page="1" ${inboxPage === pages - 1 ? "disabled" : ""}>Next</button></div>` : ""}`;
  if (bulk) updateBulkSelection();
}

function renderThread(selected) {
  if (!complaintThread) return;

  const threadEntries = Array.isArray(selected.thread) ? selected.thread : [];

  if (!threadEntries.length) {
    complaintThread.innerHTML = `
      <div class="note-box" style="margin-top:0;">
        <strong>No USC feedback yet</strong>
        <p>Official USC feedback and review updates will appear here after the complaint is assessed.</p>
      </div>
    `;
    return;
  }

  complaintThread.innerHTML = threadEntries
    .map((entry) => {
      const rawAuthor = safeText(entry.by, "System");
      const displayAuthor = rawAuthor === "Student" ? (selected.identityMode === "account" && selected.anonymous !== true && selected.isAnonymous !== true ? "Student" : "Anonymous Student") : rawAuthor === "Officer" ? "USC Feedback" : rawAuthor;
      const msgClass =
        rawAuthor === "Officer"
          ? "officer"
          : rawAuthor === "Student"
            ? "student"
            : "system";

      return `
        <div class="msg ${msgClass}">
          <div class="msg-head">
            <strong>${escapeHtml(displayAuthor)}</strong>
            <small>${escapeHtml(formatDate(entry.at))}</small>
          </div>
          <div class="msg-body">${escapeHtml(safeText(entry.message, ""))}</div>
        </div>
      `;
    })
    .join("");
  complaintThread.querySelectorAll(".msg-body").forEach((body, index) => {
    appendComplaintFeedbackPhoto(body, selected.id, threadEntries[index]?.photoId);
  });
}



async function renderAttachmentPreview(selected) {
  if (!detailAttachmentPreview) return;
  const token = ++attachmentPreviewToken;
  if (attachmentPreviewUrl) {
    URL.revokeObjectURL(attachmentPreviewUrl);
    attachmentPreviewUrl = "";
  }

  const meta = complaintAttachmentMeta(selected);
  if (!meta.path && !meta.directUrl && !safeText(selected?.attachmentName || selected?.fileName)) {
    detailAttachmentPreview.innerHTML = '<div class="attachment-empty">No attachment submitted.</div>';
    return;
  }

  detailAttachmentPreview.innerHTML = `<div class="attachment-loading"><i class="fa-solid fa-spinner fa-spin"></i> Loading ${escapeHtml(meta.name)}…</div>`;
  try {
    const loaded = await loadComplaintAttachmentBlob({ ...selected, id: selected.id });
    if (token !== attachmentPreviewToken) return;
    attachmentPreviewUrl = URL.createObjectURL(loaded.blob);

    if (isImageAttachment(loaded.meta)) {
      detailAttachmentPreview.innerHTML = `
        <figure class="admin-attachment-card admin-image-display">
          <img src="${attachmentPreviewUrl}" alt="Complaint attachment: ${escapeHtml(loaded.meta.name)}">
          <figcaption>
            <strong>${escapeHtml(loaded.meta.name)}</strong>
            <small>${escapeHtml(loaded.meta.type || "Image attachment")}</small>
            <button type="button" class="mini-btn light" data-download-complaint-attachment><i class="fa-solid fa-download"></i> Download image</button>
          </figcaption>
        </figure>`;
    } else {
      detailAttachmentPreview.innerHTML = `
        <div class="admin-attachment-card">
          <i class="fa-solid fa-file-arrow-down"></i>
          <div>
            <strong>${escapeHtml(loaded.meta.name)}</strong>
            <small>${escapeHtml(loaded.meta.type || "Document attachment")}</small>
            <div class="attachment-actions">
              <a class="mini-btn light" href="${attachmentPreviewUrl}" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-up-right-from-square"></i> Open document</a>
              <button type="button" class="mini-btn light" data-download-complaint-attachment><i class="fa-solid fa-download"></i> Download</button>
            </div>
          </div>
        </div>`;
    }

    detailAttachmentPreview.querySelector('[data-download-complaint-attachment]')?.addEventListener('click', () => {
      downloadBlob(loaded.blob, loaded.meta.name);
    });
  } catch (error) {
    if (token !== attachmentPreviewToken) return;
    console.error("Complaint attachment preview failed:", error);
    const legacy = meta.bucket && meta.bucket !== "firestore-chunks";
    detailAttachmentPreview.innerHTML = `
      <div class="admin-attachment-card attachment-unavailable">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <div>
          <strong>${escapeHtml(meta.name)}</strong>
          <small>${legacy
            ? "This older attachment uses the previous private-backend storage format. New complaint attachments open directly in this browser-only capstone version."
            : "The attachment could not be reconstructed. Ask the student to submit the file again if necessary."}
          </small>
        </div>
      </div>`;
  }
}


let attributionRequest = 0;
async function renderComplaintAttribution(selected) {
  const host = document.getElementById('complaintAttribution');
  if (!host) return;
  const request = ++attributionRequest;
  host.hidden = true;
  host.replaceChildren();
  if (!selected) return;
  try {
    const { items } = await hostedManagementCall('officerActivityList', { recordId: selected.id, recordModule: 'Complaints' });
    if (request !== attributionRequest) return;
    const labels = { Resolved: 'Resolved by', 'Status updated': 'Status updated by', Responded: 'Responded by' };
    for (const [action, label] of Object.entries(labels)) {
      const row = items.find(item => item.action === action);
      if (!row) continue;
      const line = document.createElement('p');
      line.textContent = label + ' ' + [row.officerName || row.officerUid, row.position, row.administration].filter(Boolean).join(' · ');
      host.append(line);
    }
    const link = document.createElement('a');
    link.href = activityHistoryHref('Complaints', selected.id);
    link.textContent = 'Activity history';
    host.append(link);
    host.hidden = false;
  } catch {
    // Complaint details remain available if the history service is unavailable.
  }
}

function canDeleteComplaint(selected) {
  if (!selected || !complaintOperator) return false;
  if (complaintOperator.role === "officer" && complaintOperator.officePosition === "President") return true;
  return complaintOperator.role === "admin" && ["Resolved", "Closed"].includes(safeText(selected.status));
}

function renderDeleteAction(selected) {
  if (!deleteComplaintBtn) return;
  deleteComplaintBtn.closest(".case-delete-actions").hidden = !canDeleteComplaint(selected);
}

const reviewMessage = document.getElementById("caseReviewMessage");
let renderedReview;

function renderDetails() {
  const selected = getSelectedComplaint();
  void renderComplaintAttribution(selected);
  renderDeleteAction(selected);

  if (!selected) {
    if (emptyState) emptyState.style.display = "block";
    if (detailPanel) detailPanel.style.display = "none";
    updateStatusFlow("Submitted");
    return;
  }

  if (emptyState) emptyState.style.display = "none";
  if (detailPanel) detailPanel.style.display = "block";

  if (detailReference) detailReference.value = safeText(selected.complaintRef, selected.id);
  const review = JSON.stringify([selected.id, selected.status, selected.classification]);
  if (renderedReview !== review) {
    if (detailStatus) detailStatus.value = safeText(selected.status, "Submitted");
    syncClassificationUI(selected.classification);
    if (reviewMessage) reviewMessage.textContent = "";
    renderedReview = review;
  }
  if (detailCategory) detailCategory.value = safeText(selected.category);
  const officeGuidance = document.getElementById("detailOfficeGuidance");
  if (officeGuidance) {
    officeGuidance.textContent = suggestedComplaintOffice(selected.category);
    officeGuidance.hidden = !officeGuidance.textContent;
  }
  if (detailStudent) detailStudent.value = selected.identityMode === "account" && selected.anonymous !== true && selected.isAnonymous !== true ? safeText(selected.studentName, "Student") : getAnonymousComplainantLabel();
  if (detailSubject) detailSubject.value = safeText(selected.subject);
  if (detailComplaintText) detailComplaintText.value = safeText(selected.details);

  void renderAttachmentPreview(selected);
  renderThread(selected);
  updateStatusFlow(detailStatus?.value || selected.status);
}

const complaintsQuery = query(
  collection(db, "complaints"),
  orderBy("createdAt", "desc"),
  limit(LIVE_PAGE_SIZE)
);

onSnapshot(
  complaintsQuery,
  (snapshot) => {
    liveComplaints = snapshot.docs.map((docSnap) => normalizeComplaintRecord({ id: docSnap.id, ...docSnap.data() }));
    if (!olderComplaints.length) {
      paginationCursor = snapshot.docs.at(-1) || null;
      hasMoreOlderComplaints = snapshot.docs.length === LIVE_PAGE_SIZE;
    }
    mergeComplaintPages();

    if (!hasComplaintFilters() && selectedComplaintId && !complaintsCache.some(item => item.id === selectedComplaintId)) {
      selectedComplaintId = null;
      document.getElementById('complaintCaseDialog')?.close();
    }

    renderInbox();
    renderDetails();
    scheduleCountRefresh();
    moduleLoaded("complaints");
    if (loadOlderComplaintsBtn) {
      loadOlderComplaintsBtn.disabled = !hasMoreOlderComplaints;
      loadOlderComplaintsBtn.textContent = hasMoreOlderComplaints ? "Load Older" : "All Loaded";
    }
  },
  (error) => {
    moduleLoaded("complaints", error);
    console.error("Complaint listener error:", error);
    if (!hasComplaintFilters() && inboxContainer) inboxContainer.textContent = "Unable to load complaints. Refresh to try again.";
  }
);

loadOlderComplaintsBtn?.addEventListener("click", async () => {
  if (hasComplaintFilters() || !paginationCursor || !hasMoreOlderComplaints || loadOlderComplaintsBtn.disabled) return;
  loadOlderComplaintsBtn.disabled = true;
  loadOlderComplaintsBtn.textContent = "Loading…";
  try {
    const olderQuery = query(
      collection(db, "complaints"),
      orderBy("createdAt", "desc"),
      startAfter(paginationCursor),
      limit(LIVE_PAGE_SIZE)
    );
    const snapshot = await getDocs(olderQuery);
    const page = snapshot.docs.map((docSnap) => normalizeComplaintRecord({ id: docSnap.id, ...docSnap.data() }));
    olderComplaints.push(...page);
    paginationCursor = snapshot.docs.at(-1) || paginationCursor;
    hasMoreOlderComplaints = snapshot.docs.length === LIVE_PAGE_SIZE;
    mergeComplaintPages();
    renderInbox();
    renderDetails();
  } catch (error) {
    console.error("Unable to load older complaints:", error);
    alert("Unable to load older complaints right now. Please try again.");
  } finally {
    loadOlderComplaintsBtn.disabled = !hasMoreOlderComplaints;
    loadOlderComplaintsBtn.textContent = hasMoreOlderComplaints ? "Load Older" : "All Loaded";
  }
});

bindComplaintAnalytics();
refreshComplaintCounts();
setInterval(refreshComplaintCounts, 30000);

if (detailStatus) {
  detailStatus.addEventListener("change", () => {
    updateStatusFlow(detailStatus.value);
  });
}

if (detailClassification) {
  detailClassification.addEventListener("change", () => {
    syncClassificationUI(detailClassification.value);
  });
}

if (updateStatusBtn) {
  updateStatusBtn.addEventListener("click", async () => {
    const selected = getSelectedComplaint();
    if (!selected || !detailStatus || !detailClassification) return;

    const nextStatus = safeText(detailStatus.value, "Submitted");
    const previousStatus = safeText(selected.status, "Submitted");
    const nextClassification = normalizeClassification(detailClassification.value);
    const previousClassification = normalizeClassification(selected.classification);

    if (previousClassification && !nextClassification) {
      reviewMessage.textContent = "An assigned classification cannot be cleared. Select the correct classification level instead.";
      syncClassificationUI(previousClassification);
      return;
    }

    if (["In Progress", "Resolved", "Closed"].includes(nextStatus) && !nextClassification) {
      reviewMessage.textContent = "Assign a classification level before moving this complaint beyond review.";
      detailClassification.focus();
      return;
    }

    if (nextStatus === "Resolved" && previousStatus !== "Resolved") {
      reviewMessage.textContent = "To resolve this complaint, add a message and proof photo in Feedback to student, then select Send Feedback.";
      return;
    }

    if (nextStatus === previousStatus && nextClassification === previousClassification) {
      reviewMessage.textContent = "No review changes to save. Change the status or classification first.";
      return;
    }

    reviewMessage.textContent = "Saving review…";
    setButtonLoading(updateStatusBtn, true, "Saving...", "Save Review");

    try {
      await callSecure("updateComplaintCase", {
        complaintId: selected.id,
        complaintRef: safeText(selected.complaintRef, selected.id),
        previousStatus,
        previousClassification,
        status: nextStatus,
        classification: nextClassification
      });
      if (getSelectedComplaint()?.id === selected.id) reviewMessage.textContent = "Review saved.";
    } catch (error) {
      console.error("Error saving complaint review:", error);
      if (getSelectedComplaint()?.id === selected.id) {
        reviewMessage.textContent = error?.message || "Failed to save the complaint review. Please try again.";
      }
    } finally {
      setButtonLoading(updateStatusBtn, false, "Saving...", "Save Review");
    }
  });
}

function removeDeletedComplaints(ids) {
  if (ids.has(selectedComplaintId)) {
    selectedComplaintId = null;
    document.getElementById("complaintCaseDialog")?.close();
  }
  for (const id of ids) bulkSelection.delete(id);
  liveComplaints = liveComplaints.filter(item => !ids.has(item.id));
  olderComplaints = olderComplaints.filter(item => !ids.has(item.id));
  analyticsComplaints = analyticsComplaints.filter(item => !ids.has(item.id));
  updateReferenceUI();
  mergeComplaintPages();
  renderInbox();
  renderDetails();
  scheduleCountRefresh();
}

async function deleteSelectedComplaints() {
  if (bulkDeleting || !canBulkDeleteComplaints() || !bulkSelection.size) return;
  const selection = [...bulkSelection];
  const references = selection.map(([, reference]) => reference).join("\n");
  if (!confirm(`Permanently delete these ${selection.length} selected complaints?\n\n${references}\n\nThis action cannot be undone.`)) return;

  bulkDeleting = true;
  bulkMessage = "Deleting selected complaints…";
  renderInbox();
  const deleted = new Set();
  const failures = [];
  try {
    for (const [id, reference] of selection) {
      try {
        await trackedOfficerAction({ module: "complaints", action: "delete", recordId: id });
        deleted.add(id);
      } catch (error) {
        failures.push(`${reference}: ${error.message || "Deletion failed."}`);
      }
    }
  } finally {
    bulkDeleting = false;
    bulkMessage = `Deleted ${deleted.size} of ${selection.length} selected complaints.` +
      (failures.length ? " Could not delete " + failures.join(" • ") : "");
    removeDeletedComplaints(deleted);
  }
}

if (deleteComplaintBtn) {
  deleteComplaintBtn.addEventListener("click", async () => {
    const selected = getSelectedComplaint();
    if (bulkDeleting || !canDeleteComplaint(selected) || deleteComplaintBtn.disabled) return;

    const complaintRef = safeText(selected.complaintRef, selected.id);
    const confirmed = confirm(`Permanently delete complaint ${complaintRef}?\n\nThis removes the case from Complaint Management and future reports. The deletion audit is retained. This action cannot be undone.`);
    if (!confirmed) return;

    setButtonLoading(deleteComplaintBtn, true, "Deleting...", "Delete case");

    try {
      if (complaintOperator.role === "officer") {
        await trackedOfficerAction({ module: "complaints", action: "delete", recordId: selected.id });
      } else {
        await callSecure("deleteComplaintCase", { complaintId: selected.id });
      }

      removeDeletedComplaints(new Set([selected.id]));
      moduleLoaded("complaints");
      alert("Complaint deleted permanently.");
    } catch (error) {
      console.error("Error deleting complaint:", error);
      alert(error?.message || "Failed to delete the complaint.");
    } finally {
      setButtonLoading(deleteComplaintBtn, false, "Deleting...", "Delete case");
    }
  });
}

if (sendReplyBtn) {
  sendReplyBtn.addEventListener("click", async () => {
    const selected = getSelectedComplaint();
    if (!selected || !detailReply || !detailStatus || !detailClassification) return;

    feedbackMessage.textContent = "";
    const feedbackText = detailReply.value.trim();
    const classification = normalizeClassification(detailClassification.value);
    const file = feedbackPhoto.files[0];
    if (!feedbackText) {
      feedbackMessage.textContent = "Write the feedback to send to the student.";
      detailReply.focus();
      return;
    }
    if (!classification) {
      feedbackMessage.textContent = "Choose a classification before sending feedback.";
      detailClassification.focus();
      return;
    }

    const previousStatus = safeText(selected.status, "Submitted");
    const chosenStatus = safeText(detailStatus.value, previousStatus);
    const nextStatus = chosenStatus === "Submitted" ? "Under Review" : chosenStatus;
    if (nextStatus === "Resolved" && previousStatus !== "Resolved" && !file) {
      feedbackMessage.textContent = "Attach a proof photo to resolve this complaint.";
      feedbackPhoto.focus();
      return;
    }

    setButtonLoading(sendReplyBtn, true, "Sending...", "Send Feedback");
    try {
      const image = file ? await prepareComplaintFeedbackPhoto(file) : null;
      await callSecure("updateComplaintCase", {
        complaintId: selected.id,
        complaintRef: safeText(selected.complaintRef, selected.id),
        previousStatus,
        previousClassification: complaintClassificationForRecord(selected),
        status: nextStatus,
        classification,
        feedback: feedbackText,
        ...(image ? { feedbackPhoto: image } : {})
      });
      if (selectedComplaintId === selected.id) {
        detailReply.value = "";
        feedbackPhoto.value = "";
        feedbackMessage.textContent = "Feedback sent. The student can view it in their Tracklist.";
      }
    } catch (error) {
      if (selectedComplaintId === selected.id) feedbackMessage.textContent = error?.message || "Failed to send feedback.";
    } finally {
      setButtonLoading(sendReplyBtn, false, "Sending...", "Send Feedback");
    }
  });
}



document.getElementById("openComplaintInboxBtn")?.addEventListener("click", () => {
  document.getElementById("complaintInbox")?.scrollIntoView({ behavior: window.matchMedia("(max-width: 940px)").matches ? "instant" : "smooth", block: "start" });
});

// Native dialogs provide focus containment, Escape dismissal and a modal backdrop.
inboxContainer?.addEventListener("change", event => {
  if (!canBulkDeleteComplaints() || bulkDeleting) return;
  const input = event.target;
  if (input.matches("[data-select-complaint-page]")) {
    for (const row of inboxContainer.querySelectorAll("[data-select-complaint]")) {
      row.checked = input.checked;
      if (row.checked) bulkSelection.set(row.dataset.selectComplaint, row.dataset.reference);
      else bulkSelection.delete(row.dataset.selectComplaint);
    }
  } else if (input.matches("[data-select-complaint]")) {
    if (input.checked) bulkSelection.set(input.dataset.selectComplaint, input.dataset.reference);
    else bulkSelection.delete(input.dataset.selectComplaint);
  }
  updateBulkSelection();
});
inboxContainer?.addEventListener('click', event => {
  if (event.target.closest("[data-delete-selected-complaints]")) {
    void deleteSelectedComplaints();
    return;
  }
  if (event.target.closest(".complaint-select-cell")) return;
  const sort = event.target.closest("[data-inbox-sort]");
  if (sort) {
    const key = sort.dataset.inboxSort;
    inboxDescending = inboxSort === key ? !inboxDescending : false;
    inboxSort = key;
    inboxPage = 0;
    renderInbox();
    inboxContainer.querySelector(`[data-inbox-sort="${key}"]`)?.focus();
    return;
  }
  const page = event.target.closest("[data-inbox-page]");
  if (page) { inboxPage += Number(page.dataset.inboxPage); renderInbox(); return; }
  const row = event.target.closest('[data-complaint-row]');
  if (row) selectComplaint(row.dataset.complaintRow);
});
document.getElementById('complaintSort')?.addEventListener('change', () => { inboxSort = ''; inboxPage = 0; renderInbox(); });
const sortButton = document.getElementById('complaintSortButton');
const sortOptions = document.getElementById('complaintSortOptions');
function toggleSortOptions(open) {
  sortButton?.closest('.complaint-sort')?.classList.toggle('is-open', open);
  sortButton?.setAttribute('aria-expanded', String(open));
  sortOptions?.setAttribute('aria-hidden', String(!open));
  if (sortOptions) sortOptions.inert = !open;
  if (open) document.getElementById('complaintSort')?.focus();
  else sortButton?.focus();
}
sortButton?.addEventListener('click', () => toggleSortOptions(sortButton.getAttribute('aria-expanded') !== 'true'));
sortOptions?.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); toggleSortOptions(false); }
});
for (const dialog of document.querySelectorAll('.complaint-floating-dialog')) {
  dialog.querySelector('[data-close-dialog]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.id === 'complaintCaseDialog') {
      const link = [...document.querySelectorAll('[data-case-id]')].find(item => item.dataset.caseId === selectedComplaintId);
      (link || document.getElementById('complaintSortButton'))?.focus();
    }
  });
  dialog.addEventListener('click', event => {
    const rect = dialog.getBoundingClientRect();
    if (event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) dialog.close();
  });
}

const reportingRecordId=new URLSearchParams(location.search).get('record');
if (reportingRecordId && /^[\w-]{1,128}$/.test(reportingRecordId)) {
  try {
    const selected=await getDoc(doc(db,'complaints',reportingRecordId));
    if(selected.exists()) {
      const record=normalizeComplaintRecord({id:selected.id,...selected.data()});
      if(!complaintsCache.some(r=>r.id===record.id))olderComplaints.push(record);
      mergeComplaintPages();selectComplaint(record.id);
    }
  } catch(error) { console.warn('Complaint record is unavailable for this account.',error); }
}

const complaintReportButton=document.createElement('button');complaintReportButton.type='button';complaintReportButton.className='mini-btn primary';complaintReportButton.textContent='Complaint Reports';
(document.querySelector('.complaint-chart-panel')||document.querySelector('.main')).append(complaintReportButton);
complaintReportButton.addEventListener('click', () => openComplaintReports("complaint-reports.html"));
if (new URLSearchParams(location.search).has("analytics")) {
  complaintReportButton.click();
}
