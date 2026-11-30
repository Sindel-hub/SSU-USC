import { DOCUMENT_CATEGORIES, RECORD_LABELS } from "./governance-model.mjs";
import { act, attachment, choices, dateAndTerm, dateLabel, dialog, el, empty, encodePdf, field,
  formDialog, metric, options, percent } from "./governance-controls.js";

const eventKey = activity => activity ? activity.source + "/" + activity.id : "";
const eventLabel = activity => [activity.title, dateLabel(activity.date)].filter(Boolean).join(" · ");

export function recordDetails(record, actions) {
  const { panel, body } = dialog(record.title);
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
  if (record.contributions) body.append(el("h3", "", "Officer contributions"), el("p", "gov-copy", record.contributions));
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
  const proof = field(kind === "document" ? "Official PDF" : "Supporting PDF (private)", "upload", {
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
    ...(kind === "council" ? [field("Officers involved and contributions", "contributions",
      { type: "textarea", max: 2500, value: draft.contributions })] : []),
    proof, empty(draft.attachmentName ? "Current file · " + draft.attachmentName :
      kind === "officer" ? "Choose at most one reference. Contributions without system evidence need a supporting PDF. Limit 512 KB." : "PDF limit · 512 KB"),
  ];
  const operationId = crypto.randomUUID();
  formDialog((editing ? "Edit · " : "Create · ") + RECORD_LABELS[kind], fields, "Save draft", async form => {
    const { upload, event, related, ...fields } = Object.fromEntries(form);
    const [source, id] = (event || related || "").split("/");
    await act("recordSave", { ...fields, id: draft.id, kind, operationId,
      event: id && source !== "meeting" ? { id, source } : null, meetingId: source === "meeting" ? id : "",
      attachment: await encodePdf(upload) });
  }, refresh);
}
