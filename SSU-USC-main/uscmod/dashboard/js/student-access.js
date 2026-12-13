import { auth } from '../../firebase/firebase-config.js';
import { signOut } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js';
import { hostedManagementCall } from '../../shared/hosted-management-client.js';
import { canUploadEnrollment, enrollmentStatusLabel } from '../../shared/enrollment-status.js';

const id = name => document.getElementById(name);
const upload = id('enrollmentUpload'), badge = id('enrollmentBadge'), showCode = id('showAttendanceCode');
const enrollmentMessage = id('studentEnrollmentMessage'), attendanceMessage = id('studentAttendanceMessage');
const refresh = id('refreshEnrollmentStatus'), signOutButton = id('enrollmentSignOut');
const dashboard = id('enrollmentDashboardLink'), attendance = id('enrollmentAttendance');

function showMessage(element, message, error = false) {
  element.textContent = message;
  element.dataset.error = String(error);
}

async function refreshStatus() {
  const result = await hostedManagementCall('enrollmentStatus');
  badge.textContent = enrollmentStatusLabel(result.status);
  badge.dataset.state = result.status;
  const term = result.term;
  id('enrollmentTerm').textContent = term
    ? term.academicYear + ' · ' + (term.semester === 'summer' ? 'Summer' : 'Semester ' + term.semester) + ' · Ends ' + term.endDate
    : 'Uploads are closed until the USC opens enrollment verification for the current semester.';
  upload.hidden = !canUploadEnrollment(result);
  const canAccessPortal = result.portalAccess === true;
  dashboard.hidden = attendance.hidden = !canAccessPortal;
  if (!canAccessPortal) id('attendanceCode').replaceChildren();
  showCode.hidden = false;
  refresh.hidden = canAccessPortal && result.status !== 'pending';
  const descriptions = {
    pending: 'Your form is in the Enrollment Review queue for USC staff.',
    verified: 'Your enrollment has been verified for the current semester.',
    rejected: 'Your form was rejected for the current semester.'
  };
  const description = descriptions[result.status] || '';
  const accessMessage = canAccessPortal ? '' : 'Student modules unlock once your current enrollment is verified.';
  showMessage(enrollmentMessage, [description, result.note, accessMessage].filter(Boolean).join(' '));
}

function readDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result).split(',')[1]));
    reader.addEventListener('error', () => reject(new Error('The enrollment image could not be read.')));
    reader.readAsDataURL(blob);
  });
}

async function prepareEvidence(file) {
  if (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error('Choose a JPG or PNG image under 15 MB.');
  }
  let bitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error('This image could not be opened. Choose a readable JPG or PNG.'); }
  try {
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    for (const maxSide of [2200, 1800, 1500, 1200]) {
      const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .84));
      if (result && result.size <= 650 * 1024) return readDataURL(result);
    }
  } finally {
    bitmap.close();
  }
  throw new Error('This image is still too large. Crop the form or choose a smaller, clear image.');
}

signOutButton.addEventListener('click', async () => {
  signOutButton.disabled = true;
  try {
    await signOut(auth);
    for (const key of ['activeSession', 'studentProfile', 'sessionExpiresAt', 'lastActivityAt']) {
      sessionStorage.removeItem(key);
    }
    location.replace('../index/index.html');
  } catch (error) {
    showMessage(enrollmentMessage, error.message, true);
    signOutButton.disabled = false;
  }
});

refresh.addEventListener('click', async () => {
  refresh.disabled = true;
  try { await refreshStatus(); }
  catch (error) { showMessage(enrollmentMessage, error.message, true); }
  finally { refresh.disabled = false; }
});

upload.addEventListener('submit', async event => {
  event.preventDefault();
  const button = upload.querySelector('button');
  button.disabled = true;
  try {
    showMessage(enrollmentMessage, 'Uploading and checking your enrollment form…');
    const image = await prepareEvidence(upload.elements.namedItem('evidence').files[0]);
    await hostedManagementCall('enrollmentEvidenceSubmit', { image });
    upload.reset();
    await refreshStatus();
  } catch (error) {
    showMessage(enrollmentMessage, error.message, true);
  } finally {
    button.disabled = false;
  }
});

showCode.addEventListener('click', async () => {
  showCode.disabled = true;
  try {
    const { payload: code } = await hostedManagementCall('participationQR');
    if (!/^ssu-qr:[A-Za-z0-9_-]{43}$/.test(code)) throw new Error('Your code could not be loaded.');
    const qr = globalThis.qrcode(0, 'M');
    qr.addData(code);
    qr.make();
    const target = id('attendanceCode');
    target.innerHTML = qr.createSvgTag(7, 28);
    const svg = target.querySelector('svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Student Profile QR code');
    const fallback = document.createElement('p');
    const value = document.createElement('code');
    value.textContent = code;
    fallback.append('Profile code for manual entry', value);
    target.append(fallback);
    showCode.hidden = true;
    showMessage(attendanceMessage, '');
  } catch (error) {
    showMessage(attendanceMessage, error.message, true);
  } finally {
    showCode.disabled = false;
  }
});

if (await globalThis.USC_AUTH_READY) {
  signOutButton.hidden = false;
  try { await refreshStatus(); }
  catch (error) {
    badge.textContent = 'Status unavailable';
    refresh.hidden = false;
    showMessage(enrollmentMessage, error.message, true);
  }
}
