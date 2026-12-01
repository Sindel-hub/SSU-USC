"use strict";
const { createHmac } = require("node:crypto");
const { readServerSettings, ServiceError } = require("./settings.cjs");
const { createAuthorization } = require("./authorization.cjs");
const { createOfficerHistory } = require("./officer-history.cjs");
const { createOfficerModuleHandlers } = require("./officer-modules.cjs");
const { createActivationMailer } = require("./activation-mail.cjs");
const { createStudentRecordHandlers } = require("../functions/student-records.js");
const { createNeedsAssessmentHandlers } = require("../functions/needs-assessment.js");
const { createAnnouncementWorkflow } = require("./announcement-workflow.cjs");
const { createNotificationReadHandlers } = require("./notification-reads.cjs");
const { createAccountReplacementHandlers } = require("./account-replacement.cjs");
const {createEventParticipationHandlers} = require("./event-participation.cjs");
const { createGovernanceHandlers } = require("./governance.cjs");
const { createConsolidatedReportingHandler } = require("./consolidated-reporting.cjs");
const {createReportingHandlers}=require("./reporting.cjs");
const {createEligibilityHandlers}=require("./reporting-eligibility.cjs");
const { createStudentAccessHandlers } = require("./student-access.cjs");
let cached;
function startupStep(step, operation) {
  try { return operation(); }
  catch (error) {
    const wrapped = new Error("Hosted startup failed.");
    wrapped.startupStep = step;
    wrapped.code = error?.code;
    wrapped.name = error?.name;
    throw wrapped;
  }
}
function createPublicLimiter({ db, key, clock = Date.now }) {
  return async (action, ip, studentId) => {
    const bucket = action === "needsAssessmentPublic" ? "read" :
      ["selfRegisterStudent", "studentRegistrationDraft"].includes(action) ? "registration" :
        action === "studentLoginWithId" ? "login" : action === "enrollmentEvidenceSubmit" ? "enrollment" : "write";
    const digest = createHmac("sha256", key).update(`${bucket}:${ip}`).digest("hex");
    const ref = db.collection("hosted_request_limits").doc(digest);
    const window = Math.floor(clock() / 60000);
    const identityPattern = { login: /^\d{1,64}$/, enrollment: /^[A-Za-z0-9_-]{1,128}$/ }[bucket];
    const limits = [[ref, bucket === "read" ? 120 : 30]];
    if (identityPattern?.test(studentId)) {
      const identityKey = createHmac("sha256", key).update(bucket + ":" + studentId).digest("hex");
      limits.push([db.collection("hosted_request_limits").doc(identityKey), bucket === "login" ? 8 : 5]);
    }
    await db.runTransaction(async tx => {
      const snapshots = await Promise.all(limits.map(([document]) => tx.get(document)));
      const counts = snapshots.map(snap => {
        const previous = snap.data();
        return previous?.window === window ? previous.count : 0;
      });
      if (counts.some((count, index) => count >= limits[index][1])) {
        throw new ServiceError("resource-exhausted", "Too many requests. Please wait a minute.");
      }
      limits.forEach(([document], index) => tx.set(document, { window, count: counts[index] + 1, lastSeenAt: clock() }));
    });
    return digest;
  };
}
function createPasswordIdentity(apiKey, base = "https://identitytoolkit.googleapis.com") {
  return async (email, password) => {
    const endpoint = new URL("v1/accounts:signInWithPassword", base);
    endpoint.searchParams.set("key", apiKey);
    const response = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: false }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return null;
    const result = await response.json();
    return typeof result.localId === "string" ? result.localId : null;
  };
}
function getRuntime() {
  if (cached) return cached;
  const settings = readServerSettings();
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getAuth } = require("firebase-admin/auth");
  const { getFirestore, Timestamp } = require("firebase-admin/firestore");
  const { getAppCheck } = require("firebase-admin/app-check");
  const nodemailer = require("nodemailer");
  const app = startupStep("firebase-app", () => initializeApp({ projectId: settings.projectId, credential: cert(settings.account) }, "usc-hosted-management"));
  const db = startupStep("firestore-client", () => getFirestore(app));
  startupStep("firestore-settings", () => db.settings({ ignoreUndefinedProperties: true }));
  const adminAuth = startupStep("auth-client", () => getAuth(app));
  const authorization = createAuthorization({ db });
  const sendActivation = createActivationMailer({ publicOrigin: settings.publicOrigin, createTransport: nodemailer.createTransport });
  const dependencies = { db, adminAuth, ...authorization, HttpsError: ServiceError, sendActivation,
    passwordIdentity: createPasswordIdentity(settings.webConfig.apiKey) };
  const history = createOfficerHistory({ ...dependencies });
  cached = {
    settings,
    handlers: { consolidatedReport: createConsolidatedReportingHandler({ ...dependencies, history }), ...createStudentAccessHandlers(dependencies), ...createReportingHandlers({...dependencies,history}), ...createGovernanceHandlers({ ...dependencies, history }), ...createEligibilityHandlers({...dependencies,history}), ...createEventParticipationHandlers({...dependencies, history}), ...createAccountReplacementHandlers(dependencies), ...createNotificationReadHandlers(dependencies), ...createAnnouncementWorkflow({ ...dependencies, history, Timestamp, publicOrigin: settings.publicOrigin }), ...createNeedsAssessmentHandlers({ ...dependencies, history }), ...createStudentRecordHandlers(dependencies), ...history.handlers, ...createOfficerModuleHandlers({ ...dependencies, history, Timestamp }) },
    verifyIdToken: token => adminAuth.verifyIdToken(token, true),
    verifyAppCheckToken: token => getAppCheck(app).verifyToken(token),
    limitPublicRequest: createPublicLimiter({ db, key: settings.account.private_key })
  };
  return cached;
}
module.exports = { getRuntime, createPublicLimiter, createPasswordIdentity };
