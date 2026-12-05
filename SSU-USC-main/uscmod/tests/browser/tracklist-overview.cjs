// Isolated browser regression: real markup/styles, synthetic paginated records, no external requests.
const {chromium}=require('playwright');
const fs=require('fs'),http=require('http'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'../..');
const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+new URL(req.url,'http://local').pathname);if(!file.startsWith(root+'/')||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);return res.end();}res.setHeader('Content-Type',({'.js':'text/javascript','.mjs':'text/javascript','.html':'text/html','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;const browser=await chromium.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});try{
const context=await browser.newContext();await context.addInitScript(()=>{globalThis.USC_AUTH_READY=Promise.resolve(true);globalThis.calls=[];globalThis.summaryReady=new Promise(resolve=>{globalThis.releaseSummary=resolve;});});
await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==base)return route.abort();const p=u.pathname;
if(p==='/firebase/firebase-config.js')return route.fulfill({contentType:'text/javascript',body:'export const auth={currentUser:{uid:"synthetic"}};'});
if(p==='/shared/hosted-management-client.js')return route.fulfill({contentType:'text/javascript',body:`export async function hostedManagementCall(action,data){globalThis.calls.push({action,data});if(action==='participationQR')return {payload:'synthetic-qr',student:{fullName:'Synthetic Student',studentId:'TEST-001'}};if(action==='participationHistory')await globalThis.summaryReady;if(action==='participationHistory')return data.after?{rows:[{source:'events',eventId:'c',status:'Incomplete',timeInAtMs:1},{source:'events',eventId:'d',status:'Absent'},{source:'events',eventId:'e',status:'Registered'}],next:null}:{rows:[{source:'events',eventId:'a',status:'Completed',eventSnapshot:{title:'Campus Assembly',eventDate:'2026-11-18'},academicSnapshot:{studentId:'TEST-001',fullName:'Synthetic Student',college:'Science',program:'Biology',yearLevel:'2'}},{source:'events',eventId:'b',status:'Checked In'}],next:'page-2'};throw Error(action);}`});
if(p==='/dashboard/js/tracklist.js')return route.fulfill({contentType:'text/javascript',body:'import { moduleLoaded } from "../../shared/module-loading.js"; moduleLoaded("complaints");'});
if(/auth-guard|profile-manager\.js|notifications\.js|student-shell\.js/.test(p))return route.fulfill({contentType:'text/javascript',body:''});return route.continue();});
const page=await context.newPage();
for(const width of [1440,390,320]){await page.setViewportSize({width,height:1000});await page.goto(base+'/dashboard/tracklist.html');
const loader=page.locator('.tracklist-page-main > [data-module-loader]');
await loader.getByText('Loading module…').waitFor();
assert.equal(await page.locator('.student-module-toolbar').isVisible(),true);
assert.equal(await page.locator('#trackParticipationStats').isVisible(),false);
await page.screenshot({path:'/tmp/ssu-tracklist-loading-'+width+'.png'});
if(width<=820){
  await page.getByRole('button',{name:'Open student navigation'}).click();
  await page.getByRole('link',{name:'Complaints',exact:true}).waitFor();
  await page.keyboard.press('Escape');
}
await page.evaluate(()=>globalThis.releaseSummary());
await loader.waitFor({state:'hidden'});
await page.waitForFunction(()=>document.querySelector('#overviewEventParticipation').textContent==='1 / 5');await page.evaluate(()=>{document.querySelector('#overviewTotalComplaints').textContent='05';});
assert.equal(await page.locator('.track-hero-copy .mini-overview-card').count(),3);const cards=await page.locator('.mini-overview-card').evaluateAll(xs=>xs.map(x=>{const r=x.getBoundingClientRect();return {top:r.top,right:r.right,left:r.left}}));assert(cards.every(c=>Math.abs(c.top-cards[0].top)<2));assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));if(width>680){const qr=await page.locator('#studentQRCard').boundingBox();assert(qr.x>=cards[2].right);}
const trackerHeading = page.getByRole('heading', { name: 'Complaints & Feedback Tracker', level: 2 });
const participationHeading = page.locator('#participationHeading');
assert.equal(await participationHeading.evaluate(el => getComputedStyle(el).fontSize), await trackerHeading.evaluate(el => getComputedStyle(el).fontSize));
assert.equal(await page.locator('.track-participation-header .fa-calendar-check').count(), 1);
if(width>820)assert.equal(await page.getByRole('link', { name: 'Complaints', exact: true }).count(), 1);
await page.screenshot({path:'/tmp/tracklist-after-'+width+'.png',fullPage:true});
const buttonStyles = await page.evaluate(() => {
  const history = document.querySelector('#studentParticipationHistory');
  const complaint = document.createElement('button');
  complaint.className = 'modal-btn primary';
  const wrapper = document.createElement('div');
  wrapper.className = 'preview-actions';
  wrapper.append(complaint);
  history.after(wrapper);
  const properties = ['backgroundImage', 'color', 'borderRadius', 'boxShadow', 'fontWeight', 'padding'];
  const styles = [history, complaint].map(button =>
    properties.map(property => getComputedStyle(button)[property]));
  wrapper.remove();
  return styles;
});
assert.deepEqual(buttonStyles[0], buttonStyles[1]);
const previewStats = page.locator('#trackParticipationStats strong');
assert.deepEqual(await previewStats.allTextContents(), ['5', '1', '1', '20%']);
await page.locator('#studentParticipationHistory').click();
const history = page.getByRole('dialog', { name: 'Events and Programs Participation' });
assert.equal(await history.locator('h2 .fa-calendar-check').count(), 1);
assert.equal(await history.locator('h2').evaluate(el => getComputedStyle(el).fontSize),
  await page.locator('#trackComplaintsModal .student-modal-head h3').evaluate(el => getComputedStyle(el).fontSize));
const records = history.locator('tbody tr');
await history.getByText('Campus Assembly').waitFor();

await history.locator('tbody tr:has-text("Absent")').waitFor();
assert.equal(await records.count(), 5);

assert(await history.locator('.participation-scroll').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1 && getComputedStyle(el).overflowX === 'auto'));
await page.screenshot({path:'/tmp/participation-history-'+width+'.png'});
await history.getByLabel('Search activities').fill('assembly');
assert.equal(await records.count(), 1);
await history.getByLabel('From').fill('2026-11-19');
assert.match(await records.textContent(), /No participation records/);
await history.getByLabel('From').fill('');
await history.getByLabel('Search activities').fill('');
await history.locator('[data-status]').selectOption('Absent');
assert.equal(await history.locator('tbody tr:has-text("Absent")').count(), 1);
assert.equal(await records.count(), 1);
await history.getByRole('button', { name: 'Close participation history' }).click();
await history.waitFor({state:'hidden'});
await page.locator('#studentParticipationHistory').scrollIntoViewIfNeeded();
await page.screenshot({path:'/tmp/participation-preview-'+width+'.png'});
console.log('PASS participation dashboard, modal pagination and filters', width);
await page.locator('#expandStudentQR').click();const close=page.locator('#expandedStudentQR .participation-close');await close.waitFor({state:'visible'});await page.waitForTimeout(100);assert.equal(await close.evaluate(b=>b.matches(':popover-open')),true);const cr=await close.boundingBox(),dr=await page.locator('#expandedStudentQR').boundingBox();assert(cr.y+cr.height<=dr.y+1,JSON.stringify({cr,dr}));assert(cr.x>=0&&cr.x+44<=width);assert.equal(await close.evaluate(b=>getComputedStyle(b).color),'rgb(107, 114, 128)');await close.hover();assert.equal(await close.evaluate(b=>getComputedStyle(b).color),'rgb(220, 38, 38)');await close.focus();await page.keyboard.press('Enter');assert.equal(await page.locator('#expandedStudentQR').evaluate(d=>d.open),false);
await page.evaluate(()=>document.querySelector('#trackComplaintsModal').classList.remove('hidden'));const custom=page.locator('#trackComplaintsModal .student-modal-close');await page.waitForTimeout(100);assert.equal(await custom.evaluate(b=>b.matches(':popover-open')),true);const c=await custom.boundingBox(),p=await page.locator('#trackComplaintsModal .student-modal-panel').boundingBox();assert(c.y+c.height<=p.y+1,JSON.stringify({c,p}));await page.screenshot({path:'/tmp/modal-after-'+width+'.png'});
console.log('PASS',width,'layout, 2-page attendance totals, QR, modal placement, colors, keyboard close');}
// A dynamically mounted dialog uses the same shared styling without page-specific hooks.
await page.evaluate(()=>{document.querySelector('#trackComplaintsModal').classList.add('hidden');const d=document.createElement('dialog');d.innerHTML='<button aria-label="Close dynamic window">×</button><h2>Dynamic window</h2>';d.querySelector('button').onclick=()=>d.close();document.body.append(d);d.showModal();});await page.waitForTimeout(100);assert.equal(await page.locator('dialog[open] button').evaluate(b=>b.matches(':popover-open')),true);await page.locator('dialog[open] button').click();assert.equal(await page.locator('dialog[open]').count(),0);console.log('PASS dynamic dialog close');
await page.evaluate(() => {
  const dialog = document.createElement('dialog');
  dialog.id = 'topAlignedWindow';
  dialog.style.cssText = 'position:fixed;inset:0 auto auto 10px;margin:0;width:250px';
  dialog.innerHTML = '<h2>Top-aligned window</h2>';
  document.body.append(dialog);
  dialog.showModal();
});
const topWindow = page.locator('#topAlignedWindow');
const generatedClose = topWindow.getByRole('button', { name: 'Close window' });
await generatedClose.waitFor();
const closeBounds = await generatedClose.boundingBox();
const windowBounds = await topWindow.boundingBox();
assert(closeBounds.y >= 0 && closeBounds.y + closeBounds.height <= windowBounds.y);
await generatedClose.focus();
await page.keyboard.press('Enter');
await topWindow.waitFor({ state: 'hidden' });
console.log('PASS generated close for top-aligned window');
for (const [url,selector] of [
 ['/home/home.html','#landingAnnouncementDialog'],
 ['/usc-admin/announcements/announcements.html','#bulletinPhotosDialog'],
 ['/usc-admin/needs-assessment/needs-assessment.html','#naResults'],
 ['/dashboard/events.html','#eventsDetailModal'],
 ['/usc-admin/admin-dashboard/users.html','#userEditorModal'],
 ['/usc-admin/admin-dashboard/audit.html','#auditRecordsDialog'],
 ['/usc-admin/complaints/complaints.html','#complaintCaseDialog'],
 ['/usc-admin/elections/elections.html','#candidatePreviewDialog']
]) {
 await context.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==base)return route.abort();if(/\.(?:js|mjs)$/.test(u.pathname)&&!['/shared/app-config.js','/shared/floating-window-close.js'].includes(u.pathname))return route.fulfill({contentType:'text/javascript',body:''});return route.fallback();});
 await page.setViewportSize({width:390,height:700});await page.goto(base+url);
 await page.mouse.move(0,0);
 // This fixture stubs the module scripts, so mark the panel ready before opening its dialog.
 await page.evaluate(selector=>{document.querySelectorAll('[data-module-loader]').forEach(loader=>loader.hidden=true);const el=document.querySelector(selector);document.documentElement.classList.remove('usc-officer-access-pending');if(!el)throw Error(selector);el.hidden=false;el.classList.remove('hidden');el.removeAttribute('aria-hidden');document.querySelector('#editorPanel')?.classList.remove('hidden');if(el.tagName==='DIALOG')el.showModal();},selector);
 await page.waitForTimeout(150);const button=page.locator(selector+' button.usc-floating-close').first();assert.equal(await button.evaluate(b=>b.matches(':popover-open')),true,url);
 const rect=await button.boundingBox();assert(rect.x>=0&&rect.y>=0&&rect.x+44<=390&&rect.y+44<=700,url);const outside=await button.evaluate(b=>{const p=b.closest('.usc-floating-panel').getBoundingClientRect(),r=b.getBoundingClientRect();return r.bottom<=p.top+1;});if(!outside)console.log(await button.evaluate(b=>{const p=b.closest('.usc-floating-panel');return {panel:p.outerHTML.slice(0,150),p:p.getBoundingClientRect().toJSON(),b:b.getBoundingClientRect().toJSON(),max:getComputedStyle(p).maxHeight,overflow:getComputedStyle(p).overflow}}));assert(outside,url+' close is outside panel');
 const eventDetails = selector === '#eventsDetailModal';
 assert.equal(await button.evaluate(b=>getComputedStyle(b).color),eventDetails ? 'rgb(156, 163, 175)' : 'rgb(107, 114, 128)',url);
 await button.hover();
 if (eventDetails) {
   await page.waitForFunction(() => getComputedStyle(document.querySelector('#eventsDetailClose')).color === 'rgb(0, 0, 0)');
   const decoration = await button.evaluate(b => {
     const style = getComputedStyle(b);
     return [style.backgroundColor, style.boxShadow, style.borderTopWidth, style.borderRadius];
   });
   assert.deepEqual(decoration, ['rgba(0, 0, 0, 0)', 'none', '0px', '0px']);
   await page.setViewportSize({width:1440,height:900});
   await page.evaluate(() => {
     const image = document.querySelector('#eventsDetailImage');
     image.src = '/dashboard/assets/USClogo.webp';
     image.hidden = false;
     document.querySelector('#eventsDetailDescription').textContent = 'First paragraph.\n\nSecond paragraph.';
     document.querySelector('#eventsDetailTitle').textContent = 'Campus Assembly';
     const note = document.querySelector('#eventsDetailNote');
     note.textContent = 'Participation instructions';
     note.hidden = false;
   });
   await page.locator('#eventsDetailImage').evaluate(image => image.decode());
   const panel = await page.locator('.events-detail-dialog').boundingBox();
   const image = await page.locator('#eventsDetailImage').boundingBox();
   const heading = await page.locator('#eventsDetailTitle').boundingBox();
   const cards = await page.locator('.events-detail-facts > div').evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
   const facts = await page.locator('.events-detail-facts').boundingBox();
   const note = await page.locator('#eventsDetailNote').boundingBox();
   assert(image.y + image.height <= heading.y);
   assert(panel.width <= 540);
   assert(Math.abs(panel.x + panel.width / 2 - 720) < 2);
   assert.equal(new Set(cards).size, 3);
   assert.equal(cards[0], cards[1]);
   assert.equal(cards.length, 5);
   assert.equal(note.width, facts.width);
   assert.equal(await page.locator('#eventsDetailDescription').evaluate(el => getComputedStyle(el).whiteSpace), 'pre-wrap');
   await page.mouse.move(0,0);
   await page.screenshot({path:'/tmp/ssu-events-portrait-desktop.png'});
   await page.setViewportSize({width:320,height:700});
   assert(await page.locator('.events-detail-dialog').evaluate(el => el.getBoundingClientRect().right <= innerWidth + 1 && getComputedStyle(el).overflowX === 'auto'));
   await page.screenshot({path:'/tmp/ssu-events-portrait-mobile.png'});
   await page.locator('#eventsDetailImage').evaluate(image => { image.hidden = true; });
   assert.equal(await page.locator('.events-detail-hero').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 1);
 } else {
   assert.equal(await button.evaluate(b=>getComputedStyle(b).color),'rgb(220, 38, 38)',url);
 }console.log('PASS shared close control',url);
}

}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
