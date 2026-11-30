import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("Audit & Reports remains visible across every admin access module", () => {
  for (const page of [
    "usc-admin/admin-dashboard/admin-dashboard.html",
    "usc-admin/admin-dashboard/users.html",
    "usc-admin/admin-dashboard/officer-management.html",
    "usc-admin/admin-dashboard/audit.html"
  ]) {
    assert.match(read(page), /href="audit\.html"[^>]*>[\s\S]*?Audit & Reports/);
  }
});

test("shared drawers lock viewport scrolling without changing body positioning", () => {
  const lock = read("shared/drawer-scroll.js");
  assert.match(lock, /root\.style\.overflowY = "hidden"/);
  assert.match(lock, /root\.style\.scrollbarGutter = "stable"/);
  assert.match(lock, /Object\.assign\(root\.style, previousStyles\)/);
  for (const file of ["shared/profile-manager.js", "shared/settings-manager.js"]) {
    const js = read(file);
    assert.match(js, /lockDrawerScroll\(\)/);
    assert.doesNotMatch(js, /body\.style\.position|window\.scrollTo/);
  }
  assert.match(read("shared/profile-manager.css"), /\.usc-profile-drawer\{[^}]*overflow-y:auto[^}]*overscroll-behavior:contain/);
});

test("Audit System guardrails remains accessible in the redesigned document flow", () => {
  const css = read("usc-admin/admin-dashboard/css/audit-modern.css");
  const audit = read("usc-admin/admin-dashboard/audit.html");
  assert.match(audit, /<h2 id="auditGuardrailsTitle">System guardrails<\/h2>/);
  assert.match(audit, /<article class="card audit-guardrails-card" aria-labelledby="auditGuardrailsTitle">/);
  assert.match(css, /\.audit-guardrails-card \{ grid-column:1\/-1; \}/);
  assert.match(audit, /id="auditWarningsList"/);
  assert.doesNotMatch(audit, /class="card sticky-card"/);
});
