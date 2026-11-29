import { GMAIL_RETURN_EMAIL, GMAIL_RETURN_UID, checkGmailReturnAccount } from "../../shared/verified-gmail-return.js";
import { bindPastedPasswordLogin } from "../../shared/pasted-password.js";
import { institutionalEmailForDisplay } from "../../shared/account-email.js";
import { auth, db } from "../../firebase/firebase-config.js";
import {
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/12.12.0/firebase-auth.js";
import { doc, getDoc, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js";
import { isActiveStudentStanding, studentStandingLabel } from "../../shared/student-standing.js";
import { openSupabaseRecoveryPage, authenticateVerifiedGmailLogin, callStudentEmailService } from "../../shared/supabase-email-service.js";
import { hostedManagementCall } from "../../shared/hosted-management-client.js";

const dom = {
  signinForm: document.getElementById("signinForm"),
  signinIdentifierInput: document.getElementById("signinIdentifier"),
  signinPasswordInput: document.getElementById("signinPassword"),
  forgotPasswordBtn: document.getElementById("forgotPasswordBtn")
};
const signinSubmitButton = dom.signinForm?.querySelector('button[type="submit"]');
const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STUDENT_ID_REGEX = /^\d{1,64}$/;
const SESSION_DURATION_MS = 15 * 60 * 1000;

function clean(value) { return String(value || "").trim(); }
function normalizeEmail(value) { return clean(value).toLowerCase(); }
function normalizeStudentId(value) { return clean(value); }
function isEmail(value) { return EMAIL_REGEX.test(clean(value)); }
function isPersonalGmail(value) { return /^[^@\s]+@gmail\.com$/i.test(clean(value)); }
function isStudentId(value) { return STUDENT_ID_REGEX.test(clean(value)); }

function clearSession() {
  ["activeSession","studentProfile","sessionExpiresAt","lastActivityAt"].forEach((key) => sessionStorage.removeItem(key));
}

function buildSession(profile, claims) {
  const now = Date.now();
  const role = String(claims?.role || profile?.role || "student").toLowerCase();
  const sessionProfile = {
    uid: auth.currentUser?.uid || profile?.uid || "",
    fullName: profile?.fullName || "",
    email: institutionalEmailForDisplay(profile),
    authEmail: auth.currentUser?.email || "",
    studentId: profile?.studentId || "",
    profilePhoto: profile?.profilePhoto || "",
    role,
    isActive: profile?.isActive !== false,
    accountStatus: profile?.accountStatus || "pending",
    isVerifiedStudent: profile?.isVerifiedStudent === true,
    officePosition: profile?.officePosition || (role === "admin" ? "System Administrator" : ""),
    college: profile?.college || "",
    program: profile?.program || "",
    enrollmentStatus: profile?.enrollmentStatus || "",
    yearLevel: profile?.yearLevel || "",
    studentStanding: profile?.studentStanding || "active",
    schoolProvisioned: profile?.schoolProvisioned === true
  };
  sessionStorage.setItem("activeSession", "true");
  sessionStorage.setItem("studentProfile", JSON.stringify(sessionProfile));
  sessionStorage.setItem("lastActivityAt", String(now));
  sessionStorage.setItem("sessionExpiresAt", String(now + SESSION_DURATION_MS));
  return sessionProfile;
}

function redirectByRole(role) {
  if (role === "admin") location.href = "../usc-admin/admin-dashboard/admin-dashboard.html";
  else if (role === "officer") location.href = "../usc-admin/overview/overview.html";
  else {
    const surveyId = new URLSearchParams(location.search).get('survey');
    location.href = /^[a-zA-Z0-9]{20}$/.test(surveyId || '') ? '../survey/index.html?id='+encodeURIComponent(surveyId) : '../dashboard/dashboard.html';
  }
}

async function recordStudentSignIn(profile, user) {
  const role = clean(profile?.role || "student").toLowerCase();
  if (role !== "student" || !user?.uid) return;

  const department = clean(profile?.college || profile?.department);
  const program = clean(profile?.program);
  if (!department) return;

  const statsRef = doc(db, "student_signin_stats", user.uid);
  try {
    await runTransaction(db, async (transaction) => {
      const statsSnap = await transaction.get(statsRef);
      if (!statsSnap.exists()) {
        transaction.set(statsRef, {
          studentUid: user.uid,
          department,
          program,
          signInCount: 1,
          firstSignInAt: serverTimestamp(),
          lastSignInAt: serverTimestamp()
        });
        return;
      }

      const current = statsSnap.data() || {};
      const currentCount = Math.max(0, Number(current.signInCount || 0));
      const update = {
        department,
        program,
        signInCount: currentCount + 1,
        lastSignInAt: serverTimestamp()
      };
      if (currentCount === 0 || !current.firstSignInAt) {
        update.firstSignInAt = serverTimestamp();
      }
      transaction.update(statsRef, update);
    });
  } catch (error) {
    // Analytics must never prevent a valid student from entering the portal.
    console.warn("Unable to record student sign-in analytics:", error);
  }
}

async function cleanupAndAlert(message) {
  clearSession();
  try { await signOut(auth); } catch {}
  alert(message);
}

function buttonState(loading) {
  if (!signinSubmitButton) return;
  signinSubmitButton.disabled = loading;
  signinSubmitButton.textContent = loading ? "SIGNING IN..." : "SIGN IN";
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function schoolAuthAliasForEmail(email) {
  const key = `email_${await sha256Hex(normalizeEmail(email))}`;
  try {
    const snap = await getDoc(doc(db, "login_aliases", key));
    return snap.exists() ? normalizeEmail(snap.data()?.authEmail) : "";
  } catch (error) {
    console.warn("School login alias lookup failed:", error);
    return "";
  }
}


async function schoolAuthAliasForStudentId(studentId) {
  const key = `id_${normalizeStudentId(studentId)}`;
  try {
    const snap = await getDoc(doc(db, "login_aliases", key));
    return snap.exists() ? normalizeEmail(snap.data()?.authEmail) : "";
  } catch (error) {
    console.warn("Student ID login alias lookup failed:", error);
    return "";
  }
}

async function resolveLoginCandidates(identifier) {
  const value = clean(identifier);
  if (isStudentId(value)) {
    const id = normalizeStudentId(value);
    const alias = await schoolAuthAliasForStudentId(id);
    // Manual accounts without institutional email use an internal Firebase alias.
    return [alias || `${id}@student.ssu-usc.local`];
  }
  if (!isEmail(value)) throw new Error("Enter your email address or Student ID.");
  const direct = normalizeEmail(value);
  const alias = await schoolAuthAliasForEmail(direct);
  return [alias || direct];
}

async function signInByIdentifier(identifier, password) {
  if (isPersonalGmail(identifier)) {
    // Isolated previews use Firebase without the deployed email service.
    if (globalThis.USC_ENVIRONMENT === "staging") return signInSecurely(normalizeEmail(identifier), password);
    // Server password proof selects the verified mapping first. Native Gmail is
    // eligible only when the server confirms no valid verified mapping exists.
    const account = await authenticateVerifiedGmailLogin(normalizeEmail(identifier), password);
    const credential = await signInSecurely(account.authEmail, password);
    if (credential.user.uid !== account.uid) {
      await signOut(auth);
      throw Object.assign(new Error("The Gmail account could not be verified. Use your Student ID instead."), {code:"auth/invalid-credential"});
    }
    return account.loginMethod === "verified-gmail" ? { ...credential, verifiedGmailUid: account.uid } : credential;
  }
  const candidates = await resolveLoginCandidates(identifier);
  let lastError = null;
  for (const email of candidates) {
    try { return await signInSecurely(email, password); }
    catch (error) {
      lastError = error;
      if (!["auth/invalid-credential", "auth/wrong-password", "auth/user-not-found", "auth/invalid-email"].includes(error?.code)) throw error;
    }
  }
  if (isStudentId(identifier) && candidates[0] === `${normalizeStudentId(identifier)}@student.ssu-usc.local`) {
    let account;
    try {
      account = await hostedManagementCall("studentLoginWithId", { studentId: normalizeStudentId(identifier), password });
    } catch (error) {
      if (error.code === "resource-exhausted") throw error;
    }
    if (account?.uid && account.authEmail) {
      const credential = await signInSecurely(account.authEmail, password);
      if (credential.user.uid === account.uid) return credential;
      await signOut(auth);
    }
  }
  throw lastError || Object.assign(new Error("Invalid school account or password."), { code: "auth/invalid-credential" });
}

async function signInSecurely(email, password) {
  try {
    return await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    if (error?.code === "auth/multi-factor-auth-required") {
      const wrapped = new Error("This account still has a legacy MFA factor enrolled. Ask the system administrator to remove the old factor before signing in.");
      wrapped.code = "auth/legacy-mfa-enrolled";
      throw wrapped;
    }
    throw error;
  }
}

const signInWithPastedPassword = bindPastedPasswordLogin(dom.signinPasswordInput, signInByIdentifier);

function bindSignin() {
  dom.signinForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const identifier = clean(dom.signinIdentifierInput?.value);
    const password = dom.signinPasswordInput?.value || "";
    if (!identifier) return alert("Enter your email or Student ID.");
    if (!password) return alert("Enter your password.");

    buttonState(true);
    try {
      const credential = await signInWithPastedPassword(identifier, password);
      const user = credential.user;
      const returnEmail = sessionStorage.getItem(GMAIL_RETURN_EMAIL);
      if (returnEmail) {
        let linked;
        try {
          linked = await checkGmailReturnAccount(auth, () => callStudentEmailService("get"), returnEmail);
        } catch {
          await cleanupAndAlert("Could not confirm the account linked to your verified Gmail. Please try signing in again.");
          return;
        }
        if (!linked || linked.uid !== user.uid) {
          await cleanupAndAlert("Sign in to the account linked to the Gmail you just verified. This is a different account.");
          return;
        }
        sessionStorage.setItem(GMAIL_RETURN_UID, linked.uid);
      }

      const token = await user.getIdTokenResult(true);
      const tokenRole = String(token.claims.role || "").toLowerCase();

      const profileSnap = await getDoc(doc(db, "users", user.uid));
      if (!profileSnap.exists()) {
        if (!tokenRole && !credential.verifiedGmailUid && token.claims.firebase?.sign_in_provider === "password"
          && isEmail(identifier) && normalizeEmail(user.email) === normalizeEmail(identifier)) {
          location.assign("register.html");
          return;
        }
        await cleanupAndAlert("Your school account profile was not found. Contact the system administrator.");
        return;
      }
      const profile = profileSnap.data();
      if (profile.selfRegistered === true && !user.emailVerified) {
        await cleanupAndAlert("Confirm your registration email before signing in.");
        return;
      }
      const schoolIssuedEmail = profile.schoolProvisioned === true
        && ["student", "officer"].includes(profile.role)
        && normalizeEmail(identifier) === normalizeEmail(profile.institutionalEmail);
      if (isEmail(identifier) && !schoolIssuedEmail && credential.verifiedGmailUid !== user.uid && profile.institutionalEmailVerified === false
          && !(user.emailVerified === true && normalizeEmail(user.email) === normalizeEmail(profile.institutionalEmail))) {
        await cleanupAndAlert("Sign in with your Student ID, then verify your institutional email in Profile → Account Settings before using email login.");
        return;
      }
      const profileRole = String(profile.role || "student").toLowerCase();
      const role = tokenRole === "admin" ? "admin" : profileRole;

      if (!["student","officer","admin"].includes(role)) {
        await cleanupAndAlert("This account does not have a valid system role.");
        return;
      }
      if (role === "admin" && tokenRole !== "admin") {
        await cleanupAndAlert("This account is not a trusted System Administrator.");
        return;
      }
      // School-provisioned privileged accounts are authorized by the administrator-controlled
      // profile plus the trusted admin claim for System Administrators. Firebase's optional
      // emailVerified flag is not used as a second, conflicting "school verification" switch.
      if (profile.isActive === false || String(profile.accountStatus || "").toLowerCase() === "suspended") {
        await cleanupAndAlert("This school account is suspended or inactive.");
        return;
      }
      if ((role === "student" || role === "officer") && !isActiveStudentStanding(profile.studentStanding, profile.enrollmentStatus)) {
        await cleanupAndAlert(`Portal access is disabled because your student standing is ${studentStandingLabel(profile.studentStanding)}. Contact the System Administrator if this record is incorrect.`);
        return;
      }

      const session = buildSession({ ...profile, role }, token.claims);
      if (session.role === "student") await recordStudentSignIn({ ...profile, role }, user);
      dom.signinForm.reset();
      redirectByRole(session.role);
    } catch (error) {
      console.error("Sign-in error:", error);
      if (["auth/invalid-credential","auth/wrong-password","auth/user-not-found"].includes(error.code)) {
        alert("Invalid email, Student ID, or password.");
      } else if (["auth/too-many-requests","resource-exhausted"].includes(error.code)) {
        alert("Too many failed sign-in attempts. Wait before trying again or use password reset.");
      } else if (error.code === "auth/user-disabled") {
        alert("This account has been disabled. Contact the system administrator.");
      } else if (error.code === "auth/network-request-failed") {
        alert("Network error. Check your connection and try again.");
      } else {
        alert(error.message || "Sign in failed.");
      }
    } finally {
      buttonState(false);
    }
  });
}

function bindRecovery() {
  dom.forgotPasswordBtn?.addEventListener("click", () => {
    const recoveryPage = dom.forgotPasswordBtn.getAttribute?.("data-recovery-url");
    if (recoveryPage) location.assign(recoveryPage);
    else openSupabaseRecoveryPage();
  });
}

const verifiedReturnEmail = sessionStorage.getItem(GMAIL_RETURN_EMAIL);
if (verifiedReturnEmail && dom.signinIdentifierInput) {
  dom.signinIdentifierInput.value = verifiedReturnEmail;
  const note = document.createElement("p");
  note.textContent = "Sign in to the account linked to the Gmail you just verified using its existing password. You may also use that account’s Student ID or institutional email.";
  note.setAttribute("role", "status");
  dom.signinForm?.prepend(note);
}

const guardMessage = sessionStorage.getItem("authGuardMessage");
if (guardMessage) {
  sessionStorage.removeItem("authGuardMessage");
  setTimeout(() => alert(guardMessage), 0);
}

bindSignin();
bindRecovery();
