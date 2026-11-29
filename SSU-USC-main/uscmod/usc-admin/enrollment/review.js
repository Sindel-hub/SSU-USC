
import { hostedManagementCall } from '../../shared/hosted-management-client.js';

const id = name => document.getElementById(name);
const status = id('reviewStatus'), termForm = id('enrollmentTermForm'), queue = id('enrollmentQueue');
const pending = id('pendingEvidence'), panel = id('evidenceReview'), image = id('reviewEvidenceImage');
const imageError = id('reviewEvidenceImageError'), ocrSummary = id('ocrSummary');
const retry = id('retryEnrollmentOcr'), requestClearer = id('requestClearerEvidence');
const decision = id('evidenceDecision'), more = id('moreEvidence'), refresh = id('refreshEvidence');
const fieldNames = {
  university: 'University', studentId: 'Student ID', fullName: 'Student name', academicYear: 'Academic year',
  semester: 'Semester', college: 'College / Campus', program: 'Program', yearLevel: 'Year level', section: 'Section'
};
const fieldStates = {
  match: 'Matched', mismatch: 'Different from record', conflicting: 'Conflicting values',
  uncertain: 'Uncertain', missing: 'Could not find field', 'not-applicable': 'No stored value'
};
const outcomes = {
  match: 'Required fields matched.',
  review: 'Some fields need manual review.',
  outdated: 'The academic year or semester appears outdated.',
  unreadable: 'The printed fields could not be read.',
  unavailable: 'OCR could not run. Compare the image manually.'
};

function showComparison(comparison) {
  const outcome = comparison?.outcome;
  const summary = outcomes[outcome] || outcomes.unavailable;
  ocrSummary.textContent = summary;
  retry.hidden = Boolean(outcome && outcome !== 'unavailable');
  selected.queueLabel.textContent = summary;
  const list = id('ocrFields');
  list.replaceChildren();
  for (const [key, result] of Object.entries(comparison?.fields || {})) {
    if (!fieldNames[key]) continue;
    const name = document.createElement('dt'), state = document.createElement('dd');
    name.textContent = fieldNames[key];
    state.textContent = fieldStates[result] || 'Needs review';
    state.dataset.result = result;
    list.append(name, state);
  }
}
let selected, cursor, currentTerm, imageRequest = 0;

function message(value, error = false) {
  status.textContent = value;
  status.dataset.error = String(error);
}

async function showEvidence(entry, button, queueLabel) {
  const ticket = ++imageRequest;
  selected = null;
  panel.hidden = true;
  image.hidden = imageError.hidden = true;
  retry.disabled = false;
  image.removeAttribute('src');
  button.disabled = true;
  try {
    const result = await hostedManagementCall('enrollmentReviewEvidence', { uid: entry.uid, submissionId: entry.submissionId });
    if (ticket !== imageRequest) return;
    if (!['image/jpeg', 'image/png'].includes(result.mime)) throw new Error('This image cannot be displayed.');
    selected = { ...entry, queueLabel };
    const identity = entry.identity;
    id('evidenceIdentity').textContent = [identity.fullName, identity.studentId, identity.college, identity.program, identity.yearLevel, identity.section].filter(Boolean).join(' · ');
    decision.reset();
    showComparison(result.comparison);
    panel.hidden = false;
    id('reviewEvidenceTitle').focus();
    message('');
    image.src = 'data:' + result.mime + ';base64,' + result.image;
    try {
      await image.decode();
      if (ticket === imageRequest) image.hidden = false;
    } catch {
      if (ticket === imageRequest) imageError.hidden = false;
    }
  } catch (error) {
    if (ticket === imageRequest) message(error.message, true);
  } finally {
    button.disabled = false;
  }
}

retry.addEventListener('click', async () => {
  if (!selected || retry.disabled) return;
  const { uid, submissionId } = selected;
  const ticket = imageRequest;
  retry.disabled = true;
  ocrSummary.textContent = 'Checking the saved image again?';
  try {
    const { comparison } = await hostedManagementCall('enrollmentReviewEvidence', { uid, submissionId, comparisonOnly: true });
    if (ticket !== imageRequest) return;
    showComparison(comparison);
    if (retry.hidden) ocrSummary.focus();
  } catch (error) {
    if (ticket === imageRequest) ocrSummary.textContent = error.message;
  } finally {
    if (ticket === imageRequest) retry.disabled = false;
  }
});

requestClearer.addEventListener('click', () => {
  if (!selected) return;
  decision.elements.namedItem('decision').value = 'resubmit';
  decision.elements.namedItem('note').focus();
});

async function loadQueue(after = null) {
  const result = await hostedManagementCall('enrollmentReviewList', { after });
  if (!after) {
    pending.replaceChildren();
    currentTerm = result.term;
    termForm.hidden = !result.canManageTerm;
    if (result.canManageTerm) id('enrollmentBack').href = '../admin-dashboard/admin-dashboard.html';
    if (currentTerm) {
      for (const key of ['academicYear', 'semester', 'endDate']) termForm.elements.namedItem(key).value = currentTerm[key];
    }
    termForm.elements.namedItem('autoAccept').checked = currentTerm?.autoAccept === true;
    id('reviewTerm').textContent = currentTerm
      ? currentTerm.academicYear + ' · ' + (currentTerm.semester === 'summer' ? 'Summer' : 'Semester ' + currentTerm.semester)
      : 'Set the verification semester to accept submissions.';
  }
  for (const entry of result.requests) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'access-button secondary';
    button.textContent = 'Open form';
    const identity = document.createElement('div');
    const name = document.createElement('strong'), comparison = document.createElement('small');
    name.textContent = entry.identity.fullName + ' · ' + entry.identity.studentId;
    comparison.textContent = outcomes[entry.comparison] || 'OCR comparison available when opened';
    button.addEventListener('click', () => void showEvidence(entry, button, comparison));
    identity.append(name, comparison);
    row.append(identity, button);
    pending.append(row);
  }
  cursor = result.next;
  id('pendingEvidenceCount').textContent = String(pending.children.length) + (cursor ? '+' : '');
  more.hidden = !cursor;
  queue.hidden = false;
  message(!pending.children.length && !cursor ? 'No enrollment forms are awaiting review.' : '');
}

async function submitWith(form, handler) {
  const button = form.querySelector('button');
  button.disabled = true;
  try { await handler(Object.fromEntries(new FormData(form))); }
  catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
}

termForm.addEventListener('submit', event => {
  event.preventDefault();
  void submitWith(termForm, async fields => {
    if (currentTerm && (fields.academicYear !== currentTerm.academicYear || fields.semester !== currentTerm.semester) &&
        !window.confirm('Changing the semester expires existing verifications and ends review of earlier submissions. Continue?')) return;
    await hostedManagementCall('enrollmentTermSave', { ...fields, autoAccept: termForm.elements.namedItem('autoAccept').checked });
    ++imageRequest;
    selected = null;
    panel.hidden = true;
    image.removeAttribute('src');
    await loadQueue();
    message('Verification semester saved.');
  });
});

const purge = id('purgeExpiredEvidence');
purge.addEventListener('click', async () => {
  purge.disabled = true;
  try {
    let total = 0, removed;
    do {
      ({ removed } = await hostedManagementCall('enrollmentPurgeExpired'));
      total += removed;
    } while (removed === 50);
    await loadQueue();
    message(total ? 'Expired enrollment images removed: ' + total + '.' : 'There are no expired enrollment images to remove.');
  } catch (error) { message(error.message, true); }
  finally { purge.disabled = false; }
});

decision.addEventListener('submit', event => {
  event.preventDefault();
  if (!selected) return;
  const { uid, submissionId } = selected;
  void submitWith(decision, async fields => {
    await hostedManagementCall('enrollmentReviewDecide', { ...fields, uid, submissionId });
    ++imageRequest;
    selected = null;
    panel.hidden = true;
    image.removeAttribute('src');
    await loadQueue();
    message('Decision recorded. The uploaded image was deleted.');
  });
});

more.addEventListener('click', async () => {
  more.disabled = true;
  try { await loadQueue(cursor); }
  catch (error) { message(error.message, true); }
  finally { more.disabled = false; }
});

refresh.addEventListener('click', async () => {
  refresh.disabled = true;
  try { await loadQueue(); }
  catch (error) { message(error.message, true); }
  finally { refresh.disabled = false; }
});

if (await globalThis.USC_AUTH_READY) {
  try { await loadQueue(); }
  catch (error) { message(error.message, true); }
}
