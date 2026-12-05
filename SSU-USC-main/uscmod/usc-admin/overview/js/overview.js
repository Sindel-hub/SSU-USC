import { moduleLoaded } from "../../../shared/module-loading.js";
import { COMPLAINT_STATUSES, COMPLAINT_STATUS_COLORS, complaintStatusKey } from "../../../shared/reporting-model.mjs";
import { mountEngagementAnalytics } from "../../../shared/engagement-analytics.js?v=centered-title-1";
import { openComplaintReports } from "../../../shared/complaint-report-dialog.js";
import { hasOfficerPermission } from "../../shared/js/officer-rbac.js?v=6";
import { registerAnnouncementMedia } from '../../../shared/announcement-media.mjs';
import { announcementExcerpt } from "../../../shared/announcement-excerpt.mjs";
import { summarizeStudentSignIns } from "./student-signin-model.mjs";
import { statusBreakdown, renderOverviewChart } from "./overview-charts.js?v=complaint-status-1";
import { db } from "../../../firebase/firebase-config.js";
import { resolveMediaUrl } from "../../../shared/security-client.js";
import { collection, collectionGroup, documentId, getCountFromServer, getDocs, limit, onSnapshot, orderBy, query, startAfter, where } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

const uscAuthAllowed = await (globalThis.USC_AUTH_READY || Promise.resolve(false));
if (uscAuthAllowed !== true) await new Promise(() => {});

const complaintStatuses = [...COMPLAINT_STATUSES, "Other"];
const statusCounts = () => Object.fromEntries(complaintStatuses.map(status => [status, 0]));
const state = {
  events: [],
  feeds: { events: false, programs: false, registrations: false, complaints: false },
  programs: [],
  announcements: [],
  announcementIndex: 0,
  complaints: [],
  eventRegistrations: [],
  programRegistrations: [],
  registrationTotals: { events: new Map(), programs: new Map() },
  complaintAnalytics: { total: 0, active: 0, statuses: statusCounts(), student: 0, administrative: 0, crisis: 0 },
  signInStats: []
};

const clean = (value, fallback = "") => String(value ?? fallback).trim();
const toDate = (value) => { if (!value) return null; const d = value?.toDate ? value.toDate() : new Date(value); return Number.isNaN(d.getTime()) ? null : d; };
const formatDate = (value) => { const d = toDate(value); return d ? d.toLocaleDateString([], { month:"short", day:"numeric", year:"numeric" }) : "N/A"; };
const escapeHtml = (value) => clean(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));

function setText(selector, value) { document.querySelectorAll(selector).forEach(el => el.textContent = String(value)); }
function canonicalRole(_email, role) { const value=clean(role,"student").toLowerCase(); return ["student","officer","admin"].includes(value)?value:"student"; }
function getEventDate(item){ return toDate(item?.eventDate || item?.date || item?.startDate); }
function announcementImage(item){ registerAnnouncementMedia({...item,imageUrl:clean(item.imageUrl || item.imageURL || item.posterUrl || item.announcementImageUrl)}); return clean(item.imageUrl || item.imageURL || item.posterUrl || item.announcementImageUrl); }

function formatTimeRange(item) {
  const start = clean(item.startTime);
  const end = clean(item.endTime);
  if (start && end) return `${start} - ${end}`;
  return start || end || "Time to be announced";
}

function registrationStatus(item) {
  const mode = clean(item.registrationMode, "none").toLowerCase();
  const deadline = toDate(item.registrationDeadline);
  const now = new Date();
  if (mode === "internal") {
    if (deadline && deadline < now) return { label: "Registration closed", className: "closed" };
    return { label: "Registration open", className: "open" };
  }
  if (mode === "external") {
    if (deadline && deadline < now) return { label: "External closed", className: "closed" };
    return { label: "External form", className: "external" };
  }
  return { label: "Participation details", className: "info" };
}

function registrationCounts(kind) {
  if (state.feeds.registrations !== true) return state.registrationTotals[kind];
  const counts = new Map();
  const rows = kind === "events" ? state.eventRegistrations : state.programRegistrations;
  for (const item of rows) {
    if (clean(item.status, "registered").toLowerCase() !== "registered" || !item.activityId) continue;
    counts.set(item.activityId, (counts.get(item.activityId) || 0) + 1);
  }
  return counts;
}

function registrationTotalLabel(kind) {
  const counts = registrationCounts(kind);
  if (state.feeds.registrations !== true) {
    const internal = state[kind].filter(item => clean(item.registrationMode).toLowerCase() === "internal");
    if (internal.some(item => !counts.has(item.id))) {
      return state.feeds.registrations === "error" ? "Registration data unavailable" : "Loading registrations…";
    }
  }
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return `${total} portal registrations`;
}

function renderToday(){ const el=document.getElementById("officerTodayLabel"); if(el) el.textContent=new Date().toLocaleDateString([], {month:"long",day:"numeric",year:"numeric"}); }


function formatCount(value) {
  return Math.max(0, Number(value || 0)).toLocaleString();
}

function renderEventParticipationAnalytics() {
  refreshDashboardReport("events");
  renderOverviewChart('event',statusBreakdown(state.events),{ready:state.feeds.events,error:state.feeds.events==='error',extra:registrationTotalLabel("events")});
}
function renderProgramParticipationAnalytics() {
  refreshDashboardReport("programs");
  renderOverviewChart('program',statusBreakdown(state.programs),{ready:state.feeds.programs,error:state.feeds.programs==='error',extra:`${registrationTotalLabel("programs")} · Status follows saved schedules`});
}
function renderComplaintAnalytics() {
  const counts = state.complaintAnalytics.statuses;
  renderOverviewChart('complaint', Object.entries(counts), {
    ready: state.feeds.complaints,
    error: state.feeds.complaints === 'error',
    colors: COMPLAINT_STATUS_COLORS,
  });
}

const dashboardReports = new Map();
function refreshDashboardReport(kind) {
  const report = dashboardReports.get(kind);
  if (!report) return;
  if (state.feeds[kind] === "error") {
    report.setError("Unable to load activity records.");
    return;
  }
  if (state.feeds[kind] !== true) return;
  const registrationState = state.feeds.registrations;
  const registrations = new Map(state[kind].map(record => {
    const count = state.registrationTotals[kind].get(record.id);
    return [record.id, {
      state: registrationState === true || count !== undefined ? "ready" : registrationState === "error" ? "unavailable" : "loading",
      records: [],
      count,
    }];
  }));
  const rows = kind === "events" ? state.eventRegistrations : state.programRegistrations;
  for (const row of rows) registrations.get(row.activityId)?.records.push(row);
  report.update(state[kind], registrations);
}

for (const card of document.querySelectorAll(".general-analytics-item[data-summary]:not([data-summary=student])")) {
  card.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (card.dataset.summary === "complaint") {
      openComplaintReports("../complaints/complaint-reports.html");
      return;
    }
    const kind = card.dataset.summary === "event" ? "events" : "programs";
    if (!dashboardReports.has(kind)) {
      const host = document.createElement("div");
      host.hidden = true;
      dashboardReports.set(kind, mountEngagementAnalytics(host, {
        kind,
        canGenerate: () => hasOfficerPermission("reports.generate"),
        reportOnly: true,
      }));
    }
    refreshDashboardReport(kind);
    dashboardReports.get(kind).open();
  });
}

function registrationSource(registrationDoc, data) {
  const parentCollection = registrationDoc.ref?.parent?.parent?.parent?.id;
  if (parentCollection === "programs") return "program";
  if (parentCollection === "events") return "event";
  if (clean(data.programId)) return "program";
  if (clean(data.eventId)) return "event";
  return "unknown";
}

let loadingRegistrationTotals = false;
async function refreshRegistrationTotals() {
  if (state.feeds.registrations !== "error" || loadingRegistrationTotals || document.hidden) return;
  loadingRegistrationTotals = true;
  try {
    for (const kind of ["events", "programs"]) {
      const records = state[kind].filter(item => clean(item.registrationMode).toLowerCase() === "internal");
      const counts = new Map();
      // Collection-group authorization can differ from reads scoped to one activity.
      for (let start = 0; start < records.length; start += 10) {
        await Promise.all(records.slice(start, start + 10).map(async ({ id }) => {
          try {
            const tally = await getCountFromServer(collection(db, kind, id, "registrations"));
            counts.set(id, tally.data().count);
          } catch {
            const known = state.registrationTotals[kind].get(id);
            if (known !== undefined) counts.set(id, known);
          }
        }));
      }
      state.registrationTotals[kind] = counts;
    }
    renderEventParticipationAnalytics();
    renderProgramParticipationAnalytics();
    renderEvents();
    renderPrograms();
  } finally {
    loadingRegistrationTotals = false;
  }
}

function bindParticipationRegistrationAnalytics() {
  onSnapshot(collectionGroup(db, "registrations"), snapshot => {
    state.feeds.registrations = true;
    const events = [];
    const programs = [];
    snapshot.docs.forEach(registrationDoc => {
      const data = { id: registrationDoc.id, ...registrationDoc.data() };
      const source = registrationSource(registrationDoc, data);
      if (source === "unknown") return;
      const rows = source === "program" ? programs : events;
      rows.push({ ...data, activityId: clean(registrationDoc.ref?.parent?.parent?.id || data.programId || data.eventId) });
    });
    state.eventRegistrations = events;
    state.programRegistrations = programs;
    renderEventParticipationAnalytics();
    renderProgramParticipationAnalytics();
    renderEvents();
    renderPrograms();
  }, error => {
    console.warn("Participation registration analytics unavailable:", error);
    state.feeds.registrations = "error";
    state.eventRegistrations = [];
    state.programRegistrations = [];
    void refreshRegistrationTotals();
    renderEventParticipationAnalytics();
    renderProgramParticipationAnalytics();
    renderEvents();
    renderPrograms();
  });
}

function renderRecentComplaints(){
  const host=document.getElementById("officerRecentComplaints");
  if(!host)return;
  const recent=state.complaints.slice(0,4);
  if(!recent.length){host.innerHTML='<div class="reference-empty">No complaints yet.</div>';return;}
  host.innerHTML=recent.map(item=>{
    const status=clean(item.status,"Submitted");
    const statusClass=status.toLowerCase().replace(/\s+/g,"-");
    return `<article class="management-case-item"><div class="management-case-icon"><i class="fa-solid fa-message"></i></div><div class="management-case-copy"><strong>${escapeHtml(clean(item.subject,"Student complaint"))}</strong><span>${escapeHtml(clean(item.complaintRef||item.ticketId||item.id,"Case"))} • ${escapeHtml(formatDate(item.updatedAt||item.createdAt))}</span></div><span class="management-case-status ${escapeHtml(statusClass)}">${escapeHtml(status)}</span></article>`;
  }).join("");
}
let complaintCountRefreshTimer = 0;
let complaintStatsLoading = false;
let complaintStatsRetryAt = 0;
const COMPLAINT_READ_COOLDOWN_MS = 5 * 60 * 1000;
async function readComplaintDashboardStats() {
  const counts = { total: 0, active: 0, statuses: statusCounts(), student: 0, administrative: 0, crisis: 0 };
  const classifications = { 'Student Level': 'student', 'Administrative Level': 'administrative', 'Crisis Level': 'crisis' };
  let cursor = null;
  while (true) {
    const page = await getDocs(query(collection(db, 'complaints'), orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(200)));
    for (const record of page.docs) {
      const item = record.data();
      counts.total++;
      const status = complaintStatusKey(item.status);
      counts.statuses[status]++;
      if (COMPLAINT_STATUSES.slice(0, 3).includes(status)) counts.active++;
      if (Object.hasOwn(classifications, item.classification)) counts[classifications[item.classification]]++;
    }
    if (page.docs.length < 200) return counts;
    cursor = page.docs.at(-1);
  }
}
function applyComplaintDashboardStats(counts) {
  state.complaintAnalytics = counts;
  state.feeds.complaints = true;
  for (const [selector, key] of [['total-complaints', 'total'], ['pending-complaints', 'active'], ['complaint-student', 'student'], ['complaint-administrative', 'administrative'], ['complaint-crisis', 'crisis']]) {
    setText(`[data-overview-${selector}]`, counts[key]);
  }
  renderComplaintAnalytics();
}
async function refreshComplaintDashboardStats(){
  if (document.hidden || complaintStatsLoading || Date.now() < complaintStatsRetryAt) return;
  complaintStatsLoading = true;
  try {
    const complaintCollection = collection(db, "complaints");
    const count = (...constraints) => getCountFromServer(query(complaintCollection, ...constraints))
      .then(result => result.data().count || 0);
    const [total, student, administrative, crisis, ...byStatus] = await Promise.all([
      count(),
      ...["Student Level", "Administrative Level", "Crisis Level"].map(level => count(where("classification", "==", level))),
      ...COMPLAINT_STATUSES.map(status => status === "Under Review"
        ? count(where("status", "in", ["Under Review", "In Review"]))
        : count(where("status", "==", status))),
    ]);
    const statuses = Object.fromEntries(COMPLAINT_STATUSES.map((status, index) => [status, byStatus[index]]));
    statuses.Other = Math.max(0, total - byStatus.reduce((sum, value) => sum + value, 0));
    applyComplaintDashboardStats({ total, student, administrative, crisis, statuses,
      active: byStatus.slice(0, 3).reduce((sum, value) => sum + value, 0) });
  } catch (error) {
    // A collection scan costs more reads. Reserve it for unsupported counts
    // and back off before trying again, including after a quota failure.
    complaintStatsRetryAt = Date.now() + COMPLAINT_READ_COOLDOWN_MS;
    try {
      if (!['failed-precondition', 'unimplemented'].includes(error.code)) throw error;
      applyComplaintDashboardStats(await readComplaintDashboardStats());
    }
    catch (readError) {
      if (state.feeds.complaints !== true) {
        state.feeds.complaints = "error";
        renderComplaintAnalytics();
      }
      console.warn("Complaint dashboard statistics unavailable:", readError);
    }
  } finally { complaintStatsLoading = false; }
}
function schedulePendingComplaintCountRefresh(){
  clearTimeout(complaintCountRefreshTimer);
  complaintCountRefreshTimer = setTimeout(refreshComplaintDashboardStats, 700);
}
function bindComplaintSummary(){
  const recentQuery = query(collection(db,"complaints"), orderBy("createdAt","desc"), limit(4));
  onSnapshot(recentQuery, snap => {
    state.complaints = snap.docs.map(d=>({id:d.id,...d.data()}));
    renderRecentComplaints();
    schedulePendingComplaintCountRefresh();
  }, error => {
    console.warn("Recent complaint listener unavailable:", error);
    state.complaints=[];
    renderRecentComplaints();
  });
  refreshComplaintDashboardStats();
  setInterval(refreshComplaintDashboardStats, 30000);
}
function syncDashboardLayout() {
  // Keep the bulletin column visible, including its genuine empty state.
}

function renderBulletin() {
  const host = document.getElementById("officerBulletinPreview");
  if (!host) return;
  state.announcementIndex = state.announcements.length
    ? ((Number(state.announcementIndex) || 0) + state.announcements.length) % state.announcements.length
    : 0;
  const item = state.announcements[state.announcementIndex];
  if (!item) {
    host.innerHTML = '<div class="reference-empty">No announcement posted yet.</div>';
    syncDashboardLayout(false);
    return;
  }
  const focusedControl = document.activeElement?.closest?.('[data-officer-bulletin-control]')?.dataset.officerBulletinControl;
  const image = announcementImage(item);
  host.innerHTML = `
    <div class="officer-bulletin-media">
      ${image ? `<img data-media-ref="${escapeHtml(image)}" alt="${escapeHtml(clean(item.title, 'Announcement'))}" hidden>` : ''}
      <div class="officer-bulletin-image-status" role="status">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="2"/><path d="m3 17 5-5 4 4 4-6 5 7"/></svg>
        <span>${image ? 'Loading image…' : 'No image attached'}</span>
      </div>
      ${state.announcements.length > 1 ? `
        <button class="officer-bulletin-nav prev" type="button" data-officer-bulletin-step="-1" data-officer-bulletin-control="prev" aria-label="Previous announcement"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button>
        <button class="officer-bulletin-nav next" type="button" data-officer-bulletin-step="1" data-officer-bulletin-control="next" aria-label="Next announcement"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg></button>
        <div class="officer-bulletin-dots" aria-label="Choose announcement">${state.announcements.map((_, index) => `
          <button type="button" data-officer-bulletin-index="${index}" data-officer-bulletin-control="slide-${index}" aria-label="Announcement ${index + 1} of ${state.announcements.length}"${index === state.announcementIndex ? ' aria-current="true"' : ''}></button>
        `).join('')}</div>
      ` : ''}
    </div>
    <div class="bulletin-copy">
      <time>${escapeHtml(formatDate(item.createdAt || item.publishedAt || item.createdAtMs || item.date))}</time>
      <h3>${escapeHtml(clean(item.title, 'USC Announcement'))}</h3>
      <p>${escapeHtml(announcementExcerpt(item.content || item.description || 'Official USC bulletin update.'))}</p>
      <a href="../announcements/announcements.html">Read more</a>
    </div>`;
  if (focusedControl) host.querySelector(`[data-officer-bulletin-control="${focusedControl}"]`)?.focus({ preventScroll: true });
  syncDashboardLayout(true);
  if (!image) return;
  const imageElement = host.querySelector('.officer-bulletin-media img');
  const status = host.querySelector('.officer-bulletin-image-status');
  const showFailure = () => {
    if (!imageElement.isConnected) return;
    imageElement.hidden = true;
    status.hidden = false;
    status.querySelector('span').textContent = 'Image unavailable';
  };
  imageElement.addEventListener('load', () => {
    if (!imageElement.isConnected) return;
    imageElement.hidden = false;
    status.hidden = true;
  }, { once: true });
  imageElement.addEventListener('error', showFailure, { once: true });
  resolveMediaUrl(image).then(url => {
    if (imageElement.isConnected) imageElement.src = url;
  }).catch(showFailure);
}

function selectOfficerAnnouncement(index) {
  const total = state.announcements.length;
  if (total < 2) return;
  state.announcementIndex = ((index % total) + total) % total;
  renderBulletin();
}

function bindOfficerBulletinCarousel() {
  const host = document.getElementById('officerBulletinPreview');
  if (!host) return;
  let timer = 0;
  let touchStart = null;
  const restart = () => {
    window.clearInterval(timer);
    timer = window.setInterval(() => {
      if (document.hidden || host.matches(':hover, :focus-within') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      selectOfficerAnnouncement(state.announcementIndex + 1);
    }, 6500);
  };
  host.addEventListener('click', event => {
    const button = event.target.closest('[data-officer-bulletin-control]');
    if (!button) return;
    selectOfficerAnnouncement(button.dataset.officerBulletinIndex !== undefined
      ? Number(button.dataset.officerBulletinIndex)
      : state.announcementIndex + Number(button.dataset.officerBulletinStep));
    restart();
  });
  host.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    selectOfficerAnnouncement(state.announcementIndex + (event.key === 'ArrowRight' ? 1 : -1));
    if (!host.contains(document.activeElement)) host.focus({ preventScroll: true });
    restart();
  });
  host.addEventListener('touchstart', event => {
    const touch = event.changedTouches[0];
    touchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, { passive: true });
  host.addEventListener('touchend', event => {
    const touch = event.changedTouches[0];
    if (!touch || !touchStart) return;
    const distance = touch.clientX - touchStart.x;
    const vertical = touch.clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(distance) < 45 || Math.abs(vertical) > Math.abs(distance)) return;
    selectOfficerAnnouncement(state.announcementIndex + (distance < 0 ? 1 : -1));
    restart();
  }, { passive: true });
  window.addEventListener('pagehide', () => window.clearInterval(timer));
  window.addEventListener('pageshow', restart);
  restart();
}

function bindAnnouncements(){ onSnapshot(collection(db,"announcements"), snap => {
  const currentId = state.announcements[state.announcementIndex]?.id;
  state.announcements=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(toDate(b.createdAt||b.publishedAt||b.createdAtMs||b.date)?.getTime()||0)-(toDate(a.createdAt||a.publishedAt||a.createdAtMs||a.date)?.getTime()||0));
  state.announcementIndex = Math.max(0, state.announcements.findIndex(item => item.id === currentId));
  setText("[data-overview-announcement-count]",state.announcements.length);
  renderBulletin();
  moduleLoaded("announcements");
}, error => {
  renderBulletin();
  moduleLoaded("announcements", error);
}); }

let calendarOffset = 0;
function renderCalendar(){
  const monthEl=document.getElementById("officerCalendarMonth"), daysEl=document.getElementById("officerCalendarDays");
  if(!monthEl||!daysEl)return;
  const next=state.events.find(e=>getEventDate(e))||null;
  const base=new Date();
  base.setDate(1); base.setMonth(base.getMonth()+calendarOffset);
  const y=base.getFullYear(),m=base.getMonth();
  const today=new Date();
  monthEl.textContent=base.toLocaleDateString([], {month:"long",year:"numeric"});
  const first=new Date(y,m,1).getDay(), total=new Date(y,m+1,0).getDate(), prevTotal=new Date(y,m,0).getDate();
  const focusDay = getEventDate(next);
  const focusDate = focusDay && focusDay.getMonth()===m && focusDay.getFullYear()===y ? focusDay.getDate() : null;
  const eventDays=new Set(state.events.map(getEventDate).filter(Boolean).filter(d=>d.getMonth()===m&&d.getFullYear()===y).map(d=>d.getDate()));
  const cells=[];
  for(let i=first-1;i>=0;i--)cells.push(`<span class="muted">${prevTotal-i}</span>`);
  for(let d=1;d<=total;d++){
    const classes=[];
    if(eventDays.has(d)) classes.push('event-day');
    if(today.getDate()===d && today.getMonth()===m && today.getFullYear()===y) classes.push('today');
    if(focusDate===d) classes.push('focus-day');
    cells.push(`<span class="${classes.join(' ')}">${d}</span>`);
  }
  let nextDay=1;
  while(cells.length<35)cells.push(`<span class="muted">${nextDay++}</span>`);
  daysEl.innerHTML=cells.join('');
}
function overviewRecordRows(records, counts, kind) {
  const today = new Date(); today.setHours(0,0,0,0);
  const upcoming = records.filter(item => { const date = getEventDate(item); return date && date >= today; }).slice(0,4);
  if (!upcoming.length) return `<div class="overview-record-empty">No upcoming ${kind}.</div>`;
  return upcoming.map(item => `<a class="overview-record-row" href="../${kind}/${kind}.html"><time>${escapeHtml(formatDate(getEventDate(item)))}</time><strong>${escapeHtml(clean(item.title || item.name,'Untitled'))}</strong><span>${escapeHtml(formatTimeRange(item))} · ${escapeHtml(clean(item.venue || item.location,'Venue to be announced'))}</span>${kind === 'programs' ? `<span>${escapeHtml(clean(item.hostOrganization || item.organizer || item.partnerOrganization,'Host not specified'))}</span>` : ''}<small>${escapeHtml(registrationStatus(item).label)} · ${state.feeds.registrations === true || counts.has(item.id) ? `${counts.get(item.id) || 0} portal registrations` : state.feeds.registrations === "error" ? "Registration data unavailable" : "Loading registrations…"}</small></a>`).join('');
}
function renderEvents(){
  const host=document.getElementById('officerOverviewEvents');
  if (host) {
    host.innerHTML=overviewRecordRows(state.events,registrationCounts("events"),'events');
    const today=new Date();today.setHours(0,0,0,0);
    const featured=state.events.find(item=>{const date=getEventDate(item);return date && date>=today;});
    const image=featured && clean(featured.backgroundImageUrl || featured.imageUrl || featured.eventImageUrl || featured.posterUrl);
    if (image) {
      const cover=document.createElement('img');cover.className='overview-event-cover';cover.src=image;cover.alt='';
      cover.addEventListener('error',()=>cover.remove(),{once:true});host.prepend(cover);
    }
  }
  renderCalendar();
}
function renderPrograms(){
  const host=document.getElementById('officerOverviewPrograms');
  if (host) host.innerHTML=overviewRecordRows(state.programs,registrationCounts("programs"),'programs');
}

function bindEvents(){ onSnapshot(collection(db,"events"), snap => { state.feeds.events=true;state.events=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(getEventDate(a)?.getTime()||Infinity)-(getEventDate(b)?.getTime()||Infinity)); const today=new Date();today.setHours(0,0,0,0);const upcomingCount=state.events.filter(e=>{const d=getEventDate(e);return d&&d>=today;}).length; setText("[data-overview-upcoming-events]",upcomingCount); renderEvents(); renderEventParticipationAnalytics(); void refreshRegistrationTotals(); moduleLoaded("events"); },error=>{state.feeds.events="error";state.events=[];setText("[data-overview-upcoming-events]",0);renderEvents();renderEventParticipationAnalytics();moduleLoaded("events", error);}); }

function bindPrograms(){ onSnapshot(collection(db,"programs"), snap => { state.feeds.programs=true;state.programs=snap.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>(getEventDate(a)?.getTime()||Infinity)-(getEventDate(b)?.getTime()||Infinity)); const today=new Date();today.setHours(0,0,0,0);const upcomingCount=state.programs.filter(e=>{const d=getEventDate(e);return d&&d>=today;}).length; setText("[data-overview-upcoming-programs]",upcomingCount); renderPrograms(); renderProgramParticipationAnalytics(); void refreshRegistrationTotals(); moduleLoaded("programs"); },error=>{state.feeds.programs="error";state.programs=[];setText("[data-overview-upcoming-programs]",0);renderPrograms();renderProgramParticipationAnalytics();moduleLoaded("programs", error);}); }

function renderStudentSignInAnalytics(errorMessage = '') {
  const summary = summarizeStudentSignIns(state.signInStats);
  renderOverviewChart('student',summary.departments.map(d=>[d.department,d.uniqueStudents]), {ready:true,error:Boolean(errorMessage),extra:`${summary.knownAccounts} accounts · ${summary.uniqueStudents} signed in · ${summary.sessions} sign-ins`});
}

function bindStudentSignInAnalytics() {
  onSnapshot(collection(db, "student_signin_stats"), snapshot => {
    state.signInStats = snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
    renderStudentSignInAnalytics();
  }, error => {
    console.warn("Student sign-in analytics unavailable:", error);
    state.signInStats = [];
    renderStudentSignInAnalytics("Unable to load sign-in analytics. Deploy the included Firestore rules and refresh the dashboard.");
  });
}

const OFFICER_MODULES = [
  { name: "Needs Assessment", detail: "Student surveys and department analytics", href: "../needs-assessment/needs-assessment.html", icon: "fa-clipboard-list", keywords: "needs assessment survey questionnaire responses analytics departments" },
  { name:"Dashboard", detail:"Officer overview and live summaries", href:"../overview/overview.html", icon:"fa-table-columns", keywords:"dashboard overview home summary" },
  { name:"Bulletin Board Center", detail:"Create and manage USC announcements", href:"../announcements/announcements.html", icon:"fa-note-sticky", keywords:"bulletin announcement announcements post notice" },
  { name:"Events", detail:"Create and manage university events", href:"../events/events.html", icon:"fa-calendar", keywords:"event events calendar activity activities" },
  { name:"Programs", detail:"Publish outside-university programs and opportunities", href:"../programs/programs.html", icon:"fa-earth-americas", keywords:"program programs external outside outreach partner opportunity opportunities training scholarship internship" },
  { name:"Organizational Chart", detail:"View the USC council structure", href:"../organizational-chart/organizational-chart.html", icon:"fa-users", keywords:"organization organizational chart officers council structure" },
  { name:"Complaints Management", detail:"Review and manage student complaints", href:"../complaints/complaints.html", icon:"fa-message", keywords:"complaint complaints case cases concern concerns" }
];

function bindQuickSearch(){
  const input=document.getElementById("officerQuickSearch");
  const box=document.getElementById("officerSearchBox");
  const results=document.getElementById("officerSearchResults");
  const clearBtn=document.getElementById("officerSearchClear");
  if(!input||!box||!results)return;

  let visible=[];
  let activeIndex=-1;

  const closeResults=()=>{
    results.hidden=true;
    results.innerHTML="";
    visible=[];
    activeIndex=-1;
    input.removeAttribute("aria-activedescendant");
  };

  const setActive=(index)=>{
    const buttons=[...results.querySelectorAll(".officer-search-result")];
    if(!buttons.length){activeIndex=-1;return;}
    activeIndex=Math.max(0,Math.min(index,buttons.length-1));
    buttons.forEach((button,i)=>button.classList.toggle("is-active",i===activeIndex));
    const active=buttons[activeIndex];
    if(active){
      input.setAttribute("aria-activedescendant",active.id);
      active.scrollIntoView({block:"nearest"});
    }
  };

  const renderResults=()=>{
    const q=clean(input.value).toLowerCase();
    if(clearBtn)clearBtn.hidden=!q;
    if(!q){closeResults();return;}
    visible=OFFICER_MODULES.filter(item=>`${item.name} ${item.detail} ${item.keywords}`.toLowerCase().includes(q));
    results.hidden=false;
    activeIndex=-1;
    if(!visible.length){
      results.innerHTML='<div class="officer-search-empty">No matching officer module found.</div>';
      return;
    }
    results.innerHTML=visible.map((item,index)=>`<button class="officer-search-result" id="officerSearchResult${index}" type="button" role="option" data-search-index="${index}"><i class="fa-solid ${escapeHtml(item.icon)}"></i><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.detail)}</small></span><i class="fa-solid fa-chevron-right"></i></button>`).join("");
  };

  input.addEventListener("input",renderResults);
  input.addEventListener("focus",()=>{if(clean(input.value))renderResults();});
  input.addEventListener("keydown",event=>{
    if(event.key==="Escape"){
      closeResults();
      input.blur();
      return;
    }
    if(event.key==="ArrowDown"){
      if(results.hidden)renderResults();
      if(visible.length){event.preventDefault();setActive(activeIndex+1);}
      return;
    }
    if(event.key==="ArrowUp"){
      if(visible.length){event.preventDefault();setActive(activeIndex<=0?visible.length-1:activeIndex-1);}
      return;
    }
    if(event.key!=="Enter")return;
    const target=visible[activeIndex>=0?activeIndex:0];
    if(target){event.preventDefault();window.location.href=target.href;}
  });

  results.addEventListener("click",event=>{
    const button=event.target.closest("[data-search-index]");
    if(!button)return;
    const item=visible[Number(button.dataset.searchIndex)];
    if(item)window.location.href=item.href;
  });

  clearBtn?.addEventListener("click",()=>{
    input.value="";
    clearBtn.hidden=true;
    closeResults();
    input.focus();
  });

  document.addEventListener("pointerdown",event=>{
    if(!box.contains(event.target))closeResults();
  });
}

function readOfficerSessionProfile(){
  try{
    const raw=JSON.parse(sessionStorage.getItem("studentProfile")||"null");
    return raw&&typeof raw==="object"?raw:{};
  }catch{return {};}
}

function setProfileDrawerText(selector,value,fallback="Not available"){
  document.querySelectorAll(selector).forEach(element=>{
    element.textContent=clean(value)||fallback;
  });
}

function refreshProfileDrawer(){
  const profile=readOfficerSessionProfile();
  const fullName=clean(profile.fullName||profile.name||profile.email,"USC Officer");
  const role=clean(profile.role,"officer");
  const position=clean(profile.officePosition,"USC Officer");
  const status=clean(profile.accountStatus,profile.isActive===false?"suspended":"approved");
  setProfileDrawerText("[data-profile-full-name]",fullName,"USC Officer");
  setProfileDrawerText("[data-profile-student-id]",profile.studentId);
  setProfileDrawerText("[data-profile-email]",profile.email);
  setProfileDrawerText("[data-profile-role]",role,"Officer");
  setProfileDrawerText("[data-profile-position]",position,"USC Officer");
  setProfileDrawerText("[data-profile-status]",status,"Approved");
  setProfileDrawerText("[data-profile-access]",profile.isActive===false?"Restricted":"Active","Active");
}

function bindProfileDrawer(){
  const trigger=document.getElementById("officerProfileTrigger");
  const drawer=document.getElementById("officerProfileDrawer");
  const overlay=document.getElementById("officerProfileOverlay");
  const closeBtn=document.getElementById("officerProfileClose");
  if(!trigger||!drawer||!overlay)return;

  const closeDrawer=()=>{
    drawer.classList.remove("is-open");
    overlay.classList.remove("is-open");
    drawer.setAttribute("aria-hidden","true");
    trigger.setAttribute("aria-expanded","false");
    document.body.classList.remove("profile-drawer-open");
    window.setTimeout(()=>{if(!drawer.classList.contains("is-open"))overlay.hidden=true;},220);
  };

  const openDrawer=()=>{
    refreshProfileDrawer();
    overlay.hidden=false;
    requestAnimationFrame(()=>{
      overlay.classList.add("is-open");
      drawer.classList.add("is-open");
    });
    drawer.setAttribute("aria-hidden","false");
    trigger.setAttribute("aria-expanded","true");
    document.body.classList.add("profile-drawer-open");
  };

  trigger.addEventListener("click",()=>drawer.classList.contains("is-open")?closeDrawer():openDrawer());
  closeBtn?.addEventListener("click",closeDrawer);
  overlay.addEventListener("click",closeDrawer);
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&drawer.classList.contains("is-open"))closeDrawer();});

  drawer.addEventListener("click",event=>{
    const menuButton=event.target.closest("[data-profile-panel-target]");
    if(!menuButton)return;
    const target=menuButton.dataset.profilePanelTarget;
    drawer.querySelectorAll("[data-profile-panel-target]").forEach(button=>button.classList.toggle("active",button===menuButton));
    drawer.querySelectorAll("[data-profile-panel]").forEach(panel=>panel.classList.toggle("active",panel.dataset.profilePanel===target));
  });

  refreshProfileDrawer();
}



renderToday();

bindProfileDrawer();
bindComplaintSummary();


bindOfficerBulletinCarousel();
bindAnnouncements();
bindEvents();
bindPrograms();
bindParticipationRegistrationAnalytics();

bindStudentSignInAnalytics();

setInterval(() => {
  renderEventParticipationAnalytics();
  renderProgramParticipationAnalytics();
  void refreshRegistrationTotals();
}, 30000);

for (const [label, step] of [['Previous month',-1],['Next month',1]]) {
  document.querySelector(`.calendar-head button[aria-label="${label}"]`)?.addEventListener('click',()=>{ calendarOffset += step; renderCalendar(); });
}
