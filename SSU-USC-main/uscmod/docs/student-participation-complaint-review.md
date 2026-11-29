# Student participation and complaint updates — local review

The paused system-wide modal-close/overview-layout task is preserved separately on `feature/modal-close-tracklist-overview` (61b0b45). This branch starts from main and contains the new request only.

## Changes and before/after

| Area | Before | After |
| --- | --- | --- |
| Participation history | Mixed history with manual load-more; no activity-type or ordering controls | All/Events/Programs filters, newest/oldest/status sorting, existing search/date/status filters, all history pages loaded before filtering |
| Table | Combined time-in/out, academic record and duration | Title, type, activity date, registration date, status, separate time-in/out, activity snapshot details |
| Summary | Total Complaints, Active Cases, Resolved Cases | Total Complaints, Programs Participation, Events Participation; independent completed/registered totals |
| Registration | Registration state changed without QR reminder | Success dialog after the secured registration succeeds, with View My QR Code and Close |
| Complaint identity | UID/ID/email checked by rules; name/department not profile-validated; staff always showed Anonymous Student | Fresh account profile fetched on submit; rules also validate name/department and require account identity marker; staff see names only for newly identified cases |
| Complaint nesting | Both list and case panels visible | List panel hidden during case details, restored with scroll position/focus; background inert; keyboard focus contained |

“Attended” means Completed under the existing attendance service. Time-in without required time-out is Incomplete Attendance, including attendance still in progress. Registered stays Registered until the server's attendance closing deadline. This preserves completion requirements and avoids premature absence. Programs and Events are counted separately. Summary refreshes on page load, every 60 seconds while visible, and on returning to the tab; errors display dashes, never invented zeros.

New complaint submissions cannot request anonymity. The existing form already had no anonymous checkbox. `identityMode: account` distinguishes new identified records from legacy records; records without it stay anonymous in staff details. No historical complaint is rewritten or linked to a newly exposed profile. Existing private reads and role permissions are unchanged. No production service/configuration/data has been changed.

## Modified files

Relative to `SSU-USC-main/uscmod`:

- `dashboard/tracklist.html` — replace the two complaint summary cards with independent participation summaries.
- `dashboard/js/tracklist.js` — summary refresh, direct QR access, protected historical identity display, complaint modal navigation/accessibility.
- `dashboard/js/events.js` — shared event/program registration success dialog.
- `shared/student-participation.mjs` — complete history loading, filtering, sorting, status presentation and counts.
- `shared/participation-history.js` — shared participation history table and record detail dialog.
- `shared/registration-success.js` — registration reminder and existing QR entry point.
- `shared/participation.css` — scoped responsive history and confirmation styles.
- `complaint/js/complaints.js` — fresh authenticated account identity instead of editable form values.
- `firestore.rules` — validate account identity and reject anonymous/extra identity flags on new submissions.
- `usc-admin/complaints/js/complaints.js` — authorized identity display, preserving historical anonymity.
- `package.json` — commands for the new focused and rules tests.
- `tests/student-participation.test.mjs` — counts, filtering/sorting, pagination/deduplication/failure checks.
- `tests/complaint-identity.rules.test.mjs` — valid profile submission, forged UID/name/ID/email/department, anonymous requests and historical privacy.
- `tests/browser/event-participation.cjs` — real pages plus synthetic authenticated HTTP handlers; event/program success, stable QR access, summaries, filters, nested details.
- This review document.

## Verification

- 52 focused participation/attendance/complaint tests passed.
- 10 Firestore emulator identity/privacy tests passed against the actual rules. The emulator also compiled the rules successfully.
- Project-wide JavaScript syntax check passed.
- Local staging public build passed using synthetic configuration.
- Actual-page browser suite passed, including event and program registration, opening the unchanged personal QR, no attendance on registration, officer QR verification, summary counts, filtering/sorting, nested details, complaint panel restoration, reporting and responsive layouts. No browser errors.
- Broader related suite: 65 passed, one pre-existing failure in `complaint-analytics.test.mjs`. It expects `complaint-workspace.css?v=` followed by digits, while unchanged main uses `v=reference-filters-1`. No tests were bypassed or weakened.
- UI images use fictional records, not real students.

Limits: no live signed-in staging test, physical camera test or production mutation. Browser Auth/database are synthetic; security enforcement is additionally tested in the real Firestore emulator. The rules and frontend must be released together. Production Firestore rule deployment requires separate authorization; these local rules have not been deployed. Review/validate the prototype rules before broad release.
