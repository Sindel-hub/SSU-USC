import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import { normalizeOfficerPermissions, permissionsForOfficerPosition } from '../shared/officer-permissions.js';
const require = createRequire(import.meta.url);
const { historyFixture } = require('./helpers/officer-history-fixture.cjs');
const { POSITIONS } = require('../server/officer-history.cjs');
const { DEPARTMENTS } = require('../functions/needs-assessment-model.js');
test('active President can delete an open complaint and its attachments with one audit entry', async () => {
  const f = historyFixture();
  await f.assign('first', 'President');
  await f.assign('second', 'Treasurer');
  f.records.set('complaints/test-case', { status: 'Submitted', subject: 'Private complaint' });
  f.records.set('complaints/test-case/attachmentChunks/chunk', { payload: 'synthetic' });
  f.records.set('complaints/test-case/feedbackPhotos/photo', { image: 'synthetic' });
  f.records.set('complaints/other-case', { status: 'Closed' });
  const data = { module: 'complaints', action: 'delete', recordId: 'test-case', operationId: 'delete-test-case' };

  await assert.rejects(f.h.officerModuleAction(f.req('second', data)), { code: 'permission-denied' });
  assert(f.records.has('complaints/test-case'));
  assert.deepEqual(await f.h.officerModuleAction(f.req('first', data)), { ok: true });
  assert.deepEqual(await f.h.officerModuleAction(f.req('first', data)), { ok: true });
  assert(![...f.records.keys()].some(path => path === 'complaints/test-case' || path.startsWith('complaints/test-case/')));
  assert(f.records.has('complaints/other-case'));
  const deletions = f.reports().filter(row => row.module === 'Complaints' && row.action === 'Deleted');
  assert.equal(deletions.length, 1);
  assert.equal(deletions[0].previousStatus, 'Submitted');
  assert.equal(deletions[0].officerUid, 'first');
  assert.equal(deletions[0].snapshot, null);

  await f.h.officerAssignmentManage(f.req('admin', {
    action: 'complete', assignmentId: 'assignment-first', reason: 'Approved turnover',
  }));
  await assert.rejects(f.h.officerModuleAction(f.req('first', {
    ...data, recordId: 'other-case', operationId: 'delete-after-turnover',
  }, 'officer')), { code: 'permission-denied' });
  assert(f.records.has('complaints/other-case'));
});

test('supported offices can be appointed, including draft-only Executive Secretary', async () => {
  const f = historyFixture();
  assert.deepEqual(Object.keys(POSITIONS), ['Executive Secretary', 'President', 'Treasurer', 'Public Information Officer', 'USC Representative']);
  await assert.rejects(f.assign('first', 'Secretary'), { code: 'invalid-argument' });
  await assert.rejects(f.assign('first', 'Treasurer', { permissions: ['dashboard.view', 'bulletin.manage'] }), { code: 'invalid-argument' });
  await assert.rejects(f.assign('first', 'USC Representative', { department: 'Made-up department' }), { code: 'invalid-argument' });
  const a = await f.assign(); assert.equal(a.authSyncPending, false);
  assert.equal(f.authUsers.get('first').customClaims.role, 'officer');
  assert.equal(f.records.get('users/first').officerPermissionSource, 'custom');
  assert.equal(f.records.get('school_accounts/990001').role, 'officer');
});
test('appointments require approved active students, trusted administrators and recent authentication', async () => {
  const f = historyFixture();
  await assert.rejects(f.h.officerAssignmentManage(f.req('first', { action: 'assign' })), { code: 'permission-denied' });
  const stale = f.req('admin', { action: 'sync', assignmentId: 'x' }); stale.auth.token.auth_time -= 1801;
  await assert.rejects(f.h.officerAssignmentManage(stale), { code: 'failed-precondition' });
  f.records.get('users/first').studentStanding = 'graduated';
  await assert.rejects(f.assign(), { code: 'failed-precondition' });
  assert.equal(f.reports().length, 0);
});
test('exact Student ID lookup rejects duplicates and does not reveal emails', async () => {
  const f = historyFixture();
  const person = await f.h.officerCandidateFind(f.req('admin', { studentId: '990001' }));
  assert.equal(person.uid, 'first'); assert.equal(person.email, undefined);
  f.records.set('users/duplicate', { studentId: '990001', role: 'student' });
  await assert.rejects(f.h.officerCandidateFind(f.req('admin', { studentId: '990001' })), { code: 'failed-precondition' });
});
test('concurrent appointments cannot fill the same office twice or overwrite existing assignments', async () => {
  const f = historyFixture();
  const results = await Promise.allSettled([f.assign('first'), f.assign('second')]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  await assert.rejects(f.assign('first'), { code: 'already-exists' });
});
test('financial reports are immutable, server-attributed and retry-safe, with no view accomplishments', async () => {
  const f = historyFixture(); await f.assign();
  const request = () => f.req('first', { operationId: 'report-one', title: 'Treasurer report', content: 'Synthetic balances only.', officerName: 'Spoofed officer', position: 'President' });
  const first = await f.h.officerReportSubmit(request());
  assert.equal((await f.h.officerReportSubmit(request())).id, first.id);
  const record = await f.h.officerRecord(f.req('first', { recordId: first.id }));
  assert.equal(record.officerName, 'Synthetic first'); assert.equal(record.position, 'Treasurer');
  assert.equal(record.status, 'submitted'); assert.equal(record.snapshot.content, 'Synthetic balances only.');
  await f.h.officerTracklist(f.req('first', { assignmentId: 'assignment-first' }));
  await f.h.officerAssignments(f.req('first', {})); assert.equal(f.reports().length, 1);
  await assert.rejects(f.h.officerReportSubmit(f.req('first', { operationId: 'bad', title: 'x', content: 'x'.repeat(20001) })), { code: 'invalid-argument' });
});
test('turnover revokes previous writes, preserves attribution and grants only same-office historical access', async () => {
  const f = historyFixture(); await f.assign();
  const r = await f.h.officerReportSubmit(f.req('first', { operationId: 'one', title: 'Outgoing report', content: 'Preserve this.' }));
  await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Approved turnover' }));
  assert.equal(f.records.get('school_accounts/990001').role, 'student');
  assert.equal(f.records.get('users/first').role, 'student'); assert.equal(f.authUsers.get('first').revoked, true);
  await assert.rejects(f.h.officerReportSubmit(f.req('first', { operationId: 'two', title: 'Not allowed', content: 'Ended term' }, 'officer')), { code: 'permission-denied' });
  await f.assign('second'); await f.assign('other', 'President');
  assert.equal((await f.h.officerRecord(f.req('second', { recordId: r.id }))).officerUid, 'first');
  assert.equal((await f.h.officerRecord(f.req('first', { recordId: r.id }))).officerUid, 'first');
  await assert.rejects(f.h.officerRecord(f.req('other', { recordId: r.id })), { code: 'permission-denied' });
  const own = await f.h.officerAssignments(f.req('second', { scope: 'office' }));
  assert.equal(own.items.length, 2); assert.ok(own.items.every(a => a.authorization === undefined));
  const detail = await f.h.officerAssignments(f.req('second', { assignmentId: 'assignment-first' }));
  assert.equal(detail.items[0].authorization, undefined);
});
test('assignment expiry blocks stale tokens without a scheduler and still requires explicit turnover', async () => {
  const f = historyFixture(); await f.assign(); Object.assign(f.records.get('officer_assignments/assignment-first'), { termPolicy: 'fixed', endsAtMs: f.now + 86400000 }); f.advance(86400001);
  await assert.rejects(f.h.officerReportSubmit(f.req('first', { operationId: 'late', title: 'Late', content: 'Denied' })), { code: 'permission-denied' });
  await assert.rejects(f.assign('second'), { code: 'failed-precondition' });
  await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Term expired' }));
  await f.assign('second');
});
test('an Auth synchronization outage does not restore ended profile access and is recoverable', async () => {
  const f = historyFixture(); await f.assign();
  const original = f.adminAuth.setCustomUserClaims; f.adminAuth.setCustomUserClaims = async () => { throw Error('Synthetic Auth outage'); };
  const r = await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Turnover' }));
  assert.equal(r.authSyncPending, true); assert.equal(f.records.get('users/first').role, 'student');
  f.adminAuth.setCustomUserClaims = original;
  assert.equal((await f.h.officerAssignmentManage(f.req('admin', { action: 'sync', assignmentId: r.id }))).authSyncPending, false);
});
async function reviewedBulletin(f, key, input) {
  await f.assign('other', 'President');
  await f.h.announcementWorkflow(f.req('first', {action:'save',draftId:key,expectedVersion:0,input:{category:'Official Notice',audience:'All Students',...input}}));
  await f.h.announcementWorkflow(f.req('first', {action:'submit',draftId:key,expectedVersion:1}));
  await f.h.announcementWorkflow(f.req('other', {action:'ready',draftId:key,expectedVersion:1}));
  await f.h.announcementWorkflow(f.req('first', {action:'publish',draftId:key,expectedVersion:1}));
}
test('publishing a bulletin atomically records a sanitized snapshot and preserves attribution when a successor archives it', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  const action = { module: 'announcements', action: 'publish', operationId: 'bulletin-one', input: { title: 'Synthetic bulletin', content: 'A public notice', officerName: 'Spoof', extraPrivateData: 'must not copy' } };
  await reviewedBulletin(f,'bulletin-one',action.input); await f.h.announcementWorkflow(f.req('first',{action:'publish',draftId:'bulletin-one',expectedVersion:1}));
  assert.equal(f.reports().filter(r=>r.status==='published').length, 1); assert.equal(f.reports().find(r=>r.status==='published').snapshot.extraPrivateData, undefined);
  assert.equal(f.records.get('announcements/bulletin-one').createdByUid, 'first');
  await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Turnover' }));
  await f.assign('second', 'Public Information Officer');
  await f.h.officerModuleAction(f.req('second', { module: 'announcements', action: 'archive', operationId: 'successor-archive', recordId: 'bulletin-one', sourceCollection: 'announcements' }));
  const { activityAttribution } = f.records.get('archived_announcements/bulletin-one').post;
  assert.equal(activityAttribution.published.name, 'Synthetic first');
  assert.equal(activityAttribution.removed.name, 'Synthetic second');
  assert.equal((await f.h.officerRecord(f.req('second', { recordId: f.reports()[0].id }))).officerName, 'Synthetic first');
});
test('announcement archive/delete/restore retain the original immutable snapshot', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  await reviewedBulletin(f,'post',{title:'Post',content:'Preserved text'});
  for (const [action, sourceCollection] of [['archive', 'announcements'], ['delete', 'archived_announcements'], ['restore', 'deleted_announcements']]) {
    await f.h.officerModuleAction(f.req('first', { module: 'announcements', action, operationId: 'op-' + action, recordId: 'post', sourceCollection }));
  }
  assert.ok(f.records.has('archived_announcements/post')); assert.equal(f.reports().length, 5);
  assert.equal(f.reports().find(r=>r.status==='published').snapshot.content, 'Preserved text');
});
test('authorized officers confirm each activity once after the schedule and attendance close', async () => {
  const f = historyFixture();
  await f.assign('first', 'Public Information Officer');
  const close = Date.parse('2026-12-01T19:00:00+08:00');
  const activity = { status:'Published', eventDate:'2026-12-01', startTime:'08:00', endTime:'18:00', timeOutClosesAtMs:close };
  for (const module of ['events', 'programs']) f.records.set(module + '/test-activity', { ...activity });
  const complete = (module, operationId, uid = 'first') => f.h.officerModuleAction(f.req(uid,
    { module, action:'complete', recordId:'test-activity', operationId }));
  f.advance(close - f.now - 1);
  await assert.rejects(complete('events', 'too-early'), { code:'failed-precondition' });
  await assert.rejects(complete('events', 'unauthorized', 'other'), { code:'permission-denied' });
  f.advance(close - f.now);
  for (const module of ['events', 'programs']) {
    const result = await complete(module, 'complete-' + module);
    assert.equal(result.completedAtMs, close);
    assert.deepEqual(await complete(module, 'complete-' + module), result);
    f.advance(1000);
    assert.equal((await complete(module, 'retry-' + module)).completedAtMs, close);
    const stored = f.records.get(module + '/test-activity');
    assert.equal(stored.activityAttribution.completed.name, 'Synthetic first');
    assert.equal(stored.status, 'Published');
    f.advance(-1000);
  }
  assert.equal(f.reports().filter(row => row.action === 'Completed').length, 2);
});
test('events and programs publish with server attribution and preserve registrations when archived', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  for (const module of ['events', 'programs']) {
    const input = { title: 'Synthetic ' + module, description: 'Public activity', venue: 'SSU', eventDate: '2026-12-01', startTime:'08:00',endTime:'18:00',participationVersion:1,registrationMode:'internal',registrationOpensAtMs:f.now-1000,registrationClosesAtMs:Date.parse('2026-12-01T07:00:00+08:00'),timeInOpensAtMs:Date.parse('2026-12-01T08:00:00+08:00'),timeInClosesAtMs:Date.parse('2026-12-01T10:00:00+08:00'),timeOutOpensAtMs:Date.parse('2026-12-01T16:00:00+08:00'),timeOutClosesAtMs:Date.parse('2026-12-01T18:00:00+08:00'),targetParticipants:{} };
    await assert.rejects(f.h.officerModuleAction(f.req('first', {
      module, action: 'publish', operationId: 'off-date-' + module,
      input: { ...input, timeOutClosesAtMs: Date.parse('2026-12-02T18:00:00+08:00') },
    })), /Attendance times must be on the activity date/);
    await f.h.officerModuleAction(f.req('first', { module, action: 'publish', operationId: module, input }));
    await f.h.officerModuleAction(f.req('first', { module, action: 'update', operationId: 'update-' + module, recordId: module, input: { ...input, title: 'Updated ' + module } }));
    assert.equal(f.records.get(`${module}/${module}`).createdByUid, 'first');
    assert.equal(f.records.get(`${module}/${module}`).reminderEnabled, true);
    const versions = f.reports().filter(r => r.recordId === module && r.snapshot);
    assert.equal(versions[0].snapshot.title, 'Synthetic ' + module);
    assert.equal(versions[1].snapshot.title, 'Updated ' + module);
    f.records.set(`${module}/${module}/registrations/student`, { studentUid: 'student' });
    await f.h.officerModuleAction(f.req('first', { module, action: 'delete', operationId: 'archive-' + module, recordId: module }));
    assert.equal(f.records.get(`${module}/${module}`).status, 'Archived');
    assert.equal(f.records.get(`${module}/${module}`).eventDate, undefined);
    assert.equal(f.records.get(`${module}/${module}`).archivedEventDate, '2026-12-01');
    assert.ok(f.records.has(`${module}/${module}/registrations/student`));
  }
  assert.equal(f.reports().length, 6);
});
test('failed module validation creates neither a source record nor a misleading accomplishment', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  await assert.rejects(f.h.officerModuleAction(f.req('first', { module: 'events', action: 'publish', operationId: 'invalid', input: { title: 'Test', description: 'x', venue: 'SSU', eventDate: '2026-02-31', registrationMode: 'none' } })), { code: 'invalid-argument' });
  assert.equal(f.reports().length, 0); assert.equal(f.records.has('events/invalid'), false);
  await assert.rejects(f.h.officerModuleAction(f.req('first', { module: 'arbitrary_collection', action: 'publish', operationId: 'invalid', input: {} })), { code: 'invalid-argument' });
});
test('complaint review records metadata only and applies permissions against server state', async () => {
  const f = historyFixture(); await f.assign('first', 'President');
  f.records.set('complaints/private-case', { status: 'Submitted', content: 'Sensitive student details', studentUid: 'secret-student', classification: 'Student Level' });
  await f.h.officerModuleAction(f.req('first', { module: 'complaints', action: 'review', operationId: 'review', recordId: 'private-case', input: { status: 'Under Review', feedback: 'Private feedback' } }));
  assert.deepEqual(f.reports().map(row => row.action), ['Status updated', 'Responded']);
  const entry = f.reports()[0]; assert.equal(entry.snapshot, null);
  assert.ok(!JSON.stringify(entry).includes('Sensitive student details')); assert.ok(!JSON.stringify(entry).includes('Private feedback')); assert.ok(!JSON.stringify(entry).includes('secret-student'));
  assert.equal(f.records.get('complaints/private-case').thread[0].actorUid, 'first');
});
test('surveys record automatic creation/publication, and a successor cannot edit a predecessor draft', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  const input = { title: 'Needs survey', description: 'Synthetic priorities', departments: DEPARTMENTS, opensAt: f.now, closesAt: f.now + 3600000, questions: [{ label: 'Your priority?', type: 'text' }] };
  const draft = await f.h.needsAssessmentManage(f.req('first', { action: 'save', input }));
  await f.h.needsAssessmentManage(f.req('first', { action: 'publish', surveyId: draft.id }));
  assert.equal(f.reports().length, 2);
  const another = await f.h.needsAssessmentManage(f.req('first', { action: 'save', input }));
  await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Turnover' }));
  await f.assign('second', 'Public Information Officer');
  await assert.rejects(f.h.needsAssessmentManage(f.req('second', { action: 'save', surveyId: another.id, input })), { code: 'permission-denied' });
  assert.equal(f.records.get('needs_assessment_surveys/' + another.id).createdBy, 'first');
  await assert.rejects(f.h.officerModuleAction(f.req('second', { module: 'events', action: 'update', operationId: 'forged-update', recordId: 'unknown', input: { title: 'Takeover', description: 'x', venue: 'SSU', eventDate: '2026-12-01', registrationMode: 'none' } })), { code: 'permission-denied' });
});
test('historical pages are private, paginated and do not disclose snapshots in tracklist metadata', async () => {
  const f = historyFixture(); await f.assign();
  for (let n = 0; n < 52; n++) await f.h.officerReportSubmit(f.req('first', { operationId: 'report-' + n, title: 'Report ' + n, content: 'Synthetic confidential balances' }));
  const page = await f.h.officerTracklist(f.req('first', { assignmentId: 'assignment-first' }));
  assert.equal(page.items.length, 50); assert.ok(page.next); assert.equal(page.items[0].snapshot, undefined);
  const tail = await f.h.officerTracklist(f.req('first', { assignmentId: 'assignment-first', after: page.next })); assert.equal(tail.items.length, 2);
  await assert.rejects(f.h.officerTracklist(f.req('other', { assignmentId: 'assignment-first' })), { code: 'permission-denied' });
});
test('the actual User Directory adapter preserves term permissions during status updates and rejects role takeover', async () => {
  const source = fs.readFileSync(new URL('../shared/security-client.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('async function browserAdminUpdateUser('), source.indexOf('\nfunction complaintClassificationFromRecord'));
  const updates = [];
  const old = { uid: 'officer', role: 'officer', officePosition: 'Treasurer', officerAssignmentId: 'term', officerPermissions: ['dashboard.view', 'organization.view', 'reports.generate'], officerPermissionSource: 'custom', accountStatus: 'approved', studentStanding: 'active' };
  const context = vm.createContext({ auth: { currentUser: { uid: 'admin', getIdTokenResult: async () => ({ claims: { role: 'admin' } }) } }, db: {}, doc: (...parts) => parts.at(-1), getDoc: async () => ({ exists: () => true, data: () => old }), normalizeStudentStanding: value => value || 'active', enrollmentStatusForStanding: () => 'enrolled', isActiveStudentStanding: value => value === 'active', normalizeOfficerPermissions, permissionsForOfficerPosition, serverTimestamp: () => 0, collection: () => 'audit', writeBatch: () => ({ update: (ref, data) => updates.push(data), set() {}, commit: async () => {} }), console });
  vm.runInContext(body, context);
  await context.browserAdminUpdateUser({ uid: 'officer', accountStatus: 'suspended', officerPermissions: [...old.officerPermissions].reverse() });
  assert.equal(updates[0].accountStatus, 'suspended'); for (const key of ['role','officePosition','officerPermissions','officerPermissionSource','officerAssignmentId']) assert.equal(Object.hasOwn(updates[0],key),false);
  assert.deepEqual({...old,...updates[0]}.officerPermissions,old.officerPermissions);
  await assert.rejects(context.browserAdminUpdateUser({ uid: 'officer', role: 'student' }), /Officer Management/);
  await assert.rejects(context.browserAdminUpdateUser({ uid: 'officer', officerPermissions: ['dashboard.view'] }), /Officer Management/);
  delete old.officerAssignmentId;
  await assert.rejects(context.browserAdminUpdateUser({ uid: 'officer', role: 'student' }), /Officer Management/);
  old.role = 'student'; old.officePosition = '';
  await assert.rejects(context.browserAdminUpdateUser({ uid: 'officer', role: 'officer', officePosition: 'Treasurer' }), /Officer Management/);
  assert.equal(updates.length,1);
});

test('activity feed retains authors across turnover, deletion and reuse of a Student ID', async () => {
  const f = historyFixture();
  await f.assign('first', 'Public Information Officer');
  const input = { title: 'Campus workshop', description: 'Public activity', venue: 'SSU', eventDate: '2026-12-01', startTime:'08:00',endTime:'18:00',participationVersion:1,registrationMode:'internal',registrationOpensAtMs:f.now-1000,registrationClosesAtMs:Date.parse('2026-12-01T07:00:00+08:00'),timeInOpensAtMs:Date.parse('2026-12-01T08:00:00+08:00'),timeInClosesAtMs:Date.parse('2026-12-01T10:00:00+08:00'),timeOutOpensAtMs:Date.parse('2026-12-01T16:00:00+08:00'),timeOutClosesAtMs:Date.parse('2026-12-01T18:00:00+08:00'),targetParticipants:{} };
  const create = { module: 'events', action: 'publish', operationId: 'workshop', input };
  await Promise.all([f.h.officerModuleAction(f.req('first', create)), f.h.officerModuleAction(f.req('first', create))]);
  await f.h.officerAssignmentManage(f.req('admin', { action: 'complete', assignmentId: 'assignment-first', reason: 'Turnover' }));
  f.records.delete('users/first');
  f.records.get('users/second').studentId = '990001';
  await f.assign('second', 'Public Information Officer', { administration: '2027–2028' });
  const edit = { module: 'events', action: 'update', recordId: 'workshop', operationId: 'workshop-edit', input: { ...input, title: 'Campus workshop updated' } };
  await f.h.officerModuleAction(f.req('second', edit));
  assert.equal((await f.h.officerModuleAction(f.req('second', { ...edit, operationId: 'no-change' }))).unchanged, true);
  assert.deepEqual(Object.values(f.records.get('events/workshop').activityAttribution).map(actor => actor.name), ['Synthetic first', 'Synthetic second']);
  f.records.delete('events/workshop');
  const own = await f.h.officerActivityList(f.req('second', {}));
  assert.deepEqual(own.items.map(row => row.officerUid), ['second']);
  const record = await f.h.officerActivityList(f.req('second', { recordModule: 'Events', recordId: 'workshop' }));
  assert.deepEqual(new Set(record.items.map(row => row.officerUid)), new Set(['first', 'second']));
  const admin = await f.h.officerActivityList(f.req('admin', { search: 'workshop', officer: 'first', module: 'Events & Programs', year: '2026–2027', from: '2026-11-21', to: '2026-11-21' }));
  assert.equal(admin.summary.modules.Events, 2);
  assert.equal(admin.items[0].recordTitle, 'Campus workshop');
  assert.equal(admin.items[0].snapshot, undefined);
  assert.equal(admin.items.length, 1);
});

test('complaint activity is private, retry-safe and records real changes for legacy officers', async () => {
  const f = historyFixture();
  Object.assign(f.records.get('users/first'), { role: 'officer', officePosition: 'President' });
  await f.assign('second', 'Public Information Officer');
  f.records.set('complaints/case', { status: 'Under Review', studentUid: 'confidential', subject: 'Private subject', thread: [{ classification: 'Student Level' }] });
  const data = { module: 'complaints', action: 'review', operationId: 'resolution', recordId: 'case', input: { status: 'Resolved', feedback: 'Private reply' } };
  await assert.rejects(f.h.officerModuleAction(f.req('first', data, 'student')), { code: 'failed-precondition' });
  assert.equal(f.records.get('complaints/case').status, 'Under Review');
  await assert.rejects(f.h.officerModuleAction(f.req('first', {
    ...data, input: { ...data.input, feedbackPhoto: 'aW52YWxpZA==' },
  }, 'student')), { code: 'invalid-argument' });
  const image = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ0AhG3/2Q==';
  data.input.feedbackPhoto = image;
  await f.h.officerModuleAction(f.req('first', data, 'student'));
  await f.h.officerModuleAction(f.req('first', data, 'student'));
  const thread = f.records.get('complaints/case').thread;
  assert.equal(thread.length, 2);
  assert.equal(thread[1].photoId, 'resolution');
  assert.deepEqual(f.records.get('complaints/case/feedbackPhotos/resolution'), { image });
  assert.equal(JSON.stringify(thread).includes(image), false);
  const { items, summary } = await f.h.officerActivityList(f.req('first', {}, 'student'));
  assert.equal(summary.total, 2);
  assert.deepEqual(new Set(items.map(row => row.action)), new Set(['Resolved', 'Responded']));
  for (const item of items) {
    assert.equal(item.status, 'Resolved');
    assert.equal(item.administration, null);
    assert.doesNotMatch(JSON.stringify(item), /Private reply|Private subject|confidential|Student Level/);
  }
  await assert.rejects(f.h.officerActivityList(f.req('second', { recordModule: 'Complaints', recordId: 'case' })), { code: 'permission-denied' });
  assert.equal((await f.h.officerActivityList(f.req('second', { officer: 'first' }))).items.length, 0);
  await assert.rejects(f.h.officerModuleAction(f.req('second', data)), { code: 'permission-denied' });
});

test('tracklist search uses complaint references and keeps the President overview personal', async () => {
  const f = historyFixture();
  await f.assign('first', 'President');
  await f.assign('second', 'USC Representative');
  f.records.set('complaints/case', { complaintRef: 'USC-2026-001', subject: 'Confidential title' });
  f.records.set('officer_records/own', { module: 'Complaints', action: 'Status updated', recordId: 'case',
    officerUid: 'first', officerName: 'President', createdAtMs: f.now });
  f.records.set('officer_records/other', { module: 'Events', action: 'Published', recordId: 'event',
    recordTitle: 'Leadership Summit', officerUid: 'second', createdAtMs: f.now });
  const scoped = await f.h.officerActivityList(f.req('first', { tracklist: true, search: 'USC-2026-001' }));
  assert.equal(scoped.items[0].complaintReference, 'USC-2026-001');
  assert.doesNotMatch(JSON.stringify(scoped.items), /Confidential title/);
  assert.equal(scoped.summary.total, 2);
  assert.deepEqual(scoped.ownSummary, { total: 1, month: 1 });
  const mine = await f.h.officerActivityList(f.req('first', { tracklist: true, ownOnly: true, currentMonth: true }));
  assert.deepEqual(mine.items.map(row => row.id), ['own']);
});
test('student promotion and term completion preserve the same identity, credentials, standing and history', async () => {
  const f=historyFixture();
  f.authUsers.get('first').password='synthetic-existing-password';
  const before={...f.records.get('users/first')};
  const authCount=f.authUsers.size;
  await f.assign();
  assert.equal(f.authUsers.size,authCount);
  assert.equal(f.authUsers.get('first').password,'synthetic-existing-password');
  assert.equal(f.records.get('users/first').studentId,before.studentId);
  assert.equal(f.records.get('users/first').role,'officer');
  await f.h.officerAssignmentManage(f.req('admin',{action:'complete',assignmentId:'assignment-first',reason:'Approved term completion'}));
  const after=f.records.get('users/first');
  assert.equal(after.role,'student'); assert.deepEqual(after.officerPermissions,[]);
  assert.equal(after.officePosition,''); assert.equal(after.studentStanding,before.studentStanding);
  assert.equal(f.authUsers.get('first').customClaims.role,'student');
  assert.equal(f.authUsers.size,authCount); assert.equal(f.authUsers.get('first').password,'synthetic-existing-password');
  assert.equal(f.records.get('officer_assignments/assignment-first').status,'completed');
});

test('term completion does not restore portal access for a graduated officer',async()=>{
  const f=historyFixture();await f.assign();
  Object.assign(f.records.get('users/first'),{studentStanding:'graduated',isActive:false,accountStatus:'suspended'});
  await f.h.officerAssignmentManage(f.req('admin',{action:'complete',assignmentId:'assignment-first',reason:'Graduated officer turnover'}));
  const profile=f.records.get('users/first');
  assert.equal(profile.role,'student');assert.deepEqual(profile.officerPermissions,[]);
  assert.equal(profile.isActive,false);assert.equal(profile.accountStatus,'suspended');assert.equal(profile.studentStanding,'graduated');
});


test('published events and programs retain expired registration deadlines when updating details', async () => {
  const f = historyFixture(); await f.assign('first', 'Public Information Officer');
  for (const module of ['events', 'programs']) {
    const recordId = 'closed-' + module, deadline = f.now - 86400000;
    const input = { title: 'Existing activity', description: 'Original', venue: 'SSU', eventDate: '2026-12-01', registrationMode: 'internal', registrationDeadlineMs: deadline };
    f.records.set(`${module}/${recordId}`, { ...input, registrationDeadline: deadline, createdByUid: 'original', publishedAtMs: f.now - 172800000, registeredParticipants: 3, confirmedAttendance: 2, status: 'Published' });
    f.records.set(`${module}/${recordId}/registrations/sample`, { studentUid: 'sample' });
    const update = { module, action: 'update', recordId, operationId: 'edit-' + module, input: { ...input, description: 'Corrected details' } };
    await f.h.officerModuleAction(f.req('first', update));
    const record = f.records.get(`${module}/${recordId}`);
    assert.equal(record.description, 'Corrected details'); assert.equal(record.registrationDeadline, deadline);
    assert.equal(record.createdByUid, 'original'); assert.equal(record.registeredParticipants, 3); assert.equal(record.confirmedAttendance, 2);
    assert.ok(f.records.has(`${module}/${recordId}/registrations/sample`));
    await assert.rejects(f.h.officerModuleAction(f.req('first', { ...update, operationId: 'bad-edit-' + module, input: { ...update.input, registrationDeadlineMs: deadline - 60000 } })), { code: 'invalid-argument' });
    await assert.rejects(f.h.officerModuleAction(f.req('first', { module, action: 'publish', operationId: 'bad-new-' + module, input })), { code: 'invalid-argument' });
  }
});

test('authorized officers permanently delete only archived events and programs', async () => {
  const f = historyFixture();
  await f.assign('first', 'President');
  await f.assign('second', 'Treasurer');

  for (const module of ['events', 'programs']) {
    const parent = module + '/archive-test';
    f.records.set(parent, { title: 'Synthetic archived activity', eventDate: '2026-11-20', status: 'Published' });
    f.records.set(parent + '/registrations/first', { studentUid: 'first' });
    f.records.set(parent + '/attendance_audit/scan', { recordedAtMs: f.now });
    const action = { module, action: 'permanent-delete', recordId: 'archive-test', operationId: 'purge-' + module };

    await assert.rejects(f.h.officerModuleAction(f.req('first', action)), { code: 'failed-precondition' });
    await f.h.officerModuleAction(f.req('first', { ...action, action: 'delete', operationId: 'archive-' + module }));
    await assert.rejects(f.h.officerModuleAction(f.req('second', action)), { code: 'permission-denied' });
    assert(f.records.has(parent));
    assert.deepEqual(await f.h.officerModuleAction(f.req('first', action)), { id: 'archive-test' });
    assert.deepEqual(await f.h.officerModuleAction(f.req('first', action)), { id: 'archive-test' });
    assert(![...f.records.keys()].some(path => path === parent || path.startsWith(parent + '/')));
  }
  assert.equal(f.reports().filter(row => row.action === 'Permanently deleted archived activity').length, 2);

  const large = "events/large-archive";
  f.records.set(large, { officerArchived: true, status: "Archived" });
  for (let index = 0; index < 451; index++) f.records.set(large + "/registrations/" + index, {});
  await assert.rejects(f.h.officerModuleAction(f.req("first", {
    module: "events", action: "permanent-delete", recordId: "large-archive", operationId: "large-archive-purge",
  })), { code: "failed-precondition" });
  assert(f.records.has(large));
  assert.equal([...f.records.keys()].filter(path => path.startsWith(large + "/registrations/")).length, 451);
});
