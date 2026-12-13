/*
 * USC runtime security configuration.
 *
 * Normal operation uses the deployed web application directly.
 *
 * The System Administrator remains protected by the trusted Firebase `admin`
 * custom claim and an approved/active Firestore admin profile. Student accounts
 * are provisioned from the browser by a SECONDARY Firebase Auth instance, so
 * creating a student does not sign the administrator out of the primary app.
 */
globalThis.USC_APP_CHECK_SITE_KEY = "YOUR_RECAPTCHA_ENTERPRISE_SITE_KEY";

globalThis.USC_ADMIN_AUTH_MODE = "school-managed";
globalThis.USC_REQUIRE_ADMIN_TOTP = false;

if (!globalThis.USC_AUTH_READY) {
  let resolveAuthReady;
  globalThis.USC_AUTH_READY = new Promise((resolve) => { resolveAuthReady = resolve; });
  globalThis.USC_RESOLVE_AUTH_READY = resolveAuthReady;
}

// Browser provisioning runtime.
globalThis.USC_FREE_SPARK_MODE = true;

// Student Gmail notifications and alternate-email password recovery now use
// a Supabase Edge Function instead of Google Apps Script. The normal function
// URL is derived automatically from supabase/supabase-config.js. Only set this
// public override if you deploy the function under another compatible URL.
globalThis.USC_SUPABASE_EMAIL_FUNCTION_URL = "";

// Deploy usc-facebook and configure its secrets before enabling this endpoint.
globalThis.USC_FACEBOOK_FUNCTION_URL = "https://svgfxatigtjdrwzibjbu.supabase.co/functions/v1/usc-facebook";

// Surveys and annual student records run on the website's own hosted API.
// Set to "firebase" only in an isolated emulator/Cloud Functions test copy.
globalThis.USC_MANAGEMENT_TRANSPORT = "hosted";

// Shared across student, public and administrative pages, including dynamic dialogs.
if (typeof document !== "undefined" && document.currentScript?.src) {
  const scriptUrl = document.currentScript.src;
  const typography = document.createElement("link");
  typography.rel = "stylesheet";
  typography.href = new URL("ui-typography.css", scriptUrl).href;
  document.head.append(typography);
  if (/\/(?:dashboard|complaint|usc-admin|survey|voting)\//.test(location.pathname)) {
    document.documentElement.classList.add("usc-portal-ui");
  }

  const floatingWindows = document.createElement("script");
  floatingWindows.type = "module";
  floatingWindows.src = new URL("floating-window-close.js", scriptUrl).href;
  document.head.append(floatingWindows);
}
