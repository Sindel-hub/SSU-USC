
'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { academicYear, canonicalDepartment, canonicalProgram } = require('../functions/student-records-model.js');
const { ServiceError } = require('./settings.cjs');
const { inspectEnrollmentImage } = require('./enrollment-ocr.cjs');

const TERM_PATH = 'enrollment_settings/current';
const MAX_EVIDENCE_BYTES = 650 * 1024;
const EVIDENCE_LIFETIME_MS = 30 * 86400000;
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (code, message) => { throw new ServiceError(code, message); };

function text(value, max) {
  return typeof value === 'string' && value.length <= max ? value.normalize('NFKC').trim().replace(/\s+/g, ' ') : '';
}

function registrationDetails(input) {
  const studentId = text(input.studentId, 64);
  const fullName = text(input.fullName, 120);
  const college = canonicalDepartment(text(input.college, 100));
  const program = canonicalProgram(college, text(input.program, 160));
  const year = input.yearLevel;
  const section = text(input.section, 30);
  if (!/^\d{1,64}$/.test(studentId) || fullName.length < 2 || !/\p{L}/u.test(fullName) || !college || !program || !Number.isInteger(year) || year < 1 || year > 6 || (input.section && !section)) {
    fail('invalid-argument', 'Enter a valid Student ID, name, college, program and year level.');
  }
  const yearLevel = year + (['th', 'st', 'nd', 'rd'][year] || 'th') + ' Year';
  return { studentId, fullName, college, program, yearLevel, section };
}

function academicTerm(input, now) {
  let year;
  try { year = academicYear(input.academicYear); }
  catch { fail('invalid-argument', 'Enter an academic year such as 2026-2027.'); }
  const semester = input.semester;
  const endDate = text(input.endDate, 10);
  const endDay = Date.parse(endDate + 'T00:00:00+08:00');
  if (!['1', '2', 'summer'].includes(semester) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) ||
      !Number.isFinite(endDay) || new Date(endDay + 28800000).toISOString().slice(0, 10) !== endDate ||
      !year.split('-').includes(endDate.slice(0, 4)) || endDay + 86400000 <= now) {
    fail('invalid-argument', 'Choose a semester and a future end date within that academic year.');
  }
  return { id: year + '-' + semester, academicYear: year, semester, endDate, expiresAtMs: endDay + 86400000,
    ...(typeof input.autoAccept === 'boolean' ? { autoAccept: input.autoAccept } : {}) };
}

function currentStatus(record, term, now) {
  if (!record) return 'unverified';
  if (record.termId !== term?.id || term?.expiresAtMs <= now) return 'expired';
  if (record.status === 'pending' && now >= record.reviewByMs) return 'resubmit';
  return record.status;
}

function imageDimensions(bytes, mime) {
  if (mime === 'image/png') {
    if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return [];
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  for (let offset = 2; offset + 4 <= bytes.length;) {
    if (bytes[offset++] !== 255) return [];
    while (offset < bytes.length && bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return [];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) return [];
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      return [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    offset += length;
  }
  return [];
}

function evidenceImage(input) {
  if (typeof input.image !== 'string' || input.image.length > Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(input.image) || input.image.length % 4 !== 0) {
    fail('invalid-argument', 'Upload a JPG or PNG image no larger than 650 KB.');
  }
  const bytes = Buffer.from(input.image, 'base64');
  const header = bytes.subarray(0, 8).toString('hex');
  const mime = header.startsWith('ffd8ff') ? 'image/jpeg' : header === '89504e470d0a1a0a' ? 'image/png' : null;
  const [width, height] = mime ? imageDimensions(bytes, mime) : [];
  if (!width || !height || width > 3000 || height > 3000 || bytes.length > MAX_EVIDENCE_BYTES) {
    fail('invalid-argument', 'Upload a valid JPG or PNG image no larger than 650 KB and 3000 pixels per side.');
  }
  return { bytes, mime };
}

function createStudentAccessHandlers({ db, adminAuth, passwordIdentity, requireActiveRole, requireRecentAuth, requireOfficerPermission, clock = Date.now, inspectImage = inspectEnrollmentImage }) {
  const termRef = db.doc(TERM_PATH);
  const statusRef = uid => db.doc('enrollment_status/' + uid);
  const fileRef = uid => db.doc('enrollment_evidence_files/' + uid);
  const draftRef = uid => db.doc('student_registration_drafts/' + uid);
  const uidPattern = /^[A-Za-z0-9_-]{1,128}$/;
  const getStudent = request => requireActiveRole(request, ['student']);
  const reviewAccess = request => requireOfficerPermission(request, 'enrollment.review');

  function audit(tx, request, action, data) {
    tx.create(db.collection('enrollment_audit').doc(), { action, actorUid: request.auth.uid, at: new Date(clock()), ...data });
  }

  async function analyze(bytes, identity, term) {
    try { return await inspectImage(bytes, identity, term); }
    catch { return { outcome: 'unavailable', fields: {} }; }
  }

  function enrollmentIdentity(profile, academicRecord, uid) {
    const linked = academicRecord?.accountUid === uid && academicRecord.studentId === profile.studentId;
    const saved = key => (linked && academicRecord[key]) || profile[key] || '';
    return {
      fullName: saved('fullName'), studentId: profile.studentId, college: saved('college'), program: saved('program'),
      yearLevel: saved('yearLevel'), section: saved('section')
    };
  }

  function registrationEmail(token) {
    const email = text(token.email, 200).toLowerCase();
    if (token.firebase?.sign_in_provider !== 'password' || (token.role && token.role !== 'student') ||
        !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.endsWith('@student.ssu-usc.local')) {
      fail('permission-denied', 'Sign in with your registration email to continue.');
    }
    return email;
  }

  return {
    async studentRegistrationDraft(request) {
      const { uid, token } = request.auth;
      const email = registrationEmail(token);
      const ref = draftRef(uid);
      if (request.data.mode === 'read') {
        const saved = (await ref.get()).data();
        return { hasDraft: saved?.email === email && saved.expiresAtMs > clock() };
      }
      const details = registrationDetails(request.data);
      await db.runTransaction(async tx => {
        const profile = await tx.get(db.doc('users/' + uid));
        if (profile.exists) fail('already-exists', 'This account is already registered.');
        tx.set(ref, { email, details, expiresAtMs: clock() + 7 * 86400000 });
      });
      return { saved: true };
    },

    async studentLoginWithId(request) {
      const studentId = request.data.studentId, password = request.data.password;
      const invalid = () => fail('unauthenticated', 'Invalid Student ID or password.');
      if (typeof studentId !== 'string' || !/^\d{1,64}$/.test(studentId) ||
          typeof password !== 'string' || !password || password.length > 4096) invalid();
      try {
        const [claim, alias, school] = await Promise.all([
          db.doc('student_id_claims/' + studentId).get(), db.doc('login_aliases/id_' + studentId).get(),
          db.doc('school_accounts/' + studentId).get()
        ]);
        const uid = !alias.exists && (!school.exists || school.data()?.uid === claim.data()?.uid) ? claim.data()?.uid : null;
        const profile = uid ? (await db.doc('users/' + uid).get()).data() : null;
        const active = profile?.selfRegistered === true && profile.studentId === studentId && profile.role === 'student' &&
          profile.accountStatus === 'approved' && profile.isActive === true && profile.studentStanding === 'active' &&
          !profile.accountRemoved && !profile.accountRemovalPending;
        const account = active ? await adminAuth.getUser(uid) : null;
        const email = account?.emailVerified && !account.disabled ? account.email : '';
        const provenUid = await passwordIdentity(email || 'unavailable@invalid.invalid', password);
        if (email && provenUid === uid) return { uid, authEmail: email };
      } catch { /* Credential failures all return the same response. */ }
      invalid();
    },

    async selfRegisterStudent(request) {
      const { uid, token } = request.auth;
      const email = registrationEmail(token);
      if (token.email_verified !== true) fail('permission-denied', 'Confirm your registration email and sign in to continue.');
      const profileRef = db.doc('users/' + uid);
      const input = request.data;
      return db.runTransaction(async tx => {
        const profile = await tx.get(profileRef);
        if (profile.exists) {
          const current = profile.data();
          if (current.selfRegistered !== true || current.role !== 'student' || current.accountStatus !== 'approved' ||
              current.isActive === false || current.accountRemoved || current.accountRemovalPending ||
              (current.studentStanding && current.studentStanding !== 'active')) {
            fail('permission-denied', 'This account cannot complete self-registration. Use your usual sign-in or contact the USC office.');
          }
          return { registered: true };
        }
        const draft = await tx.get(draftRef(uid));
        const saved = draft.data();
        const details = input.studentId ? registrationDetails(input) :
          saved?.email === email && saved.expiresAtMs > clock() ? saved.details : null;
        if (!details) fail('failed-precondition', 'Enter your student details to finish registration.');
        const id = details.studentId;
        const claim = db.doc('student_id_claims/' + id);
        const reserved = await Promise.all([
          tx.get(claim), tx.get(db.doc('school_accounts/' + id)), tx.get(db.doc('login_aliases/id_' + id)),
          tx.get(db.doc('login_aliases/email_' + digest(email))), tx.get(db.doc('student_record_ids/' + id)),
          tx.get(db.doc('student_masterlist/' + id)), tx.get(db.collection('users').where('studentId', '==', id))
        ]);
        const existingUser = reserved.pop().docs.some(doc => doc.data().idReservationsReleased !== true);
        if (existingUser || reserved.some(doc => doc.exists)) {
          fail('already-exists', 'An account or school record already uses these details. Use your existing account or contact the USC office.');
        }
        const now = new Date(clock());
        // Never publish the registrant's email through the public school login-alias collection.
        tx.create(claim, { uid, studentId: id, createdBy: uid, createdAt: now });
        tx.create(profileRef, {
          ...details, uid, email, authEmail: email, institutionalEmail: null, role: 'student',
          accountStatus: 'approved', isActive: true, studentStanding: 'active', selfRegistered: true, schoolProvisioned: false,
          isVerifiedStudent: false, createdAt: now, updatedAt: now
        });
        if (draft.exists) tx.delete(draft.ref);
        return { registered: true };
      });
    },

    async enrollmentStatus(request) {
      await getStudent(request);
      const [saved, semester] = await Promise.all([statusRef(request.auth.uid).get(), termRef.get()]);
      const record = saved.data(), term = semester.data(), now = clock();
      return {
        status: currentStatus(record, term, now),
        term: term && term.expiresAtMs > now ? term : null,
        note: record?.termId === term?.id && term?.expiresAtMs > now ? record?.note || '' : ''
      };
    },

    async enrollmentTermSave(request) {
      await requireActiveRole(request, ['admin']);
      requireRecentAuth(request, 'Sign in again before setting the verification semester.');
      const requestedTerm = academicTerm(request.data, clock());
      return db.runTransaction(async tx => {
        const previous = await tx.get(termRef);
        const term = { ...requestedTerm, autoAccept: requestedTerm.autoAccept ??
          (previous.data()?.id === requestedTerm.id && previous.data()?.autoAccept === true) };
        const existingTerm = await tx.get(db.doc('enrollment_terms/' + term.id));
        if (existingTerm.exists && (previous.data()?.id !== term.id || existingTerm.data().expiresAtMs <= clock())) {
          fail('failed-precondition', 'A term that ended or was replaced cannot be reopened.');
        }
        tx.set(termRef, term);
        tx.set(existingTerm.ref, term);
        audit(tx, request, 'term-set', { termId: term.id, expiresAtMs: term.expiresAtMs });
        return { term };
      });
    },

    async enrollmentEvidenceSubmit(request) {
      const profile = await getStudent(request);
      const { uid } = request.auth;
      const { bytes, mime } = evidenceImage(request.data);
      const submission = await db.runTransaction(async tx => {
        const [semester, saved, academicRecord] = await Promise.all([
          tx.get(termRef), tx.get(statusRef(uid)), tx.get(db.doc('student_records/' + uid))
        ]);
        const term = semester.data(), record = saved.data(), now = clock();
        if (!term || now >= term.expiresAtMs) fail('failed-precondition', 'The USC has not opened enrollment verification for the current semester.');
        const status = currentStatus(record, term, now);
        if (!['unverified', 'expired', 'resubmit'].includes(status)) fail('failed-precondition', 'Your current enrollment submission cannot be replaced.');
        const reviewByMs = Math.min(now + EVIDENCE_LIFETIME_MS, term.expiresAtMs);
        const submissionId = randomBytes(16).toString('hex');
        const identity = enrollmentIdentity(profile, academicRecord.data(), uid);
        tx.set(statusRef(uid), { status: 'pending', termId: term.id, submissionId, submittedAtMs: now, reviewByMs, identity });
        tx.set(fileRef(uid), { bytes, mime, submissionId, expiresAt: new Date(reviewByMs) });
        audit(tx, request, 'submitted', { targetUid: uid, termId: term.id, submissionId });
        return { submissionId, identity, term };
      });
      const comparison = await analyze(bytes, submission.identity, submission.term);
      return db.runTransaction(async tx => {
        const [semester, saved] = await Promise.all([tx.get(termRef), tx.get(statusRef(uid))]);
        const term = semester.data(), current = saved.data(), now = clock();
        const status = currentStatus(current, term, now);
        if (current?.submissionId !== submission.submissionId || status !== 'pending') return { status };

        const automaticApproval = comparison.outcome === 'match' && term.autoAccept === true;
        const note = {
          outdated: 'The semester or academic year on your form appears outdated. Upload a current enrollment form.',
          unreadable: 'The printed fields could not be read. Upload a clearer image of the complete form.'
        }[comparison.outcome];
        if (automaticApproval || note) {
          const next = automaticApproval ? 'verified' : 'resubmit';
          tx.set(statusRef(uid), {
            termId: term.id, status: next, note: note || '', comparison, decidedAtMs: now, decidedBy: 'ocr'
          });
          tx.delete(fileRef(uid));
          audit(tx, request, 'ocr-' + next, { targetUid: uid, termId: term.id, submissionId: submission.submissionId });
          return { status: next };
        }
        tx.update(statusRef(uid), { comparison });
        return { status: 'pending' };
      });
    },

    async enrollmentReviewList(request) {
      const reviewer = await reviewAccess(request);
      const after = request.data.after;
      if (after != null && (typeof after !== 'string' || !uidPattern.test(after))) fail('invalid-argument', 'Invalid review cursor.');
      let list = db.collection('enrollment_status').where('status', '==', 'pending').orderBy('__name__').limit(51);
      if (after) list = list.startAfter(after);
      const [semester, page] = await Promise.all([termRef.get(), list.get()]);
      const term = semester.data(), now = clock();
      const entries = page.docs.slice(0, 50).filter(row => currentStatus(row.data(), term, now) === 'pending');
      return {
        term: term || null, canManageTerm: reviewer.role === 'admin',
        requests: entries.map(row => {
          const { identity, submittedAtMs, submissionId, comparison } = row.data();
          return { uid: row.id, identity, submittedAtMs, submissionId, comparison: comparison?.outcome || null };
        }),
        next: page.docs.length > 50 ? page.docs[49].id : null
      };
    },

    async enrollmentReviewEvidence(request) {
      await reviewAccess(request);
      const { uid, submissionId, comparisonOnly } = request.data;
      if (typeof uid !== 'string' || !uidPattern.test(uid)) fail('invalid-argument', 'Invalid submission.');
      const [semester, saved, evidence] = await Promise.all([termRef.get(), statusRef(uid).get(), fileRef(uid).get()]);
      const record = saved.data(), file = evidence.data();
      if (!file || record?.submissionId !== submissionId || file.submissionId !== submissionId ||
          currentStatus(record, semester.data(), clock()) !== 'pending') fail('not-found', 'This submission is no longer available.');
      const bytes = Buffer.from(file.bytes);
      let comparison = record.comparison;
      if (!comparison?.outcome || comparison.outcome === 'unavailable') {
        const analyzed = await analyze(bytes, record.identity, semester.data());
        comparison = await db.runTransaction(async tx => {
          const [latest, latestTerm] = await Promise.all([tx.get(statusRef(uid)), tx.get(termRef)]);
          const current = latest.data();
          if (current?.submissionId !== submissionId ||
              currentStatus(current, latestTerm.data(), clock()) !== 'pending') {
            fail('not-found', 'This submission is no longer available.');
          }
          if (current.comparison?.outcome && current.comparison.outcome !== 'unavailable') return current.comparison;
          tx.update(statusRef(uid), { comparison: analyzed });
          return analyzed;
        });
      }
      if (comparisonOnly === true) return { comparison };
      return { mime: file.mime, image: bytes.toString('base64'), comparison };
    },

    async enrollmentPurgeExpired(request) {
      await requireActiveRole(request, ['admin']);
      requireRecentAuth(request, 'Sign in again before removing expired enrollment images.');
      const cutoff = new Date(clock());
      return db.runTransaction(async tx => {
        const files = await tx.get(db.collection('enrollment_evidence_files').where('expiresAt', '<=', cutoff).limit(50));
        for (const file of files.docs) tx.delete(file.ref);
        if (files.size) audit(tx, request, 'expired-images-deleted', { count: files.size });
        return { removed: files.size };
      });
    },

    async enrollmentReviewDecide(request) {
      await reviewAccess(request);
      const { uid, submissionId, decision } = request.data;
      const note = text(request.data.note, 500);
      if (typeof uid !== 'string' || !uidPattern.test(uid) || !['verified', 'resubmit', 'rejected'].includes(decision) ||
          (decision !== 'verified' && !note)) fail('invalid-argument', 'Choose a decision and provide a reason for a rejection or resubmission.');
      return db.runTransaction(async tx => {
        const [semester, saved, evidence] = await Promise.all([tx.get(termRef), tx.get(statusRef(uid)), tx.get(fileRef(uid))]);
        const term = semester.data(), record = saved.data(), now = clock();
        if (record?.submissionId !== submissionId || !evidence.exists || currentStatus(record, term, now) !== 'pending') {
          fail('failed-precondition', 'This submission changed or expired. Refresh the review queue.');
        }
        tx.set(statusRef(uid), {
          termId: term.id, status: decision, note, comparison: record.comparison || null, decidedAtMs: now, decidedByUid: request.auth.uid
        });
        tx.delete(fileRef(uid));
        audit(tx, request, decision, { targetUid: uid, termId: term.id, submissionId });
        return { status: decision };
      });
    }
  };
}

module.exports = { createStudentAccessHandlers };
