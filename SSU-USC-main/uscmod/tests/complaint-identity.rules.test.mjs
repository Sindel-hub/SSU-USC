import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails,
} from "@firebase/rules-unit-testing";
import {
  doc,
  deleteDoc,
  setDoc,
  getDoc,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore";
let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-complaint-identity",
    firestore: { rules: fs.readFileSync("firestore.rules", "utf8") },
  });
});
after(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const id of ["student", "other"])
      await setDoc(doc(ctx.firestore(), "users", id), {
        role: "student",
        isActive: true,
        accountStatus: "approved",
        schoolProvisioned: true,
        fullName: "Test Student",
        studentId: id,
        email: id + "@example.test",
        college: "CAS",
      });
    await setDoc(doc(ctx.firestore(), "complaints", "legacy"), {
      studentUid: "student",
      anonymous: true,
      status: "Submitted",
    });
  });
});
function submit(patch = {}) {
  const db = env.authenticatedContext("student").firestore(),
    batch = writeBatch(db);
  batch.set(doc(db, "complaints", "new"), {
    identityMode: "account",
    studentUid: "student",
    studentName: "Test Student",
    studentId: "student",
    studentEmail: "student@example.test",
    studentDepartment: "CAS",
    subject: "A concern",
    details: "The classroom needs repair.",
    status: "Submitted",
    attachmentType: "",
    attachmentSize: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...patch,
  });
  batch.set(doc(db, "complaint_rate_limits", "student"), {
    studentUid: "student",
    lastSubmittedAt: serverTimestamp(),
  });
  return batch.commit();
}
test("profile-matching identified complaint succeeds", () =>
  assertSucceeds(submit()));
async function seedAcademicRecord(patch = {}) {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), "student_records", "student"), {
    accountUid: "student", studentId: "student", college: "College of Education", ...patch,
  }));
}

test("linked official college is required without exposing the academic document", async () => {
  await seedAcademicRecord();
  const student = env.authenticatedContext("student").firestore();
  await assertFails(getDoc(doc(student, "student_records", "student")));
  await assertFails(submit({ studentDepartment: "CAS" }));
  await assertSucceeds(submit({ studentDepartment: "College of Education" }));
});

test("an academic record linked to a different student cannot override the profile", async () => {
  await seedAcademicRecord({ studentId: "other" });
  await assertFails(submit({ studentDepartment: "College of Education" }));
  await assertSucceeds(submit());
});

for (const patch of [
  { studentUid: "other" },
  { studentName: "Someone else" },
  { studentDepartment: "ENG" },
  { studentEmail: "other@example.test" },
  { studentId: "other" },
  { identityMode: "anonymous" },
  { anonymous: true },
  { isAnonymous: true },
])
  test("rejects forged or anonymous payload " + JSON.stringify(patch), () =>
    assertFails(submit(patch)),
  );
test("legacy anonymous complaint preserved and private", async () => {
  const owner = env.authenticatedContext("student").firestore();
  assert.equal(
    (await getDoc(doc(owner, "complaints", "legacy"))).data().anonymous,
    true,
  );
  await assertFails(
    getDoc(
      doc(
        env.authenticatedContext("other").firestore(),
        "complaints",
        "legacy",
      ),
    ),
  );
  await assertFails(
    getDoc(
      doc(env.unauthenticatedContext().firestore(), "complaints", "legacy"),
    ),
  );
});

test("feedback photo is private to the complainant and authorized USC staff", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "complaints", "legacy", "feedbackPhotos", "proof"), { image: "synthetic" });
    await setDoc(doc(db, "users", "reviewer"), {
      role: "officer", isActive: true, accountStatus: "approved",
      officerPermissionSource: "custom", officerPermissions: ["complaints.view"],
    });
    await setDoc(doc(db, "users", "unrelatedOfficer"), {
      role: "officer", isActive: true, accountStatus: "approved",
      officerPermissionSource: "custom", officerPermissions: ["events.manage"],
    });
  });
  const proof = uid => doc(env.authenticatedContext(uid).firestore(), "complaints", "legacy", "feedbackPhotos", "proof");
  await assertSucceeds(getDoc(proof("student")));
  await assertSucceeds(getDoc(proof("reviewer")));
  await assertFails(getDoc(proof("other")));
  await assertFails(getDoc(proof("unrelatedOfficer")));
  await assertFails(setDoc(proof("student"), { image: "changed" }));
  await assertFails(setDoc(proof("reviewer"), { image: "changed" }));
});

test("legacy President can delete proof only with its resolved case", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, "complaints", "legacy"), { studentUid: "student", status: "Resolved" });
    await setDoc(doc(db, "complaints", "legacy", "feedbackPhotos", "proof"), { image: "synthetic" });
    await setDoc(doc(db, "users", "caseManager"), {
      role: "officer", isActive: true, accountStatus: "approved", officePosition: "President",
      officerPermissionSource: "custom", officerPermissions: ["complaints.status"],
    });
  });
  const db = env.authenticatedContext("caseManager").firestore();
  const complaint = doc(db, "complaints", "legacy");
  const photo = doc(db, "complaints", "legacy", "feedbackPhotos", "proof");
  const photoOnly = writeBatch(db);
  photoOnly.delete(photo);
  await assertFails(photoOnly.commit());

  const caseAndPhoto = writeBatch(db);
  caseAndPhoto.delete(photo);
  caseAndPhoto.delete(complaint);
  await assertSucceeds(caseAndPhoto.commit());
});


test("only the President can use legacy officer complaint deletion", async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for (const [uid, officePosition] of [["president", "President"], ["delegate", "USC Representative"]]) {
      await setDoc(doc(db, "users", uid), { role:"officer", accountStatus:"approved", isActive:true, officePosition,
        officerPermissionSource:"custom", officerPermissions:["complaints.status"] });
    }
    await setDoc(doc(db, "complaints", "closed-case"), { status:"Closed" });
  });
  const complaint = uid => doc(env.authenticatedContext(uid, { role:"officer" }).firestore(), "complaints", "closed-case");
  await assertFails(deleteDoc(complaint("delegate")));
  await assertSucceeds(deleteDoc(complaint("president")));
});
