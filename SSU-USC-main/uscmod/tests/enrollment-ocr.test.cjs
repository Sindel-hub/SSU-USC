
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareEnrollment, inspectEnrollmentImage } = require('../server/enrollment-ocr.cjs');
const { createStudentAccessHandlers } = require('../server/student-access.cjs');
const { historyFixture } = require('./helpers/officer-history-fixture.cjs');

const identity = {
  studentId: '001231', fullName: 'Ana Mariá Sample', college: 'College of Engineering',
  yearLevel: '3rd Year', section: 'A-2'
};
const term = { semester: '1', academicYear: '2026-2027' };
const expected = [
  'SAMAR STATE UNIVERSITY', 'Student ID: 001-231', 'Student Name: Sample, Ana Maria',
  'Academic year: 2026-27', 'First Semester', 'College: College of Engineering', 'Year Level: 3', 'Section: A-2'
];
const recognized = strings => strings.map(text => ({ text, reliable: true }));

test('normalizes name order, leading zero ID, college, and term format', () => {
  const result = compareEnrollment(recognized(expected), identity, term);
  assert.equal(result.outcome, 'match');
  assert.equal(result.fields.studentId, 'match');
  assert.equal(result.fields.fullName, 'match');
  assert.equal(result.fields.yearLevel, 'match');
  assert.equal(result.fields.program, 'not-applicable');
});
test('inconsistent account data and uncertain required readings go to review', () => {
  const lines = recognized(expected);
  lines[1].text = 'Student ID: 001239';
  lines[2].reliable = false;
  lines[7].text = 'Section: B-2';
  const result = compareEnrollment(lines, identity, term);
  assert.equal(result.outcome, 'review');
  assert.equal(result.fields.studentId, 'mismatch');
  assert.equal(result.fields.fullName, 'uncertain');
  assert.equal(result.fields.section, 'mismatch');
});
test('outdated or unreadable forms call for resubmission', () => {
  const old = recognized(expected.map(value => value.replace('2026-27', '2025-26')));
  assert.equal(compareEnrollment(old, identity, term).outcome, 'outdated');
  assert.equal(compareEnrollment([], identity, term).outcome, 'unreadable');
});

const blank = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABeSURBVGhD7c+xDQAwCMAw/n+63XnAQorHbJl33OxwTQNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgPaB8pT0sJ143N+AAAAAElFTkSuQmCC',
  'base64'
);

test('packaged OCR opens a valid PNG and recognizes a blank form as unreadable', async () => {
  assert.equal((await inspectEnrollmentImage(blank, identity, term)).outcome, 'unreadable');
});

function pendingReview(inspectImage) {
  const f = historyFixture();
  const termId = '2026-2027-1', submissionId = 'test-form';
  const bytes = Buffer.from([1, 2, 3, 4]);
  f.records.set('enrollment_settings/current', { ...term, id: termId, expiresAtMs: f.now + 2000 });
  const record = {
    termId, submissionId, identity, status: 'pending', reviewByMs: f.now + 1000,
    comparison: { outcome: 'unavailable', fields: {} }
  };
  f.records.set('enrollment_status/first', record);
  f.records.set('enrollment_evidence_files/first', { submissionId, bytes, mime: 'image/png' });
  const handlers = createStudentAccessHandlers({ db: f.db, ...f.authorization, clock: () => f.now, inspectImage });
  const review = (uid = 'admin', comparisonOnly = true) =>
    handlers.enrollmentReviewEvidence(f.req(uid, { uid: 'first', submissionId, comparisonOnly }));
  return { f, review, bytes };
}

test('an authorized retry checks saved evidence and returns only comparison results', async () => {
  let attempts = 0;
  const { f, review, bytes } = pendingReview(async (input, storedIdentity) => {
    attempts++;
    assert.deepEqual(input, bytes);
    assert.deepEqual(storedIdentity, identity);
    return { outcome: 'review', fields: { studentId: 'mismatch' } };
  });
  await assert.rejects(review('first'), { code: 'permission-denied' });
  const result = await review();
  assert.deepEqual(result, { comparison: { outcome: 'review', fields: { studentId: 'mismatch' } } });
  assert.equal(f.records.get('enrollment_status/first').status, 'pending');
  assert.deepEqual(await review(), result);
  assert.equal(attempts, 1);
  assert.equal((await review('admin', false)).image, bytes.toString('base64'));
});

test('a slow OCR failure preserves a successful concurrent comparison', async () => {
  const started = Promise.withResolvers(), completeSlow = Promise.withResolvers();
  let attempts = 0;
  const { f, review } = pendingReview(async () => {
    if (++attempts === 1) {
      started.resolve();
      await completeSlow.promise;
      return { outcome: 'unavailable', fields: {} };
    }
    return { outcome: 'match', fields: { studentId: 'match' } };
  });
  const slow = review();
  await started.promise;
  const fast = await review();
  completeSlow.resolve();
  assert.deepEqual(await slow, fast);
  assert.deepEqual(f.records.get('enrollment_status/first').comparison, fast.comparison);
});

test('self-registered students retain enrollment access while protected services require current verification', async () => {
  const f = historyFixture();
  const profile = f.records.get('users/first');
  Object.assign(profile, { selfRegistered: true, schoolProvisioned: false, requiresEnrollmentForPortal: true });
  const handlers = createStudentAccessHandlers({
    db: f.db, ...f.authorization, clock: () => f.now,
    inspectImage: async () => ({ outcome: 'match', fields: {} })
  });
  const status = () => handlers.enrollmentStatus(f.req('first'));
  const protectedAccess = () => f.authorization.requireActiveRole(f.req('first'), ['student']);
  assert.equal((await status()).portalAccess, false);
  await assert.rejects(protectedAccess(), { code: 'failed-precondition' });

  const term = { id: 'current', expiresAtMs: f.now + 60000 };
  f.records.set('enrollment_settings/current', term);
  assert.deepEqual(await handlers.enrollmentEvidenceSubmit(f.req('first', { image: blank.toString('base64') })), { status: 'pending' });
  assert.equal((await status()).portalAccess, false);
  for (const [record, allowed] of [
    [{ termId: 'current', status: 'pending', reviewByMs: f.now + 5000 }, false],
    [{ termId: 'current', status: 'rejected' }, false],
    [{ termId: 'previous', status: 'verified' }, false],
    [{ termId: 'current', status: 'verified' }, true]
  ]) {
    f.records.set('enrollment_status/first', record);
    assert.equal((await status()).portalAccess, allowed);
    if (allowed) await protectedAccess();
    else await assert.rejects(protectedAccess(), { code: 'failed-precondition' });
  }
  term.expiresAtMs = f.now;
  assert.equal((await status()).status, 'expired');
  await assert.rejects(protectedAccess(), { code: 'failed-precondition' });

  // Existing registrations predate the enrollment requirement.
  delete profile.requiresEnrollmentForPortal;
  assert.equal((await status()).portalAccess, true);
  await protectedAccess();
});

test('only accounts created by the updated registration flow get the enrollment requirement', async () => {
  const f = historyFixture();
  const existing = f.records.get('users/first');
  Object.assign(existing, { selfRegistered: true, schoolProvisioned: false });
  const handlers = createStudentAccessHandlers({ db: f.db, ...f.authorization, clock: () => f.now });
  const register = (uid, data) => handlers.selfRegisterStudent({
    auth: { uid, token: { email: uid + '@example.invalid', email_verified: true, firebase: { sign_in_provider: 'password' } } },
    data
  });
  await register('first', {});
  assert.equal(f.records.get('users/first').requiresEnrollmentForPortal, undefined);
  assert.equal((await handlers.enrollmentStatus(f.req('first'))).portalAccess, true);

  await register('new-student', {
    studentId: '770010', fullName: 'Synthetic New Student', college: 'College of Arts and Sciences',
    program: 'Bachelor of Science in Information Technology', yearLevel: 1, requiresEnrollmentForPortal: false
  });
  assert.equal(f.records.get('users/new-student').requiresEnrollmentForPortal, true);
  await assert.rejects(f.authorization.requireActiveRole(f.req('new-student'), ['student']), {
    code: 'failed-precondition'
  });
  assert.equal((await handlers.enrollmentStatus(f.req('new-student'))).portalAccess, false);
});
