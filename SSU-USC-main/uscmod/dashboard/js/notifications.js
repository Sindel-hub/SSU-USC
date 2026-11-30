import { createNotificationReadStore } from '../../shared/notification-read-store.mjs';
import { hostedManagementCall } from '../../shared/hosted-management-client.js';
import { auth, db } from "../../firebase/firebase-config.js";
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";

const uscAuthAllowed = await (globalThis.USC_AUTH_READY || Promise.resolve(false));
if (uscAuthAllowed !== true) await new Promise(() => {});


const notificationOwner = auth.currentUser?.uid;
const PROFILE_KEY = "studentProfile";
const READ_KEY_PREFIX = "uscNotificationRead:";
let browserStorage;
try { browserStorage = localStorage; } catch {}
const readStore = createNotificationReadStore({
  uid: notificationOwner,
  isCurrentOwner: () => Boolean(notificationOwner && auth.currentUser?.uid === notificationOwner),
  call: hostedManagementCall,
  storage: browserStorage,
  onChange: () => render(),
  onSyncError: pending => {
    let message = document.getElementById('notificationReadSync');
    const notificationPanel = document.getElementById('notificationPanel');
    if (!message && notificationPanel) { message = document.createElement('p'); message.id = 'notificationReadSync'; message.setAttribute('role','status'); message.style.cssText='font-size:12px;padding:8px 14px;margin:0;color:#52667d'; notificationPanel.appendChild(message); }
    if (message) { message.textContent = pending ? 'Read marks are saved here. Account sync will retry when connected.' : ''; message.hidden = !pending; }
  }
});
const feeds = { announcements: [], events: [], programs: [], complaints: [] };

function dashboardHref(fileName) {
  return window.location.pathname.includes("/dashboard/") ? fileName : `../dashboard/${fileName}`;
}

function profile() {
  try { const value=JSON.parse(sessionStorage.getItem(PROFILE_KEY) || "null"); return value?.uid === auth.currentUser?.uid ? value : null; }
  catch { return null; }
}
function clean(v, fallback="") { return String(v ?? fallback).trim(); }
const COMPLAINT_CLASSIFICATION_LEVELS = ["Student Level", "Administrative Level", "Crisis Level"];
function complaintClassification(record = {}) {
  const direct = clean(record?.classification);
  if (COMPLAINT_CLASSIFICATION_LEVELS.includes(direct)) return direct;
  const thread = Array.isArray(record?.thread) ? record.thread : [];
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const fromThread = clean(thread[index]?.classification);
    if (COMPLAINT_CLASSIFICATION_LEVELS.includes(fromThread)) return fromThread;
  }
  return "";
}
function toDate(v) {
  if (!v) return null;
  const d = v?.toDate ? v.toDate() : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
function eventDate(v) {
  const s = clean(v);
  if (!s) return null;
  const d = new Date(`${s}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function activityNotificationCutoff() {
  const yesterdayManila = Date.now() + 8 * 3600000 - 86400000;
  return new Date(yesterdayManila).toISOString().slice(0, 10);
}

function eventRegistrationHint(eventItem = {}) {
  const mode = clean(eventItem.registrationMode, "none").toLowerCase();
  if (!["internal", "external"].includes(mode)) return "";
  const deadline = toDate(eventItem.registrationDeadline);
  if (!deadline) return "";
  if (deadline.getTime() <= Date.now()) return " • Registration closed";
  return ` • Registration closes ${relativeTime(deadline)}`;
}
function relativeTime(v) {
  const d = toDate(v) || eventDate(v);
  if (!d) return "Recently";
  const diff = Date.now() - d.getTime();
  const min = Math.round(Math.abs(diff) / 60000);
  if (diff < 0) {
    if (min < 60) return `in ${min} minute${min===1?"":"s"}`;
    const h = Math.round(min/60); if (h<24) return `in ${h} hour${h===1?"":"s"}`;
    const days=Math.round(h/24); return `in ${days} day${days===1?"":"s"}`;
  }
  if (min < 1) return "Just now";
  if (min < 60) return `${min} minute${min===1?"":"s"} ago`;
  const h=Math.round(min/60); if (h<24) return `${h} hour${h===1?"":"s"} ago`;
  const days=Math.round(h/24); return `${days} day${days===1?"":"s"} ago`;
}
function readSet() { return readStore.getRead(); }
function saveRead(set) { readStore.mark([...set]); }
function item(id,type,title,message,at,icon,href="") { return { id,type,title,message,at,icon,href }; }
function buildItems() {
  const p=profile();
  const list=[];
  feeds.announcements.forEach(a=>list.push(item(`announcement:${a.id}`,"announcement","New Announcement",clean(a.title,"A new USC announcement was posted."),a.createdAt||a.createdAtMs,"fa-bullhorn",dashboardHref("bulletin.html"))));
  const cutoff = activityNotificationCutoff();
  feeds.events.filter(e=>e.reminderEnabled !== false && e.eventDate >= cutoff).forEach(e=>list.push(item(`event:${e.id}`,"event","Event Reminder",`${clean(e.title,"USC event")} • ${clean(e.venue,"See event details")}${eventRegistrationHint(e)}`,e.publishedAt||e.publishedAtMs||e.registrationDeadline||e.eventDate,"fa-calendar-days",dashboardHref("events.html"))));
  feeds.programs.filter(e=>e.reminderEnabled !== false && e.eventDate >= cutoff).forEach(e=>list.push(item(`program:${e.id}`,"event","External Program Reminder",`${clean(e.title,"External program")} • ${clean(e.hostOrganization,"Partner organization")} • ${clean(e.venue,"See program details")}${eventRegistrationHint(e)}`,e.publishedAt||e.publishedAtMs||e.registrationDeadline||e.eventDate,"fa-earth-americas",dashboardHref("events.html"))));
  feeds.complaints.forEach(c=>{
    const classification=complaintClassification(c);
    const feedbackCount=Array.isArray(c.thread)?c.thread.filter(entry=>clean(entry?.by).toLowerCase()==="officer" && clean(entry?.kind).toLowerCase()!=="classification" && !/^status updated from/i.test(clean(entry?.message))).length:0;
    const classificationText=classification?` • ${classification}`:"";
    const feedbackText=feedbackCount?" USC feedback is available in your Tracklist.":"";
    list.push(item(
      `complaint:${c.id}:${clean(c.status)}:${classification || "pending"}:${feedbackCount}`,
      "complaint",
      "Complaint Update",
      `Your complaint ${clean(c.complaintRef,c.id)} is now ${clean(c.status,"updated")}${classificationText}.${feedbackText}`,
      c.updatedAt||c.createdAt,
      "fa-comments",
      dashboardHref("tracklist.html")
    ));
  });
  return list.sort((a,b)=>{
    const ad=(toDate(a.at)||eventDate(a.at))?.getTime()||0;
    const bd=(toDate(b.at)||eventDate(b.at))?.getTime()||0;
    return bd-ad;
  });
}
function render() {
  const host=document.getElementById("notificationList");
  const dot=document.getElementById("notificationDot");
  if (!host || !dot) return;
  if (!notificationOwner || auth.currentUser?.uid !== notificationOwner) { dot.classList.add("hidden"); dot.textContent=""; host.replaceChildren(); return; }
  const reads=readSet();
  const items=buildItems();
  const unread=items.filter(n=>!reads.has(n.id)).length;
  dot.classList.toggle("hidden", unread===0);
  dot.textContent=unread>99?"99+":String(unread || "");
  dot.setAttribute("aria-hidden","true");
  document.getElementById("notificationButton")?.setAttribute("aria-label",unread?`Notifications, ${unread} unread`:"Notifications");
  const markAll=document.getElementById('markNotificationsRead');
  if(markAll)markAll.disabled=unread===0;
  if (!items.length) { host.innerHTML='<div class="notification-empty">No new notifications yet.</div>'; return; }
  host.innerHTML=items.map(n=>`<a class="notification-item ${reads.has(n.id)?"read":""}" href="${escapeHtml(n.href)}" data-notification-id="${escapeHtml(n.id)}" data-href="${escapeHtml(n.href)}"><div class="notification-icon ${n.type}" aria-hidden="true"><i class="fa-solid ${n.icon}"></i></div><div class="notification-copy"><strong>${escapeHtml(n.title)}</strong><p>${escapeHtml(n.message)}</p><small>${escapeHtml(relativeTime(n.at))}</small></div><span class="notification-unread" aria-hidden="true"></span></a>`).join("");
}
function escapeHtml(v){return clean(v).replace(/[&<>'"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));}
function listen() {
  const p=profile();
  onSnapshot(query(collection(db,"announcements"),orderBy("createdAtMs","desc"),limit(5)),s=>{feeds.announcements=s.docs.map(d=>({...d.data(),id:d.id}));render();},()=>{});
  const cutoff = activityNotificationCutoff();
  for (const source of ["events", "programs"]) {
    onSnapshot(query(collection(db, source), where("eventDate", ">=", cutoff)), snapshot => {
      feeds[source] = snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
      render();
    }, () => {});
  }
  const studentUid=clean(auth.currentUser?.uid || p?.uid);
  if (studentUid) onSnapshot(query(collection(db,"complaints"),where("studentUid","==",studentUid)),s=>{feeds.complaints=s.docs.map(d=>({...d.data(),id:d.id})).sort((a,b)=>(toDate(b.updatedAt||b.createdAt)?.getTime()||0)-(toDate(a.updatedAt||a.createdAt)?.getTime()||0));render();},error=>{console.warn("Complaint notification feed unavailable:",error);});

}

const btn=document.getElementById("notificationButton");
const panel=document.getElementById("notificationPanel");

// Keep the popover appearance and dismissal consistent on every student module.
if(panel){
  const style=document.createElement('link');
  style.rel='stylesheet';
  style.href=new URL('../css/notifications.css?v=2',import.meta.url).href;
  document.head.appendChild(style);
  panel.setAttribute('role','dialog');
  panel.setAttribute('aria-hidden','true');
  const title=panel.querySelector('.notification-panel-head strong');
  if(title){title.id='notificationPanelTitle';panel.setAttribute('aria-labelledby',title.id);}
  const markAll=document.getElementById('markNotificationsRead');
  if(markAll){markAll.textContent='Mark all read';markAll.setAttribute('aria-label','Mark all notifications as read');}
  btn?.setAttribute('aria-haspopup','dialog');
  btn?.setAttribute('aria-controls',panel.id);
  btn?.setAttribute('aria-expanded','false');
  if(!panel.querySelector('#closeNotifications')){
    const close=document.createElement('button');
    close.id='closeNotifications';close.type='button';close.className='notification-close-mobile';
    close.setAttribute('aria-label','Close notifications');close.textContent='×';
    panel.querySelector('.notification-panel-head')?.appendChild(close);
  }
  panel.querySelector('#closeNotifications')?.addEventListener('click',()=>setPanelOpen(false,true));
}

function positionPanel(){
  if(!panel || !btn)return;
  const rect=btn.getBoundingClientRect();
  const top=Math.max(12,Math.min(rect.bottom+10,window.innerHeight-220));
  const width=Math.min(420,window.innerWidth-24);
  const right=Math.max(12,Math.min(window.innerWidth-rect.right,window.innerWidth-width-12));
  panel.style.setProperty('--notification-top',`${top}px`);
  panel.style.setProperty('--notification-right',`${right}px`);
}
function setPanelOpen(open,restoreFocus=false){
  if(!panel)return;
  if(open){positionPanel();void readStore.sync({refresh:true}).catch(()=>{});}
  panel.classList.toggle('hidden',!open);
  panel.setAttribute('aria-hidden',String(!open));
  btn?.setAttribute('aria-expanded',String(open));
  if(!open && restoreFocus)btn?.focus();
}
btn?.addEventListener('click',event=>{
  event.stopPropagation();
  const open=Boolean(panel?.classList.contains('hidden'));
  setPanelOpen(open);
  if(open && event.detail===0)panel?.querySelector('#closeNotifications')?.focus();
});
document.getElementById('markNotificationsRead')?.addEventListener('click',()=>{
  const set=readSet();buildItems().forEach(n=>set.add(n.id));saveRead(set);render();
});
document.getElementById('notificationList')?.addEventListener('click',event=>{
  const row=event.target.closest?.('[data-notification-id]');if(!row)return;
  event.preventDefault();
  const set=readSet();set.add(row.dataset.notificationId);saveRead(set);render();
  const href=row.dataset.href;
  if(href){
    if(href.startsWith('#')){document.querySelector(href)?.scrollIntoView({behavior: window.matchMedia("(max-width: 940px)").matches ? "instant" : "smooth"});setPanelOpen(false);}
    else window.location.href=href;
  }
});
document.addEventListener('click',event=>{
  if(panel && !panel.classList.contains('hidden') && !panel.contains(event.target) && !btn?.contains(event.target))setPanelOpen(false);
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && panel && !panel.classList.contains('hidden')){event.preventDefault();setPanelOpen(false,true);}
});
window.addEventListener('resize',()=>{if(panel && !panel.classList.contains('hidden'))positionPanel();});

window.addEventListener("storage", event=>{if(event.key===`${READ_KEY_PREFIX}${notificationOwner}`){render();void readStore.sync({refresh:true}).catch(()=>{});}});
window.addEventListener('online',()=>{void readStore.sync({refresh:true}).catch(()=>{});});
window.addEventListener('focus',()=>{void readStore.sync({refresh:true}).catch(()=>{});});
await Promise.race([readStore.sync().catch(()=>{}),new Promise(resolve=>setTimeout(resolve,4000))]);
listen();
