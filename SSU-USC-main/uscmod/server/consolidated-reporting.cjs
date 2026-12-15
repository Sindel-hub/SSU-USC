"use strict";

const { createHash } = require("node:crypto");
const { attendanceReporting } = require("./governance-attendance.cjs");
const { ServiceError } = require("./settings.cjs");
const { registrationIdentities } = require("./reporting-registration-identity.cjs");
const load = () => Promise.all([
  import("../shared/consolidated-reporting-model.mjs"),
  import("../shared/reporting-model.mjs"),
  import("../shared/event-participation-model.mjs"),
  import("../shared/governance-model.mjs"),
  import("../shared/officer-permissions.js"),
]);
const fail = (code, message) => { throw new ServiceError(code, message); };
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Snapshot lists are sets of report rows. Query plan or pagination order
// changes must not force a revision of an otherwise equivalent report.
function canonicalDataset(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalDataset).sort().join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ":" + canonicalDataset(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
const day = 86400000;
const permittedFields = ["type", "period", "month", "from", "until", "source", "activity", "activities", "college", "program", "yearLevel", "section", "complaintStatus", "council"];
const parts = ["council", "document", "meetings", "announcements", "surveys"];
const safeText = (value, length = 200) => typeof value === "string" ? value.slice(0, length) : "";
const knownId = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

// Use only records tied to the authenticated account. Historical downloads
// return the saved attribution before reaching this lookup.
async function generatingOfficer(db, uid, profile, assignment) {
  const studentId = safeText(profile.studentId);
  const school = /^\d{1,64}$/.test(studentId)
    ? (await db.doc("school_accounts/" + studentId).get()).data() : null;
  const candidates = [];
  for (const record of [school?.uid === uid ? school : null, profile]) {
    if (!record) continue;
    candidates.push(record.fullName);
    if (record.firstName && record.lastName) {
      candidates.push([record.firstName, record.middleName, record.lastName, record.suffix]
        .map(part => safeText(part).trim()).filter(Boolean).join(" "));
    }
  }
  candidates.push(assignment?.officerName);
  return candidates.map(value => safeText(value).trim().replace(/\s+/g, " ")).find(name =>
    /\p{L}.*\s+.*\p{L}/u.test(name) && !name.includes("@") &&
    ![profile.username, uid, assignment?.position, "USC " + assignment?.position, "Unnamed officer", "Not recorded", "Unknown officer", "Test User", "Test Officer"]
      .some(alias => name.toLowerCase() === safeText(alias).trim().toLowerCase())) || "";
}

async function bounded(query, fields, maximum, include) {
  const rows = [];
  let cursor, scanned = 0;
  do {
    const limit = include ? 150 : Math.min(150, maximum + 1 - rows.length);
    let page = query.orderBy("__name__").select(...fields).limit(limit);
    if (cursor) page = page.startAfter(cursor);
    const { docs } = await page.get();
    scanned += docs.length;
    const batch = docs.map(doc => ({ ...doc.data(), id: doc.id }));
    rows.push(...(include ? batch.filter(include) : batch));
    if (rows.length > maximum || scanned > Math.max(maximum, 12000)) fail("resource-exhausted", "This reporting scope exceeds its read limit. Select a shorter period or one activity.");
    cursor = docs.length === limit ? docs.at(-1) : null;
  } while (cursor);
  return rows;
}
const missingIndex = error => (error?.code === 9 || error?.code === "failed-precondition") && /index/i.test(error.message);
async function indexed(read, fallback) {
  try { return await read(); }
  catch (error) {
    if (!missingIndex(error)) throw error;
    return fallback();
  }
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
    if (!admin && !assignment) fail("permission-denied", "An active officer assignment is required for reporting.");
    const has = key => admin || (permissions.includes(key) && assignment.permissions?.includes(key));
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
      (has("complaints.view") || has("complaints.review") || has("complaints.report"));
    const canExport = has("reports.generate");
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
    if (action === "capabilities") return { canExport, canFinalize: Boolean(president && canExport && (admin || assignment)) };
    if (action === "history") {
      if (!canExport) fail("permission-denied", "Report history is not available.");
      if (data.type !== undefined && !model.REPORT_TYPES.includes(data.type)) fail("invalid-argument", "Invalid report type.");
      const ordered = reports.orderBy("generatedAt", "desc");
      const rows = [];
      let cursor;
      do {
        const page = await (cursor ? ordered.startAfter(cursor) : ordered).limit(50).get();
        for (const row of page.docs) {
          const saved = row.data();
          if (saved.scopeHash === scopeHash && (!data.type || saved.metadata.type === data.type)) {
            rows.push({ id: row.id, ...saved.metadata });
          }
        }
        cursor = data.type && page.docs.length === 50 ? page.docs.at(-1) : null;
      } while (cursor && rows.length < 50);
      return { rows: rows.sort((a, b) => b.generatedAt - a.generatedAt || b.version - a.version).slice(0, 50) };
    }
    if (action === "download") {
      if (!canExport || !knownId(data.id)) fail("permission-denied", "Report download is not available.");
      const saved = (await reports.doc(data.id).get()).data();
      if (!saved || saved.scopeHash !== scopeHash) fail("permission-denied", "This report is outside your current authorization scope.");
      return { report: saved.report, metadata: saved.metadata };
    }
    function completedActivity(row, cutoff) {
      const status = safeText(row.status).trim().toLowerCase();
      if (!["published", "archived", "completed"].includes(status)) return null;
      const recorded = eventModel.milliseconds(row.completedAtMs || row.completedAt);
      const date = recorded || (status === "completed" && model.midnight(row.eventDate || row.archivedEventDate));
      return date && date <= cutoff ? { date, recorded: recorded || 0 } : null;
    }
    if (action === "activityCatalog") {
      const rows = await Promise.all(["events", "programs"].map(async source =>
        (await bounded(db.collection(source), ["title", "status", "eventDate", "archivedEventDate", "completedAtMs", "completedAt"], 1000)).flatMap(row => {
          const completion = completedActivity(row, clock());
          return completion ? [{ source, id: row.id, title: safeText(row.title), date: completion.date, conducted: true }] : [];
        })));
      return { rows: rows.flat().sort((a, b) => b.date - a.date) };
    }
    if (!["preview", "save"].includes(action)) fail("invalid-argument", "Select a report action.");
    const input = data.filters || {};
    if (typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key =>
      !permittedFields.includes(key) || typeof input[key] !== "string" || input[key].length > (key === "activities" ? 2800 : 200))) fail("invalid-argument", "Invalid report filters.");
    const type = input.type || "general";
    if (!model.REPORT_TYPES.includes(type) || !["", "events", "programs"].includes(input.source || "") ||
      (input.activity && (!input.source || !knownId(input.activity))) ||
      (input.complaintStatus && !reporting.COMPLAINT_STATUSES.includes(input.complaintStatus)) ||
      (input.council && !parts.includes(input.council))) fail("invalid-argument", "Invalid report filters.");
    const selectedActivities = [...new Set((input.activities || "").split(",").filter(Boolean))].sort();
    if (input.period === "activities" && (type !== "participation" || input.source || input.activity ||
      !selectedActivities.length || selectedActivities.length > 20 || selectedActivities.some(key => {
        const [source, id, ...extra] = key.split("/");
        return !["events", "programs"].includes(source) || !knownId(id) || extra.length;
      }))) fail("invalid-argument", "Select between one and twenty completed activities.");
    if ((input.activities && input.period !== "activities") ||
      (input.period === "current-term" && type !== "general") ||
      (input.period === "overall" && type === "general") ||
      (action === "save" && input.period === "overall" && type !== "complaints")) {
      fail("invalid-argument", "Select a reporting scope supported by this report.");
    }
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
    if (selectedActivities.length) filter.activities = selectedActivities.join(",");
    else delete filter.activities;
    filter.period ||= "monthly";
    filter.month = filter.period === "monthly" ? filter.month || model.manilaDate(now).slice(0, 7) : "";
    if (filter.period !== "custom") filter.from = filter.until = "";
    let window;
    let administration = scope.term;
    if (admin) {
      const active = await bounded(db.collection("officer_assignments").where("status", "==", "active"),
        ["administration", "startsAtMs", "actualEndsAtMs"], 300);
      const terms = [...new Set(active.filter(row => row.startsAtMs <= now &&
        (!row.actualEndsAtMs || row.actualEndsAtMs > now)).map(row => row.administration).filter(Boolean))];
      if (terms.length === 1) administration = terms[0];
    }
    const academicSettings = (await db.doc("enrollment_settings/current").get()).data();
    const overall = ["overall", "activities"].includes(filter.period);
    if (overall) window = { start: 0, end: Date.UTC(2100, 0, 1) };
    else if (filter.period === "current-term") {
      if (!administration) fail("failed-precondition", "The current council term could not be identified from active assignments.");
      const members = await bounded(db.collection("officer_assignments").where("administration", "==", administration), ["startsAtMs"], 300);
      const starts = [...members, ...(assignment ? [assignment] : [])]
        .map(row => row.startsAtMs).filter(value => Number.isSafeInteger(value) && value > 0 && value <= now);
      window = { start: Math.min(...starts), end: model.midnight(model.manilaDate(now)) + day, administration };
    }
    else if (filter.period === "monthly") window = model.monthPeriod(filter.month);
    else if (filter.period === "custom") window = { start: model.midnight(filter.from), end: model.midnight(filter.until) };
    else if (filter.period === "term" && assignment) {
      window = { start: assignment.startsAtMs, end: assignment.actualEndsAtMs || model.midnight(model.manilaDate(now)) + day };
    } else if (["annual", "semester"].includes(filter.period)) {
      const calendar = academicSettings;
      const prefix = filter.period === "annual" ? "academicYear" : "semester";
      window = calendar && { start: model.midnight(calendar[prefix + "StartDate"]), end: model.midnight(calendar[prefix + "EndDate"]) };
    }
    if (!window || !Number.isSafeInteger(window.start) || !Number.isSafeInteger(window.end) ||
      window.start >= window.end || (!overall && filter.period !== "current-term" && window.end - window.start > 370 * day) || window.start > now) {
      fail("invalid-argument", "Select a valid period of up to one year. Academic reports require configured calendar dates. Use a custom range if dates are unavailable.");
    }
    const { start, end } = window;
    const cutoff = Math.min(now, end);
    const observedEnd = Math.min(end, now + 1);
    const startDate = model.manilaDate(start);
    const endDate = model.manilaDate(observedEnd - 1);
    const limits = [];
    const dashboard = action === "preview" && data.dashboard === true ? { warnings: [] } : null;
    const validationIssues = [];
    const limitation = (message, pending = false) => {
      limits.push(message);
      if (pending) validationIssues.push(message);
      if (pending && dashboard) dashboard.warnings.push(message);
    };
    const rangeDay = (query, key) => query.where(key, ">=", startDate).where(key, "<=", endDate).orderBy(key);
    const inRange = (value, from = start, until = observedEnd) => value >= from && value < until;
    const periodDay = value => model.midnight(value) || 0;
    const stamp = value => eventModel.milliseconds(value) || 0;
    const audit = (name, fields, from, until, max) => {
      const source = db.collection("officer_records").where("module", "==", name);
      return indexed(() => bounded(range(source, "createdAtMs", from, until), fields, max),
        () => bounded(source, fields, max, row => inRange(row.createdAtMs, from, until)));
    };
    const officerName = await generatingOfficer(db, actor, profile, assignment);
    // Legacy office accounts may have only a username. Attribute the report
    // to the authenticated office without inventing a personal name.
    const office = admin ? "USC Administration" : role === governance.ROLES.president
      ? "Office of the USC President" : safeText(assignment.position);
    const result = { workbookVersion: 2, filters: filter, start, end, cutoff, organization: "Samar State University · University Student Council",
      councilTerm: administration || "Not recorded", academicYear: academicSettings?.academicYear &&
        model.midnight(academicSettings.academicYearStartDate) !== null && start >= model.midnight(academicSettings.academicYearStartDate) &&
        model.midnight(academicSettings.academicYearEndDate) !== null && end <= model.midnight(academicSettings.academicYearEndDate)
        ? safeText(academicSettings.academicYear) : "", generatedBy: officerName || office,
      role: admin ? "Administrator" : safeText(assignment.position), limits };
    const trend = overall ? [] : model.monthsBetween(start, Math.max(start + 1, observedEnd));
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
      const fields = ["title", "venue", "status", "eventDate", "archivedEventDate", "completedAtMs", "completedAt", "timeOutClosesAtMs", "timeInClosesAtMs",
        "registrationMode", "participationVersion", "registrationOpensAtMs", "registrationClosesAtMs", "startTime", "endTime"];
      let activities = [];
      for (const source of sources) {
        const collection = db.collection(source);
        const activityIds = selectedActivities.filter(key => key.startsWith(source + "/")).map(key => key.split("/")[1]);
        const rows = filter.period === "activities"
          ? (await Promise.all(activityIds.map(id => bounded(collection.where("__name__", "==", id), fields, 1)))).flat()
          : filter.activity
          ? await bounded(collection.where("__name__", "==", filter.activity), fields, 1)
          : (await Promise.all([
            ...["eventDate", "archivedEventDate"].map(field => bounded(
              filter.period === "overall" && type === "participation" ? collection.orderBy(field) : rangeDay(collection, field), fields, 150)),
            bounded(range(collection, "completedAtMs", start, observedEnd), fields, 150),
            bounded(range(collection, "completedAt", new Date(start), new Date(observedEnd)), fields, 150),
          ])).flat();
        activities.push(...[...new Map(rows.map(row => [row.id, row])).values()].map(row => ({ ...row, source })));
      }
      activities = activities.flatMap(row => {
        const completion = completedActivity(row, cutoff);
        return completion && inRange(completion.date) ? [{ row, ...completion }] : [];
      });
      if ((filter.activity && activities.length !== 1) ||
          (filter.period === "activities" && activities.length !== selectedActivities.length)) {
        fail("failed-precondition", "Select completed activities within the reporting period.");
      }
      if (activities.length > 80) fail("resource-exhausted", "Narrow the report to no more than 80 activities.");
      const catalog = [];
      const activityMetrics = dashboard ? [] : null;
      let finalizedAttendance = true;
      const academicRows = dashboard && type === "participation" && filter.period !== "activities" ? [] : null;
      const rows = [];
      for (const { row: event, date: association, recorded } of activities) {
        const basis = recorded ? "Recorded completion" : "Saved Completed status";
        const registrations = await bounded(db.collection(event.source).doc(event.id).collection("registrations"),
          ["uid", "studentUid", "academicSnapshot", "studentId", "fullName", "college", "department", "program", "yearLevel", "section",
            "registeredAtMs", "registeredAt", "timeInAtMs", "timeOutAtMs", "attendanceClosesAtMs", "schemaVersion"], 1600);
        if ((academicRows || rows).length + registrations.length > 6500) fail("resource-exhausted", "Narrow the scope to at most 6,500 registration records.");
        const dated = registrations.filter(row => {
          const at = stamp(row.registeredAtMs || row.registeredAt);
          return at > 0 && at < observedEnd;
        });
        const identified = await registrationIdentities(db, dated);
        const sourceRows = reporting.attendanceRows(event, [], identified.map(row => {
          const registered = stamp(row.registeredAtMs || row.registeredAt);
          const checkIn = stamp(row.timeInAtMs);
          const checkOut = stamp(row.timeOutAtMs);
          const timeInAtMs = checkIn >= registered && checkIn < observedEnd ? checkIn : null;
          const timeOutAtMs = timeInAtMs !== null && checkOut >= timeInAtMs && checkOut < observedEnd ? checkOut : null;
          return { ...row, timeInAtMs, timeOutAtMs };
        }), cutoff, false);
        catalog.push({ source: event.source, id: event.id, title: safeText(event.title), date: association,
          activityDate: periodDay(event.eventDate || event.archivedEventDate), venue: safeText(event.venue),
          completion: recorded, conducted: true, basis, status: "Completed" });
        if ([event.timeInClosesAtMs, event.timeOutClosesAtMs, ...dated.map(row => row.attendanceClosesAtMs)]
          .some(value => stamp(value) > cutoff) || sourceRows.some(row => ["Registered", "Checked In"].includes(row.status))) {
          finalizedAttendance = false;
          limitation("Some completed activities still have provisional attendance records.", true);
        }
        if (registrations.some(row => !stamp(row.registeredAtMs || row.registeredAt))) limitation("Undated registration records are excluded from historical cutoffs.", true);
        const normalized = sourceRows.map(row => ({
          ...row, date: association, status: row.status === "Completed" && row.timeInAtMs == null ? "Incomplete" : row.status,
        }));
        const selected = normalized.filter(row => model.ACADEMIC_LEVELS.every(field => !filter[field] || row[field] === filter[field]));
        if (academicRows) academicRows.push(...normalized);
        rows.push(...selected);
        const { registered, checkIns, completed, incomplete, absent } = model.participationTotals(selected);
        catalog.at(-1).counts = { registered, checkIns, completed, incomplete, absent };
        if (activityMetrics) activityMetrics.push({ source: event.source, id: event.id, ...model.participationTotals(academicRows ? normalized : selected) });
      }
      const conducted = (source, from, until) => catalog.filter(item => item.source === source && item.conducted && inRange(item.date, from, until)).length;
      const totals = { events: conducted("events", start, observedEnd), programs: conducted("programs", start, observedEnd), ...model.participationTotals(rows) };
      if (totals.unverifiedIdentities) limitation(
        `${totals.unverifiedIdentities} registration records have no verified account UID. Affected unique-student totals are unavailable.`, true);
      const groups = Object.fromEntries(model.ACADEMIC_LEVELS.map(field => [field, model.participationGroups(rows, field)]));
      const details = type === "general" ? [] : rows.filter(row => scope[row.source + "Details"]).map(row => ({
        studentId: safeText(row.studentId, 75), name: safeText(row.fullName), source: row.source, college: safeText(row.college), program: safeText(row.program),
        yearLevel: safeText(row.yearLevel), section: safeText(row.section), activity: safeText(row.eventTitle),
        registration: row.identityVerified ? "Registered" : "Registered · unverified UID", timeIn: row.timeInAtMs, timeOut: row.timeOutAtMs, status: row.status,
      }));
      if (type !== "general" && details.length < rows.length) limitation("Individual attendance is restricted for part or all of this scope.");
      // Additional aggregates are preview-only, separate from the archived dataset and signature.
      if (dashboard) dashboard.participation = {
        bySource: sources.map(source => ({ source, ...model.participationTotals((academicRows || rows).filter(row => row.source === source)) })),
        byActivity: activityMetrics,
        ...(academicRows ? { overview: { events: totals.events, programs: totals.programs, ...model.participationTotals(academicRows) }, academicGroups: Object.fromEntries(model.ACADEMIC_LEVELS.map((field, index) => [
          field, model.participationGroups(academicRows.filter(row => model.ACADEMIC_LEVELS.slice(0, index)
            .every(parent => !filter[parent] || row[parent] === filter[parent])), field),
        ])) } : {}),
      };
      return { totals, groups, details, catalog, finalizedAttendance,
        ...(type === "participation" && filter.period !== "overall" && {
          sections: model.participationSections(rows),
        }), trend: trend.map(({ month, start: from, end: until }) => ({
        month, events: conducted("events", from, until), programs: conducted("programs", from, until),
        ...model.participationTotals(rows.filter(row => inRange(row.date, from, until))),
      })) };
    }); else if (type === "general") limitation("Events & Participation is restricted.");

    if (enabled.complaints) result.complaints = await unavailable("Complaints & Feedback", async () => {
      const collection = db.collection("complaints");
      const includeDetails = scope.complaintDetails && type === "complaints";
      const cases = scope.representativeDepartment ? collection.where("studentDepartment", "==", scope.representativeDepartment) : collection;
      const fields = ["createdAt", "status", "college", "department", "studentCollege", "studentDepartment", "collegeDepartment", "updatedAt", "statusUpdatedAt", "statusUnchangedSinceSubmission", "resolvedAt",
        "resolutionOutcome", "assignedOfficerUid", "assignedTo", "category",
        ...(includeDetails ? ["thread"] : []),
        ...(includeDetails ? ["complaintRef", "subject", "details"] : [])];
      const current = observedEnd === now + 1;
      const source = current ? await bounded(cases, fields, 2200, row => overall || stamp(row.createdAt) <= now)
        : await indexed(() => bounded(cases.where("createdAt", "<", new Date(observedEnd)).orderBy("createdAt"), fields, 2200),
        () => bounded(cases, fields, 2200, row => stamp(row.createdAt) < observedEnd && stamp(row.createdAt) > 0));
      const rows = source.map(row => ({ id: row.id, created: reporting.complaintTimestamp(row.createdAt, now) || 0, status: row.status || "Submitted",
        department: reporting.complaintDepartment(row), reference: safeText(row.complaintRef, 160), subject: safeText(row.subject), description: safeText(row.details, 1000), updated: stamp(row.updatedAt),
        statusUpdated: stamp(row.statusUpdatedAt), statusUnchangedSinceSubmission: row.statusUnchangedSinceSubmission === true, resolvedAtMs: stamp(row.resolvedAt), resolutionOutcome: row.resolutionOutcome, assigned: Boolean(row.assignedOfficerUid || row.assignedTo),
        category: safeText(row.category), thread: row.thread }))
        .filter(row => (overall || !filter.college || row.department === filter.college) &&
          (filter.period !== "current-term" || row.created >= start));
      const byId = new Map(rows.map(row => [row.id, row]));
      function complaintExport(records, verified, transitions = []) {
        const categories = reporting.complaintBreakdown(records.map(row => byId.get(row.id)), "category")
          .map(({ label, count }) => ({ label, count }));
        const details = !includeDetails ? [] : records.map(row => {
          const source = byId.get(row.id);
          const resolved = row.resolutionVerified ?? reporting.complaintResolved(source);
          const detail = { id: row.id, reference: source.reference, subject: source.subject,
            department: source.department, category: source.category, received: source.created || null,
            status: reporting.complaintStatusKey(row.status), resolved };
          if (resolved) {
            const resolvedAt = current ? source.resolvedAtMs : Math.max(0, ...transitions
              .filter(t => t.id === row.id && t.to === "Resolved" && t.at < observedEnd).map(t => t.at));
            detail.resolvedAt = resolvedAt && resolvedAt < observedEnd ? resolvedAt : null;
            // Only dated official feedback, never attachments, identities or internal notes.
            detail.actions = (Array.isArray(source.thread) ? source.thread : [])
              .filter(entry => entry?.by === "Officer" && entry.kind === "feedback" &&
                stamp(entry.at) > 0 && stamp(entry.at) < observedEnd)
              .map(entry => safeText(entry.message, 4000)).filter(Boolean).join("\n");
            if (detail.actions.length > 32767) limitation("Documented actions exceed the Excel cell limit.", true);
          }
          return detail;
        });
        return { categories, verified, details };
      }
      if (overall || filter.period === "current-term") {
        const statusRows = rows.filter(row => !filter.complaintStatus || reporting.complaintStatusKey(row.status) === filter.complaintStatus);
        const selected = statusRows.filter(row => !filter.college || row.department === filter.college);
        const metrics = reporting.complaintMetrics(selected.map(row => ({ ...row, createdAtMs: row.created })), now);
        const groups = new Map();
        for (const row of statusRows) {
          const status = reporting.complaintStatusKey(row.status);
          const key = JSON.stringify([row.department, status]);
          const group = groups.get(key) || { department: row.department, status, count: 0 };
          group.count++;
          groups.set(key, group);
        }
        if (dashboard) {
          const complaintAnalytics = reporting.complaintAnalytics(rows.map(row => ({
            ...row, college: row.department, createdAtMs: row.created,
          })), { status: filter.complaintStatus, college: filter.college }, now);
          dashboard.complaints = { verifiedResolved: metrics.resolved, cutoffCases: metrics.total,
            departmentDenominator: complaintAnalytics.denominator,
            departmentRows: [...groups.values()].filter(row => !filter.college || row.department === filter.college),
            ...(type === "complaints" && scope.complaintDetails ? {
              recordDescriptions: Object.fromEntries(selected.filter(row => row.description).map(row => [row.id, row.description])),
            } : {}),
            categories: reporting.complaintBreakdown(selected, "category"),
            activity: reporting.complaintActivity(selected.map(row => ({ ...row, createdAtMs: row.created })), now) };
        }
        if (!scope.complaintDetails) limitation("Individual complaint records are restricted.");
        return { totals: { received: selected.length }, counts: metrics.counts,
          currentSummary: { total: metrics.total, verifiedResolutionRate: metrics.resolutionRate },
          snapshotOnly: true, departments: [...groups.values()].filter(row => !filter.college || row.department === filter.college), unverifiable: [], trend: [],
          ...complaintExport(selected, metrics.resolved) };
      }
      const logs = await unavailable("Complaint transition history", () => audit("Complaints",
        ["action", "status", "recordId", "createdAtMs", "previousStatus"], 0, now + 1, 3000));
      const legacy = await unavailable("Legacy complaint status history", () => bounded(
        db.collection("complaint_case_logs").where("createdAt", "<=", new Date(now)).orderBy("createdAt"),
        ["action", "complaintId", "statusBefore", "statusAfter", "createdAt"], 3000));
      const transitions = (logs || []).filter(row => ["Status updated", "Resolved"].includes(row.action))
        .map(row => ({ id: row.recordId, at: row.createdAtMs, to: row.status, from: row.previousStatus }));
      for (const row of legacy || []) {
        if (row.statusBefore && row.statusAfter && row.statusBefore !== row.statusAfter) transitions.push({
          id: row.complaintId, at: stamp(row.createdAt), from: row.statusBefore, to: row.statusAfter,
        });
      }
      const balance = (from, until) => model.complaintBalance(rows, transitions, { start: from, end: until, cutoff: now, historyComplete: logs !== null && legacy !== null });
      const { totals, counts, rows: atCutoff, unverifiable } = balance(start, observedEnd);
      // The operational module computes a current snapshot from complaint documents.
      // Closed historical periods use reconstructed statuses only.
      if (totals.unknownHistory) limitation(current
        ? "Complaint transition history is incomplete. The current complaint snapshot is available. Historical transitions and unresolved balances are unavailable."
        : "Complaint histories are incomplete. Case totals and department counts use submission records. Status totals, transitions, and unresolved balances require verifiable history.", true);

      const visible = (current ? rows : atCutoff).map(row => ({
        ...row, reference: byId.get(row.id)?.reference, subject: byId.get(row.id)?.subject,
        received: row.received ?? row.created,
      }));
      const selected = visible.filter(row => !filter.complaintStatus || reporting.complaintStatusKey(row.status) === filter.complaintStatus);
      const metrics = current ? reporting.complaintMetrics(selected.map(row => ({ ...row, createdAtMs: row.created })), now) : null;
      const currentSummary = metrics ? { total: metrics.total, verifiedResolutionRate: metrics.resolutionRate, assigned: metrics.assigned, unassigned: metrics.unassigned } : null;
      if (dashboard) {
        const snapshotRows = current ? rows : atCutoff;
        const verified = current || totals.unknownHistory === 0 && totals.ending != null;
        dashboard.complaints = {
          verifiedResolved: metrics?.resolved ?? (verified ? atCutoff.filter(row => row.resolutionVerified).length : null),
          cutoffCases: verified ? (metrics?.total ?? atCutoff.length) : null,
          openAtCutoff: verified ? snapshotRows.filter(row =>
            ["Submitted", "Under Review", "In Progress"].includes(reporting.complaintStatusKey(row.status))).length : null,
        };
      }
      // Submission dates and recorded departments do not depend on status history.
      const departmentCases = current || filter.complaintStatus ? selected : [
        ...selected, ...unverifiable.filter(row => row.received),
      ];
      const cutoffSummary = current ? null : {
        total: departmentCases.length,
        verifiedResolutionRate: totals.ending == null ? null :
          reporting.ratio(selected.filter(row => row.resolutionVerified).length, departmentCases.length),
      };
      const byDepartment = new Map();
      for (const row of departmentCases) {
        const status = row.status || "Unverified at cutoff";
        const key = row.department + "::" + status;
        if (!byDepartment.has(key)) byDepartment.set(key, { department: row.department, status, count: 0 });
        byDepartment.get(key).count++;
      }
      if (!scope.complaintDetails) limitation("Individual complaint records are restricted.");
      return { totals, counts: metrics?.counts || counts, currentSummary, ...(cutoffSummary && { cutoffSummary }),
        unverifiable: scope.complaintDetails ? unverifiable.map(row => ({ ...row, reference: byId.get(row.id)?.reference })) : [],
        departments: [...byDepartment.values()], ...complaintExport(departmentCases, metrics?.resolved ?? (totals.ending == null ? null : selected.filter(row => row.resolutionVerified).length), transitions),
        trend: trend.map(({ month, start: from, end: until }) => ({ month, ...balance(from, until).totals })) };
    }); else if (type === "general") limitation("Complaints & Feedback is restricted.");

    if (enabled.council) result.council = await unavailable("Student Council Activities", async () => {
      const include = part => !filter.council || filter.council === part;
      const administration = window.administration || scope.term;
      const term = query => administration ? query.where("term", "==", administration) : query;
      const byDate = (source, fields, max) => indexed(() => bounded(rangeDay(source, "date"), fields, max),
        () => bounded(source, fields, max, row => inRange(periodDay(row.date))));
      const recordFields = ["kind", "title", "date", "category", "outcome", "status", "term", "approvedAtMs", "publishedAtMs",
        "reference", "publicDescription", "related"];
      let records = [], meetings = [], officers = [], own = [], publications = [], announcements = [], surveys = [];
      if (["council", "document"].some(include)) {
        const source = term(db.collection("governance_records"));
        records = (await Promise.all([
          byDate(source, recordFields, 500),
          indexed(() => bounded(range(source, "publishedAtMs", start, observedEnd), recordFields, 500),
            () => bounded(source, recordFields, 500, row => inRange(row.publishedAtMs))),
        ])).flat();
        records = [...new Map(records.map(row => [row.id, row])).values()];
        records = records.filter(row => ["council", "document"].includes(row.kind));
        if (scope.internalGovernance && records.some(row => row.status === "review" && include(row.kind))) limitation("Some council records are awaiting approval.", true);
        const visibleRecord = row => {
          if (row.status === "published" && row.publishedAtMs <= now) return true;
          if (row.status !== "approved" || !(row.approvedAtMs <= now)) return false;
          return scope.internalGovernance || role === governance.ROLES.pio;
        };
        records = records.filter(row => include(row.kind) && visibleRecord(row))
          .map(row => ({ kind: row.kind, date: row.kind === "document" && row.publishedAtMs ? row.publishedAtMs : periodDay(row.date),
            basis: row.kind === "document" && row.publishedAtMs ? "Publication" : row.kind === "document" ? "Issuance" : "Activity",
            title: safeText(row.title), category: safeText(row.category), status: row.status, term: safeText(row.term),
            reference: safeText(row.kind === "document" ? row.reference : ""),
            description: safeText(row.publicDescription, 500), related: safeText(row.related), outcome: safeText(row.outcome, 2500) }))
          .filter(row => inRange(row.date));
      }
      if (include("meetings") && scope.internalGovernance) {
        const raw = await byDate(term(db.collection("governance_meetings")),
          ["date", "title", "status", "approvedAtMs", "roster", "term", "meetingType", "startsAtMs"], 250);
        const sessions = await attendanceReporting({ db, clock }, {}, governance)
          .withHistoricalEligibility(raw.filter(row => row.meetingType === governance.MEETING_TYPES[0]));
        if (sessions.some(row => row.status !== "cancelled" && row.status !== "scheduled" && !governance.isFinalized(row))) limitation("Some meeting attendance is awaiting approval.", true);
        const finalized = sessions.filter(row => row.approvedAtMs <= now && inRange(periodDay(row.date)) && governance.isFinalized(row));
        officers = governance.attendanceTotals(finalized.map(meeting => ({ ...meeting, roster: meeting.roster.map(entry => ({
          ...entry, name: safeText(entry.name) || "Name not recorded", position: safeText(entry.position) || "Position not recorded",
        })) }))).officers;
        meetings = finalized.map(row => ({
          title: safeText(row.title), date: periodDay(row.date), term: safeText(row.term),
          ...governance.attendanceCounts(governance.requiredRoster(row)),
        })).filter(row => inRange(row.date));
      } else if (include("meetings") && scope.term) {
        const monthSource = term(db.collection("governance_attendance_months"));
        const firstMonth = startDate.slice(0, 7), lastMonth = endDate.slice(0, 7);
        const monthFields = ["month", "hasPublication", "publishedVersion"];
        const months = await indexed(() => bounded(monthSource.where("month", ">=", firstMonth).where("month", "<=", lastMonth)
          .orderBy("month"), monthFields, 14), () => bounded(monthSource, monthFields, 14, row => row.month >= firstMonth && row.month <= lastMonth));
        for (const month of months) {
          if (!month.hasPublication || !Number.isSafeInteger(month.publishedVersion)) continue;
          const saved = (await db.doc(`governance_attendance_months/${month.id}/publications/${month.publishedVersion}`).get()).data();
          if (!saved || saved.regularOnly !== true || saved.publishedAtMs > now) continue;
          publications.push({ month: month.month, version: month.publishedVersion, ...governance.combineAttendance(saved.officers || []) });
        }
        if (representative) {
          const ownSource = db.collection("governance_meetings").where("requiredUids", "array-contains", actor);
          const ownFields = ["date", "title", "status", "approvedAtMs", "roster", "startsAtMs", "term", "meetingType"];
          const sessions = await indexed(() => byDate(term(ownSource), ownFields, 150),
            () => bounded(ownSource, ownFields, 150, row => row.term === scope.term && inRange(periodDay(row.date))));
          const historical = await attendanceReporting({ db, clock }, {}, governance).withHistoricalEligibility(sessions.filter(row => row.meetingType === governance.MEETING_TYPES[0]));
          own = historical.filter(row => row.approvedAtMs <= now && governance.isFinalized(row) && inRange(periodDay(row.date)))
            .flatMap(row => governance.requiredRoster(row).filter(entry => entry.uid === actor && entry.assignmentId === scope.assignment)
              .map(entry => ({ title: safeText(row.title), date: periodDay(row.date), status: entry.status })));
        }
        limitation("Internal council attendance is restricted. Published attendance is shown in full-month versions.");
      } else if (include("meetings")) limitation("Internal officer attendance is restricted.");
      let announcementsAvailable = true;
      if (include("announcements")) {
        const posts = await unavailable("Published announcements", () => bounded(range(db.collection("announcements"),
          "createdAtMs", start, observedEnd), ["title", "category", "createdAtMs", "status", "officerArchived", "deleted", "deletedAt", "deletedAtMs", "archived"], 500));
        announcementsAvailable = posts !== null;
        announcements = (posts || []).filter(row => !row.officerArchived && !row.deleted && !row.deletedAt && !row.deletedAtMs && !row.archived &&
          (!row.status || String(row.status).toLowerCase() === "published")).map(row => ({
          title: safeText(row.title), category: safeText(row.category), date: row.createdAtMs,
        }));
      }
      let surveyHistoryAvailable = true;
      if (include("surveys") && scope.surveys) {
        const audits = await unavailable("Needs Assessment closing history", () => audit("Needs Assessment",
          ["createdAtMs", "action", "recordId"], start, observedEnd, 500));
        surveyHistoryAvailable = audits !== null;
        const closed = new Map();
        for (const row of (audits || []).sort((a, b) => a.createdAtMs - b.createdAtMs)) {
          if (row.action === "Survey close" && knownId(row.recordId) && !closed.has(row.recordId)) closed.set(row.recordId, row.createdAtMs);
        }
        if (closed.size) {
          const source = await db.getAll(...[...closed.keys()].map(id => db.collection("needs_assessment_surveys").doc(id)),
            { fieldMask: ["title", "responseCount", "status"] });
          surveys = source.filter(doc => doc.data()?.status === "closed").map(doc => ({ title: safeText(doc.data()?.title) || "Survey title unavailable",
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
          documents: include("document") ? recordRows.filter(row => row.kind === "document").length : null,
          announcements: include("announcements") && announcementsAvailable ? periodRows(announcements).length : null,
          surveys: scope.surveys && include("surveys") && surveyHistoryAvailable ? periodRows(surveys).length : null };
      };
      return { analyticsVersion: 2, regularOnly: true, totals: totals(start, observedEnd), records, meetings, officers, own, publications, announcements, surveys,
        trend: trend.map(({ month, start: from, end: until }) => ({ month, ...totals(from, until) })) };
    }); else if (type === "general") limitation("Student Council Activities is restricted.");

    const snapshot = JSON.parse(JSON.stringify(result));
    const key = digest([scopeHash, filter, start, end]);
    // A later verified name should permit a revision of an office-attributed
    // report without changing the signatures of existing named reports.
    const signature = createHash("sha256")
      .update(canonicalDataset({ ...snapshot, cutoff: null, generatedBy: officerName ? null : office })).digest("hex");
    const canSave = canExport && Boolean(result.participation || result.complaints || result.council) && (type !== "general" || ((president || role === governance.ROLES.secretary) &&
      enabled.complaints && enabled.council && scope.complaintExport && scope.internalGovernance)) &&
      (!enabled.complaints || scope.complaintExport);
    const exceedsArchiveLimit = Buffer.byteLength(JSON.stringify(snapshot), "utf8") > 750000;
    const exportIssues = [
      ...(!snapshot.role ? ["An active officer position is required to finalize this report."] : []),
      ...(!canSave || !president || !(admin || assignment) ? ["Your role or reporting scope does not allow finalizing this report."] : []),
      ...(end > now && !["activities", "current-term"].includes(filter.period) && !(type === "complaints" && overall)
        ? ["This reporting period is still open. Select a completed period."] : []),
      ...validationIssues, ...model.workbookIssues(snapshot),
      ...(exceedsArchiveLimit
        ? ["This report is too large to save. Select fewer records or activities."] : []),
    ];
    const canFinalize = exportIssues.length === 0;
    const manifest = db.collection("reporting_consolidated").doc(actor).collection("scopes").doc(key);
    const previous = (await manifest.get()).data();
    // Participation is finalized in Events & Programs. A fresh export can
    // archive a new snapshot without a second officer revision workflow.
    const requiresRevision = type !== "participation" && previous?.finalized === true && previous.signature !== signature;
    if (action === "preview") return { report: type === "general" ? { ...snapshot,
      ...(snapshot.participation ? { participation: { ...snapshot.participation, details: [] } } : {}),
      ...(snapshot.complaints ? { complaints: { ...snapshot.complaints, details: [] } } : {}) } : snapshot, signature, canSave, canFinalize, exportIssues, ...(dashboard && { dashboard }),
      reportStatus: requiresRevision ? "Revision Required" :
        previous?.finalized && previous.signature === signature ? previous.status || "Finalized" : "Preliminary" };

    if (!canSave) fail("failed-precondition", "There is no report available to generate for this scope.");
    if (signature !== data.signature) fail("failed-precondition", "The source data changed. Refresh the preview before generating a report.");
    const finalize = data.finalize === true;
    if (finalize && !canFinalize) fail("failed-precondition", exportIssues.join(" "));
    if (exceedsArchiveLimit)
      fail("resource-exhausted", "The snapshot is too large to archive. Narrow the reporting scope.");
    if (requiresRevision && finalize && (typeof data.reason !== "string" || !data.reason.trim() || data.reason.length > 240))
      fail("invalid-argument", "Enter a short reason for the revision.");
    return db.runTransaction(async tx => {
      const fresh = await history.context(tx, request, "reports.generate");
      if (!admin) {
        const currentProfile = (await tx.get(db.doc("users/" + actor))).data();
        if (!fresh || ["assignmentId", "position", "administration", "department", "startsAtMs"]
            .some(field => fresh[field] !== assignment[field]) ||
            currentProfile.representedDepartment !== profile.representedDepartment ||
            digest([...fresh.permissions].sort()) !== digest([...assignment.permissions].sort()) ||
            digest([...permissionModel.effectiveOfficerPermissions(currentProfile, { legacyFullAccess: false })].sort()) !== digest([...permissions].sort())) {
          fail("permission-denied", "Your reporting authorization changed. Refresh the report.");
        }
      }
      const saved = (await tx.get(manifest)).data();
      if (saved?.signature === signature && (saved.finalized || !finalize)) return { id: saved.id, unchanged: true };
      if (saved?.finalized && !finalize) fail("failed-precondition", "Finalize a revision to replace this report.");
      if (saved?.id !== previous?.id) fail("failed-precondition", "Another version was generated. Refresh the report.");
      const version = (saved?.version || 0) + 1;
      const id = key + "-" + version;
      const status = finalize ? (requiresRevision ? "Revised" : "Finalized") : "Preliminary";
      const metadata = { key, type, start, end, cutoff, generatedAt: now, generatedBy: snapshot.generatedBy,
        ...(overall || filter.period === "current-term" ? { period: filter.period } : {}),
        status, version, reason: finalize && requiresRevision ? data.reason.trim() : "" };
      tx.create(reports.doc(id), { scopeHash, generatedAt: now, metadata, report: snapshot });
      tx.set(manifest, { id, signature, finalized: finalize, status, version });
      return { id, metadata };
    });
  };
}

module.exports = { createConsolidatedReportingHandler };
