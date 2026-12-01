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
  for (const uid of ["first", "second", "other", "student", "representative", "another-rep"])
    studentQr[uid] = (await fixture.h.participationQR(fixture.req(uid))).payload;
  const startsAtMs = Date.parse("2026-06-01T00:00:00+08:00");
  await fixture.assign("first", "President", { startsAtMs });
  await fixture.assign("second", "Executive Secretary", { startsAtMs });
  await fixture.assign("other", "Public Information Officer", { startsAtMs });
  await fixture.assign("representative", "USC Representative", { startsAtMs });
  await fixture.assign("another-rep", "USC Representative", { startsAtMs, department: "College of Arts and Sciences" });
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
