# Organizations Transparency & Accountability

This extension uses the existing Organizational Chart routes in the student and officer portals. It adds a profile, retains the posted chart image, and shows four views for approved and published council accomplishments, officer attendance, officer accomplishments and governance documents. The existing public chart page continues to show the posted chart image.

## Test the roles

Use separate synthetic accounts assigned through Officer Management in one isolated council term. At least one ordinary student account and a completed synthetic activity with portal registrations are needed to verify disclosures.

| Role | Navigation | What to test |
| --- | --- | --- |
| Executive Secretary | Organizations Transparency & Accountability → Governance Workspace → Officer Attendance | Create a meeting and select its required officers. Open the session, scan a different officer, close the session, verify pending absences and submit the summary. Filter Meeting Attendance History by term, month, meeting type or approval status. In Governance Workspace, prepare a council report from the completed activity, upload a governance PDF, and consolidate a submitted officer accomplishment. |
| President | Organizations Transparency & Accountability → Governance Workspace → Officer Attendance | Open the submitted meeting from Meeting Attendance History. Approve its summary or return it to the Secretary. During an open session, use the backup scanner to record the Executive Secretary. Review finalized attendance, correction requests and the internal CBL absence indicator. |
| Public Information Officer | Organizations Transparency & Accountability → Governance Workspace → Officer Attendance → Monthly Attendance Reports | Preview the month. Publish after the month ends in Manila and all applicable meetings are approved. If a correction clears review after publication, preview and republish the affected month. Verify both revisions in Publication History. The existing accomplishments and PDF publication workflow remains separate. Use **Update chart** to publish a revised image. Existing system administrators retain maintenance access to the chart publisher. |
| USC Representative | My O-Tracklists | Open the personal QR. Check overall and monthly personal attendance and compare pending and finalized meeting records. Submit a correction or an accomplishment. Open Organizations Transparency & Accountability to see published disclosures. Each verified appointment is treated individually. |
| Student | Organizations Transparency & Accountability | Open Officer Attendance, then switch between Overall Attendance and a published month. Verify the cutoff, then check that an approved correction appears after the PIO republishes. Search documents by title or reference, filter by category, and view or download the PDF. Check that a pending or returned document stays absent. |

All four officer roles can open their individual QR and records in **My O-Tracklists**. Meeting QR confirmations expire after two minutes and are tied to the scanner and the selected session. The attendance denominator contains finalized required attendances only. The organization rate uses total attendances divided by total required attendances. Early publication and duplicate attendance are rejected by the server.

## Data and access

The two authenticated management actions are `governanceRead` and `governanceAction`. The server resolves the officer's active appointment from Firestore and uses the existing student QR identity, Events & Programs records, registration analytics, chart publisher, and attributable officer activity history. New collections are created on first use.

| Collection | Contents |
| --- | --- |
| `governance_meetings` | Meeting schedule, roster, scan confirmations, review state and any legacy per-meeting disclosure. |
| `governance_records` | Drafts, review decisions, source links and explicitly published projections. |
| `governance_files` | Server-validated PDF bodies. Student downloads require a published governance document. Supporting evidence is restricted to the relevant owner, documenter and reviewer. |
| `governance_attendance_months` | One document per council term and Asia/Manila calendar month with source revision and latest published version. The `publications` subcollection stores immutable versions with included meeting references, approved counts, officer totals by assignment and publication attribution. |
| `governance_corrections` | Original and corrected attendance, reasons, attribution, review status and affected monthly report/source revision. |
| `governance_audit` | Actor, record, timestamp and transition history. |
| `governance_reviewer_authorizations` | Record-specific authorization for independent review of the President's own items. |

Existing Firestore default-deny rules cover all governance collections. Changes to the rules limit chart writes to verified active PIO appointments and existing system administrators. The existing chart document still accepts a bounded WebP and a server timestamp. The chart remains visible to readers who previously had access. Publication to students exposes the approved summaries without private absence notes, officer account IDs, QR payloads, raw registrations, internal audit records or private supporting PDFs.

A trusted administrator may record an independent review grant after the council formally authorizes a reviewer. Use the request or accomplishment ID as the document key in `governance_reviewer_authorizations`. Set `active` to true, `scope` to `attendance-correction` or `officer-accomplishment`, `reviewerAssignmentId` to the authorized officer's verified appointment, and `term` and `councilAuthorization` to the matching term and official authorization reference. The server requires an independent reviewer with an active appointment in that term. General authority for assignments does not itself authorize review.

Approval here authorizes disclosure. Formal council voting and adoption follow the existing council procedures. The CBL is a reference for the internal three-absence indicator. The system records the condition for council verification without changing account status.

## Monthly reporting and historical publications

The stored local meeting date assigns a meeting to its Manila calendar month. Present and Late count as attended. Both verified absence types contribute to the denominator and are reported separately. Pending approvals, cancelled meetings, and out-of-service roster entries contribute no finalized required attendances. A total with no finalized records displays **No Records**. Overall rates divide summed attendances by summed requirements.

Approving a meeting or correction updates the internal and personal totals. The PIO previews the same disclosure fields that students can view. Publication checks the month boundary, meeting approvals and preview version together in a Firestore transaction. The approval and correction workflows update the same month document in their transactions. Students read the latest published version. Authorized officers can open earlier versions through Publication History.

Historical approvals without saved service eligibility are checked against the available appointment dates. When the original appointment cannot be recovered, the recorded required roster is retained. Earlier individual disclosures remain visible under their original term and month until that month has a consolidated publication. Their cutoff is the latest meeting date actually disclosed. Legacy disclosures recorded absences without categories, so the interface marks that breakdown unavailable when applicable. The first monthly publication takes over the entire term and month, which prevents old and new versions of the same meetings from counting twice. The old disclosure records remain stored. New monthly records are created on use, with the existing Firestore default-deny access and single-field indexes.

## Current limits

- Governance PDFs and supporting PDFs are limited to 512 KB and must be readable, static PDF files. Scanned or large PDF files may need compression before upload.
- Personal history retains prior-term records. Corrections are reviewed within the meeting's term.
- Activity choices cover the latest 75 records in each active and archived date index for Events and Programs, subject to activity completion. Registered and attended totals cover recorded portal data.
- The conceptual screenshot is a layout reference. The portal reads the existing chart and real approved records. Local screenshots use illustrative records.

## Local verification and Preview

Run `npm run test:governance`, `npm run test:governance-browser`, `npm run test:organization-chart-browser` and `npm run test:organization-chart-rules`. The browser scripts use synthetic user accounts and do not make production requests. Set `USC_PLAYWRIGHT_MODULE` or `USC_CHROMIUM_PATH` if Playwright or Chromium is installed outside the default location.

The hosted build requires Preview-scoped `USC_ENVIRONMENT=staging`, the staging Firebase project and matching public web configuration, and the hosted management API requires the corresponding staging-only service identity. A Preview also needs the updated Firestore rules on staging and synthetic test accounts. The local synthetic environment verifies the build and app flows. The connected Vercel project lacks the branch's staging environment and web configuration at the time of review.
