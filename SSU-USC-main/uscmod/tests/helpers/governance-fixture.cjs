const { participationFixture } = require("./participation-fixture.cjs");
const { createGovernanceHandlers } = require("../../server/governance.cjs");

async function governanceFixture() {
  const fixture = participationFixture();
  for (const [uid, studentId] of [["representative", "990004"], ["student", "990005"], ["another-rep", "990006"]]) {
    fixture.seed({
      uid, studentId, fullName: "Synthetic " + uid, email: uid + "@example.invalid", role: "student",
      accountStatus: "approved", isActive: true, studentStanding: "active", schoolProvisioned: true,
    });
  }
  const studentQr = {};
  for (const uid of ["first", "second", "student", "representative", "another-rep"])
    studentQr[uid] = (await fixture.h.participationQR(fixture.req(uid))).payload;
  await fixture.assign("first", "President");
  await fixture.assign("second", "Executive Secretary");
  await fixture.assign("other", "Public Information Officer");
  await fixture.assign("representative", "USC Representative");
  await fixture.assign("another-rep", "USC Representative", { department: "College of Arts and Sciences" });
  const governance = createGovernanceHandlers({
    db: fixture.db, ...fixture.authorization, history: fixture.history, clock: () => fixture.now,
  });
  const act = (uid, command, payload) => governance.governanceAction(fixture.req(uid, { ...payload, command }));
  const read = (uid, view = "public", payload) => governance.governanceRead(fixture.req(uid, { ...payload, view }));
  return Object.assign(fixture, {
    governance, act, read, studentQr,
    president: "first", secretary: "second", pio: "other", rep: "representative",
  });
}
module.exports = { governanceFixture };
