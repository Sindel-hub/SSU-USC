"use strict";
const { createHash, randomUUID } = require("node:crypto");
const { POLICY, active, expectedEnd, expectedMonth, awaitingTurnover } = require("./officer-term.cjs");
const { ServiceError } = require("./settings.cjs");
const { DEPARTMENTS } = require("../functions/needs-assessment-model.js");
const POSITIONS = Object.freeze({
  "Executive Secretary": ["dashboard.view", "organization.view", "bulletin.draft"],
  President: ["bulletin.review","dashboard.view", "organization.view", "complaints.view", "complaints.review", "complaints.classify", "complaints.feedback", "complaints.status", "complaints.report", "bulletin.manage", "events.manage", "programs.manage", "reports.generate"],
  Treasurer: ["dashboard.view", "organization.view", "reports.generate"],
  "Public Information Officer": ["dashboard.view", "organization.view", "bulletin.manage", "events.manage", "programs.manage"],
  "USC Representative": ["dashboard.view", "organization.view", "complaints.view", "complaints.review"]
});
const ACTIVITY_MODULES = {
  "Bulletin Board": ["bulletin.draft", "bulletin.review", "bulletin.publish", "bulletin.manage"],
  "Needs Assessment": ["bulletin.manage", "bulletin.review", "bulletin.publish"],
  Events: ["events.manage"],
  Programs: ["programs.manage"],
  Complaints: ["complaints.view", "complaints.review"]
};
const ACTIVITY_LABELS = { Events: "Events & Programs", Programs: "Events & Programs", Complaints: "Complaint Management", "Bulletin Board": "Bulletin Board Center" };
const BULLETIN_ACTIVITY = new Set(["Draft saved", "Created", "Updated", "Published reviewed announcement", "Published", "archive", "delete", "permanent-delete", "restore"]);
const activityDateFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" });
function activityDate(ms) {
  const parts = Object.fromEntries(activityDateFormatter.formatToParts(ms).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function actorAttribution(actor, at) {
  return { name: actor.officerName, position: actor.position, administration: actor.administration, at };
}
const fail = (code, message) => { throw new ServiceError(code, message); };
function text(value, name, max = 120, optional = false) {
  if (optional && (value === undefined || value === "")) return "";
  if (typeof value !== "string" || !value.trim() || value.length > max) fail("invalid-argument", `Invalid ${name}.`);
  return value.trim();
}
function id(value) { const v = text(value, "record ID", 128); if (!/^[a-zA-Z0-9_-]+$/.test(v)) fail("invalid-argument", "Invalid record ID."); return v; }
const slot = (position, department) => createHash("sha256").update(`${position}:${department}`).digest("hex");
function createOfficerHistory({ db, adminAuth, requireActiveRole, requireRecentAuth, clock = Date.now }) {
  const assignments = db.collection("officer_assignments"), records = db.collection("officer_records");
  async function admin(request) { await requireActiveRole(request, ["admin"]); requireRecentAuth(request, "Sign out and sign in again before changing officer assignments, then retry."); }
  // Read the profile AND assignment inside the mutation transaction. A completed
  // or expired assignment cannot race a cached browser/profile authorization.
  async function context(tx, request, permission, { includeLegacy = false } = {}) {
    const profile = (await tx.get(db.doc(`users/${request.auth.uid}`))).data();
    if (!profile || profile.isActive === false || profile.accountStatus !== "approved" || profile.accountRemoved || profile.accountRemovalPending || (profile.studentStanding && profile.studentStanding !== "active")) fail("permission-denied", "This account cannot perform officer activities.");
    if (profile.role === "admin" && request.auth.token.role === "admin") return null;
    if (profile.role !== "officer") fail("permission-denied", "An active officer assignment is required.");
    if (includeLegacy) {
      const { effectiveOfficerPermissions } = await import("../shared/officer-permissions.js");
      const permissions = effectiveOfficerPermissions(profile, { legacyFullAccess: !profile.officerAssignmentId });
      if (permission && !permissions.includes(permission)) fail("permission-denied", "This office does not permit this action.");
      if (!profile.officerAssignmentId) return { assignmentId: null, officerUid: request.auth.uid, officerName: profile.fullName || profile.displayName || "", position: profile.officePosition || "", department: profile.representedDepartment || "", administration: null, permissions };
    }
    if (!profile.officerAssignmentId) return null;
    const a = (await tx.get(assignments.doc(id(profile.officerAssignmentId)))).data();
    if (!active(a, clock()) || a.officerUid !== request.auth.uid || a.position !== profile.officePosition || (permission && !a.permissions?.includes(permission))) fail("permission-denied", "The officer assignment has ended, is not active yet, or does not permit this action.");
    return { ...a, assignmentId: profile.officerAssignmentId };
  }
  function append(tx, a, { module, action, status, recordId, recordTitle = null, snapshot = null, previousStatus = null }) {
    if (!a) return;
    const ref = records.doc();
    // Metadata is generated from the trusted assignment, never from browser input.
    tx.create(ref, { assignmentId: a.assignmentId, officerUid: a.officerUid, officerName: a.officerName, position: a.position, department: a.department, administration: a.administration, module, action, status, recordId, ...(recordTitle ? { recordTitle } : {}), ...(previousStatus ? { previousStatus } : {}), createdAtMs: clock(), snapshot });
    return ref.id;
  }
  async function roleIndexes(tx, profile, uid) {
    const sid = profile?.studentId;
    if (typeof sid !== "string" || !/^[0-9]{1,64}$/.test(sid)) return [];
    const refs = [db.doc(`school_accounts/${sid}`), db.doc(`student_masterlist/${sid}`)];
    const snapshots = await Promise.all(refs.map(ref => tx.get(ref)));
    return snapshots.flatMap((snap, i) => snap.exists && (!snap.data().uid || snap.data().uid === uid) ? [{ ref: refs[i], school: i === 0 }] : []);
  }
  function updateRoleIndexes(tx, indexes, role, position) {
    for (const { ref, school } of indexes) tx.update(ref, school ? { role } : { systemRole: role, officePosition: position });
  }
  async function access(request, assignmentId) {
    const p = await requireActiveRole(request, ["student", "officer", "admin"]);
    const snap = await assignments.doc(id(assignmentId)).get();
    if (!snap.exists) fail("not-found", "Assignment not found.");
    const a = { id: snap.id, ...snap.data() };
    if (p.role === "admin" || a.officerUid === request.auth.uid) return a;
    if (p.role === "officer" && p.officerAssignmentId) {
      const current = (await assignments.doc(id(p.officerAssignmentId)).get()).data();
      if (active(current, clock()) && current.officerUid === request.auth.uid && current.position === a.position && current.department === a.department) return a;
    }
    fail("permission-denied", "Only this officer, an active successor in the same office, or an administrator may view these records.");
  }
  async function canReadComplaintHistory(request) {
    const profile = request.trustedProfile || await requireActiveRole(request, ["student", "officer", "admin"]);
    if (profile.role === "admin") return true;
    if (profile.role !== "officer") return false;
    const { effectiveOfficerPermissions } = await import("../shared/officer-permissions.js");
    const permissions = effectiveOfficerPermissions(profile, { legacyFullAccess: !profile.officerAssignmentId });
    return ACTIVITY_MODULES.Complaints.some(permission => permissions.includes(permission));
  }
  async function sync(a, assignmentId) {
    // Profile controls revoke access immediately; claim synchronization can be
    // retried separately after an Auth outage. Never replace other custom claims.
    try {
      const user = await adminAuth.getUser(a.officerUid);
      const p = (await db.doc(`users/${a.officerUid}`).get()).data();
      if (!p || !["student", "officer"].includes(p.role)) throw Error("Account role requires authorized reconciliation.");
      const role = p.role;
      await adminAuth.setCustomUserClaims(a.officerUid, { ...user.customClaims, role });
      await adminAuth.revokeRefreshTokens(a.officerUid);
      await assignments.doc(assignmentId).update({ authSyncPending: false });
      return false;
    } catch { return true; }
  }
  async function page(collection, request, filter) {
    let q = collection;
    for (const [key, value] of Object.entries(filter)) q = q.where(key, "==", value);
    q = q.orderBy("__name__").limit(51);
    if (request.data?.after) q = q.startAfter(id(request.data.after));
    const docs = (await q.get()).docs;
    return { items: docs.slice(0, 50).map(d => ({ id: d.id, ...d.data() })), next: docs.length > 50 ? docs[49].id : null };
  }
  return {
    context, append, access,
    handlers: {
      async officerDirectory(request) {
        await requireActiveRole(request, ["admin"]);
        let query = db.collection("users").where("role", "==", "officer").orderBy("__name__").limit(51);
        if (request.data?.after) query = query.startAfter(id(request.data.after));
        const docs = (await query.get()).docs;
        const items = await Promise.all(docs.slice(0, 50).filter(doc => {
          const p = doc.data();
          return !p.accountRemoved && !p.accountRemovalPending;
        }).map(async doc => {
          const p = doc.data();
          const assignmentId = typeof p.officerAssignmentId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(p.officerAssignmentId) ? p.officerAssignmentId : null;
          const assignment = assignmentId ? (await assignments.doc(assignmentId).get()).data() : null;
          const term = assignment?.officerUid === doc.id ? assignment : null;
          return {
            uid: doc.id, fullName: p.fullName || p.displayName || "Unnamed officer", studentId: p.studentId || "",
            position: term?.position || p.officePosition || "Not assigned", department: term?.department || p.college || p.department || "Not recorded",
            accountStatus: p.accountStatus || "pending", isActive: p.isActive !== false, studentStanding: p.studentStanding || "active",
            canRecordAppointment: !p.officerAssignmentId && p.accountStatus === "approved" && p.isActive !== false &&
              (!p.studentStanding || p.studentStanding === "active"),
            term: term ? { administration: term.administration, startsAtMs: term.startsAtMs, endsAtMs: term.endsAtMs, termPolicy: term.termPolicy || "fixed", inductionAtMs: term.inductionAtMs ?? term.startsAtMs, expectedEndMonth: expectedMonth(term), expectedEndsAtMs: term.expectedEndsAtMs ?? term.endsAtMs, actualEndsAtMs: term.actualEndsAtMs ?? term.completedAtMs ?? null, deactivationReason: term.completionReason || "",
              status: term.status === "completed" ? "completed" : term.startsAtMs > clock() ? "scheduled" : !active(term, clock()) ? "expired" : term.termPolicy === POLICY && awaitingTurnover(term, clock()) ? "awaiting-turnover" : "active",
              authSyncPending: term.authSyncPending === true } : null
          };
        }));
        return { items, next: docs.length > 50 ? docs[49].id : null };
      },
      async officerCandidateFind(request) {
        await admin(request);
        const studentId = text(request.data?.studentId, "Student ID", 64);
        if (!/^[0-9]+$/.test(studentId)) fail("invalid-argument", "Use an exact Student ID.");
        const matches = (await db.collection("users").where("studentId", "==", studentId).limit(2).get()).docs;
        if (matches.length !== 1) fail("failed-precondition", "No unique student account found. Resolve missing or duplicate accounts in User Directory first.");
        const p = matches[0].data();
        if (!["student", "officer"].includes(p.role)) fail("permission-denied", "This account cannot be assigned to an officer position.");
        return { uid: matches[0].id, fullName: p.fullName || p.displayName, studentId, role: p.role };
      },
      async officerAssignmentManage(request) {
        await admin(request);
        const d = request.data || {};
        if (d.action === "assign") {
          const position = text(d.position, "position");
          if (!Object.hasOwn(POSITIONS, position)) fail("invalid-argument", "Choose a supported officer position.");
          const department = position === "USC Representative" ? text(d.department, "represented department", 120) : "University-wide";
          if (position === "USC Representative" && !DEPARTMENTS.includes(department)) fail("invalid-argument", "Select a recognized SSU department.");
          const administration = text(d.administration, "administration period", 80);
          const reason = text(d.authorization, "appointment authorization reference", 240);
          const uid = id(d.officerUid), startsAtMs = Number(d.startsAtMs);
          const expectedEndMonth = expectedEnd(administration);
          if (!expectedEndMonth) fail("invalid-argument", "Academic year must be YYYY-YYYY, for example 2026-2027.");
          // Legacy clients must refresh; do not reinterpret a submitted hard cutoff.
          if (d.termPolicy !== POLICY) fail("failed-precondition", "Refresh Officer Management before creating an assignment.");
          if (!Number.isSafeInteger(startsAtMs) || startsAtMs <= 0 || startsAtMs > clock()) fail("invalid-argument", "Choose a valid term start date up to today.");
          const permissions = d.permissions || POSITIONS[position];
          if (!Array.isArray(permissions) || !permissions.includes("dashboard.view") || permissions.some(v => !POSITIONS[position].includes(v)) || new Set(permissions).size !== permissions.length) fail("invalid-argument", "Permissions must be a subset of the selected office responsibilities.");
          const assignmentId = id(d.assignmentId || randomUUID());
          const ref = assignments.doc(assignmentId), userRef = db.doc(`users/${uid}`), lockRef = db.doc(`officer_office_slots/${slot(position, department)}`);
          let a;
          await db.runTransaction(async tx => {
            const [existing, person, lock] = await Promise.all([tx.get(ref), tx.get(userRef), tx.get(lockRef)]);
            if (existing.exists) fail("already-exists", "Assignment already exists. Reload it; do not submit another assignment.");
            const p = person.data();
            if (!p || !["student", "officer"].includes(p.role) || p.isActive === false || p.accountStatus !== "approved" || p.accountRemoved || p.accountRemovalPending || (p.studentStanding && p.studentStanding !== "active")) fail("failed-precondition", "Choose an approved, active student account.");
            if (p.officerAssignmentId) {
              const prior = (await tx.get(assignments.doc(id(p.officerAssignmentId)))).data();
              if (prior?.status !== "completed") fail("failed-precondition", "Complete this student's previous assignment first, including expired terms.");
            }
            if (lock.data()?.assignmentId) {
              const prior = (await tx.get(assignments.doc(lock.data().assignmentId))).data();
              if (prior?.status !== "completed") fail("failed-precondition", "Complete the outgoing officer's assignment before turnover.");
            }
            const indexes = await roleIndexes(tx, p, uid);
            a = { officerUid: uid, officerName: text(p.fullName || p.displayName, "officer name"), position, department, administration, startsAtMs, expectedEndMonth, expectedEndsAtMs: null, endsAtMs: null, actualEndsAtMs: null, termPolicy: POLICY, permissions, status: "active", authorization: reason, appointedBy: request.auth.uid, createdAtMs: clock(), authSyncPending: true };
            tx.create(ref, a);
            updateRoleIndexes(tx, indexes, "officer", position);
            tx.set(lockRef, { assignmentId });
            tx.update(userRef, { role: "officer", officePosition: position, officerAssignmentId: assignmentId, officerPermissions: permissions, officerPermissionSource: "custom", updatedAt: new Date(clock()) });
          });
          return { id: assignmentId, authSyncPending: await sync(a, assignmentId) };
        }
        if (!["complete", "sync", "adopt-policy"].includes(d.action)) fail("invalid-argument", "Unknown assignment action.");
        const assignmentId = id(d.assignmentId), ref = assignments.doc(assignmentId);
        let a;
        await db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          if (!snap.exists) fail("not-found", "Assignment not found.");
          a = snap.data();
          const userRef = db.doc(`users/${a.officerUid}`), person = await tx.get(userRef);
          if (d.action === "sync") return;
          if (d.action === "adopt-policy") {
            if (a.status !== "active" || a.actualEndsAtMs != null) fail("failed-precondition", "Completed assignments cannot be restored by a term policy change.");
            const p = person.data();
            if (!p || p.officerAssignmentId !== assignmentId || p.role !== "officer" || p.accountStatus !== "approved" || p.isActive === false || p.accountRemoved || p.accountRemovalPending || (p.studentStanding && p.studentStanding !== "active")) fail("failed-precondition", "Only the current approved, active officer can adopt this policy.");
            const lock = await tx.get(db.doc(`officer_office_slots/${slot(a.position, a.department)}`));
            if (lock.data()?.assignmentId !== assignmentId) fail("failed-precondition", "Resolve the office assignment before changing its term policy.");
            if (!Number.isSafeInteger(a.startsAtMs) || a.startsAtMs <= 0 || a.startsAtMs > clock()) fail("failed-precondition", "This assignment requires a valid recorded term start.");
            const expectedEndMonth = expectedEnd(a.administration);
            if (!expectedEndMonth) fail("failed-precondition", "This assignment requires a recorded academic year in YYYY-YYYY format.");
            // Retry after an uncertain network/read response must not overwrite
            // the original authorization reason or policy adoption timestamp.
            if (a.termPolicy === POLICY && a.expectedEndMonth === expectedEndMonth) return;
            const policyReason = text(d.reason, "term policy authorization", 240);
            const patch = { termPolicy: POLICY, expectedEndMonth, actualEndsAtMs: null, policyAdoptedAtMs: clock(), policyAdoptedBy: request.auth.uid, policyReason };
            tx.update(ref, patch);
            a = { ...a, ...patch };
            return;
          }
          if (a.status === "completed") return;
          const completionReason = text(d.reason, "turnover reason/reference", 240);
          const indexes = await roleIndexes(tx, person.data(), a.officerUid);
          tx.update(ref, { status: "completed", actualEndsAtMs: clock(), completedAtMs: clock(), completedBy: request.auth.uid, completionReason, authSyncPending: true });
          if (person.data()?.officerAssignmentId === assignmentId) { updateRoleIndexes(tx, indexes, "student", ""); tx.update(userRef, { role: "student", officePosition: "", officerPermissions: [], officerPermissionSource: "", updatedAt: new Date(clock()) }); }
        });
        return { id: assignmentId, ...(d.action === "adopt-policy" ? { termPolicy: a.termPolicy, expectedEndMonth: a.expectedEndMonth } : {}), authSyncPending: d.action === "adopt-policy" ? a.authSyncPending === true : await sync(a, assignmentId) };
      },
      async officerAssignments(request) {
        const p = await requireActiveRole(request, ["student", "officer", "admin"]);
        let filter = p.role === "admin" ? {} : { officerUid: request.auth.uid };
        if (request.data?.assignmentId) {
          const a = await access(request, request.data.assignmentId);
          a.expectedEndMonth = expectedMonth(a);
          const { authorization, appointedBy, completionReason, completedBy, policyReason, policyAdoptedBy, ...safe } = a;
          return { items: [p.role === "admin" ? a : safe], next: null, positions: POSITIONS, departments: DEPARTMENTS };
        }
        if (request.data?.scope === "office") {
          if (p.role !== "officer" || !p.officerAssignmentId) fail("permission-denied", "An active officer assignment is required.");
          const a = await access(request, p.officerAssignmentId);
          if (!active(a, clock())) fail("permission-denied", "The term has ended.");
          filter = { position: a.position, department: a.department };
        }
        const result = await page(assignments, request, filter);
        result.items = result.items.map(a => ({ ...a, expectedEndMonth: expectedMonth(a) }));
        // Appointment authorization may contain private administrative references.
        if (p.role !== "admin") result.items = result.items.map(({ authorization, appointedBy, completionReason, completedBy, policyReason, policyAdoptedBy, ...safe }) => safe);
        return { ...result, positions: POSITIONS, departments: DEPARTMENTS };
      },
      async officerActivityList(request) {
        const profile = await requireActiveRole(request, ["officer", "admin"], { useOfficerProfile: true });
        const { effectiveOfficerPermissions } = await import("../shared/officer-permissions.js");
        const permissions = effectiveOfficerPermissions(profile, { legacyFullAccess: !profile.officerAssignmentId });
        const authorizedModules = Object.keys(ACTIVITY_MODULES).filter(module => profile.role === "admin" || ACTIVITY_MODULES[module].some(p => permissions.includes(p)));
        const allOfficers = profile.role === "admin" || (profile.officePosition === "President" && permissions.includes("dashboard.view"));
        const { recordModule, recordId, search = "", module = "", officer = "", year = "", from = "", to = "", action = "", status = "", after, report = false, tracklist = false, currentMonth = false, ownOnly = false } = request.data || {};
        const onRecord = Boolean(recordModule || recordId);
        if (onRecord && (!authorizedModules.includes(recordModule) || !recordId)) fail("permission-denied", "This office cannot view this record's activity.");
        const modules = onRecord ? [recordModule] : allOfficers ? authorizedModules :
          Object.keys(ACTIVITY_MODULES).filter(name => name !== "Complaints" || authorizedModules.includes(name));
        if (report === true && profile.role !== "admin" && !permissions.includes("reports.generate")) {
          fail("permission-denied", "Activity reports are not assigned to your role.");
        }
        const filters = { search, module, officer, year, from, to, action, status };
        for (const [key, value] of Object.entries(filters)) if (typeof value !== "string" || value.length > 160) fail("invalid-argument", `Invalid ${key} filter.`);
        if ([from, to].some(date => date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || (from && to && from > to)) fail("invalid-argument", "Choose a valid date range.");
        let query = records;
        if (onRecord) query = query.where("recordId", "==", id(recordId));
        else if (!allOfficers) query = query.where("officerUid", "==", request.auth.uid);
        else if (modules.length) query = query.where("module", "in", modules);
        // Only select metadata. Older bulletin entries can derive a title from their saved snapshot,
        // but historical complaint snapshots and private review content never enter the response.
        if (query.select) query = query.select("module", "action", "status", "recordId", "recordTitle", "snapshot.title", "officerUid", "officerName", "position", "administration", "createdAtMs");
        const docs = modules.length ? (await query.get()).docs : [];
        const entries = docs.map(doc => ({ id: doc.id, ...doc.data() })).filter(row =>
          Number.isFinite(row.createdAtMs) && modules.includes(row.module) && (!onRecord || row.module === recordModule) &&
          (row.module !== "Bulletin Board" || row.status !== "draft" || row.officerUid === request.auth.uid ||
            profile.role === "admin" || permissions.some(p => ["bulletin.review", "bulletin.manage", "bulletin.publish"].includes(p))) &&
          (row.module !== "Bulletin Board" || BULLETIN_ACTIVITY.has(row.action))
        ).map(({ id, module, action, status, recordId, recordTitle, snapshot, officerUid, officerName, position, administration, createdAtMs }) => ({
          id, module, action, status, recordId, recordTitle: module === "Complaints" ? null : recordTitle || snapshot?.title || null,
          officerUid, officerName, position, administration, createdAtMs
        })).sort((a, b) => b.createdAtMs - a.createdAtMs || a.id.localeCompare(b.id));
        async function attachComplaintReferences(rows) {
          const complaintIds = [...new Set(rows.filter(row => row.module === "Complaints" && typeof row.recordId === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(row.recordId))
            .map(row => row.recordId))];
          const references = new Map();
          for (let i = 0; i < complaintIds.length; i += 150) {
            const refs = complaintIds.slice(i, i + 150).map(key => db.doc("complaints/" + key));
            const cases = db.getAll ? await db.getAll(...refs, { fieldMask: ["complaintRef"] }) : await Promise.all(refs.map(ref => ref.get()));
            for (const item of cases) {
              const reference = item.data()?.complaintRef;
              if (typeof reference === "string" && reference.length <= 160) references.set(item.id, reference);
            }
          }
          for (const row of rows) if (row.module === "Complaints") row.complaintReference = references.get(row.recordId) || "";
        }
        if (tracklist === true && search.trim()) await attachComplaintReferences(entries);
        const month = activityDate(clock()).slice(0, 7);
        const summary = { total: entries.length, month: 0, modules: Object.fromEntries(modules.map(name => [name, 0])) };
        const ownSummary = { total: 0, month: 0 };
        const officers = new Map(), years = new Set(), actions = new Set(), statuses = new Set(), matches = [], term = search.trim().toLowerCase();
        for (const row of entries) {
          const day = activityDate(row.createdAtMs);
          if (day.startsWith(month)) summary.month++;
          summary.modules[row.module]++;
          if (row.officerUid === request.auth.uid) {
            ownSummary.total++;
            if (day.startsWith(month)) ownSummary.month++;
          }
          if (!officers.has(row.officerUid)) officers.set(row.officerUid, row.officerName || row.officerUid);
          if (row.administration) years.add(row.administration);
          if (row.action) actions.add(row.action);
          if (row.status) statuses.add(row.status);
          if (tracklist === true && ownOnly === true && row.officerUid !== request.auth.uid) continue;
          if (tracklist === true && currentMonth === true && !day.startsWith(month)) continue;
          if (action && row.action !== action || status && row.status !== status) continue;
          if (module && row.module !== module && ACTIVITY_LABELS[row.module] !== module || officer && row.officerUid !== officer || year && row.administration !== year || from && day < from || to && day > to) continue;
          if (term && ![row.action, row.recordId, row.recordTitle, row.complaintReference, row.officerName, row.position].some(value => value?.toLowerCase().includes(term))) continue;
          matches.push(row);
        }
        if (report === true) {
          if (matches.length > 10000) fail("invalid-argument", "Narrow your filters to 10,000 activities or fewer.");
          return { items: matches, next: null };
        }
        const cursorId = after && id(after);
        const cursorIndex = cursorId ? matches.findIndex(row => row.id === cursorId) : -1;
        if (cursorId && cursorIndex < 0) fail("invalid-argument", "Refresh the activities before loading more.");
        const start = cursorIndex + 1;
        const items = matches.slice(start, start + 30);
        if (tracklist === true && !term) await attachComplaintReferences(items);
        return { items, next: matches.length > start + items.length ? items.at(-1).id : null, summary, ...(tracklist === true ? { ownSummary, viewerUid: request.auth.uid } : {}),
          officers: allOfficers || onRecord ? [...officers].map(([value, label]) => ({ value, label })) : [], years: [...years].sort().reverse(), actions: [...actions].sort(), statuses: [...statuses].sort() };
      },
      async officerTracklist(request) {
        await access(request, request.data?.assignmentId);
        const result = await page(records, request, { assignmentId: id(request.data.assignmentId) });
        const complaints = await canReadComplaintHistory(request);
        return { ...result, items: result.items.filter(item => complaints || item.module !== "Complaints").map(({ snapshot, ...metadata }) => metadata) };
      },
      async officerRecord(request) {
        const ref = records.doc(id(request.data?.recordId)), snap = await ref.get();
        if (!snap.exists) fail("not-found", "Historical record not found.");
        await access(request, snap.data().assignmentId);
        if (snap.data().module === "Complaints" && !await canReadComplaintHistory(request)) fail("permission-denied", "This office cannot view complaint activity.");
        return { id: snap.id, ...snap.data() };
      },
      async officerReportSubmit(request) {
        await requireActiveRole(request, ["officer"]);
        const d = request.data || {};
        const title = text(d.title, "report title", 160), content = text(d.content, "report text", 20000);
        const operationId = id(d.operationId), ref = db.doc(`officer_report_receipts/${request.auth.uid}_${operationId}`);
        let recordId;
        await db.runTransaction(async tx => {
          const a = await context(tx, request, "reports.generate");
          if (!a || a.position !== "Treasurer") fail("permission-denied", "Financial report submission requires an active Treasurer assignment.");
          const previous = await tx.get(ref);
          if (previous.exists) { recordId = previous.data().recordId; return; }
          recordId = append(tx, a, { module: "Financial Reports", action: "Financial report submitted", status: "submitted", recordId: operationId, snapshot: { title, content } });
          tx.create(ref, { recordId });
        });
        return { id: recordId };
      }
    }
  };
}
module.exports = { createOfficerHistory, POSITIONS, active, actorAttribution, id, text };
