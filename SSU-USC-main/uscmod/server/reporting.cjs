"use strict";

const { registrationIdentities } = require("./reporting-registration-identity.cjs");
const { createHash } = require("node:crypto");
const { ServiceError } = require("./settings.cjs");
const { id } = require("./officer-history.cjs");
const fail = (code, message) => {
  throw new ServiceError(code, message);
};
const hash = (value) => createHash("sha256").update(value).digest("hex");
const MODEL = () => import("../shared/reporting-model.mjs");
const MODULES = {
  Events: ["events.manage"],
  Programs: ["programs.manage"],
  Complaints: ["complaints.view", "complaints.review"],
  "Bulletin Board": [
    "bulletin.draft",
    "bulletin.review",
    "bulletin.publish",
    "bulletin.manage",
  ],
  "Needs Assessment": [
    "bulletin.manage",
    "bulletin.review",
    "bulletin.publish",
  ],
};
function filters(input = {}) {
  const keys = [
    "college",
    "program",
    "yearLevel",
    "section",
    "status",
    "category",
    "search",
    "from",
    "until",
    "resolvedFrom",
    "resolvedUntil",
    "academicYear",
    "semester",
    "officer",
    "activityType",
    "module",
    "recordId",
  ];
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !keys.includes(k))
  )
    fail("invalid-argument", "Invalid report filters.");
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== "string" || value.length > 160)
      fail("invalid-argument", "Invalid report filter value.");
    if (
      ["from", "until", "resolvedFrom", "resolvedUntil"].includes(key) &&
      value &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        new Date(value + "T00:00:00Z").toJSON()?.slice(0, 10) !== value)
    )
      fail("invalid-argument", "Invalid report date.");
  }
  if (
    (input.from && input.until && input.from > input.until) ||
    (input.resolvedFrom &&
      input.resolvedUntil &&
      input.resolvedFrom > input.resolvedUntil)
  )
    fail("invalid-argument", "The date range is reversed.");
  return input;
}
function createReportingHandlers({
  db,
  requireActiveRole,
  requireOfficerPermission,
  history,
  clock = Date.now,
}) {
  async function rights(request, exportReport = false) {
    const p = exportReport
      ? await requireOfficerPermission(request, "reports.generate")
      : await requireActiveRole(request, ["officer", "admin"], { useOfficerProfile: true });
    const { effectiveOfficerPermissions } =
      await import("../shared/officer-permissions.js");
    const ps = effectiveOfficerPermissions(p, { legacyFullAccess: false }),
      admin = p.role === "admin" && request.auth.token.role === "admin";
    const assignment = admin ? null : await db.runTransaction(tx => history.context(tx, request));
    if (!admin && !assignment) fail("permission-denied", "An active officer assignment is required for reporting.");
    const has = permission => admin || (ps.includes(permission) && assignment.permissions?.includes(permission));
    const canExport = has("reports.generate");
    const complaints = canExport && (
      has("complaints.view") || has("complaints.review") || has("complaints.report")
    );
    return {
      profile: p,
      has,
      admin,
      allOfficers:
        admin || (p.officePosition === "President" && has("dashboard.view")),
      canExport,
      complaints,
      complaintDetails: complaints && (admin || p.officePosition === "President") && has("complaints.review"),
      complaintExport: canExport && has("complaints.report"),
      details: {
        events: canExport && has("events.manage"),
        programs: canExport && has("programs.manage"),
      },
      modules: Object.keys(MODULES).filter(
        (key) => admin || MODULES[key].some(has),
      ),
    };
  }
  function eventRef(data) {
    if (!["events", "programs"].includes(data.source))
      fail("invalid-argument", "Invalid event source.");
    return db.doc(`${data.source}/${id(data.eventId)}`);
  }
  function incremental(query, data, field) {
    if (data.since != null) {
      if (
        !Number.isSafeInteger(data.since) ||
        data.since < 0 ||
        data.since > clock() + 60000
      )
        fail("invalid-argument", "Invalid update cursor.");
      query = query
        .where(field, ">=", data.since)
        .orderBy(field)
        .orderBy("__name__");
      if (data.after) {
        const c = data.after;
        if (!c || !Number.isSafeInteger(c.at) || typeof c.id !== "string")
          fail("invalid-argument", "Invalid update cursor.");
        query = query.startAfter(c.at, id(c.id));
      }
    } else {
      query = query.orderBy("__name__");
      if (data.after) query = query.startAfter(id(data.after));
    }
    return query;
  }
  const next = (page, data, field) =>
    page.docs.length > 200
      ? data.since != null
        ? { id: page.docs[199].id, at: page.docs[199].data()[field] }
        : page.docs[199].id
      : null;
  function redactAttendance(row, access, uid) {
    if (access) return row;
    const minimal = Object.fromEntries(
      ["college", "program", "yearLevel", "section"].map((k) => [
        k,
        row.academicSnapshot?.[k] || row[k] || "",
      ]),
    );
    const anon = hash(uid + ":" + (row.studentUid || row.uid || ""));
    return {
      ...minimal,
      uid: anon,
      studentUid: anon,
      identityVerified: row.identityVerified,
      recordKey: row.recordKey,
      canonicalIdentity: row.canonicalIdentity,
      academicSnapshot: minimal,
      registeredAtMs: row.registeredAtMs || mTime(row.registeredAt),
      timeInAtMs: row.timeInAtMs,
      timeOutAtMs: row.timeOutAtMs,
      attendanceClosesAtMs: row.attendanceClosesAtMs,
      schemaVersion: row.schemaVersion,
      reportUpdatedAtMs: row.reportUpdatedAtMs,
    };
  }
  return {
    async reportingCapabilities(request) {
      const r = await rights(request);
      return {
        nowMs: clock(),
        actor: { uid: request.auth.uid, name: r.profile.fullName || "" },
        complaints: r.complaints,
        complaintAnalytics: true,
        canExport: r.canExport,
        complaintDetails: r.complaintDetails,
        complaintExport: r.complaintExport,
        attendanceDetails: r.details,
        allOfficers: r.allOfficers,
      };
    },
    async reportingPage(request) {
      const r = await rights(request),
        data = request.data || {},
        f = filters(data.filters || {}),
        m = await MODEL(),
        started = clock();
      let query;
      if (data.section === "students") {
        if (!r.has("dashboard.view")) fail("permission-denied", "Student analytics is not assigned to your role.");
        query = db.collection("student_signin_stats").orderBy("__name__");
        if (data.after) query = query.startAfter(id(data.after));
        const page = await query.select("department", "program", "signInCount",
          "firstSignInAt", "lastSignInAt", "legacyBackfill").limit(201).get();
        const docs = page.docs.slice(0, 200);
        const profileFields = ["role", "college", "department", "program", "yearLevel", "section"];
        if (r.admin) profileFields.push("studentId", "fullName");
        const profiles = docs.length ? await db.getAll(
          ...docs.map(doc => db.doc(`users/${doc.id}`)), { fieldMask: profileFields },
        ) : [];
        const byId = new Map(profiles.map(profile => [profile.id, profile.data()]));
        return {
          rows: docs.map(doc => {
            const row = doc.data();
            const profile = byId.get(doc.id);
            const college = String(row.department || "").trim();
            const program = String(row.program || "").trim();
            const matchingProfile = profile?.role === "student" &&
              Boolean(college && program) &&
              college === (profile.college || profile.department || "").trim() &&
              program === (profile.program || "").trim();
            return {
              college, department: college || "Unspecified department", program,
              yearLevel: matchingProfile ? profile.yearLevel || "" : "",
              section: matchingProfile ? profile.section || "" : "",
              ...(r.admin && profile?.role === "student" ? {
                studentId: String(profile.studentId || ""), fullName: String(profile.fullName || ""),
              } : {}),
              signInCount: Math.max(0, Number(row.signInCount) || 0),
              firstSignInAt: mTime(row.firstSignInAt),
              lastSignInAt: mTime(row.lastSignInAt),
              legacyBackfill: row.legacyBackfill === true,
            };
          }),
          next: page.docs.length > 200 ? docs.at(-1).id : null,
          nowMs: started,
        };
      }
      if (data.section === "catalog") {
        if (!["events", "programs"].includes(data.source))
          fail("invalid-argument", "Invalid event source.");
        query = db.collection(data.source).orderBy("__name__");
        if (data.after) query = query.startAfter(id(data.after));
        const page = await query.limit(201).get();
        const rows = page.docs
          .slice(0, 200)
          .map((doc) => ({ id: doc.id, source: data.source, ...doc.data() }))
          .filter(
            (event) =>
              m.eventMatches(event, f) &&
              ["Published", "Archived", "Completed", "Cancelled"].includes(
                event.status,
              ),
          )
          .map((event) =>
            Object.fromEntries(
              [
                "id",
                "source",
                "title",
                "eventDate",
                "archivedEventDate",
                "completedAtMs",
                "completedAt",
                "startTime",
                "endTime",
                "venue",
                "academicYear",
                "semester",
                "status",
                "eligibilitySnapshotId",
                "eligibilitySnapshotState",
                "eligibilityPolicyVersion",
                "timeInOpensAtMs",
                "timeOutClosesAtMs",
                "targetParticipants",
              ].map((key) => [key, event[key] ?? null]),
            ),
          );
        return {
          rows,
          next: page.docs.length > 200 ? page.docs[199].id : null,
          nowMs: started,
        };
      }
      if (data.section === "attendance") {
        const ref = eventRef(data),
          event = (await ref.get()).data();
        if (!event) fail("not-found", "Event not found.");
        const snapshot = event.eligibilitySnapshotId
          ? (
              await db
                .doc(`reporting_eligibility/${id(event.eligibilitySnapshotId)}`)
                .get()
            ).data()
          : null;
        if (
          event.eligibilitySnapshotId &&
          (!snapshot ||
            snapshot.source !== data.source ||
            snapshot.eventId !== ref.id)
        )
          fail(
            "failed-precondition",
            "The event eligibility snapshot is invalid.",
          );
        const complete = Boolean(
          snapshot &&
          snapshot.state === "ready" &&
          event.eligibilitySnapshotState === "ready",
        );
        const detailed = r.details[data.source];
        let rows = [],
          cursor = null;
        if (data.phase === "population") {
          if (complete) {
            query = db
              .doc(`reporting_eligibility/${event.eligibilitySnapshotId}`)
              .collection("chunks")
              .orderBy("__name__");
            if (data.after) query = query.startAfter(id(data.after));
            const page = await query.limit(11).get();
            rows = page.docs
              .slice(0, 10)
              .flatMap((doc) => doc.data().rows || [])
              .filter((row) => m.matchesScope(row, f));
            cursor = page.docs.length > 10 ? page.docs[9].id : null;
          }
        } else if (data.phase === "registrations") {
          query = incremental(
            ref.collection("registrations"),
            data,
            "reportUpdatedAtMs",
          );
          const page = await query.limit(201).get();
          const academic = (
            await import("../shared/event-participation-model.mjs")
          ).academicSnapshot;
          rows = await registrationIdentities(db, page.docs.slice(0, 200).map((doc) => {
            const row = doc.data();
            const saved = academic(row.academicSnapshot || {});
            const legacy = academic(row);
            for (const key of Object.keys(saved)) saved[key] ||= legacy[key];
            return { ...row, id: doc.id, academicSnapshot: saved };
          }));
          const missing = rows.filter((row) => row.identityVerified &&
            Object.values(row.academicSnapshot).some((value) => !value),
          );
          const ids = [
            ...new Set(missing.map((row) => id(row.studentUid || row.uid))),
          ];
          const refs = ids.map((uid) => db.doc(`users/${uid}`));
          const profiles = refs.length
            ? await (db.getAll
                ? db.getAll(...refs)
                : Promise.all(refs.map((ref) => ref.get())))
            : [];
          const byId = new Map(
            ids.map((uid, index) => [
              uid,
              academic(profiles[index].data() || {}),
            ]),
          );
          for (const row of missing) {
            const profile = byId.get(row.studentUid || row.uid);
            for (const key of Object.keys(row.academicSnapshot))
              row.academicSnapshot[key] ||= profile[key];
          }
          rows = rows.filter((row) => m.matchesScope(row.academicSnapshot, f));
          cursor = next(page, data, "reportUpdatedAtMs");
        } else fail("invalid-argument", "Invalid attendance page.");
        return {
          rows: rows.map((row) =>
            redactAttendance(data.phase === "registrations" ? {
              ...row, recordKey: hash(request.auth.uid + ":registration:" + row.id),
              canonicalIdentity: row.id === row.studentUid,
            } : row, detailed, request.auth.uid),
          ),
          next: cursor,
          nowMs: started,
          complete,
          mayViewRecords: detailed,
          event: {
            ...Object.fromEntries(
              [
                "title",
                "eventDate",
                "archivedEventDate",
                "completedAtMs",
                "completedAt",
                "venue",
                "academicYear",
                "semester",
                "status",
                "startTime",
                "endTime",
                "participationVersion",
                "registrationMode",
                "registrationOpensAtMs",
                "registrationClosesAtMs",
                "timeInOpensAtMs",
                "timeInClosesAtMs",
                "timeOutOpensAtMs",
                "timeOutClosesAtMs",
                "eligibilitySnapshotId",
                "eligibilitySnapshotState",
                "eligibilityPolicyVersion",
              ].map((key) => [key, event[key] ?? null]),
            ),
            id: ref.id,
            source: data.source,
            eligibilityCapture: snapshot
              ? {
                  startedAtMs: snapshot.startedAtMs,
                  completedAtMs: snapshot.completedAtMs,
                  count: snapshot.count,
                }
              : null,
          },
        };
      }
      if (data.section === "complaint-summary") {
        if (f.search || f.officer) fail("permission-denied", "Individual complaint filters are not authorized.");
        // Return aggregate statistics only. Read assignment fields solely to count assigned cases.
        const reader = db.collection("complaints").select(
          "status", "college", "department", "studentCollege", "studentDepartment", "collegeDepartment", "category",
          "createdAt", "resolvedAt", "resolutionOutcome", "assignedOfficerUid", "assignedTo",
          "academicYear", "semester",
        ).orderBy("__name__");
        const rows = [];
        let after;
        do {
          const page = await (after ? reader.startAfter(after) : reader).limit(401).get();
          for (const doc of page.docs.slice(0, 400)) {
            const p = doc.data();
            rows.push({
              college: m.complaintDepartment(p),
              category: String(p.category || "").slice(0, 240),
              status: p.status || "Submitted",
              createdAtMs: mTime(p.createdAt),
              resolvedAtMs: mTime(p.resolvedAt),
              resolutionOutcome: p.resolutionOutcome || "",
              assigned: Boolean(p.assignedOfficerUid || p.assignedTo),
              academicYear: String(p.academicYear || ""),
              semester: String(p.semester || ""),
            });
          }
          if (rows.length > 50000) fail("resource-exhausted", "The complaint analytics dataset is too large.");
          after = page.docs.length > 400 ? page.docs[399].id : null;
        } while (after);
        const period = rows.filter(row => (!f.academicYear || row.academicYear === f.academicYear) &&
          (!f.semester || row.semester === f.semester));
        return { analytics: m.complaintAnalytics(period, f, started), nowMs: started };
      }
      if (data.section === "complaints") {
        if (!r.complaints)
          fail(
            "permission-denied",
            "Complaint reporting is not assigned to your role.",
          );
        if (
          (f.search && !r.complaintDetails) ||
          (f.officer && !r.complaintDetails)
        )
          fail(
            "permission-denied",
            "Individual complaint filters are not authorized.",
          );
        query = db.collection("complaints");
        if (data.since != null) {
          if (
            !Number.isSafeInteger(data.since) ||
            data.since < 0 ||
            data.since > clock() + 60000
          )
            fail("invalid-argument", "Invalid update cursor.");
          query = query
            .where("updatedAt", ">=", new Date(data.since))
            .orderBy("updatedAt")
            .orderBy("__name__");
          if (data.after) {
            if (!Number.isSafeInteger(data.after.at))
              fail("invalid-argument", "Invalid update cursor.");
            query = query.startAfter(
              new Date(data.after.at),
              id(data.after.id),
            );
          }
        } else {
          query = query.orderBy("__name__");
          if (data.after) query = query.startAfter(id(data.after));
        }
        query = query.select(
          "status",
          "college",
          "department",
          "studentCollege",
          "studentDepartment",
          "collegeDepartment",
          "complaintRef",
          "subject",
          "createdAt",
          "updatedAt",
          "resolvedAt",
          "resolutionOutcome",
          "assignedOfficerUid",
          "assignedTo",
          "category",
          "isAnonymous",
          "anonymous",
          "confidential",
          "academicYear",
          "semester",
        );
        const page = await query.limit(201).get();
        const rows = page.docs
          .slice(0, 200)
          .map((doc) => {
            const p = doc.data();
            return {
              id: r.complaintDetails
                ? doc.id
                : hash(request.auth.uid + ":" + doc.id),
              reportKey: hash(request.auth.uid + ":" + doc.id),
              reference: r.complaintDetails
                ? String(p.complaintRef || "").slice(0, 160)
                : "",
              subject: r.complaintDetails
                ? String(p.subject || "").slice(0, 200)
                : "",
              college: m.complaintDepartment(p),
              status: p.status || "Submitted",
              createdAtMs: mTime(p.createdAt),
              updatedAtMs: mTime(p.updatedAt),
              resolvedAtMs: mTime(p.resolvedAt),
              resolutionOutcome: p.resolutionOutcome || "",
              assigned: Boolean(p.assignedOfficerUid || p.assignedTo),
              assignedOfficer: r.complaintDetails
                ? String(p.assignedOfficerUid || p.assignedTo || "")
                : "",
              category: String(p.category || "").slice(0, 240),
              academicYear: String(p.academicYear || ""),
              semester: String(p.semester || ""),
              anonymous:
                p.anonymous === true ||
                p.isAnonymous === true ||
                p.confidential === true,
            };
          })
          .filter(
            (row) =>
              m.complaintMatches(row, f) &&
              (!f.academicYear || row.academicYear === f.academicYear) &&
              (!f.semester || row.semester === f.semester),
          );
        return {
          rows,
          next:
            page.docs.length > 200
              ? data.since != null
                ? {
                    id: page.docs[199].id,
                    at: mTime(page.docs[199].data().updatedAt),
                  }
                : page.docs[199].id
              : null,
          nowMs: started,
          mayViewRecords: r.complaintDetails,
        };
      }
      if (data.section === "activities") {
        if (!r.canExport) fail("permission-denied", "Officer activity reports are not assigned to your role.");
        if (f.officer && f.officer !== request.auth.uid && !r.allOfficers)
          fail(
            "permission-denied",
            "This role can only report its own officer activity.",
          );
        const collection =
          data.phase === "officers"
            ? "officer_records"
            : data.phase === "attendance"
              ? "attendance_audit"
              : data.phase === "reports"
                ? "reporting_audit"
                : null;
        if (!collection) fail("invalid-argument", "Invalid activity source.");
        query =
          collection === "attendance_audit"
            ? db.collectionGroup(collection)
            : db.collection(collection);
        if (!r.allOfficers)
          query = query.where("officerUid", "==", request.auth.uid);
        const timeField =
          collection === "attendance_audit" ? "recordedAtMs" : "createdAtMs";
        if (data.since != null) {
          if (
            !Number.isSafeInteger(data.since) ||
            data.since < 0 ||
            data.since > clock() + 60000
          )
            fail("invalid-argument", "Invalid update cursor.");
          query = query.where(timeField, ">=", data.since).orderBy(timeField);
        }
        query = query.orderBy("__name__");
        if (data.after) {
          const after = data.since != null ? data.after.id : data.after;
          if (data.since != null && !Number.isSafeInteger(data.after.at))
            fail("invalid-argument", "Invalid update cursor.");
          const values = data.since != null ? [data.after.at] : [];
          if (collection === "attendance_audit") {
            if (
              typeof after !== "string" ||
              !/^(events|programs)\/[\w-]+\/attendance_audit\/[\w-]+$/.test(
                after,
              )
            )
              fail("invalid-argument", "Invalid activity cursor.");
            query = query.startAfter(...values, db.doc(after));
          } else query = query.startAfter(...values, id(after));
        }
        query = query.select(
          "module",
          "action",
          "status",
          "recordId",
          "recordTitle",
          "officerUid",
          "officerName",
          "position",
          "administration",
          "createdAtMs",
          "recordedAtMs",
          "eventId",
          "source",
          "mode",
          "type",
          "filters",
          "academicYear",
          "semester",
          "college",
        );
        const page = await query.limit(201).get();
        const rows = page.docs
          .slice(0, 200)
          .map((doc) => {
            const p = doc.data();
            return {
              id: doc.ref.path.replaceAll("/", "_"),
              module:
                collection === "attendance_audit"
                  ? p.source === "programs"
                    ? "Programs"
                    : "Events"
                  : collection === "reporting_audit"
                    ? "Reporting"
                    : p.module,
              action:
                collection === "attendance_audit"
                  ? p.mode === "in"
                    ? "Time-in recorded"
                    : "Time-out recorded"
                  : collection === "reporting_audit"
                    ? "Report export authorized"
                    : p.action,
              status: p.status || "",
              officerUid: p.officerUid,
              officerName: p.officerName || "",
              createdAtMs: p.createdAtMs || p.recordedAtMs || 0,
              administration: p.administration || "",
              academicYear: String(
                p.academicYear ||
                  (collection === "reporting_audit"
                    ? p.filters?.academicYear
                    : "") ||
                  "",
              ),
              semester: String(
                p.semester ||
                  (collection === "reporting_audit"
                    ? p.filters?.semester
                    : "") ||
                  "",
              ),
              college: String(
                p.college ||
                  (collection === "reporting_audit"
                    ? p.filters?.college
                    : "") ||
                  "",
              ),
              source:
                p.source ||
                (p.module === "Events"
                  ? "events"
                  : p.module === "Programs"
                    ? "programs"
                    : ""),
              reportKey:
                p.module === "Complaints" && p.recordId
                  ? hash(request.auth.uid + ":" + p.recordId)
                  : "",

              recordTitle:
                p.module === "Complaints"
                  ? ""
                  : String(p.recordTitle || "").slice(0, 160),
              recordId:
                p.module === "Complaints" && !r.complaintDetails
                  ? ""
                  : p.recordId || p.eventId || "",
            };
          })
          .filter(
            (row) =>
              (row.module !== "Bulletin Board" ||
                [
                  "Draft saved",
                  "Created",
                  "Updated",
                  "Published reviewed announcement",
                  "Published",
                  "archive",
                  "delete",
                  "permanent-delete",
                  "restore",
                ].includes(row.action)) &&
              (!r.allOfficers ||
                row.module === "Reporting" ||
                r.modules.includes(row.module)) &&
              (!f.officer || row.officerUid === f.officer) &&
              m.activityTypeMatches(row, f.activityType) &&
              (!f.from || m.day(row.createdAtMs) >= f.from) &&
              (!f.until || m.day(row.createdAtMs) <= f.until) &&
              (!f.academicYear || row.administration === f.academicYear),
          );
        return {
          rows,
          next:
            page.docs.length > 200
              ? data.since != null
                ? {
                    id:
                      collection === "attendance_audit"
                        ? page.docs[199].ref.path
                        : page.docs[199].id,
                    at: page.docs[199].data()[timeField],
                  }
                : collection === "attendance_audit"
                  ? page.docs[199].ref.path
                  : page.docs[199].id
              : null,
          nowMs: started,
          allOfficers: r.allOfficers,
        };
      }
      fail("invalid-argument", "Invalid reporting section.");
    },
    async reportingExportAudit(request) {
      const r = await rights(request, true),
        data = request.data || {},
        f = filters(data.filters || {}),
        type = data.type;
      if (
        ![
          "attendance",
          "attendance-summary",
          "complaints",
          "complaints-summary",
          "activities",
          "students",
        ].includes(type)
      )
        fail("invalid-argument", "Invalid report type.");
      if (type === "students" && !r.has("dashboard.view"))
        fail("permission-denied", "Student analytics is not assigned to your role.");
      if (
        type.startsWith("complaints") &&
        (!r.complaints ||
          !r.complaintExport ||
          (type === "complaints" && !r.complaintDetails))
      )
        fail(
          "permission-denied",
          "Complaint export is not assigned to your role.",
        );
      if (type.startsWith("attendance")) {
        const events = data.events;
        if (!Array.isArray(events) || !events.length || events.length > 20)
          fail(
            "invalid-argument",
            "Select between one and twenty events for export.",
          );
        for (const event of events) {
          eventRef(event);
          if (type === "attendance" && !r.details[event.source])
            fail(
              "permission-denied",
              "Detailed attendance export is not assigned to your role.",
            );
        }
      }
      if (
        type === "activities" &&
        f.officer &&
        f.officer !== request.auth.uid &&
        !r.allOfficers
      )
        fail(
          "permission-denied",
          "This role can only export its own activities.",
        );
      if (data.events !== undefined) {
        if (!Array.isArray(data.events) || data.events.length > 20)
          fail("invalid-argument", "Invalid report events.");
        for (const event of data.events) eventRef(event);
      }
      const requestHash = hash(
        JSON.stringify({ type, filters: f, events: data.events || [] }),
      );
      const operationId = id(data.operationId),
        ref = db.doc(`reporting_audit/${request.auth.uid}_${operationId}`);
      await db.runTransaction(async (tx) => {
        const fresh = await history.context(tx, request, "reports.generate");
        if (!r.admin && !fresh) fail("permission-denied", "An active officer assignment is required for reporting.");
        if (fresh) {
          const has = (key) => fresh.permissions.includes(key);
          if (
            type.startsWith("complaints") &&
            (!has("complaints.report") ||
              (type === "complaints" && !has("complaints.review")))
          )
            fail("permission-denied", "Complaint export permission changed.");
          if (
            type === "attendance" &&
            data.events.some(
              (e) =>
                !has(
                  e.source === "events" ? "events.manage" : "programs.manage",
                ),
            )
          )
            fail("permission-denied", "Attendance export permission changed.");
        }
        if (type.startsWith("attendance")) {
          const { attendanceExportReady, ATTENDANCE_EXPORT_PENDING } = await import("../shared/module-analytics-model.mjs");
          const { attendanceRows } = await MODEL();
          const now = clock();
          const identityReader = { doc: path => db.doc(path), getAll: (...refs) => Promise.all(refs.map(ref => tx.get(ref))) };
          for (const item of data.events) {
            const activityRef = eventRef(item);
            const event = (await tx.get(activityRef)).data();
            if (!event || !attendanceExportReady([], event, now)) fail("failed-precondition", ATTENDANCE_EXPORT_PENDING);
            const registrations = await tx.get(activityRef.collection("registrations").select(
              "studentUid", "uid", "schemaVersion", "registeredAtMs", "registeredAt",
              "attendanceClosesAtMs", "timeInAtMs", "timeOutAtMs",
            ));
            const identified = await registrationIdentities(identityReader,
              registrations.docs.map(doc => ({ ...doc.data(), id: doc.id })));
            if (!attendanceExportReady(attendanceRows(event, [], identified, now, false), event, now)) {
              fail("failed-precondition", ATTENDANCE_EXPORT_PENDING);
            }
          }
        }
        const prior = await tx.get(ref);
        if (prior.exists && prior.data().requestHash !== requestHash)
          fail(
            "invalid-argument",
            "This export operation is already bound to another report.",
          );
        if (!prior.exists)
          tx.create(ref, {
            officerUid: request.auth.uid,
            officerName: r.profile.fullName || "",
            type,
            filters: f,
            events: data.events || [],
            requestHash,
            createdAtMs: clock(),
          });
      });
      return {
        authorized: true,
        generatedBy: r.profile.fullName || "",
        generatedByPosition: r.profile.officePosition || (r.admin ? "System Administrator" : ""),
        atMs: clock(),
      };
    },
  };
}
function mTime(value) {
  if (value == null) return null;
  return (
    value.toMillis?.() ??
    value.toDate?.()?.getTime() ??
    (typeof value === "number" ? value : new Date(value).getTime())
  );
}
module.exports = { createReportingHandlers, filters };
