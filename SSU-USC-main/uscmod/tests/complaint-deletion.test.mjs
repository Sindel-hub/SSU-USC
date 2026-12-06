import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const html = fs.readFileSync(new URL("../usc-admin/complaints/complaints.html", import.meta.url), "utf8");
const js = fs.readFileSync(new URL("../usc-admin/complaints/js/complaints.js", import.meta.url), "utf8");
const security = fs.readFileSync(new URL("../shared/security-client.js", import.meta.url), "utf8");
const rules = fs.readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");

test("President delete action uses hosted authorization while the legacy route stays terminal-state gated", () => {
  assert.match(html, /id="deleteComplaintBtn"[^>]*hidden/);
  assert.match(js, /complaintOperator\.officePosition === "President"/);
  assert.match(js, /\["Resolved", "Closed"\]\.includes\(safeText\(selected\.status\)\)/);
  assert.match(js, /trackedOfficerAction\(\{ module: "complaints", action: "delete"/);
  assert.match(js, /callSecure\("deleteComplaintCase"/);
});
test("browser deletion removes attachment chunks and complaint together", () => {
  assert.match(security, /browserDeleteComplaintCase/);
  assert.match(security, /attachmentChunks/);
  assert.match(security, /batch\.delete\(chunk\.ref\)/);
  assert.match(security, /batch\.delete\(complaintRef\)/);
  assert.match(security, /COMPLAINT_DELETED/);
});

test("rules only allow terminal complaint deletion", () => {
  assert.match(rules, /allow delete: if complaintManager\(\) && officerHasPermission\("complaints\.status"\) && resource\.data\.status in \["Resolved", "Closed"\]/);
  assert.match(rules, /match \/complaint_case_logs\/\{logId\}/);
});

test("bulk deletion confirms exact cases and removes only successful requests", async () => {
  const requests = [];
  const confirmations = [];
  const selection = new Map([["case-a", "SC-A"], ["case-b", "SC-B"]]);
  let removed;
  let approved = false;
  const context = vm.createContext({
    bulkSelection: selection, bulkDeleting: false, bulkMessage: "",
    canBulkDeleteComplaints: () => true, renderInbox() {},
    confirm: message => { confirmations.push(message); return approved; },
    trackedOfficerAction: async data => {
      requests.push(data.recordId);
      if (data.recordId === "case-b") throw Error("Synthetic rejection");
    },
    removeDeletedComplaints: ids => { removed = [...ids]; },
  });
  const source = js.slice(js.indexOf("async function deleteSelectedComplaints()"), js.indexOf("if (deleteComplaintBtn) {"));
  vm.runInContext(source, context);
  await context.deleteSelectedComplaints();
  assert.deepEqual(requests, []);
  assert.match(confirmations[0], /SC-A\nSC-B/);
  approved = true;
  await context.deleteSelectedComplaints();
  assert.deepEqual(requests, ["case-a", "case-b"]);
  assert.deepEqual(removed, ["case-a"]);
  assert.match(context.bulkMessage, /Deleted 1 of 2.*SC-B/);
  assert.equal(context.bulkDeleting, false);
});
