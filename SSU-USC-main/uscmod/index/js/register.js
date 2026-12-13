
import { auth, db } from '../../firebase/firebase-config.js';
import { createUserWithEmailAndPassword, reload, sendEmailVerification, signOut } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js';
import { hostedManagementCall } from '../../shared/hosted-management-client.js';
import { SSU_PROGRAMS } from '../../usc-admin/student-registration/js/ssu-programs.js';

const byId = id => document.getElementById(id);
const account = byId('registrationAccount'), details = byId('registrationDetails');
const session = byId('registrationSession'), refresh = byId('checkRegistrationEmail'), resend = byId('resendRegistrationEmail');
const notice = byId('registrationStatus');
const registrationFields = byId('registrationFields');
const college = byId('registrationCollege'), program = byId('registrationProgram');
const returnURL = new URL('../register.html', import.meta.url).href;
const passwordField = byId('registrationPassword');
let busy = false;

if (new URLSearchParams(location.search).get('mode') === 'signin') location.replace('index.html');

byId('showRegistrationPassword').addEventListener('click', event => {
  const show = passwordField.type === 'password';
  passwordField.type = show ? 'text' : 'password';
  const toggle = event.currentTarget;
  toggle.textContent = show ? 'Hide' : 'Show';
  toggle.setAttribute('aria-pressed', String(show));
});

function message(value, error = false) {
  notice.textContent = value;
  notice.dataset.error = String(error);
}

function fill(select, placeholder, entries) {
  select.replaceChildren(new Option(placeholder, ''), ...entries.map(value => new Option(value, value)));
}

async function sendVerification(user) {
  await sendEmailVerification(user, { url: returnURL });
  message('Check your inbox for the confirmation link, then return here.');
}

function studentDetails(formData) {
  const keys = ['fullName', 'studentId', 'college', 'program', 'yearLevel', 'section'];
  const input = Object.fromEntries(keys.map(key => [key, formData.get(key)]));
  input.yearLevel = Number(input.yearLevel);
  return input;
}

async function finishRegistration(input) {
  await auth.currentUser.getIdToken(true);
  await hostedManagementCall('selfRegisterStudent', input);
  location.assign('../dashboard/student-access.html');
}

async function renderAccount() {
  const user = auth.currentUser;
  account.hidden = Boolean(user);
  session.hidden = !user;
  details.hidden = true;
  if (!user) {
    account.prepend(registrationFields);
    message('');
    return;
  }
  await reload(user);
  const profile = (await getDoc(doc(db, 'users', user.uid))).data();
  const verified = user.emailVerified;
  const canFinish = verified && !profile;
  refresh.hidden = resend.hidden = verified || Boolean(profile);
  const enrollmentReady = verified && profile?.selfRegistered === true && profile.role === 'student';
  const continueLink = byId('continueRegistration');
  continueLink.hidden = !enrollmentReady;
  if (enrollmentReady) {
    const needsEnrollment = profile.requiresEnrollmentForPortal === true;
    continueLink.href = needsEnrollment ? '../dashboard/student-access.html' : '../dashboard/dashboard.html';
    continueLink.textContent = needsEnrollment ? 'Continue to enrollment verification' : 'Open student dashboard';
  }
  byId('registrationEmail').textContent = user.email || '';
  byId('registrationStep').textContent = profile
    ? 'Account already set up' : canFinish ? 'Email confirmed' : 'Confirm your email';
  message(enrollmentReady ? 'Your account is set up.' : profile ? 'Use your usual portal sign-in for an existing school account.' : canFinish ? 'Finishing registration…' : 'Open the confirmation link in your inbox.');
  if (!canFinish) return;
  const showDetails = () => {
    details.querySelector('h2').after(registrationFields);
    details.hidden = false;
  };
  try {
    const { hasDraft } = await hostedManagementCall('studentRegistrationDraft', { mode: 'read' });
    if (hasDraft) {
      await finishRegistration({});
      return;
    }
  } catch (error) {
    showDetails();
    throw error;
  }
  showDetails();
  message('Enter your student details to finish registration.');
}

async function run(action) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button')];
  controls.forEach(button => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    const errors = {
      'auth/email-already-in-use': 'This email already has an account. Use Portal sign-in to continue.',
      'auth/invalid-credential': 'Check your email address and password.',
      'auth/weak-password': 'Choose a stronger password.',
      'auth/too-many-requests': 'Too many requests. Wait before trying again.'
    };
    message(errors[error.code] || (error.code?.startsWith('auth/') ? 'The email service could not complete this request. Try again.' : error.message), true);
  } finally {
    controls.forEach(button => { button.disabled = false; });
    busy = false;
  }
}

fill(college, 'Choose college', Object.keys(SSU_PROGRAMS));
fill(program, 'Choose college first', []);
college.addEventListener('change', () => fill(program, 'Choose degree program', SSU_PROGRAMS[college.value] || []));
account.addEventListener('submit', event => {
  event.preventDefault();
  const fields = new FormData(account);
  const email = String(fields.get('email')).trim(), password = String(fields.get('password'));
  void run(async () => {
    if (password.length < 8) throw new Error('Choose a password with at least eight characters.');
    const credential = await createUserWithEmailAndPassword(auth, email, password);
    passwordField.value = '';
    try {
      await hostedManagementCall('studentRegistrationDraft', studentDetails(fields));
    } finally {
      await renderAccount();
      await sendVerification(credential.user);
    }
  });
});

refresh.addEventListener('click', () => void run(renderAccount));
resend.addEventListener('click', () => void run(() => sendVerification(auth.currentUser)));
byId('leaveRegistration').addEventListener('click', () => void run(async () => {
  await signOut(auth);
  account.prepend(registrationFields);
  account.reset();
  await renderAccount();
}));
details.addEventListener('submit', event => {
  event.preventDefault();
  const input = studentDetails(new FormData(details));
  void run(() => finishRegistration(input));
});

void run(async () => {
  await auth.authStateReady();
  await renderAccount();
});
