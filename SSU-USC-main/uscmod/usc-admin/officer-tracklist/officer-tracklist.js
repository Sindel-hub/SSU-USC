import { moduleLoaded } from "../../shared/module-loading.js";
import { hostedManagementCall } from "../../shared/hosted-management-client.js";

const host = document.querySelector("[data-officer-activity]");
if (host && await globalThis.USC_AUTH_READY === true) initialize(host);

function initialize(host) {
  const tabs = [...document.querySelectorAll("[data-track-tab]")];
  function activate(tab, focus = false) {
    for (const item of tabs) {
      const selected = item.dataset.trackTab === tab;
      item.setAttribute("aria-selected", String(selected));
      item.tabIndex = selected ? 0 : -1;
      document.getElementById(item.getAttribute("aria-controls")).hidden = !selected;
      if (selected && focus) item.focus();
    }
  }
  tabs.forEach((tab, i) => {
    tab.onclick = () => activate(tab.dataset.trackTab);
    tab.onkeydown = event => {
      const next = { ArrowRight: (i + 1) % tabs.length, ArrowLeft: (i + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
      if (next == null) return;
      event.preventDefault();
      activate(tabs[next].dataset.trackTab, true);
    };
  });

  host.innerHTML = `
    <section class="track-card">
      <header class="track-card-head"><h2>Activities by Module</h2></header>
      <dl class="track-card-content activity-modules"></dl>
    </section>
    <section class="track-card">
      <header class="track-card-head"><h2>Activity History</h2></header>
      <div class="track-card-content">
        <form class="activity-filters">
          <label>Search<input name="search" type="search" maxlength="160" placeholder="Activity or reference ID"></label>
          <label>Module<select name="module"><option value="">All modules</option></select></label>
          <label>Activity Type<select name="action"><option value="">All activity types</option></select></label>
          <label hidden>Officer<select name="officer"><option value="">All officers</option></select></label>
          <button class="track-card-link" type="submit">Apply filters</button>
          <button class="track-card-link" type="button" data-clear-filters hidden>Clear filters</button>
        </form>
        <p class="activity-status" role="status"></p>
        <div class="gov-table-wrap"><table class="gov-table"><thead></thead><tbody></tbody></table></div>
        <div class="track-activity-pagination">
          <button class="track-card-link" type="button" data-previous>Previous</button>
          <span data-page>Page 1</span>
          <button class="track-card-link" type="button" data-next>Next</button>
        </div>
      </div>
    </section>`;

  const $ = selector => host.querySelector(selector);
  const form = $("form"), status = $(".activity-status"), clear = $("[data-clear-filters]");
  const previous = $("[data-previous]"), next = $("[data-next]");
  const query = new URLSearchParams(location.search);
  const record = query.get("record");
  const recordScope = record ? { recordId: record, recordModule: query.get("module") } : {};
  if (record) activate("activity");
  const date = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Manila" });
  let activeFilters = {}, cursors = [null], page = 0, requestNumber = 0, filterTimer;
  let monthOnly = false, ownOnly = false, viewerUid;

  function setOptions(name, options) {
    const select = form.elements.namedItem(name), selected = select.value;
    select.replaceChildren(select.options[0], ...options.map(([value, label]) => new Option(label, value)));
    select.value = options.some(([value]) => value === selected) ? selected : "";
  }
  function renderSummary({ summary, ownSummary, officers, actions = [] }) {
    document.querySelector("[data-total]").textContent = ownSummary.total;
    document.querySelector("[data-month]").textContent = ownSummary.month;
    const modules = new Map();
    for (const [module, count] of Object.entries(summary.modules)) {
      const label = moduleLabel(module);
      modules.set(label, (modules.get(label) || 0) + count);
    }
    $(".activity-modules").replaceChildren(...[...modules].map(([label, count]) => {
      const entry = element("div");
      entry.append(element("dt", label), element("dd", count));
      return entry;
    }));
    setOptions("officer", officers.map(({ value, label }) => [value, label]));
    form.elements.officer.parentElement.hidden = !officers.length;
    if (ownOnly) form.elements.officer.value = viewerUid;
    setOptions("module", [...modules.keys()].map(label => [label, label]));
    setOptions("action", actions.map(action => [action, actionLabel(action)]));
  }
  async function load(index = 0) {
    const number = ++requestNumber;
    previous.disabled = next.disabled = true;
    status.textContent = "Loading activities…";
    try {
      const result = await hostedManagementCall("officerActivityList", {
        ...recordScope, ...activeFilters, tracklist: true, currentMonth: monthOnly, ownOnly,
         ...(cursors[index] ? { after: cursors[index] } : {}),
      });
      if (number !== requestNumber) return;
      viewerUid = result.viewerUid;
      renderSummary(result);
      const headings = ["Activity", "Module", "Action", "Date and Time", ...(result.officers.length ? ["Officer"] : [])];
      const head = element("tr");
      head.append(...headings.map(label => {
        const cell = element("th", label);
        cell.scope = "col";
        return cell;
      }));
      $("thead").replaceChildren(head);
      $("tbody").replaceChildren(...result.items.map(row => {
        const tr = element("tr");
        const title = row.module === "Complaints" ? row.complaintReference || "Complaint record" : row.recordTitle || moduleLabel(row.module) + " activity";
        const values = [title, moduleLabel(row.module), actionLabel(row.action), date.format(row.createdAtMs),
          ...(result.officers.length ? [row.officerName || "—"] : [])];
        tr.append(...values.map((value, i) => {
          const cell = element("td", value);
          cell.dataset.label = headings[i];
          return cell;
        }));
        return tr;
      }));
      page = index;
      cursors.splice(page + 1);
      if (result.next) cursors.push(result.next);
      previous.disabled = page === 0;
      next.disabled = !result.next;
      $("[data-page]").textContent = "Page " + (page + 1);
      status.textContent = result.items.length ? monthOnly ? "Showing your activities this month." : "" : "No matching activities found.";
      moduleLoaded("activities");
    } catch (error) {
      if (number !== requestNumber) return;
      status.textContent = error.message;
      previous.disabled = page === 0;
      next.disabled = cursors.length <= page + 1;
      moduleLoaded("activities", error);
    }
  }

  function applyFilters(delay = 0) {
    clearTimeout(filterTimer);
    activeFilters = Object.fromEntries(new FormData(form));
    activeFilters.search = activeFilters.search.trim();
    clear.hidden = !monthOnly && !Object.values(activeFilters).some(Boolean);
    requestNumber++;
    cursors = [null];
    previous.disabled = next.disabled = true;
    if (delay) filterTimer = setTimeout(() => void load(), delay);
    else void load();
  }
  form.onsubmit = event => { event.preventDefault(); ownOnly = false; applyFilters(); };
  form.elements.search.oninput = () => applyFilters(250);
  clear.onclick = () => { monthOnly = ownOnly = false; form.reset(); applyFilters(); };
  previous.onclick = () => void load(page - 1);
  next.onclick = () => void load(page + 1);
  for (const card of document.querySelectorAll("[data-track-jump]")) {
    card.onclick = () => {
      const destination = card.dataset.trackJump;
      activate(destination === "attendance" ? "attendance" : "activity", true);
      if (destination === "attendance") return;
      monthOnly = destination === "month";
      ownOnly = true;
      form.reset();
      applyFilters();
    };
  }
  void load();
}

function actionLabel(action) {
  return { archive: "Archived", delete: "Removed", "permanent-delete": "Permanently removed", restore: "Restored" }[action] || action;
}
function moduleLabel(module) {
  return { Events: "Events & Programs", Programs: "Events & Programs", Complaints: "Complaint Management", "Bulletin Board": "Bulletin Board Center" }[module] || module;
}
function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}
