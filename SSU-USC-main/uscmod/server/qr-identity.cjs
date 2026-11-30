"use strict";
const { createHash, randomBytes } = require("node:crypto");
const { ServiceError } = require("./settings.cjs");

const hashQrToken = token => createHash("sha256").update(token).digest("hex");
const newQrToken = () => randomBytes(32).toString("base64url");

async function personalQr(tx, db, uid, clock, makeToken = newQrToken) {
  const ref = db.doc(`student_qr/${uid}`);
  const { token: existing } = (await tx.get(ref)).data() || {};
  if (existing) return `ssu-qr:${existing}`;
  const token = makeToken();
  const index = db.doc(`student_qr_tokens/${hashQrToken(token)}`);
  if ((await tx.get(index)).exists) throw new ServiceError("aborted", "QR assignment conflict. Retry.");
  tx.create(ref, { uid, token, createdAtMs: clock() });
  tx.create(index, { uid });
  return `ssu-qr:${token}`;
}

async function lookupQr(tx, db, payload) {
  if (!/^ssu-qr:[A-Za-z0-9_-]{43}$/.test(typeof payload === "string" ? payload : "")) {
    throw new ServiceError("invalid-argument", "Invalid or unrecognized QR code.");
  }
  const token = payload.slice(7);
  const { uid } = (await tx.get(db.doc(`student_qr_tokens/${hashQrToken(token)}`))).data() || {};
  if (!/^[\w-]{1,128}$/.test(uid || "") ||
      (await tx.get(db.doc(`student_qr/${uid}`))).data()?.token !== token) {
    throw new ServiceError("not-found", "Invalid or unrecognized QR code.");
  }
  return uid;
}

module.exports = { personalQr, lookupQr };
