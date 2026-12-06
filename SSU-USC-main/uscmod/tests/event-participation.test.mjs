import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateParticipationSchedule } from "../shared/event-participation-model.mjs";
import { participationFixture } from "./helpers/participation-fixture.cjs";

const studentHtml = fs.readFileSync(new URL("../dashboard/events.html", import.meta.url), "utf8");
const studentJs = fs.readFileSync(new URL("../dashboard/js/events.js", import.meta.url), "utf8");
const studentCss = fs.readFileSync(new URL("../dashboard/css/student-pages.css", import.meta.url), "utf8");
const adminHtml = fs.readFileSync(new URL("../usc-admin/events/events.html", import.meta.url), "utf8");
const adminJs = fs.readFileSync(new URL("../usc-admin/events/js/events.js", import.meta.url), "utf8");
const rules = fs.readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");

test("officers publish internal participation with registration and attendance schedules", () => {
  const programHtml = fs.readFileSync(new URL("../usc-admin/programs/programs.html", import.meta.url), "utf8");
  for (const html of [adminHtml, programHtml]) {
    assert.doesNotMatch(html, /id="event(?:RegistrationMode|RegistrationDeadline|ExternalRegistrationUrl)"/);
    assert.doesNotMatch(html, /id="eventParticipationNotes"|Registered Group Only/);
    assert.match(html, /value="All Departments"/);
    assert.match(html, /value="Selected Group"/);
  }
  assert.match(adminJs, /registrationDeadline = Timestamp\.fromDate\(new Date\(deadline\)\)/);
  assert.match(adminJs, /participationForm.read\(\)/);
});

test("student Events contains a real participation flow instead of display-only cards", () => {
  assert.match(studentHtml, /id="eventsHighlightAction"/);
  assert.match(studentHtml, /id="eventsDetailModal"/);
  assert.match(studentHtml, /id="eventsRegistrationState"/);
  assert.match(studentJs, /data-register-event/);
  assert.match(studentJs, /hostedManagementCall\('participationRegister'/);
  assert.match(studentJs, /eventRegistrationState/);
  assert.doesNotMatch(studentJs, /deleteDoc\(registrationRef\)/);
  assert.doesNotMatch(studentJs, /Open registration form/);
  assert.match(studentCss, /STUDENT EVENT PARTICIPATION MODULE - 2026-09-07/);
});

test("portal registration stores only the signed-in student's participation record", () => {
  assert.match(rules, /match \/events\/\{eventId\}/);
  assert.match(rules, /match \/registrations\/\{userId\}/);
  assert.match(rules, /ownUser\(userId\)/);
  assert.match(rules, /allow create, update, delete: if false/);
  const backend = fs.readFileSync(new URL('../server/event-participation.cjs',import.meta.url),'utf8');
  assert.match(backend, /activeStudent\(profile\)/);
  assert.match(backend, /registrationState\(\s*event,\s*capturedAcademic\s*\|\|\s*profile,\s*null,\s*now\s*,?\s*\)/);

});

test("officer Events can inspect website registrations through Manage Participation", () => {
  const panel = fs.readFileSync(new URL('../shared/participation-officer.js', import.meta.url), 'utf8');
  assert.doesNotMatch(adminHtml, /id="eventParticipantsModal"/);
  assert.match(adminJs, /collection\(db, "events", eventId, "registrations"\)/);
  assert.match(adminJs, /data-manage-attendance/);
  assert.match(panel, /request\("participationRoster"/);
});

test("Events and Programs enforce department-specific audiences on registration", async () => {
  const science = "College of Arts and Sciences";
  const education = "College of Education";
  const informationTechnology = "Bachelor of Science in Information Technology";
  const programsByCollege = { [science]: [informationTechnology], [education]: [] };
  for (const [source, eventId] of [["events", "assembly"], ["programs", "service"]]) {
    const f = participationFixture();
    const config = validateParticipationSchedule({
      ...f.schedule,
      audience: "Selected Group",
      targetParticipants: { college: [science, education], programsByCollege },
    });
    Object.assign(f.records.get(`${source}/${eventId}`), config, {
      eligibilityPolicyVersion: 1,
      eligibilitySnapshotId: "targeted",
      eligibilitySnapshotState: "ready",
    });
    Object.assign(f.records.get("users/second"), { program: "Bachelor of Science in Psychology" });
    Object.assign(f.records.get("users/other"), { college: education, program: "Bachelor of Elementary Education" });
    // The second student changed programs after the roster was captured.
    f.records.set("reporting_eligibility/targeted/chunks/1", {
      uids: ["first", "second", "other"],
      rows: [
        { uid: "first", college: science, program: informationTechnology },
        { uid: "second", college: science, program: informationTechnology },
        { uid: "other", college: education, program: "Bachelor of Elementary Education" },
      ],
    });
    const request = uid => f.req(uid, { source, eventId });
    assert.equal((await f.h.participationEligible(request("second"))).state, "Not Eligible");
    await assert.rejects(f.h.participationRegister(request("second")), { code: "permission-denied" });
    assert.equal(f.records.has(`${source}/${eventId}/registrations/second`), false);
    for (const uid of ["first", "other"]) {
      await f.h.participationRegister(request(uid));
      assert.equal(f.records.has(`${source}/${eventId}/registrations/${uid}`), true);
    }
  }
});

test("Selected Group requires departments and only accepts programs offered by them", () => {
  const { schedule } = participationFixture();
  const input = { ...schedule, audience: "Selected Group" };
  assert.throws(() => validateParticipationSchedule({
    ...input, targetParticipants: { programsByCollege: {} },
  }), /at least one department/);
  assert.throws(() => validateParticipationSchedule({
    ...input, targetParticipants: {
      college: ["College of Education"],
      programsByCollege: { "College of Education": ["Bachelor of Science in Psychology"] },
    },
  }), /offered by their department/);
});
