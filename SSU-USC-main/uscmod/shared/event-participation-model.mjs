import { SSU_PROGRAMS, formatSsuProgram } from "../usc-admin/student-registration/js/ssu-programs.js";
import { activityScheduleEnd, classifyEngagement } from "./engagement-report-model.mjs";

export const PARTICIPATION_STATUSES = Object.freeze([
  "Not Registered",
  "Registered",
  "Checked In",
  "Completed",
  "Incomplete",
  "Absent",
]);
export function milliseconds(value) {
  if (typeof value === "number") return value;
  return (
    value?.toMillis?.() ??
    value?.toDate?.()?.getTime() ??
    (value ? new Date(value).getTime() : 0)
  );
}
export function academicSnapshot(profile = {}) {
  return Object.fromEntries(
    ["studentId", "fullName", "college", "program", "yearLevel", "section"].map(
      (key) => [
        key,
        String(
          profile[key] || (key === "college" ? profile.department : "") || "",
        ).trim(),
      ],
    ),
  );
}
export function eligibleForEvent(event, profile) {
  const target = event.targetParticipants || {};
  const academic = academicSnapshot(profile);
  if (target.programsByCollege) {
    if (!target.college?.length) return true;
    const college = academic.college.replace(/ \(.*\)$/, "");
    if (!target.college.includes(college)) return false;
    const programs = target.programsByCollege[college];
    return !programs?.length || programs.includes(formatSsuProgram(college, academic.program));
  }
  return ["college", "program", "yearLevel", "section"].every(
    (key) => !target[key]?.length || target[key].includes(academic[key]),
  );
}
export function completedPortalAttendanceCutoff(event, now) {
  if (event.registrationMode !== "internal" || classifyEngagement(event, now) !== "Completed") return 0;
  const completedAt = milliseconds(event.completedAtMs || event.completedAt) || activityScheduleEnd(event);
  if (!(completedAt > 0) || completedAt > now) return 0;
  return Math.max(completedAt, milliseconds(event.registrationClosesAtMs) || 0,
    milliseconds(event.timeInClosesAtMs) || 0, milliseconds(event.timeOutClosesAtMs) || 0);
}
export function participationStatus(record, event, now = Date.now()) {
  if (!record) return "Not Registered";
  if (record.timeOutAtMs != null) return "Completed";
  let closing = milliseconds(record.attendanceClosesAtMs);
  if (!closing) {
    // Older portal registrations can lack a saved cutoff. Use the activity's
    // schedule only when the registration belongs to its monitored window.
    const opens = milliseconds(event.registrationOpensAtMs);
    const closes = milliseconds(event.registrationClosesAtMs);
    const registeredAt = milliseconds(record.registeredAtMs || record.registeredAt);
    const hasMonitoredRegistration = event.participationVersion === 1 &&
      event.registrationMode === "internal" &&
      opens > 0 && registeredAt >= opens && registeredAt < closes;
    if (record.schemaVersion === 1 || hasMonitoredRegistration)
      closing = milliseconds(event.timeOutClosesAtMs);
    // Official completion provides a cutoff for older portal registrations.
    if (!closing && registeredAt > 0) {
      const completedCutoff = completedPortalAttendanceCutoff(event, now);
      if (registeredAt < completedCutoff) closing = completedCutoff;
    }
  }
  const closed = closing > 0 && now >= closing;
  if (record.timeInAtMs != null) return closed ? "Incomplete" : "Checked In";
  return closed ? "Absent" : "Registered";
}
export function registrationState(event, profile, record, now = Date.now()) {
  if (record) return participationStatus(record, event, now);
  if(event.eligibilityPolicyVersion===1&&event.eligibilitySnapshotState!=='ready')return 'Preparing registration';
  if (!eligibleForEvent(event, profile)) return "Not Eligible";
  if (
    now >=
    milliseconds(
      event.timeOutClosesAtMs ||
        `${event.eventDate}T${event.endTime || "23:59"}:00+08:00`,
    )
  )
    return "Event Completed";
  if (now < milliseconds(event.registrationOpensAtMs))
    return "Registration Not Yet Open";
  if (
    now >=
    milliseconds(event.registrationClosesAtMs || event.registrationDeadline)
  )
    return "Registration Closed";
  return "Register";
}
export function attendanceDuration(record) {
  return record?.timeInAtMs != null && record?.timeOutAtMs != null
    ? Math.max(0, record.timeOutAtMs - record.timeInAtMs)
    : null;
}
export function manilaTime(value) {
  const ms = milliseconds(value);
  return ms
    ? new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short",
      }).format(ms)
    : "—";
}
export function durationLabel(value) {
  if (value == null) return "—";
  const minutes = Math.floor(value / 60000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export function validateParticipationSchedule(input) {
  const fields = [
    "registrationOpensAtMs",
    "registrationClosesAtMs",
    "timeInOpensAtMs",
    "timeInClosesAtMs",
    "timeOutOpensAtMs",
    "timeOutClosesAtMs",
  ];
  if (
    !fields.every((key) => Number.isSafeInteger(input[key]) && input[key] > 0)
  )
    throw Error("Complete all registration and attendance schedules.");
  if (
    input.registrationOpensAtMs >= input.registrationClosesAtMs ||
    input.timeInOpensAtMs >= input.timeInClosesAtMs ||
    input.timeOutOpensAtMs >= input.timeOutClosesAtMs ||
    input.timeOutOpensAtMs < input.timeInOpensAtMs ||
    input.timeOutClosesAtMs < input.timeInClosesAtMs ||
    input.registrationClosesAtMs > input.timeOutClosesAtMs
  )
    throw Error("Check registration and attendance schedule order.");
  const target = input.targetParticipants || {};
  if (
    typeof target !== "object" ||
    Array.isArray(target) ||
    Object.keys(target).some(
      (key) => !["college", "program", "yearLevel", "section", "programsByCollege"].includes(key),
    )
  )
    throw Error("Invalid participant groups.");
  const result = Object.fromEntries(fields.map((key) => [key, input[key]]));
  result.targetParticipants = {};
  for (const key of ["college", "program", "yearLevel", "section"]) {
    const values = target[key] || [];
    if (
      !Array.isArray(values) ||
      values.length > 100 ||
      values.some(
        (value) =>
          typeof value !== "string" || !value.trim() || value.length > 160,
      )
    )
      throw Error("Invalid participant groups.");
    result.targetParticipants[key] = [
      ...new Set(values.map((value) => value.trim())),
    ];
  }
  if (Object.hasOwn(target, "programsByCollege")) {
    const groups = target.programsByCollege;
    if (!groups || typeof groups !== "object" || Array.isArray(groups) ||
        result.targetParticipants.program.length || result.targetParticipants.yearLevel.length ||
        result.targetParticipants.section.length) {
      throw Error("Invalid department and program audience.");
    }
    const colleges = result.targetParticipants.college;
    if (input.audience !== (colleges.length ? "Selected Group" : "All Departments")) {
      throw Error("Choose at least one department for a selected group, or use All Departments.");
    }
    if (Object.keys(groups).some(college => !colleges.includes(college))) {
      throw Error("Choose departments before selecting their programs.");
    }
    result.targetParticipants.programsByCollege = Object.fromEntries(colleges.map(college => {
      if (!Object.hasOwn(SSU_PROGRAMS, college)) throw Error("Select a valid department.");
      const programs = Object.hasOwn(groups, college) ? groups[college] : [];
      if (!Array.isArray(programs) || programs.some(program => !SSU_PROGRAMS[college].includes(program))) {
        throw Error("Select programs offered by their department.");
      }
      return [college, [...new Set(programs)]];
    }));
  }
  return {
    ...result,
    participationVersion: 1,
    registrationMode: "internal",
    externalRegistrationUrl: "",
  };
}
