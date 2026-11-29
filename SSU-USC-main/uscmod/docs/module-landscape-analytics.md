# Module-specific inline analytics corrections

Events and Programs retain their original status pie and View Detailed Analytics entry point. One centered landscape dialog contains the record/status dropdowns and compact, initially collapsed record cards. Expanding a card loads its independent attendance analytics directly in that card. Opening a different record collapses the previous one, cancels stale rendering, and resets the hierarchy. Closing/reopening the interface starts with collapsed cards. No second analytics dialog or extra per-card launch button remains.

The analytics dashboard comes first. Schedule, venue, description, category, audience, participation instructions and registration tables remain available in a collapsed Event/Program Details section below it. Existing HTML/JSON status-report formats are preserved in compact supplementary controls. The selected event/program/section still exports through the unchanged shared Excel builder. Records and filters remain scoped to their original event/program and source.

Department bars retain department colors: CAS navy #142D5C, CONHS pink #EC4899, COENG red #DC2626, COED blue #3B82F6, CIT green #16A34A. Full stored names, abbreviations and normalized identifiers share one mapping; unknown departments use gray. Only department bars use this mapping. Selecting a department keeps its original color and fades other bars. Abbreviations replace ambiguous truncated labels; tooltips retain the full department name and attendance statistics.

Attendance calculations, program pie/year/section colors, both program-first and year-first routes, breadcrumbs/reset, student search/pagination and scoped exports remain. All Departments hides sections and individual records. Time-in counts as attendance without time-out; historical unavailable attendance stays pending. Incomplete publication eligibility can resume using the existing capture utility within the module.

The standalone Reporting & Analytics sidebar/search entry, route access mapping and page have been removed. Complaint Reports now loads the existing complaint report functionality from `usc-admin/complaints/complaint-reports.html` within Complaints Management; its fixed complaint scope cannot be changed by URL parameters. A source-controlled legacy redirect sends old `/usc-admin/reporting/*` bookmarks to Complaints Management. Shared reporting calculations, controller, capture/export utilities, server endpoints, collections, permissions and historical records are retained. The previous multi-report markup exists only as a local test fixture, excluded from the public build.

## Validation

- 171 relevant automated tests: 168 passed; three existing dashboard/complaint stylesheet assertion failures reproduced on unchanged main `6fd0e58`. Those unrelated tests and modules were not changed.
- JavaScript syntax, isolated staging build and real-page browser checks are recorded with the final verification results.
- Browser coverage uses actual pages and authenticated HTTP handlers with synthetic Auth/database fixtures: one centered modal, collapsed initial state, accordion switching/reset, no nested dialog or extra button, exact department fills/labels, direct chart interactions, both navigation orders, section records/search, scoped XLSX download, responsive layouts, program isolation and the actual Complaint Reports button/embedded report.
- Live signed-in staging acceptance and hardware camera validation remain unverified. No production data or service configuration is changed.

## Modified and removed files

- Updated: `shared/engagement-analytics.js`, `shared/engagement-analytics.css`, `shared/module-analytics.js`, `shared/module-analytics.css`, `shared/module-analytics-model.mjs`.
- Updated: `shared/officer-permissions.js`, `shared/reporting.js`, `shared/reporting-capture.js`, `usc-admin/shared/js/nav-active.js`, `usc-admin/events/js/events.js`, `usc-admin/programs/js/programs.js`, `usc-admin/complaints/js/complaints.js`.
- Added module-owned page: `usc-admin/complaints/complaint-reports.html`.
- Removed standalone page: `usc-admin/reporting/reporting.html`.
- Updated: `vercel.json` (legacy route redirect only), `tests/module-analytics.test.mjs`, `tests/browser/event-participation.cjs`, this document and `docs/reporting-and-analytics.md`.
- Added test-only shared report harness: `tests/fixtures/reporting-harness.html`.

No new dependencies, backend schema, security rules, indexes or permission grants are required.
