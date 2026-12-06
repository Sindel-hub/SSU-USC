import { DOCUMENT_CATEGORIES, RECORD_LABELS } from "./governance-model.mjs";
import { act, attachment, choices, dateAndTerm, dateLabel, dialog, el, empty, encodePdf, field,
  formDialog, metric, options, percent } from "./governance-controls.js";

const eventKey = activity => activity ? activity.source + "/" + activity.id : "";
const eventLabel = activity => [activity.title, dateLabel(activity.date)].filter(Boolean).join(" · ");

function showcaseIcon(name) {
  const icon = el("i", "fa-solid " + name);
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

function councilShowcase(record, panel, body, actions) {
  const activity = record.activity || {};
  panel.classList.add("gov-council-showcase");
  const header = panel.querySelector(".gov-dialog-header");
  const heading = header.querySelector("h2");
  const copy = el("div", "gov-showcase-title", el("span", "gov-showcase-label",
    record.status === "published" || record.publicationDateMs ? "Published Council Accomplishment" : "Council Accomplishment"));
  heading.before(copy);
  copy.append(heading);
  header.prepend(el("span", "gov-showcase-trophy", showcaseIcon("fa-trophy")));

  const media = el("div", "gov-showcase-media", showcaseIcon("fa-trophy"));
  if (activity.image) {
    const image = el("img");
    image.alt = "Event image";
    media.append(image);
    image.addEventListener("error", () => image.remove(), { once: true });
    if (activity.image.startsWith("firestore-media:")) {
      void import("./security-client.js").then(async ({ resolveMediaUrl }) => {
        image.src = await resolveMediaUrl(activity.image);
      }).catch(() => image.remove());
    } else image.src = activity.image;
  }
  const schedule = [activity.startTime, activity.endTime].filter(Boolean).join(" – ");
  const metadata = el("dl", "gov-showcase-meta");
  [
    ["Date", dateLabel(activity.date || record.date), "fa-calendar-days"],
    ["Academic Year", activity.academicYear || record.term, "fa-graduation-cap"],
    ["Venue", activity.venue, "fa-location-dot"],
    ["Time", schedule, "fa-clock"],
  ].forEach(([label, value, icon]) => {
    metadata.append(el("div", "", showcaseIcon(icon), el("dt", "", label), el("dd", "", value || "—")));
  });
  const description = el("div", "gov-showcase-description", record.description || record.publicDescription || activity.description || "No description recorded.");
  description.tabIndex = 0;
  description.setAttribute("role", "region");
  description.setAttribute("aria-label", "Event description");
  const info = el("div", "gov-showcase-info", metadata, el("section", "gov-showcase-description-card",
    el("h3", "", showcaseIcon("fa-align-left"), "Description"), description));
  body.append(el("div", "gov-showcase-main", media, info));
  const stats = el("div", "gov-showcase-stats");
  [
    ["registered", "Registered", activity.registered ?? "—", "fa-users"],
    ["attended", "Attended", activity.attended ?? "—", "fa-calendar-check"],
    ["rate", "Participation Rate", percent(activity.participationRate), "fa-chart-column"],
  ].forEach(([kind, name, value, icon]) => {
    stats.append(el("div", "gov-showcase-stat gov-showcase-" + kind, showcaseIcon(icon),
      el("div", "", el("strong", "", value), el("span", "", name))));
  });
  body.append(stats, el("section", "gov-showcase-outcome",
    el("h3", "", showcaseIcon("fa-bullseye"), "Outcome"), el("p", "gov-copy", record.outcome || "No outcome recorded.")));
  if (record.returnReason) body.append(el("p", "gov-muted", "Review note · " + record.returnReason));
  if (actions && record.attachmentName) body.append(el("section", "gov-showcase-outcome",
    el("h3", "", showcaseIcon("fa-file-pdf"), "Supporting PDF (private)"), attachment(record)));
  if (actions) body.append(actions(panel));
}

export function recordDetails(record, actions) {
  const { panel, body } = dialog(record.title);
  if (record.kind === "council") return councilShowcase(record, panel, body, actions);
  const activity = record.activity;
  const img = activity?.image ? el("img", "gov-activity-image") : null;
  if (img) img.alt = "";
  body.append(empty(dateAndTerm(record)),
    el("p", "gov-copy", record.description || record.publicDescription || ""),
    ...(record.officerName || record.ownerName && record.kind === "officer"
      ? [el("p", "", [record.officerName || record.ownerName, record.officerPosition || record.ownerPosition].filter(Boolean).join(" · "))] : []));
  if (record.category) body.append(el("p", "", record.category));
  if (record.reference) body.append(el("p", "", "Reference " + record.reference));
  if (record.related && record.kind === "document") body.append(el("p", "", "Related activity " + record.related));
  if (activity) {
    if (img) {
      body.append(img);
      img.addEventListener("error", () => { img.hidden = true; });
      if (activity.image.startsWith("firestore-media:")) {
        void import("./security-client.js").then(async ({ resolveMediaUrl }) => {
          img.src = await resolveMediaUrl(activity.image);
        }).catch(() => { img.hidden = true; });
      } else img.src = activity.image;
    }
    body.append(el("p", "gov-muted", [activity.venue, [activity.startTime, activity.endTime].filter(Boolean).join("–")].filter(Boolean).join(" · ")),
      el("div", "gov-metrics", metric(activity.registered, "Registered"), metric(activity.attended, "Attended"),
        metric(percent(activity.participationRate), "Participation rate")));
  }
  if (record.outcome) body.append(el("h3", "", "Outcome"), el("p", "gov-copy", record.outcome));
  if (record.returnReason) body.append(el("p", "gov-muted", "Review note · " + record.returnReason));
  if (record.pdf || record.attachmentName) body.append(attachment(record));
  if (actions) body.append(actions(panel));
}

export function editRecord(kind, state, record, refresh) {
  const editing = Boolean(record);
  const draft = record || {};
  const existingSource = eventKey(draft.event);
  const activities = state.activities || [];
  const eventOptions = activities.map(activity => [eventKey(activity), eventLabel(activity)]);
  if (existingSource && !eventOptions.some(([key]) => key === existingSource))
    eventOptions.push([existingSource, draft.related || draft.title]);
  const source = field(kind === "council" ? "Completed event or program" : "Related event or program", "event",
    { required: kind === "council", value: existingSource, options: choices("Choose an activity", eventOptions) });
  const proof = field(kind === "document" ? "Official PDF" : kind === "council" ? "Supporting PDF (optional and private)" : "Supporting PDF (private)", "upload", {
    type: "file", required: kind === "document" && !draft.attachmentName,
  });
  proof.querySelector("input").accept = "application/pdf,.pdf";
  const fields = [
    ...(kind === "council" ? [source] : [
      field("Title", "title", { required: true, value: draft.title }),
      field("Date", "date", { type: "date", required: true, value: draft.date }),
      kind === "document"
        ? field("Document category", "category", { options: choices("Choose a category", options(DOCUMENT_CATEGORIES)), required: true, value: draft.category })
        : field("Activity category", "category", { value: draft.category }),
    ]),
    ...(kind === "officer" ? [source, field("Related system activity", "historyId", {
      options: choices("No related system activity", (state.activity || []).map(item =>
        [item.id, [item.module, item.action, item.title].filter(Boolean).join(" · ")])),
      value: draft.historyId,
    }), field("Related finalized meeting", "evidenceMeetingId", {
      options: choices("No related meeting", (state.evidenceMeetings || []).map(item => [item.id, eventLabel(item)])),
      value: draft.evidenceMeetingId,
    })] : []),
    ...(kind === "document" ? [field("Reference number", "reference", { value: draft.reference }), field("Related activity or meeting", "related", {
      value: draft.meetingId ? "meeting/" + draft.meetingId : existingSource,
      options: choices("None", [...eventOptions, ...(state.meetings || []).map(item => ["meeting/" + item.id, item.title])]),
    })] : []),
    ...(kind !== "council" ? [field(kind === "officer" ? "Individual contribution" : "Description for publication", "description",
      { type: "textarea", max: 2500, required: true, value: draft.publicDescription })] : []),
    ...(kind !== "document" ? [field("Actual outcome", "outcome", { type: "textarea", max: 2500, required: true, value: draft.outcome })] : []),
    proof, empty(draft.attachmentName ? "Current file · " + draft.attachmentName :
      kind === "officer" ? "Choose at most one reference. Contributions without system evidence need a supporting PDF. Limit 512 KB." : "PDF limit · 512 KB"),
  ];
  const operationId = crypto.randomUUID();
  const form = formDialog((editing ? "Edit · " : "Create · ") + RECORD_LABELS[kind], fields, "Save draft", async form => {
    const { upload, event, related, ...fields } = Object.fromEntries(form);
    const [source, id] = (event || related || "").split("/");
    await act("recordSave", { ...fields, id: draft.id, kind, operationId,
      event: id && source !== "meeting" ? { id, source } : null, meetingId: source === "meeting" ? id : "",
      attachment: await encodePdf(upload) });
  }, refresh);
  if (kind === "council") form.classList.add("gov-council-form");
}
