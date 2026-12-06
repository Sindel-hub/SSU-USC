"use strict";
const { createHash } = require("node:crypto");
const { allow, requireState, fail, date, select, safeUrl, text, id, queryRows } = require("./governance-common.cjs");
const { PDFDocument, PDFName } = require("../vendor/pdf-lib/pdf-lib-1.17.1.min.js");

const EVIDENCE_ACTIONS = new Map([
  ["Events", ["Published"]], ["Programs", ["Published"]],
  ["Bulletin Board", ["Published", "Published reviewed announcement"]],
  ["Complaints", ["Resolved", "Responded"]],
  ["Needs Assessment", ["Survey publish", "Survey close"]],
]);
const eligibleHistory = entry => Boolean(EVIDENCE_ACTIONS.get(entry.module)?.includes(entry.action));
const KINDS = ["council", "officer", "document"];
const MAX_PDF_BYTES = 512 * 1024;

function eligibleActivity(event, clock) {
  if (!event) return false;
  const status = String(event.status || "").trim().toLowerCase();
  if (status === "completed") return true;
  if (!["", "published", "archived"].includes(status)) return false;
  if (Number.isSafeInteger(event.timeOutClosesAtMs) && event.timeOutClosesAtMs > 0)
    return event.timeOutClosesAtMs <= clock();
  const day = event.eventDate || event.archivedEventDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(event.endTime)) return false;
  const end = Date.parse(`${day}T${event.endTime}:00+08:00`);
  const start = Date.parse(`${day}T${event.startTime}:00+08:00`);
  return Number.isFinite(end) && end >= start && end <= clock();
}

async function readUpload(data) {
  if (!data) return null;
  if (typeof data.base64 !== "string" || data.base64.length > Math.ceil(MAX_PDF_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64)) fail("invalid-argument", "Choose a PDF no larger than 512 KB.");
  const filename = text(data.filename, "PDF filename", 160).replace(/[^\p{L}\p{N} ._-]/gu, "_");
  const bytes = Buffer.from(data.base64, "base64");
  if (bytes.length > MAX_PDF_BYTES || !filename.toLowerCase().endsWith(".pdf") ||
      !bytes.subarray(0, 8).toString().startsWith("%PDF-") ||
      !/%%EOF\s*$/.test(bytes.subarray(-256).toString())) fail("invalid-argument", "Supply a valid PDF file.");
  try {
    const pdf = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
    if (!pdf.getPageCount() || pdf.catalog.has(PDFName.of("OpenAction")) ||
      pdf.catalog.has(PDFName.of("AA")) || pdf.catalog.has(PDFName.of("AcroForm")) ||
      pdf.catalog.has(PDFName.of("Names"))) throw Error("Active content");
    // A disclosure is a static document. Reject active actions and embedded files even when compressed.
    const forbidden = /\/(?:JavaScript|JS|Launch|EmbeddedFiles|RichMedia|SubmitForm|ImportData)\b/;
    if (pdf.context.enumerateIndirectObjects().some(([, obj]) =>
      forbidden.test(String(obj.dict || obj)))) throw Error("Active content");
  } catch {
    fail("invalid-argument", "Choose a readable, unencrypted PDF without scripts, forms or embedded files.");
  }
  return { filename, base64: bytes.toString("base64") };
}
function publicRecord(record) {
  return {
    id: record.id, kind: record.kind, title: record.title, date: record.date, term: record.term,
    category: record.category || "", reference: record.reference || "", description: record.publicDescription || "",
    outcome: record.outcome || "", publicationDateMs: record.publishedAtMs,
    ...(record.kind === "council" ? { activity: record.activity, contributions: record.contributions || "" } : {}),
    ...(record.kind === "officer" ? { officerName: record.ownerName, officerPosition: record.ownerPosition } : {}),
    ...(record.kind === "document" ? { pdf: Boolean(record.attachmentName), related: record.related || null } : {}),
  };
}

async function activityChoices(db, clock) {
  const collections = ["events", "programs"].flatMap(source =>
    ["eventDate", "archivedEventDate"].map(async field => {
      const docs = (await db.collection(source).orderBy(field, "desc").limit(75).get()).docs;
      return docs.map(doc => ({ ...doc.data(), id: doc.id, source }));
    }));
  const items = (await Promise.all(collections)).flat();
  return [...new Map(items.map(event => [event.source + "/" + event.id, event])).values()]
    .filter(event => eligibleActivity(event, clock))
    .map(event => ({ id: event.id, source: event.source, title: event.title, date: event.eventDate || event.archivedEventDate }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}
function recordMutations({ db, clock }, { ref, get, personalReview, audit }, { ROLES, DOCUMENT_CATEGORIES, ATTENDED }) {
  async function linkedActivity(tx, input, completed = false) {
    if (!input) return null;
    const source = select(input.source, ["events", "programs"], "Choose an event or program.");
    const event = await get(tx, ref(source, input.id));
    if (completed) requireState(eligibleActivity(event, clock), "Choose a completed event or program.");
    return { ...event, source };
  }
  async function activitySnapshot(tx, event) {
    // Query in the same transaction as submission to snapshot the verified records.
    const { docs } = await tx.get(ref(event.source, event.id).collection("registrations").limit(10001));
    if (docs.length > 10000) fail("resource-exhausted", "Activity has too many registrations for this report.");
    const registrations = docs.map(snap => ({ ...snap.data(), uid: snap.id })).filter(row => !row.officerArchived);
    const { attendanceRows, attendanceStatistics } = await import("../shared/reporting-model.mjs");
    const rows = attendanceRows(event, [], registrations, clock(), false);
    const stats = attendanceStatistics(rows, { complete: false });
    return {
      id: event.id, source: event.source, title: event.title || "", description: typeof event.description === "string" ? event.description.slice(0, 2500) : "",
      date: event.eventDate || event.archivedEventDate || "", startTime: event.startTime || "", endTime: event.endTime || "",
      venue: event.venue || "", image: safeUrl(event.imageUrl || event.posterUrl),
      activityStatus: "Completed", registered: stats.registered, attended: stats.attended,
      participationRate: stats.registered ? stats.attended / stats.registered * 100 : null,
    };
  }
  function canRead(who, record) {
    if (record.status === "published" && record.kind === "document") return true;
    if (!who) return false;
    if (who.uid === record.ownerUid) return true;
    if (who.term !== record.term || (who.position === ROLES.pio && record.kind !== "document")) return false;
    return who.position === ROLES.president || who.position === ROLES.secretary ||
      (who.position === ROLES.pio && ["approved", "published"].includes(record.status));
  }
  async function readAttachment(tx, who, data) {
    const record = await get(tx, ref("governance_records", data.id));
    const delegate = who && (await tx.get(ref("governance_reviewer_authorizations", record.id))).data();
    const permitted = who && record.kind === "officer" && record.ownerPosition === ROLES.president &&
      record.term === who?.term && record.ownerUid !== who.uid && delegate?.active === true &&
      delegate.scope === "officer-accomplishment" && delegate.reviewerAssignmentId === who.assignmentId &&
      delegate.term === who.term && typeof delegate.councilAuthorization === "string" && delegate.councilAuthorization.trim();
    allow(canRead(who, record) || permitted, "This attachment is private.");
    const file = await get(tx, ref("governance_files", record.id));
    return { filename: file.filename, base64: file.base64 };
  }

  async function save(tx, who, data, upload) {
    const kind = select(data.kind, KINDS, "Choose a governance record type.");
    if (kind !== "officer") allow(who.position === ROLES.secretary);
    const related = await linkedActivity(tx, data.event, kind === "council");
    if (kind === "council") requireState(related, "Select the source event or program.");
    let contribution = null;
    if (kind === "officer" && data.historyId) {
      const entry = await get(tx, ref("officer_records", data.historyId));
      allow(entry.officerUid === who.uid && entry.assignmentId === who.assignmentId &&
        eligibleHistory(entry),
      "Choose a qualifying activity from your own current assignment.");
      contribution = { id: entry.id, module: entry.module, action: entry.action, recordId: entry.recordId, atMs: entry.createdAtMs };
    }
    if (kind === "officer" && data.evidenceMeetingId) {
      const session = await get(tx, ref("governance_meetings", data.evidenceMeetingId));
      const attended = session.roster.find(row => row.uid === who.uid && row.assignmentId === who.assignmentId);
      allow(session.term === who.term && session.approvedAtMs && ATTENDED.includes(attended?.status),
        "Choose a finalized meeting you were required to attend.");
      if (related || contribution) fail("invalid-argument", "Choose one reference for this contribution.");
      contribution = { id: session.id, module: "Officer Attendance", action: "Verified meeting attendance",
        recordId: session.id, atMs: session.startsAtMs };
    }
    const unique = kind === "council" ? `council/${related.source}/${related.id}`
      : kind === "officer" ? `officer/${who.assignmentId}/${related ? `${related.source}/${related.id}`
        : contribution && ["Events", "Programs"].includes(contribution.module) ? `${contribution.module.toLowerCase()}/${contribution.recordId}`
        : contribution ? `${contribution.module}/${contribution.action}/${contribution.recordId || contribution.id}`
        : `external/${date(data.date)}/${text(data.title, "record title", 160).toLowerCase()}`}` : "";
    const operationId = id(data.operationId);
    const recordId = data.id ? id(data.id) : unique ? createHash("sha256").update(unique).digest("hex") : operationId;
    const reference = ref("governance_records", recordId);
    const existing = (await tx.get(reference)).data();
    if (existing && !data.id) {
      if (existing.ownerUid === who.uid && existing.creationOperationId === operationId) return { id: recordId };
      fail("already-exists", "An accomplishment report already exists for this source.");
    }
    if (data.id) {
      requireState(existing && existing.kind === kind && ["draft", "returned"].includes(existing.status), "Only drafts and returned records may be edited.");
      allow(existing.term === who.term && (kind !== "officer" || existing.ownerUid === who.uid));
      requireState((existing.sourceKey || "") === unique,
        "A referenced activity cannot be changed on an existing report.");
    }
    const meeting = data.meetingId && kind === "document" ? await get(tx, ref("governance_meetings", data.meetingId)) : null;
    if (meeting) allow(meeting.term === who.term);
    const category = kind === "document"
      ? select(data.category, DOCUMENT_CATEGORIES, "Choose a non-financial document category.")
      : text(data.category, "activity category", 120, true);
    if (related && meeting) fail("invalid-argument", "Choose one related event, program or meeting.");
    if (related && contribution) fail("invalid-argument", "Choose one reference for this contribution.");
    const newRecord = {
      kind, term: who.term, status: "draft", sourceKey: unique, title: kind === "council"
        ? text(related.title, "activity title", 160) : text(data.title, "record title", 160),
      date: kind === "council" ? date(related.eventDate || related.archivedEventDate) : date(data.date),
      category, reference: text(data.reference, "reference", 120, true),
      publicDescription: kind === "council"
        ? String(related.description || "").slice(0, 2500) : text(data.description, "description for disclosure", 2500),
      outcome: kind === "document" ? "" : text(data.outcome, "actual outcome", 2500),
      contributions: kind === "council" ? text(data.contributions, "officers involved and contributions", 2500, true) : "",
      event: related ? { id: related.id, source: related.source } : null,
      meetingId: meeting?.id || null, related: meeting?.title || related?.title || "",
      historyId: contribution?.module === "Officer Attendance" ? "" : contribution?.id || "",
      evidenceMeetingId: contribution?.module === "Officer Attendance" ? contribution.id : "",
      evidenceSource: contribution,
      attachmentName: upload?.filename || existing?.attachmentName || "",
      updatedAtMs: clock(),
    };
    if (kind === "document") requireState(newRecord.attachmentName, "Attach a PDF before saving the document.");
    if (upload) tx.set(ref("governance_files", recordId), upload);
    if (existing) tx.update(reference, newRecord);
    else tx.create(reference, {
      ...newRecord,
      ownerUid: who.uid, ownerName: who.officerName, ownerPosition: who.position, assignmentId: who.assignmentId,
      creationOperationId: operationId, createdAtMs: clock(),
    });
    audit(tx, who, recordId, existing ? "governance draft revised" : "governance draft saved");
    return { id: recordId };
  }

  async function update(tx, who, data, upload) {
    if (data.command === "recordSave") return save(tx, who, data, upload);
    const reference = ref("governance_records", data.id);
    const record = await get(tx, reference);
    allow(record.term === who.term);
    const patch = {};
    switch (data.command) {
      case "recordSubmit":
        allow(record.kind === "officer" ? record.ownerUid === who.uid : who.position === ROLES.secretary);
        requireState(["draft", "returned"].includes(record.status), "Only drafts and returned records can be submitted.");
        if (record.kind === "council") {
          patch.activity = await activitySnapshot(tx, await linkedActivity(tx, record.event, true));
          patch.publicDescription = patch.activity.description.slice(0, 2500);
        }
        if (record.kind === "officer" && !record.evidenceSource)
          requireState(record.attachmentName, "Attach a supporting PDF before submitting a contribution without system evidence.");
        patch.status = record.kind === "officer" ? "consolidation" : "review";
        patch.submittedBy = who.uid;
        patch.submittedAtMs = clock();
        break;
      case "recordConsolidate":
        allow(who.position === ROLES.secretary);
        requireState(record.kind === "officer" && record.status === "consolidation", "This accomplishment is not awaiting consolidation.");
        patch.status = "review";
        patch.consolidatedBy = who.uid;
        patch.consolidatedAtMs = clock();
        break;
      case "recordReturn":
      case "recordApprove":
        requireState(record.status === "review", "Only submitted records may be reviewed.");
        if (record.kind === "officer") patch.councilAuthorization = await personalReview(tx, who, record, "officer-accomplishment");
        else allow(who.position === ROLES.president);
        patch.status = data.command === "recordApprove" ? "approved" : "returned";
        patch.reviewedBy = who.uid;
        patch.reviewedAtMs = clock();
        if (patch.status === "approved") patch.approvedAtMs = clock();
        else patch.returnReason = text(data.reason, "return reason", 1500);
        break;
      case "recordPublish":
        allow(who.position === ROLES.pio);
        requireState(["council", "document"].includes(record.kind), "Individual officer accomplishments end at approval.");
        requireState(record.status === "approved", "Only approved records may be published.");
        patch.status = "published";
        patch.publishedBy = who.uid;
        patch.publishedAtMs = clock();
        patch.disclosure = publicRecord({ ...record, ...patch });
        break;
      default:
        fail("invalid-argument", "Unknown governance record action.");
    }
    tx.update(reference, patch);
    audit(tx, who, record.id, data.command, {
      ...(patch.returnReason ? { reason: patch.returnReason } : {}),
      ...(patch.councilAuthorization ? { councilAuthorization: patch.councilAuthorization } : {}),
    });
    return { id: record.id, status: patch.status };
  }
  return { update, readAttachment };
}

async function attributableActivity(db, who) {
  const entries = await queryRows(db.collection("officer_records").where("assignmentId", "==", who.assignmentId));
  const unique = new Map();
  for (const row of entries) {
    if (row.officerUid !== who.uid || !eligibleHistory(row)) continue;
    const key = `${row.module}/${row.action}/${row.recordId}`;
    if (!unique.has(key)) unique.set(key, {
      id: row.id, title: row.module === "Complaints" ? "" : row.recordTitle || "",
      module: row.module, action: row.action, atMs: row.createdAtMs,
    });
  }
  return [...unique.values()].sort((a, b) => b.atMs - a.atMs);
}
module.exports = { readUpload, recordMutations, attributableActivity, activityChoices, publicRecord };
