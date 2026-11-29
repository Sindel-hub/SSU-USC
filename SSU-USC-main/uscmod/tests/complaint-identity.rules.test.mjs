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
