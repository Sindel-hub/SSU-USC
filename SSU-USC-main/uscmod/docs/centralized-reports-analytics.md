# Reports & Analytics implementation report

**Research objective 1.4** covers reporting on events and participation, complaints and feedback, and Student Council activities. The officer module is at `/usc-admin/reports-analytics/reports-analytics.html`. Its navigation entry appears immediately before My O-Tracklists.

## System audit

The base is `32130f8` on `origin/main`, the merge of [PR #200](https://github.com/Sindel-hub/SSU-USC/pull/200) for the officer Events & Programs integration. Both student and officer interfaces already offered Events and Programs in one place. The officer interface switches modes and continues to use separate collections, permission checks, registration and attendance workflows. This branch leaves those interfaces and storage contracts in place. The existing activity analytics and export tests passed locally.

The officer overview continues to show quick operational metrics. The new module has General Analytics, Events & Participation, Complaints & Feedback, Student Council Activities, and Report Generation tabs. It consolidates period-specific summaries, monthly comparisons and available drill-downs. The Governance & Transparency name now appears in officer and student navigation and headings. Its existing route, organizational chart, public disclosures, internal Governance Workspace, attendance correction and approval, and monthly publication workflow retain their existing responsibilities.

## Sources and metric definitions

| Area | Authoritative records | Date and calculation |
| --- | --- | --- |
| Events and programs | `events`, `programs`, and their `registrations` | Each source and document ID is a distinct activity. Conducted counts use an officer's recorded completion timestamp or an existing saved Completed status. Activities whose scheduled end has passed remain Awaiting completion until an authorized officer confirms them. Participation is assigned to that activity's completion date, or its activity date when completion is unverified. Registration and scan times after the cutoff are excluded. |
| Participation | Registration academic snapshots and recorded time-in and time-out | Completed attendance requires both scans. The weighted rate is completed registration records divided by all included registrations. The totals and breakdowns share the existing reporting calculations. Where the denominator is zero the rate is unavailable. A stable student ID, with a registration UID fallback, deduplicates registered and attending students across activities. Individual records are available only to authorized management. |
| Complaints | `complaints` and dated Complaints actions in `officer_records` | Submissions follow creation time. The current period shows the operational complaint snapshot through the cutoff alongside historical reconciliation. Historical statuses and balances require dated transitions. A failed transition query leaves the current snapshot available for preliminary export. Opening unresolved + submitted + reopened − resolved − closed without resolution = closing unresolved when history supports reconciliation. Closed, reopened, and subsequent resolutions use the transition times. Unverifiable status history is flagged. Newly recorded hosted transitions include the previous status. |
| Council meetings | `governance_meetings`, historical roster eligibility and approvals | Use the official meeting date and latest approved attendance available at generation. The existing governance attendance model determines required, attended, notified and unnotified counts. Published monthly attendance is read from the existing versioned publication and remains a separate report. |
| Accomplishments and documents | `governance_records` | Count verified council accomplishments and individual contributions separately by activity date. Documents use publication date when available and issuance date otherwise. Approval and publication determine visibility. The report separates meetings, accomplishments, contributions and governance documents from the conducted Events and Programs counts. |
| Announcements | Published `announcement_drafts` workflow records | Date of publication. Older announcements without a corresponding dated workflow record may be missing. |
| Needs Assessment | Recorded close action in `officer_records` and a projected summary from `needs_assessment_surveys` | Aggregate responses for surveys with a recorded close. Surveys that reached their scheduled close without a recorded closing action are excluded. The query does not retrieve answers or private participation markers. |

Periods use Asia/Manila. Monthly boundaries are midnight on the first day through the instant before midnight on the first day of the next month. The UI's custom end date is inclusive. The backend uses the following midnight as the exclusive end; period filtering uses the earliest of report end and generation time. Academic semester and academic year require configured `semesterStartDate`, `semesterEndDate`, `academicYearStartDate`, and `academicYearEndDate` on the existing `enrollment_settings/current` document. Those settings are read as start-inclusive and end-exclusive dates. The council term option uses the officer's assignment dates. Use Custom Range when academic calendar dates or assignment dates are unavailable.

Late approvals belong to the original occurrence period. After an approval or correction changes a finalized report, a fresh preview of the same scope flags a revision. Regeneration requires the authorized finalizer and a reason. Previously generated versions remain available to their authorized creator.

## Report files and authorization

The narrative PDF uses the formal SSU-USC document layout and summarizes available figures, scope, period, definitions and limitations. Excel uses structured worksheets with date and percentage formatting on detail sheets, sortable and filterable headers, and text-safe cells. When Both is selected, both downloads are generated from the same stored snapshot and share its cutoff, version and authorization scope.

The existing authenticated management API validates the officer or administrator account and, for officers, the current assignment and permissions. The API enforces dataset access separately from report export. A President with the corresponding module permissions, or a system administrator, can finalize a complete closed-period report. An Executive Secretary can request a general export only when expressly authorized for complaints and all other included data. The PIO receives allowed summaries, including publication-related governance records, and no complaint data. Representatives receive aggregate participation, complaint summaries for their assigned department when permitted, applicable published governance data, and their own approved meeting attendance where recorded. Current permission and assignment checks also apply to archived report downloads. Students cannot use the internal API.

Report versions and scope manifests are stored under the generating actor in `reporting_consolidated`. Existing Firestore rules deny browser access to these paths. The endpoint returns projected, authorized data and does not expose complaint text, complainant identities, survey answers, unpublished drafts, private attendance reasons or evidence files. The API includes student names and IDs only in individually authorized attendance views and exports. Report versions allow no name-based or cross-actor archive lookup. Exports are generated on demand and have no publicly shareable download URL.

## Files and performance

- `usc-admin/reports-analytics/` contains the page, responsive layout, filters, comparison charts and report history. Existing officer HTML navigation and `usc-admin/shared/js/nav-active.js` link to it. Officer and student HTML using the previous name displays Governance & Transparency.
- `server/consolidated-reporting.cjs`, `server/http.cjs` and `server/runtime.cjs` provide the authenticated data, version and export workflow. `server/officer-modules.cjs` and `server/officer-history.cjs` record the prior status on future complaint transitions.
- `shared/consolidated-reporting-model.mjs`, `shared/consolidated-reporting-export.mjs` and `shared/reporting-documents.js` implement the period logic, analytics and document output using the existing participation, governance, ExcelJS and PDFLib components. `shared/officer-permissions.js` connects existing dashboard permission to navigation.
- `firestore.indexes.json` adds seven filtered query indexes. No Firestore rules or existing data migration are required by this branch. Apply the indexes to the isolated staging project before end-to-end verification.
- `tests/consolidated-reporting.test.mjs`, `tests/consolidated-reporting-firestore.test.mjs` and `tests/browser/consolidated-reporting.cjs` cover the new behavior. Existing HTTP allowlist and portal drawer tests reflect the new route action and approved naming change. `git show --stat HEAD` lists all modified files.

The endpoint uses projected Firestore queries and paginates reads with fixed bounds. It returns summary-only general previews for individual records and uses one-shot reads. If a dataset exceeds its bound or its read fails, its statistics are shown as unavailable. Current limits include 80 activities per request, 1,600 registrations per activity, 6,500 aggregate registration records, 2,200 cases and 3,000 complaint audit rows. The application directs users to a narrower scope where possible. Complaint history reconstruction may still hit the cap for periods with many older open cases or long audit histories.

### Remaining limitations

- Missing attendance dates, missing complaint transitions, unreadable sources, and open periods can stop finalization. No historical backfill was attempted. Events & Programs shows **Complete Event** or **Complete Program** to an authorized officer after the scheduled end and participation windows close. Confirming records the server time and officer attribution. Timestamped confirmations count in the Manila month of confirmation. Existing records with a saved Completed status and no timestamp use the activity date.
- Academic reporting depends on actual calendar dates being present on the existing settings record. There is no new calendar settings editor. Staging should document its configured dates for repeatable checks.
- The reporting table paginates after a bounded server retrieval. Large-scale server-side detail pagination, cross-officer archive browsing and background revision detection remain open. Refresh the same scope to detect a revision. Report history shows the most recent 50 version records before filtering for current scope.
- Reports can distinguish known registrations, time-in, time-out and completion. Population-level eligibility rates where no historical eligibility snapshot exists, distinct consolidated counts across operational records with no common identity, and automatically closed survey history without a dated close record are unavailable.
- The comparison UI lists available monthly counts and participation rates. Long-range trends may require a narrower data window. Production index performance and role coverage require live staging verification.

## Verification

| Check | Result |
| --- | --- |
| Reporting, governance, event participation and hosted management suites | 123 passed |
| Isolated Firestore integration for the new and existing reporting paths | 2 passed |
| Chromium synthetic smoke test | Passed desktop/mobile layout, module placement, activity filtering, report generation and both file downloads |
| Existing suite, including groups run separately after the npm chain stops | 691 passed, three matching baseline failures, no additional failure identified |
| Hosted staging-mode build | Built locally with synthetic settings |
| Live Vercel Preview and real staging account checks | Blocked. The environment's network proxy returned `CONNECT 403` for both GitHub and Vercel API endpoints. No isolated project access or hosted deployment was verified. |

The original baseline at `32130f8` and this branch show the same failures by name: `account removal UI requires confirmation (true)`, `account removal UI requires confirmation (false)`, and `officer dashboard keeps complaint analytics and recent records without election access visible in the read-only model`. The first two assert older confirmation wording. The third asserts a classification query literal in the existing overview read model. The failures do not establish that live authorization works. The manual staging check below includes the affected account-removal guard and role restrictions.

Local checks are reproducible from `SSU-USC-main/uscmod` after `npm ci`:

```sh
npm run test:reporting
npm run test:governance
npm run test:event-participation
npm run test:hosted-management
# Start a local Firestore emulator on port 8194 for this check.
FIRESTORE_EMULATOR_HOST=127.0.0.1:8194 node --test tests/consolidated-reporting-firestore.test.mjs tests/reporting-firestore.test.mjs
# This test expects system Chromium at /usr/bin/chromium.
node tests/browser/consolidated-reporting.cjs
```

## Restore Preview access

1. In Codex Cloud, open the environment settings and check that internet access allows `api.github.com` and `api.vercel.com`. Verify GitHub repository access for `Sindel-hub/SSU-USC` and Vercel access to the preview project using the integration for the selected workspace. Git transport to fetch the base worked, which establishes read access only. Use an authorized local CLI or another workspace if the network policy cannot be changed. Never paste tokens into chat, source files or logs.
2. In Firebase Console, select an isolated project. Enable the sign-in method used by the staged accounts, register a web app, and add the deployed preview hostname under Authentication → Settings → Authorized domains. Use test users and synthetic records there. With Firebase CLI signed in, confirm the staging project ID in `firebase projects:list`, then run `firebase deploy --only firestore:indexes --project YOUR_STAGING_PROJECT_ID` from the app directory and wait for the indexes to finish building. Missing or building composite indexes use a bounded fallback that preserves the role and period scope. Install the indexes for the normal query path. The new reports require the existing Firestore rules in the isolated project.
3. In Vercel, select a dedicated staging project, set the repository root to `SSU-USC-main/uscmod`, and scope configuration to **Preview**. Confirm that pushing this feature branch will not target a production project or domain. Add `USC_ENVIRONMENT=staging`, `USC_FIREBASE_PROJECT_ID`, `USC_FIREBASE_WEB_CONFIG_JSON`, and server-only `USC_FIREBASE_SERVICE_ACCOUNT_JSON`. Both Firebase JSON settings must identify the same isolated project. Leave `USC_PUBLIC_ORIGIN` empty for the generated preview hostname or set it to the isolated HTTPS origin. If App Check is enabled, use the staging site's `USC_APP_CHECK_SITE_KEY` along with the server flag `USC_ENFORCE_APP_CHECK`. The reports do not send mail, but staged flows that send email use staging credentials in `USC_GMAIL_USER` and `USC_GMAIL_APP_PASSWORD`. The existing staging build disables Supabase-backed features, so test Firebase-backed reporting there and document any Supabase-dependent operational checks separately.
4. After the staging configuration and branch push are authorized, deploy with Vercel's Preview target for the dedicated branch. Verify the generated Firebase web project ID, confirm that browser requests reach only the staging environment, and verify a signed-in staged call to the management API. Share the preview URL and role credentials through the owner's approved channel. Obtain explicit approval of that preview before opening or updating the PR.

## Manual staging checklist

| Account or workflow | Checks |
| --- | --- |
| System Administrator | Open Reports & Analytics from the sidebar. Check all tabs and filters. Compare a closed-period report against the operational records. Verify existing Student Records, Officer Management and confirmation before account removal with disposable synthetic data. |
| President | Use equivalent records in the existing activity analytics and central reports. Compare event and program counts, a weighted attendance example, unique student counts, and complaint reconciliation with a reopened case. Preview, finalize, download both formats, and compare reporting cutoff and figures. Correct an approved source record, refresh, save a revision, and download the unchanged original. |
| Executive Secretary | Verify authorized council records and attendance. Try a general export with and without all source grants. Compare the existing monthly attendance publication before and after consolidated report generation. |
| PIO | Check access to permitted publication summaries. Verify that the complaint preview, export, and historical download are denied and that draft records and student identities do not appear. |
| USC Representative | Check complaint counts within the assigned department when granted. Check published council data and own approved attendance. Verify no confidential attendance or general consolidated export. |
| Student and suspended officer | Verify the internal page redirects or denies access, including when opening its route directly. Verify that accessing a previously generated report still requires an active and currently authorized session. |
| Existing modules | Switch between Events and Programs as student and officer, verify existing registration and scan flows with synthetic students, and check the governance workspace, approved disclosures, and student navigation on desktop and mobile. |
| Empty and incomplete periods | Check zero versus unavailable, an unclosed period, a missing historical transition, one late approval, and an authorized correction. Verify that preliminary reports remain clearly identified. |
