"use strict";

const validUid = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value);

// A persisted studentUid is the registration's historical account link.
// Older documents can use their key only when it resolves to a student account.
async function registrationIdentities(db, records) {
  const legacyKeys = [...new Set(records
    .filter(record => !validUid(record.studentUid))
    .flatMap(record => [record.uid, record.id].filter(validUid)))];
  const verified = new Set();
  for (let index = 0; index < legacyKeys.length; index += 100) {
    const keys = legacyKeys.slice(index, index + 100);
    const refs = keys.map(uid => db.doc("users/" + uid));
    const users = db.getAll ? await db.getAll(...refs) : await Promise.all(refs.map(ref => ref.get()));
    users.forEach((user, offset) => {
      const profile = user.data();
      if (profile?.role === "student" || profile?.schoolProvisioned === true) verified.add(keys[offset]);
    });
  }
  return records.map(record => {
    const historical = new Set([record.uid, record.id].filter(uid => verified.has(uid)));
    const uid = validUid(record.studentUid) ? record.studentUid
      : historical.size === 1 ? [...historical][0] : null;
    return { ...record, uid: uid || "unverified:" + record.id, studentUid: uid, identityVerified: Boolean(uid) };
  });
}

module.exports = { registrationIdentities };
