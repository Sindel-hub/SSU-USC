"use strict";
const { ServiceError } = require("./settings.cjs");

const TERM_PATH = "enrollment_settings/current";
const statusPath = uid => "enrollment_status/" + uid;

function requiresPortalEnrollment(profile) {
  return profile.selfRegistered === true && profile.schoolProvisioned !== true;
}

function enrollmentStatus(record, term, now) {
  if (!record) return "unverified";
  if (!term?.id || record.termId !== term.id || !(term.expiresAtMs > now)) return "expired";
  if (record.status === "pending" && now >= record.reviewByMs) return "resubmit";
  return record.status;
}

async function hasVerifiedEnrollment(read, uid, clock) {
  const [term, record] = await Promise.all([read(TERM_PATH), read(statusPath(uid))]);
  return enrollmentStatus(record.data(), term.data(), clock()) === "verified";
}

async function requirePortalEnrollment(profile, read, uid, clock) {
  if (requiresPortalEnrollment(profile) && !await hasVerifiedEnrollment(read, uid, clock)) {
    throw new ServiceError("failed-precondition", "Verify your enrollment for the current semester to access student modules.");
  }
}

module.exports = { TERM_PATH, statusPath, requiresPortalEnrollment, enrollmentStatus, hasVerifiedEnrollment, requirePortalEnrollment };
