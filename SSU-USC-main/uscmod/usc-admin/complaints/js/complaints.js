import { activityHistoryHref } from '../../../shared/officer-activity-client.js';
import { hostedManagementCall } from '../../../shared/hosted-management-client.js';
import { suggestedComplaintOffice } from "../../../shared/complaint-categories.js";
import { departmentName, departmentSummary, sortComplaints } from "./complaint-inbox-model.mjs";
import { db } from "../../../firebase/firebase-config.js";
import { callSecure } from "../../../shared/security-client.js?v=complaint-review-compat-3";
import { complaintAttachmentMeta, downloadBlob, isImageAttachment, loadComplaintAttachmentBlob } from "../../../shared/complaint-attachments.js";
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

const updateStatusBtn = document.getElementById("updateStatusBtn");
const sendReplyBtn = document.getElementById("sendReplyBtn");
const deleteComplaintBtn = document.getElementById("deleteComplaintBtn");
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
const hasComplaintFilters = () => !!(referenceSearch || monthFilter || yearFilter);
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
  if(referenceSearch && !String(item.complaintRef || '').toUpperCase().includes(referenceSearch)) return false;
  if(!monthFilter && !yearFilter) return true;
  const date = submissionDateParts(item.createdAt);
  return !!date && (!monthFilter || date.month===monthFilter) && (!yearFilter || date.year===yearFilter);
});
function updateReferenceUI() {
  const active = hasComplaintFilters();
  if(referenceClear) referenceClear.hidden = !active;
  if(loadOlderComplaintsBtn) loadOlderComplaintsBtn.hidden = active;
  if(!active) {
    if(referenceMessage) referenceMessage.textContent = 'Type any part of a reference ID or filter by submission date.';
    if(complaintInboxScope) complaintInboxScope.textContent = 'Showing '+complaintsCache.length+' loaded complaint(s). Newest records update live.';
    return;
  }
  const count = visibleComplaints().length;
  const message = referenceFailed ? 'Unable to search all records. Refresh and try again.' : !referenceReady ? 'Loading complaint records…' : count ? count+' matching complaint'+(count===1?'':'s')+'. Select a case to view its details.' : 'No matching complaints. Try another reference or date.';
  if(referenceMessage) referenceMessage.textContent = message + (referenceCached && !referenceFailed ? ' Results may be incomplete while offline.' : '');
  if(complaintInboxScope) complaintInboxScope.textContent = referenceFailed ? 'Search unavailable' : !referenceReady ? 'Loading records…' : count+' matching complaint'+(count===1?'':'s');
}
function applyReferenceSearch() {
  referenceSearch = String(referenceInput?.value || '').trim().toUpperCase();
  monthFilter = monthSelect?.value || ''; yearFilter = yearSelect?.value || '';
  if(selectedComplaintId && !visibleComplaints().some(item=>item.id===selectedComplaintId)) { selectedComplaintId=null; document.getElementById('complaintCaseDialog')?.close(); }
  updateReferenceUI(); renderInbox(); renderDetails();
}
referenceInput?.addEventListener('input', applyReferenceSearch);
monthSelect?.addEventListener('change',applyReferenceSearch);
yearSelect?.addEventListener('change',applyReferenceSearch);
document.getElementById('complaintReferenceSearch')?.addEventListener('submit', event => {event.preventDefault();applyReferenceSearch();});
referenceClear?.addEventListener('click',()=>{referenceInput.value='';monthSelect.value='';yearSelect.value='';applyReferenceSearch();referenceInput.focus();});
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
  return visibleComplaints().find((item) => item.id === selectedComplaintId) || null;
}

function selectComplaint(id) {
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



function pluralizeComplaint(count) {
  return `${count} complaint${count === 1 ? "" : "s"}`;
}

function renderComplaintAnalytics() {
  const source = analyticsComplaints.length ? analyticsComplaints : complaintsCache;
  const normalized = source.map(normalizeComplaintRecord);
  const allStudents = new Set(normalized.map(complaintStudentKey).filter(Boolean));
  const classificationStats = new Map(COMPLAINT_CLASSIFICATIONS.map((level) => [level, { complaints: 0, students: new Set() }]));

  let pendingClassification = 0;

  normalized.forEach((item) => {
    const classification = complaintClassificationForRecord(item);
    const studentKey = complaintStudentKey(item);
    if (classificationStats.has(classification)) {
      const bucket = classificationStats.get(classification);
      bucket.complaints += 1;
      if (studentKey) bucket.students.add(studentKey);
    } else {
      pendingClassification += 1;
    }


  });

  const studentLevel = classificationStats.get("Student Level");
  const administrativeLevel = classificationStats.get("Administrative Level");
  const crisisLevel = classificationStats.get("Crisis Level");

  setCount("analyticsUniqueStudents", allStudents.size);
  const totalEl = document.getElementById("analyticsTotalComplaints");
  if (totalEl) totalEl.textContent = pluralizeComplaint(normalized.length).replace(/^/, "").replace(" complaint", " total complaint");
  setCount("analyticsStudentLevelStudents", studentLevel.students.size);
  setCount("analyticsAdministrativeStudents", administrativeLevel.students.size);
  setCount("analyticsCrisisStudents", crisisLevel.students.size);
  setCount("analyticsStudentLevelStudentsMain", studentLevel.students.size);
  setCount("analyticsAdministrativeStudentsMain", administrativeLevel.students.size);
  setCount("analyticsCrisisStudentsMain", crisisLevel.students.size);

  const studentCases = document.getElementById("analyticsStudentLevelComplaints");
  const adminCases = document.getElementById("analyticsAdministrativeComplaints");
  const crisisCases = document.getElementById("analyticsCrisisComplaints");
  if (studentCases) studentCases.textContent = pluralizeComplaint(studentLevel.complaints);
  if (adminCases) adminCases.textContent = pluralizeComplaint(administrativeLevel.complaints);
  if (crisisCases) crisisCases.textContent = pluralizeComplaint(crisisLevel.complaints);

  const pending = document.getElementById("analyticsPendingClassification");
  if (pending) pending.textContent = `${pendingClassification} pending classification${pendingClassification === 1 ? "" : "s"}`;


  const departmentRows = departmentSummary(normalized);
  const chart = document.getElementById('departmentComplaintChart');
  const total = departmentRows.reduce((sum, row) => sum + row.students, 0);
  let position = 0;
  const slices = departmentRows.map((row, index) => {
    const color = `hsl(${(210 + index * 137.5) % 360} 62% 48%)`;
    const from = position;
    position += row.students / total * 100;
    return { ...row, color, stop: `${color} ${from.toFixed(4)}% ${position.toFixed(4)}%` };
  });
  if (chart) chart.innerHTML = total ? `<span class="complaint-pie" aria-hidden="true" style="background:conic-gradient(${slices.map(row => row.stop).join(',')})"></span><span class="complaint-pie-legend">${slices.map(row => `<span><i aria-hidden="true" style="background:${row.color}"></i><span>${escapeHtml(row.name)}</span><strong>${row.students}</strong></span>`).join('')}</span>` : '<span class="complaint-pie empty" aria-hidden="true"></span><span>No complaints yet</span>';
  const summary = document.getElementById('complaintAnalyticsSummary');
  if (summary) summary.textContent = `${allStudents.size} unique students · ${normalized.length} complaints · ${departmentRows.length} departments${total > allStudents.size ? '. Students with records in multiple departments appear in each department.' : ''}`;

  const host = document.getElementById("programAnalyticsList");
  if (!host) return;
  host.innerHTML = '<table class="complaint-inbox-table"><thead><tr><th scope="col">Department</th><th scope="col">Students</th><th scope="col">Complaints</th></tr></thead><tbody>' + (departmentRows.length ? departmentRows.map(row => `<tr><td>${escapeHtml(row.name)}</td><td>${row.students}</td><td>${row.complaints}</td></tr>`).join('') : '<tr><td colspan="3">No complaints yet</td></tr>') + '</tbody></table>';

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
      if(hasComplaintFilters()) applyReferenceSearch();
    },
    (error) => {
      console.warn("Complaint analytics listener unavailable:", error);
      analyticsComplaints = []; referenceFailed = true; referenceReady = false;
      renderComplaintAnalytics();
      if(hasComplaintFilters()) applyReferenceSearch();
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

function renderInbox() {
  if (!inboxContainer) return;
  const records = sortComplaints(visibleComplaints(), document.getElementById('complaintSort')?.value);
  inboxContainer.innerHTML = '<div class="complaint-table-scroll"><table class="complaint-inbox-table"><caption class="sr-only">Complaint Inbox</caption><thead><tr><th scope="col">Reference / Subject</th><th scope="col">Department</th><th scope="col">Status</th><th scope="col">Classification</th><th scope="col">Submitted</th></tr></thead><tbody>' + (records.length ? records.map(item => `<tr data-complaint-row="${escapeHtml(item.id)}" class="${item.id === selectedComplaintId ? 'is-selected' : ''}"><td><button class="complaint-case-link" type="button" data-case-id="${escapeHtml(item.id)}">${escapeHtml(safeText(item.complaintRef,item.id))}</button><span class="complaint-table-subject">${escapeHtml(safeText(item.subject,'Untitled complaint'))}</span></td><td>${escapeHtml(departmentName(item))}</td><td><span class="badge ${getBadgeClass(item.status)}">${escapeHtml(safeText(item.status,'Submitted'))}</span></td><td>${escapeHtml(normalizeClassification(item.classification) || 'Pending')}</td><td>${escapeHtml(formatDate(item.createdAt))}</td></tr>`).join('') : '<tr><td colspan="5" class="complaint-empty">'+(hasComplaintFilters() ? (referenceFailed ? 'Search unavailable' : !referenceReady ? 'Loading records…' : 'No matching complaints') : 'No complaints yet')+'</td></tr>') + '</tbody></table></div>';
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

function renderDetails() {
  const selected = getSelectedComplaint();
  void renderComplaintAttribution(selected);

  if (!selected) {
    if (emptyState) emptyState.style.display = "block";
    if (detailPanel) detailPanel.style.display = "none";
    if (deleteComplaintBtn) deleteComplaintBtn.hidden = true;
    updateStatusFlow("Submitted");
    return;
  }

  if (emptyState) emptyState.style.display = "none";
  if (detailPanel) detailPanel.style.display = "block";

  if (detailReference) detailReference.value = safeText(selected.complaintRef, selected.id);
  if (detailStatus) detailStatus.value = safeText(selected.status, "Submitted");
  syncClassificationUI(selected.classification);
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
  updateStatusFlow(selected.status);

  if (deleteComplaintBtn) {
    const deletable = ["Resolved", "Closed"].includes(safeText(selected.status));
    deleteComplaintBtn.hidden = !deletable;
    deleteComplaintBtn.textContent = safeText(selected.status) === "Closed" ? "Delete Closed Case" : "Delete Resolved Case";
  }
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
    if (loadOlderComplaintsBtn) {
      loadOlderComplaintsBtn.disabled = !hasMoreOlderComplaints;
      loadOlderComplaintsBtn.textContent = hasMoreOlderComplaints ? "Load Older" : "All Loaded";
    }
  },
  (error) => {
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
      alert("An assigned classification cannot be cleared. Select the correct classification level instead.");
      syncClassificationUI(previousClassification);
      return;
    }

    if (["In Progress", "Resolved", "Closed"].includes(nextStatus) && !nextClassification) {
      alert("Assign a classification level before moving this complaint beyond review.");
      detailClassification.focus();
      return;
    }

    if (nextStatus === previousStatus && nextClassification === previousClassification) {
      alert("No review changes to save.");
      return;
    }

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
      alert(nextClassification
        ? `Review saved as ${nextClassification}.`
        : "Complaint review status saved.");
    } catch (error) {
      console.error("Error saving complaint review:", error);
      alert(error?.message || "Failed to save the complaint review.");
      updateStatusFlow(previousStatus);
      syncClassificationUI(previousClassification);
    } finally {
      setButtonLoading(updateStatusBtn, false, "Saving...", "Save Review");
    }
  });
}

if (deleteComplaintBtn) {
  deleteComplaintBtn.addEventListener("click", async () => {
    const selected = getSelectedComplaint();
    if (!selected) return;

    const status = safeText(selected.status, "Submitted");
    if (!["Resolved", "Closed"].includes(status)) {
      alert("Only complaints that are already Resolved or Closed can be deleted.");
      return;
    }

    const complaintRef = safeText(selected.complaintRef, selected.id);
    const confirmed = confirm(`Permanently delete complaint ${complaintRef}?\n\nThis will remove the complaint record and its stored attachment. This action cannot be undone.`);
    if (!confirmed) return;

    setButtonLoading(deleteComplaintBtn, true, "Deleting...", status === "Closed" ? "Delete Closed Case" : "Delete Resolved Case");

    try {
      await callSecure("deleteComplaintCase", { complaintId: selected.id });

      selectedComplaintId = null;
      liveComplaints = liveComplaints.filter((item) => item.id !== selected.id);
      olderComplaints = olderComplaints.filter((item) => item.id !== selected.id);
      analyticsComplaints = analyticsComplaints.filter(item => item.id !== selected.id); updateReferenceUI();
      mergeComplaintPages();
      document.getElementById('complaintCaseDialog')?.close();
      renderInbox();
      renderDetails();
      scheduleCountRefresh();
      alert("Complaint deleted permanently.");
    } catch (error) {
      console.error("Error deleting complaint:", error);
      alert(error?.message || "Failed to delete the complaint.");
    } finally {
      setButtonLoading(deleteComplaintBtn, false, "Deleting...", status === "Closed" ? "Delete Closed Case" : "Delete Resolved Case");
    }
  });
}

if (sendReplyBtn) {
  sendReplyBtn.addEventListener("click", async () => {
    const selected = getSelectedComplaint();
    if (!selected || !detailReply || !detailStatus || !detailClassification) return;

    const feedbackText = detailReply.value.trim();
    const classification = normalizeClassification(detailClassification.value);

    if (!feedbackText) {
      alert("Please type the USC feedback first.");
      return;
    }
    if (!classification) {
      alert("Assign the complaint classification before sending USC feedback.");
      detailClassification.focus();
      return;
    }

    let nextStatus = safeText(detailStatus.value, selected.status || "Under Review");
    if (nextStatus === "Submitted") {
      nextStatus = "Under Review";
      detailStatus.value = nextStatus;
      updateStatusFlow(nextStatus);
    }

    setButtonLoading(sendReplyBtn, true, "Sending...", "Send Feedback");

    try {
      await callSecure("updateComplaintCase", {
        complaintId: selected.id,
        complaintRef: safeText(selected.complaintRef, selected.id),
        previousStatus: safeText(selected.status, "Submitted"),
        previousClassification: complaintClassificationForRecord(selected),
        status: nextStatus,
        classification,
        feedback: feedbackText
      });
      detailReply.value = "";
      alert("USC feedback sent. The student can now view it in their Tracklist.");
    } catch (error) {
      console.error("Error sending USC feedback:", error);
      alert(error?.message || "Failed to send USC feedback.");
    } finally {
      setButtonLoading(sendReplyBtn, false, "Sending...", "Send Feedback");
    }
  });
}



document.getElementById("openComplaintInboxBtn")?.addEventListener("click", () => {
  document.getElementById("complaintInbox")?.scrollIntoView({ behavior: window.matchMedia("(max-width: 940px)").matches ? "instant" : "smooth", block: "start" });
});

// Native dialogs provide focus containment, Escape dismissal and a modal backdrop.
inboxContainer?.addEventListener('click', event => {
  const row = event.target.closest('[data-complaint-row]');
  if (row) selectComplaint(row.dataset.complaintRow);
});
document.getElementById('complaintSort')?.addEventListener('change', renderInbox);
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
document.getElementById('openAcademicBreakdown')?.addEventListener('click', () => document.getElementById('academicBreakdownDialog').showModal());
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

// Overview analytics links open the existing authorized detailed report.
if (new URLSearchParams(location.search).get('analytics')) {
  document.getElementById('openAcademicBreakdown')?.click();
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

const complaintReportButton=document.createElement('button');complaintReportButton.type='button';complaintReportButton.className='mini-btn primary';complaintReportButton.textContent='Complaint Reports';complaintReportButton.dataset.rbacPermission='reports.generate';
(document.querySelector('.complaint-chart-panel')||document.querySelector('.main')).append(complaintReportButton);
complaintReportButton.addEventListener('click',()=>{const dialog=document.createElement('dialog');dialog.className='complaint-report-dialog';dialog.setAttribute('aria-label','Complaint reports');dialog.innerHTML='<button type="button" aria-label="Close complaint reports">Close ×</button><iframe title="Complaint reports and analytics"></iframe>';dialog.querySelector('iframe').src='complaint-reports.html';dialog.querySelector('button').onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();});
const reportsStyle=document.createElement('link');reportsStyle.rel='stylesheet';reportsStyle.href='../../shared/module-analytics.css';document.head.append(reportsStyle);
