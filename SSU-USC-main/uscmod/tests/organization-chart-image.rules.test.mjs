import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.env.SSU_RULES_TEST_DEPENDENCIES || import.meta.url);
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, deleteDoc, collection, getDocs, serverTimestamp } = require('firebase/firestore');
let env;
before(async () => { env = await initializeTestEnvironment({ projectId:'demo-ssu-org-chart', firestore:{rules:fs.readFileSync(new URL('../firestore.rules',import.meta.url),'utf8')} }); });
after(async () => { await env?.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const pio = {role:'officer',officePosition:'Public Information Officer'};
    const profiles = {
      pio, student:{role:'student'}, inactive:{...pio,isActive:false}, pending:{...pio,accountStatus:'pending'},
      former:{...pio,studentStanding:'graduated'}, ended:pio, forged:pio, legacy:pio,
      secretary:{role:'officer',officePosition:'Executive Secretary'},
      president:{role:'officer',officePosition:'President'},
      representative:{role:'officer',officePosition:'USC Representative'}, admin:{role:'admin'},
    };
    for (const [uid, fields] of Object.entries(profiles)) {
      const appointment = fields.role === 'officer' && uid !== 'legacy' ? `term-${uid}` : '';
      await setDoc(doc(ctx.firestore(),'users',uid),{
        isActive:true,accountStatus:'approved',studentStanding:'active',...fields,
        ...(appointment ? {officerAssignmentId:appointment} : {}),
      });
      if (appointment) await setDoc(doc(ctx.firestore(),'officer_assignments',appointment),{
        officerUid:uid,position:uid==='forged'?'President':fields.officePosition,
        status:uid==='ended'?'completed':'active',startsAtMs:1,termPolicy:'until-turnover',
      });
    }
  });
});
const data = () => ({imageData:'data:image/webp;base64,UklGRg==',updatedAt:serverTimestamp()});
const db = uid => uid ? env.authenticatedContext(uid,uid==='admin'?{role:'admin'}:{}).firestore() : env.unauthenticatedContext().firestore();
for (const uid of ['pio','admin']) test(`${uid} can publish and replace the chart`, async () => {
  const ref=doc(db(uid),'organization_chart','current');await assertSucceeds(setDoc(ref,data()));await assertSucceeds(setDoc(ref,data()));
  await assertSucceeds(getDoc(doc(db(null),'organization_chart','current')));
});
for (const uid of [null,'student','inactive','pending','former','ended','forged','legacy','secretary','president','representative']) test(`${uid || 'anonymous'} cannot publish`, async () => { await assertFails(setDoc(doc(db(uid),'organization_chart','current'),data())); });
test('enforces the document, image format, size, fields and server timestamp', async () => {
  const store=db('pio'),ref=doc(store,'organization_chart','current');
  await assertFails(setDoc(doc(store,'organization_chart','other'),data()));
  await assertFails(setDoc(ref,{...data(),imageData:'https://example.test/image.png'}));
  await assertFails(setDoc(ref,{...data(),imageData:'data:image/webp;base64,'+'A'.repeat(900000)}));
  await assertFails(setDoc(ref,{...data(),extra:'unexpected'}));
  await assertFails(setDoc(ref,{...data(),updatedAt:new Date(0)}));
  await assertFails(setDoc(ref,{imageData:data().imageData}));
});
test('readers cannot enumerate records or delete the chart', async () => {
  await assertSucceeds(setDoc(doc(db('pio'),'organization_chart','current'),data()));
  await assertFails(deleteDoc(doc(db('pio'),'organization_chart','current')));
  await assertFails(getDocs(collection(db(null),'organization_chart')));
});

test('governance records, drafts, attachments and audit data deny direct client reads and writes', async () => {
  const collections = ['governance_records','governance_meetings','governance_files','governance_corrections',
    'governance_reviewer_authorizations','governance_audit'];
  await env.withSecurityRulesDisabled(async ctx => {
    for (const name of collections) await setDoc(doc(ctx.firestore(),name,'sample'),{status:'published'});
  });
  for (const uid of [null,'student','representative','secretary','president','pio','admin']) {
    for (const name of collections) {
      const ref=doc(db(uid),name,'sample');
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref,{status:'published',ownerUid:uid}));
    }
  }
});
