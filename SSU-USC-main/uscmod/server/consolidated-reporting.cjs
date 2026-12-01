"use strict";

const { createHash } = require("node:crypto");
const { attendanceReporting } = require("./governance-attendance.cjs");
const { ServiceError } = require("./settings.cjs");
const load = () => Promise.all([
  import("../shared/consolidated-reporting-model.mjs"),
  import("../shared/reporting-model.mjs"),
  import("../shared/event-participation-model.mjs"),
  import("../shared/governance-model.mjs"),
  import("../shared/officer-permissions.js"),
]);
const fail = (code, message) => { throw new ServiceError(code, message); };
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const day = 86400000;
const permittedFields = ["type", "period", "month", "from", "until", "source", "activity", "college", "program", "yearLevel", "section", "complaintStatus", "council"];
const parts = ["council", "officer", "document", "meetings", "announcements", "surveys"];
const safeText = (value, length = 200) => typeof value === "string" ? value.slice(0, length) : "";
const knownId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

async function bounded(query, fields, maximum) {
  const rows = [];
  let cursor;
  do {
    let page = query.orderBy("__name__").select(...fields).limit(Math.min(150, maximum + 1 - rows.length));
    if (cursor) page = page.startAfter(cursor);
    const limit = Math.min(150, maximum + 1 - rows.length);
    const { docs } = await page.get();
    rows.push(...docs.map(doc => ({ ...doc.data(), id: doc.id })));
    if (rows.length > maximum) fail("resource-exhausted", "This reporting scope exceeds its read limit. Select a shorter period or one activity.");
    cursor = docs.length === limit ? docs.at(-1) : null;
  } while (cursor);
  return rows;
}
const range = (query, field, start, end) => query.where(field, ">=", start).where(field, "<", end).orderBy(field);

function createConsolidatedReportingHandler({ db, requireActiveRole, history, clock = Date.now }) {
  return async function consolidatedReport(request) {
    const [model, reporting, eventModel, governance, permissionModel] = await load();
    const profile = await requireActiveRole(request, ["officer", "admin"], { useOfficerProfile: true });
    const admin = profile.role === "admin" && request.auth.token.role === "admin";
    const permissions = permissionModel.effectiveOfficerPermissions(profile, { legacyFullAccess: false });
    const actor = request.auth.uid;
    const assignment = admin ? null : await db.runTransaction(tx => history.context(tx, request));
    const has = key => admin || (permissions.includes(key) && (!Array.isArray(assignment?.permissions) || assignment.permissions.includes(key)));
    if (!has("dashboard.view")) fail("permission-denied", "Officer dashboard access is required.");
    const role = assignment?.position || profile.officePosition;
    const manager = admin || (assignment && [governance.ROLES.president, governance.ROLES.secretary].includes(role));
    const president = admin || role === governance.ROLES.president;
    const representative = [governance.ROLES.representative, "Department Representative"].includes(role);
    const representativeDepartment = representative
      ? safeText(assignment?.department || profile.representedDepartment) : "";
    const complaints = role !== governance.ROLES.pio &&
      (!representative || Boolean(representativeDepartment)) &&
      (role !== governance.ROLES.secretary || profile.officerPermissionSource === "custom") &&
      (has("complaints.view") || has("complaints.review"));
    const canExport = has("reports.generate") && Boolean(admin || assignment);
    const scope = {
      actor, role, assignment: assignment?.assignmentId || "", term: assignment?.administration || "",
      participation: true, complaints, representativeDepartment,
      complaintDetails: complaints && president && has("complaints.review"),
      complaintExport: complaints && has("complaints.report"),
      eventsDetails: president && has("events.manage"),
      programsDetails: president && has("programs.manage"),
      governance: has("organization.view") && Boolean(admin || assignment),
      internalGovernance: Boolean(manager) && has("organization.view"),
      surveys: has("bulletin.manage"),
      canExport,
    };
    const scopeHash = digest(scope);
    const data = request.data || {};
    const action = data.action || "preview";
    const reports = db.collection("reporting_consolidated").doc(actor).collection("versions");
    if (action === "capabilities") return { canExport, canFinalize: Boolean(president && canExport) };
    if (action === "history") {
      const historyPage = await reports.orderBy("generatedAt", "desc").limit(50).get();
      return { rows: historyPage.docs.flatMap(row => {
        const saved = row.data();
        return saved.scopeHash === scopeHash ? [{ id: row.id, ...saved.metadata }] : [];
      }) };
    }
    if (action === "download") {
      if (!canExport || !knownId(data.id)) fail("permission-denied", "Report download is not available.");
      const saved = (await reports.doc(data.id).get()).data();
      if (!saved || saved.scopeHash !== scopeHash) fail("permission-denied", "This report is outside your current authorization scope.");
      return { report: saved.report, metadata: saved.metadata };
    }
    if (!["preview", "save"].includes(action)) fail("invalid-argument", "Select a report action.");
    const input = data.filters || {};
    if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key =>
      !permittedFields.includes(key) || typeof input[key] !== "string" || input[key].length > 200)) fail("invalid-argument", "Invalid report filters.");
    const type = input.type || "general";
    if (!model.REPORT_TYPES.includes(type) || !["", "events", "programs"].includes(input.source || "") ||
      (input.activity && (!input.source || !knownId(input.activity))) ||
      (input.complaintStatus && !reporting.COMPLAINT_STATUSES.includes(input.complaintStatus)) ||
      (input.council && !parts.includes(input.council))) fail("invalid-argument", "Invalid report filters.");
    const enabled = {
      participation: ["general", "participation"].includes(type),
      complaints: scope.complaints && ["general", "complaints"].includes(type),
      council: scope.governance && ["general", "council"].includes(type),
    };
    if (!Object.values(enabled).some(Boolean)) fail("permission-denied", "This report is restricted.");
    if (action === "save" && (!canExport ||
      (type === "general" && (!president && role !== governance.ROLES.secretary)) ||
      (type === "general" && (!enabled.complaints || !enabled.council || !scope.complaintExport || !scope.internalGovernance)) ||
      (enabled.complaints && !scope.complaintExport))) fail("permission-denied", "Export access is required for every included dataset.");
    const now = clock();
    const filter = Object.fromEntries(permittedFields.map(key => [key, input[key] || ""]));
    filter.type = type;
    filter.period ||= "monthly";
    filter.month = filter.period === "monthly" ? filter.month || model.manilaDate(now).slice(0, 7) : "";
    if (filter.period !== "custom") filter.from = filter.until = "";
    let window;
    const academicSettings = (await db.doc("enrollment_settings/current").get()).data();
    if (filter.period === "monthly") window = model.monthPeriod(filter.month);
    else if (filter.period === "custom") window = { start: model.midnight(filter.from), end: model.midnight(filter.until) };
    else if (filter.period === "term" && assignment) {
      window = { start: assignment.startsAtMs, end: assignment.actualEndsAtMs || model.midnight(model.manilaDate(now)) + day };
    } else if (["annual", "semester"].includes(filter.period)) {
      const calendar = academicSettings;
      const prefix = filter.period === "annual" ? "academicYear" : "semester";
      window = calendar && { start: model.midnight(calendar[prefix + "StartDate"]), end: model.midnight(calendar[prefix + "EndDate"]) };
    }
    if (!window || !Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) ||
      window.start >= window.end || window.end - window.start > 370 * day || window.start > now) {
      fail("invalid-argument", "Select a valid period of up to one year. Academic reports require configured calendar dates. Use a custom range if dates are unavailable.");
    }
    const { start, end } = window;
    const cutoff = Math.min(now, end);
    const observedEnd = Math.min(end, now + 1);
    const startDate = model.manilaDate(start);
    const endDate = model.manilaDate(observedEnd - 1);
    const limits = [];
    let incomplete = false;
    const limitation = (message, pending = false) => { limits.push(message); incomplete ||= pending; };
    const rangeDay = (query, key) => query.where(key, ">=", startDate).where(key, "<=", endDate).orderBy(key);
    const inRange = (value, from = start, until = observedEnd) => value >= from && value < until;
    const periodDay = value => model.midnight(value) || 0;
    const stamp = value => eventModel.milliseconds(value) || 0;
    const result = { filters: filter, start, end, cutoff, organization: "Samar State University · University Student Council",
      councilTerm: scope.term || "Not recorded", academicYear: academicSettings?.academicYear &&
        model.midnight(academicSettings.academicYearStartDate) !== null && start >= model.midnight(academicSettings.academicYearStartDate) &&
        model.midnight(academicSettings.academicYearEndDate) !== null && end <= model.midnight(academicSettings.academicYearEndDate)
        ? safeText(academicSettings.academicYear) : "", generatedBy: safeText(profile.fullName || profile.displayName), role: safeText(role), limits };
    const trend = model.monthsBetween(start, Math.max(start + 1, observedEnd));
    const unavailable = async (name, read) => {
      try { return await read(); }
      catch (error) {
        if (error instanceof ServiceError && error.code !== "resource-exhausted") throw error;
        limitation(error?.code === "resource-exhausted" ? `${name} exceeds its read limit. Narrow the reporting scope.` :
          `${name} could not be retrieved. Its figures are unavailable.`, true);
        return null;
      }
    };

    if (enabled.participation) result.participation = await unavailable("Events & Participation", async () => {
      const sources = filter.source ? [filter.source] : ["events", "programs"];
      const fields = ["title", "status", "eventDate", "archivedEventDate", "completedAtMs", "completedAt", "timeOutClosesAtMs",
        "registrationMode", "participationVersion", "registrationOpensAtMs", "registrationClosesAtMs"];
      let activities = [];
      for (const source of sources) {
        const collection = db.collection(source);
        const rows = filter.activity
          ? await bounded(collection.where("__name__", "==", filter.activity), fields, 1)
          : (await Promise.all([
            ...["eventDate", "archivedEventDate"].map(field => bounded(rangeDay(collection, field), fields, 150)),
            bounded(range(collection, "completedAtMs", start, observedEnd), fields, 150),
            bounded(range(collection, "completedAt", new Date(start), new Date(observedEnd)), fields, 150),
          ])).flat();
        activities.push(...[...new Map(rows.map(row => [row.id, row])).values()].map(row => ({ ...row, source })));
      }
      if (activities.length > 80) fail("resource-exhausted", "Narrow the report to no more than 80 activities.");
      const catalog = [];
      let rows = [], missingCompletion = 0;
      for (const event of activities) {
        if (!["Published", "Archived", "Completed", "Cancelled"].includes(event.status)) continue;
        const date = periodDay(event.eventDate || event.archivedEventDate);
        const completion = ["Completed", "Archived"].includes(event.status) ? stamp(event.completedAtMs || event.completedAt) : 0;
        if (!completion && date && inRange(date) && ["Completed", "Archived", "Published"].includes(event.status) && date + day <= cutoff) missingCompletion++;
        const association = completion || date;
        if (!inRange(association)) continue;
        catalog.push({ source: event.source, id: event.id, title: safeText(event.title), date: association, completion,
          status: completion && completion <= cutoff ? "Completed" : event.status === "Cancelled" ? "Cancelled" :
            date > cutoff ? "Scheduled" : stamp(event.timeOutClosesAtMs) > cutoff ? "Ongoing" : "Completion unverified" });
        if (event.status === "Cancelled") continue;
        const registrations = await bounded(db.collection(event.source).doc(event.id).collection("registrations"),
          ["uid", "studentUid", "academicSnapshot", "studentId", "fullName", "college", "department", "program", "yearLevel", "section",
            "registeredAtMs", "registeredAt", "timeInAtMs", "timeOutAtMs", "attendanceClosesAtMs", "schemaVersion"], 1600);
        if (rows.length + registrations.length > 6500) fail("resource-exhausted", "Narrow the scope to at most 6,500 registration records.");
        const sourceRows = reporting.attendanceRows(event, [], registrations.map(row => ({
          ...row, uid: row.id, studentUid: row.id,
          timeInAtMs: row.timeInAtMs != null && row.timeInAtMs <= cutoff ? row.timeInAtMs : null,
          timeOutAtMs: row.timeOutAtMs != null && row.timeOutAtMs <= cutoff ? row.timeOutAtMs : null,
        })).filter(row => stamp(row.registeredAtMs || row.registeredAt) && stamp(row.registeredAtMs || row.registeredAt) <= cutoff), cutoff, false);
        if (registrations.some(row => !stamp(row.registeredAtMs || row.registeredAt))) limitation("Undated registration records are excluded from historical cutoffs.", true);
        rows.push(...sourceRows.filter(row => model.ACADEMIC_LEVELS.every(field => !filter[field] || row[field] === filter[field]))
          .map(row => ({ ...row, date: association, status: row.status === "Completed" && row.timeInAtMs == null ? "Incomplete" : row.status })));
      }
      if (missingCompletion) limitation("Some activities have elapsed schedules without a recorded completion date. They are excluded from conducted totals.", true);
      const conducted = (source, from, until) => catalog.filter(item => item.source === source && item.completion && inRange(item.completion, from, until)).length;
      const totals = { events: conducted("events", start, observedEnd), programs: conducted("programs", start, observedEnd), ...model.participationTotals(rows) };
      if (totals.pending || rows.some(item => item.status === "Checked In")) limitation("Some student attendance records are still provisional.", true);
      const groups = Object.fromEntries(model.ACADEMIC_LEVELS.map(field => [field, model.participationGroups(rows, field)]));
      const details = rows.filter(row => scope[row.source + "Details"]).map(row => ({
        studentId: safeText(row.studentId, 75), name: safeText(row.fullName), source: row.source, college: safeText(row.college), program: safeText(row.program),
        yearLevel: safeText(row.yearLevel), section: safeText(row.section), activity: safeText(row.eventTitle),
        registration: "Registered", timeIn: row.timeInAtMs, timeOut: row.timeOutAtMs, status: row.status,
      }));
      if (details.length < rows.length) limitation("Individual attendance is restricted for part or all of this scope.");
      return { totals, groups, details, catalog, trend: trend.map(({ month, start: from, end: until }) => ({
        month, events: conducted("events", from, until), programs: conducted("programs", from, until),
        ...model.participationTotals(rows.filter(row => inRange(row.date, from, until))),
      })) };
    }); else if (type === "general") limitation("Events & Participation is restricted.");

    if (enabled.complaints) result.complaints = await unavailable("Complaints & Feedback", async () => {
      const collection = db.collection("complaints");
      const cases = scope.representativeDepartment ? collection.where("studentDepartment", "==", scope.representativeDepartment) : collection;
      const [source, logs] = await Promise.all([
        bounded(cases.where("createdAt", "<", new Date(observedEnd)).orderBy("createdAt"),
          ["createdAt", "status", "studentDepartment", "department", "updatedAt"], 2200),
        bounded(db.collection("officer_records").where("module", "==", "Complaints").where("createdAtMs", "<=", now).orderBy("createdAtMs"),
          ["action", "status", "recordId", "createdAtMs", "previousStatus"], 3000),
      ]);
      const rows = source.map(row => ({ id: row.id, created: stamp(row.createdAt), status: row.status || "Submitted",
        department: safeText(row.studentDepartment || row.department) || "Not recorded", updated: stamp(row.updatedAt) }))
        .filter(row => !filter.college || row.department === filter.college);
      const transitions = logs.filter(row => ["Status updated", "Resolved"].includes(row.action))
        .map(row => ({ id: row.recordId, at: row.createdAtMs, to: row.status, from: row.previousStatus }));
      const balance = (from, until) => model.complaintBalance(rows, transitions, { start: from, end: until, cutoff: now });
      const { totals, counts, rows: atCutoff } = balance(start, observedEnd);
      if (totals.unknownHistory) limitation("Complaint histories are incomplete. Status totals, transitions, and unresolved balances are unavailable. Detail rows only show verifiable cases.", true);
      const byDepartment = new Map();
      for (const row of atCutoff.filter(row => !filter.complaintStatus || row.status === filter.complaintStatus)) {
        const key = row.department + "::" + row.status;
        if (!byDepartment.has(key)) byDepartment.set(key, { department: row.department, status: row.status, count: 0 });
        byDepartment.get(key).count++;
      }
      if (!scope.complaintDetails) limitation("Individual complaint records are restricted.");
      return { totals, counts, departments: [...byDepartment.values()], details: scope.complaintDetails ? atCutoff
        .filter(row => !filter.complaintStatus || row.status === filter.complaintStatus) : [],
        trend: trend.map(({ month, start: from, end: until }) => ({ month, ...balance(from, until).totals })) };
    }); else if (type === "general") limitation("Complaints & Feedback is restricted.");

    if (enabled.council) result.council = await unavailable("Student Council Activities", async () => {
      const include = part => !filter.council || filter.council === part;
      const term = query => scope.term ? query.where("term", "==", scope.term) : query;
      const recordFields = ["kind", "title", "date", "category", "outcome", "status", "term", "approvedAtMs", "publishedAtMs",
        "ownerUid", "ownerName", "ownerPosition", "assignmentId", "reference", "publicDescription", "related"];
      let records = [], meetings = [], officers = [], own = [], publications = [], announcements = [], surveys = [];
      if (["council", "officer", "document"].some(include)) {
        const source = term(db.collection("governance_records"));
        records = (await Promise.all([
          bounded(rangeDay(source, "date"), recordFields, 500),
          bounded(range(source, "publishedAtMs", start, observedEnd), recordFields, 500),
        ])).flat();
        records = [...new Map(records.map(row => [row.id, row])).values()];
        if (scope.internalGovernance && records.some(row => row.status === "review" && include(row.kind))) limitation("Some council records are awaiting approval.", true);
        const visibleRecord = row => {
          if (row.status === "published" && row.publishedAtMs <= now) return true;
          if (row.status !== "approved" || !(row.approvedAtMs <= now)) return false;
          return scope.internalGovernance || role === governance.ROLES.pio ||
            (representative && row.kind === "officer" && row.ownerUid === actor && row.assignmentId === scope.assignment);
        };
        records = records.filter(row => include(row.kind) && visibleRecord(row))
          .map(row => ({ kind: row.kind, date: row.kind === "document" && row.publishedAtMs ? row.publishedAtMs : periodDay(row.date),
            basis: row.kind === "document" && row.publishedAtMs ? "Publication" : row.kind === "document" ? "Issuance" : "Activity",
            title: safeText(row.title), category: safeText(row.category), status: row.status, term: safeText(row.term),
            reference: safeText(row.kind === "document" ? row.reference : ""),
            description: safeText(row.publicDescription, 500), related: safeText(row.related), outcome: safeText(row.outcome, 500),
            officer: row.kind === "officer" ? safeText(row.ownerName) : "", position: row.kind === "officer" ? safeText(row.ownerPosition) : "" }))
          .filter(row => inRange(row.date));
      }
      if (include("meetings") && scope.internalGovernance) {
        const raw = await bounded(rangeDay(term(db.collection("governance_meetings")), "date"),
          ["date", "title", "status", "approvedAtMs", "roster", "term", "meetingType", "startsAtMs"], 250);
        const sessions = await attendanceReporting({ db, clock }, {}, governance).withHistoricalEligibility(raw);
        if (sessions.some(row => row.status !== "cancelled" && row.status !== "scheduled" && !governance.isFinalized(row))) limitation("Some meeting attendance is awaiting approval.", true);
        const finalized = sessions.filter(row => row.approvedAtMs <= now && inRange(periodDay(row.date)) && governance.isFinalized(row));
        officers = governance.attendanceTotals(finalized).officers;
        meetings = finalized.map(row => ({
          title: safeText(row.title), date: periodDay(row.date), term: safeText(row.term),
          ...governance.attendanceCounts(governance.requiredRoster(row)),
        })).filter(row => inRange(row.date));
      } else if (include("meetings") && scope.term) {
        const months = await bounded(db.collection("governance_attendance_months").where("term", "==", scope.term)
          .where("month", ">=", startDate.slice(0, 7)).where("month", "<=", endDate.slice(0, 7)).orderBy("month"),
          ["month", "hasPublication", "publishedVersion"], 14);
        for (const month of months) {
          if (!month.hasPublication || !Number.isSafeInteger(month.publishedVersion)) continue;
          const saved = (await db.doc(`governance_attendance_months/${month.id}/publications/${month.publishedVersion}`).get()).data();
          if (!saved || saved.publishedAtMs > now) continue;
          publications.push({ month: month.month, version: month.publishedVersion, ...governance.combineAttendance(saved.officers || []) });
        }
        if (representative) {
          const sessions = await bounded(rangeDay(term(db.collection("governance_meetings"))
            .where("requiredUids", "array-contains", actor), "date"),
            ["date", "title", "status", "approvedAtMs", "roster", "startsAtMs", "term"], 150);
          const historical = await attendanceReporting({ db, clock }, {}, governance).withHistoricalEligibility(sessions);
          own = historical.filter(row => row.approvedAtMs <= now && governance.isFinalized(row) && inRange(periodDay(row.date)))
            .flatMap(row => governance.requiredRoster(row).filter(entry => entry.uid === actor && entry.assignmentId === scope.assignment)
              .map(entry => ({ title: safeText(row.title), date: periodDay(row.date), status: entry.status })));
        }
        limitation("Internal council attendance is restricted. Published attendance is shown in full-month versions.");
      } else if (include("meetings")) limitation("Internal officer attendance is restricted.");
      if (include("announcements")) {
        const posts = await bounded(range(db.collection("announcement_drafts"), "publishedAtMs", start, observedEnd), ["content.title", "content.category", "publishedAtMs", "status"], 500);
        announcements = posts.filter(row => row.status === "published").map(row => ({
          title: safeText(row.content?.title), category: safeText(row.content?.category), date: row.publishedAtMs,
        }));
        limitation("Announcement figures use dated publication workflow records. Earlier publications may be missing.");
      }
      if (include("surveys") && scope.surveys) {
        const audits = await bounded(range(db.collection("officer_records").where("module", "==", "Needs Assessment"),
          "createdAtMs", start, observedEnd), ["createdAtMs", "action", "recordId"], 500);
        const closed = new Map();
        for (const row of audits) {
          if (row.action === "Survey close" && knownId(row.recordId) && !closed.has(row.recordId)) closed.set(row.recordId, row.createdAtMs);
        }
        if (closed.size) {
          const source = await db.getAll(...[...closed.keys()].map(id => db.collection("needs_assessment_surveys").doc(id)),
            { fieldMask: ["title", "responseCount"] });
          surveys = source.map(doc => ({ title: safeText(doc.data()?.title) || "Survey title unavailable",
            date: closed.get(doc.id), basis: "Recorded close",
            responses: Number.isSafeInteger(doc.data()?.responseCount) && doc.data().responseCount >= 0 ? doc.data().responseCount : null }));
        }
        limitation("Needs Assessment includes recorded closing actions. Surveys with only a scheduled close are excluded. Response contents are excluded.");
      } else if (include("surveys")) limitation("Needs Assessment is restricted.");
      const totals = (from, until) => {
        const periodRows = items => items.filter(row => inRange(row.date, from, until));
        const selected = periodRows(meetings), recordRows = periodRows(records);
        return { meetings: scope.internalGovernance && include("meetings") ? selected.length : null,
          attendance: scope.internalGovernance && include("meetings") ? governance.combineAttendance(selected) : null,
          council: include("council") ? recordRows.filter(row => row.kind === "council").length : null,
          officer: include("officer") ? recordRows.filter(row => row.kind === "officer").length : null,
          documents: include("document") ? recordRows.filter(row => row.kind === "document").length : null,
          announcements: include("announcements") ? periodRows(announcements).length : null,
          surveys: scope.surveys && include("surveys") ? periodRows(surveys).length : null };
      };
      return { totals: totals(start, observedEnd), records, meetings, officers, own, publications, announcements, surveys,
        trend: trend.map(({ month, start: from, end: until }) => ({ month, ...totals(from, until) })) };
    }); else if (type === "general") limitation("Student Council Activities is restricted.");

    const snapshot = JSON.parse(JSON.stringify(result));
    const key = digest([scopeHash, filter, start, end]);
    const signature = digest({ ...snapshot, cutoff: null });
    const canSave = canExport && Boolean(result.participation || result.complaints || result.council) && (type !== "general" || ((president || role === governance.ROLES.secretary) &&
      enabled.complaints && enabled.council && scope.complaintExport && scope.internalGovernance)) &&
      (!enabled.complaints || scope.complaintExport);
    const canFinalize = canSave && president && end <= now && !incomplete;
    const manifest = db.collection("reporting_consolidated").doc(actor).collection("scopes").doc(key);
    const previous = (await manifest.get()).data();
    const changed = previous?.finalized === true && previous.signature !== signature;
    if (action === "preview") return { report: type === "general" ? { ...snapshot,
      ...(snapshot.participation ? { participation: { ...snapshot.participation, details: [] } } : {}),
      ...(snapshot.complaints ? { complaints: { ...snapshot.complaints, details: [] } } : {}) } : snapshot, signature, canSave, canFinalize,
      reportStatus: changed ? "Revision Required" : previous?.finalized ? "Finalized" : "Preliminary" };

    if (!canSave) fail("failed-precondition", "There is no report available to generate for this scope.");
    if (signature !== data.signature) fail("failed-precondition", "The source data changed. Refresh the preview before generating a report.");
    const finalize = data.finalize === true;
    if (finalize && !canFinalize) fail("failed-precondition", "The reporting period is open, incomplete, or outside your finalization scope.");
    if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 750000)
      fail("resource-exhausted", "The snapshot is too large to archive. Narrow the reporting scope.");
    if (changed && finalize && (typeof data.reason !== "string" || !data.reason.trim() || data.reason.length > 240))
      fail("invalid-argument", "Enter a short reason for the revision.");
    return db.runTransaction(async tx => {
      const saved = (await tx.get(manifest)).data();
      if (saved?.signature === signature && (saved.finalized || !finalize)) return { id: saved.id, unchanged: true };
      if (saved?.finalized && !finalize) fail("failed-precondition", "Finalize a revision to replace this report.");
      if (saved?.id !== previous?.id) fail("failed-precondition", "Another version was generated. Refresh the report.");
      const version = (saved?.version || 0) + 1;
      const id = key + "-" + version;
      const status = finalize ? (saved?.finalized ? "Revised" : "Finalized") : "Preliminary";
      const metadata = { key, type, start, end, cutoff, generatedAt: now, generatedBy: snapshot.generatedBy,
        status, version, reason: finalize && saved?.finalized ? data.reason.trim() : "" };
      tx.create(reports.doc(id), { scopeHash, generatedAt: now, metadata, report: snapshot });
      tx.set(manifest, { id, signature, finalized: finalize, version });
      return { id, metadata };
    });
  };
}

module.exports = { createConsolidatedReportingHandler };
