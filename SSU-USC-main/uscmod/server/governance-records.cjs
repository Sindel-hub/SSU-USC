"use strict";
const { createHash } = require("node:crypto");
const { allow, requireState, fail, date, select, safeUrl, text, id, queryRows } = require("./governance-common.cjs");
const { PDFDocument, PDFName } = require("../vendor/pdf-lib/pdf-lib-1.17.1.min.js");

const KINDS = ["council", "document"];
const MAX_PDF_BYTES = 512 * 1024;

function documentActivityChoice(event, clock) {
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
    ...(record.kind === "council" ? { activity: record.activity } : {}),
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
    .filter(event => documentActivityChoice(event, clock))
    .map(event => ({ id: event.id, source: event.source, title: event.title, date: event.eventDate || event.archivedEventDate }))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
}
function councilActivityKey(record) {
  const activity = record.event || record.activity;
  return record.sourceKey || (activity?.id && activity?.source ? `council/${activity.source}/${activity.id}` : "");
}

async function completedCouncilActivities(db, clock) {
  const { completedActivity } = await import("../shared/consolidated-reporting-model.mjs");
  const now = clock();
  const [events, programs, records] = await Promise.all([
    ...["events", "programs"].map(source => queryRows(db.collection(source)
      .select("title", "status", "eventDate", "archivedEventDate", "completedAtMs", "completedAt"), 1000)),
    queryRows(db.collection("governance_records").where("kind", "==", "council").select("event", "activity.id", "activity.source", "sourceKey")),
  ]);
  const used = new Set(records.map(councilActivityKey));
  return [["events", events], ["programs", programs]].flatMap(([source, rows]) => rows.flatMap(row => {
    const completion = completedActivity(row, now);
    return completion && !used.has(`council/${source}/${row.id}`)
      ? [{ id: row.id, source, title: row.title, date: row.eventDate || row.archivedEventDate, completedAt: completion.date }] : [];
  })).sort((a, b) => b.completedAt - a.completedAt || a.id.localeCompare(b.id));
}

function recordMutations({ db, clock }, { ref, get, audit }, { ROLES, DOCUMENT_CATEGORIES }) {
  async function linkedActivity(tx, input, completed = false) {
    if (!input) return null;
    const source = select(input.source, ["events", "programs"], "Choose an event or program.");
    const event = await get(tx, ref(source, input.id));
    if (completed) {
      const { completedActivity } = await import("../shared/consolidated-reporting-model.mjs");
      requireState(completedActivity(event, clock()), "Choose an event or program that has been officially completed.");
    }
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
    allow(KINDS.includes(record.kind) && canRead(who, record), "This attachment is private.");
    const file = await get(tx, ref("governance_files", record.id));
    return { filename: file.filename, base64: file.base64 };
  }

  async function save(tx, who, data, upload) {
    const kind = select(data.kind, KINDS, "Choose a governance record type.");
    allow(who.position === ROLES.secretary);
    const related = await linkedActivity(tx, data.event, kind === "council" && !data.id);
    if (kind === "council") requireState(related, "Select the source event or program.");
    const unique = kind === "council" ? `council/${related.source}/${related.id}` : "";
    const operationId = id(data.operationId);
    const recordId = data.id ? id(data.id) : unique ? createHash("sha256").update(unique).digest("hex") : operationId;
    const reference = ref("governance_records", recordId);
    const existing = (await tx.get(reference)).data();
    if (existing && !data.id) {
      if (existing.ownerUid === who.uid && existing.creationOperationId === operationId) return { id: recordId };
      fail("already-exists", "An accomplishment report already exists for this source. Open the existing record from Council Accomplishments.");
    }
    if (data.id) {
      requireState(existing && existing.kind === kind && ["draft", "returned"].includes(existing.status), "Only drafts and returned records may be edited.");
      allow(existing.term === who.term);
      requireState((kind === "council" ? councilActivityKey(existing) : existing.sourceKey || "") === unique,
        "A referenced activity cannot be changed on an existing report.");
    }
    if (kind === "council" && !existing) {
      // Older records may use a different document ID. The canonical ID above
      // still serializes concurrent creates for the same source.
      const records = db.collection("governance_records");
      const matching = await Promise.all([
        tx.get(records.where("sourceKey", "==", unique)),
        tx.get(records.where("event.id", "==", related.id)),
        tx.get(records.where("activity.id", "==", related.id)),
      ]);
      if (matching.some(({ docs }) => docs.some(doc => doc.data().kind === "council" && councilActivityKey(doc.data()) === unique))) {
        fail("already-exists", "An accomplishment report already exists for this source. Open the existing record from Council Accomplishments.");
      }
    }
    const meeting = data.meetingId && kind === "document" ? await get(tx, ref("governance_meetings", data.meetingId)) : null;
    if (meeting) allow(meeting.term === who.term);
    const category = kind === "document"
      ? select(data.category, DOCUMENT_CATEGORIES, "Choose a non-financial document category.")
      : text(data.category, "activity category", 120, true);
    if (related && meeting) fail("invalid-argument", "Choose one related event, program or meeting.");
    const newRecord = {
      kind, term: who.term, status: "draft", sourceKey: unique, title: kind === "council"
        ? text(related.title, "activity title", 160) : text(data.title, "record title", 160),
      date: kind === "council" ? date(related.eventDate || related.archivedEventDate) : date(data.date),
      category, reference: text(data.reference, "reference", 120, true),
      publicDescription: kind === "council"
        ? String(related.description || "").slice(0, 2500) : text(data.description, "description for disclosure", 2500),
      outcome: kind === "document" ? "" : text(data.outcome, "actual outcome", 2500),
      event: related ? { id: related.id, source: related.source } : null,
      meetingId: meeting?.id || null, related: meeting?.title || related?.title || "",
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
    allow(KINDS.includes(record.kind) && record.term === who.term);
    const patch = {};
    switch (data.command) {
      case "recordSubmit":
        allow(who.position === ROLES.secretary);
        requireState(["draft", "returned"].includes(record.status), "Only drafts and returned records can be submitted.");
        if (record.kind === "council") {
          patch.activity = await activitySnapshot(tx, await linkedActivity(tx, record.event, true));
          patch.publicDescription = patch.activity.description.slice(0, 2500);
        }
        patch.status = "review";
        patch.submittedBy = who.uid;
        patch.submittedAtMs = clock();
        break;
      case "recordReturn":
      case "recordApprove":
        requireState(record.status === "review", "Only submitted records may be reviewed.");
        allow(who.position === ROLES.president);
        patch.status = data.command === "recordApprove" ? "approved" : "returned";
        patch.reviewedBy = who.uid;
        patch.reviewedAtMs = clock();
        if (patch.status === "approved") patch.approvedAtMs = clock();
        else patch.returnReason = text(data.reason, "return reason", 1500);
        break;
      case "recordPublish":
        allow(who.position === ROLES.pio);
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
    });
    return { id: record.id, status: patch.status };
  }
  return { update, readAttachment };
}

module.exports = { readUpload, recordMutations, activityChoices, completedCouncilActivities, publicRecord };
