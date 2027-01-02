// Browser scenario tests. Run: node tests/e2e.mjs  (needs Playwright + Chromium)
// Serves the repo itself so it works the same locally and in CI.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require('playwright'); } catch { playwright = require(process.env.PLAYWRIGHT_PATH || '/opt/node22/lib/node_modules/playwright'); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The live site's security headers (netlify.toml) are sent here too, so anything they would block fails a test.
const CSP = (fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8').match(/Content-Security-Policy = "([^"]+)"/) || [])[1];
if (!CSP) throw new Error('No Content-Security-Policy found in netlify.toml');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    if (!p.startsWith(root) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Content-Security-Policy': CSP });
    fs.createReadStream(p).pipe(res);
});
await new Promise(r => server.listen(0, r));
const URL = `http://localhost:${server.address().port}/index.html`;

const browser = await playwright.chromium.launch();
const results = [];
const check = (name, cond, detail = '') => results.push({ name, ok: !!cond, detail });

async function fresh(width = 943, opts = {}) {
    const ctx = await browser.newContext({ viewport: { width, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'], ...(opts.touch ? { hasTouch: true, isMobile: true } : {}) });
    await ctx.addInitScript((o) => {
        try {
            if (!sessionStorage.getItem('__init')) {
                localStorage.clear();
                if (!o.newVersion) localStorage.setItem('seenVersion', '21.17');
                if (o.shared) localStorage.setItem('sharedComputer', 'on');
                // Older scenarios fill every box, so they run with nothing folded; the v21.16 fold tests pass { folds: true }.
                if (!o.folds) localStorage.setItem('showAll', 'on');
                sessionStorage.setItem('initials', o.initials ?? 'JT');
                sessionStorage.setItem('__init', '1');
            }
        } catch { /* ignore */ }
    }, opts);
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    // Anything the Content-Security-Policy refuses is reported on the console: count it as an error.
    page.on('console', m => { if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) page.errors.push(m.text()); });
    await page.goto(URL);
    await page.waitForFunction(() => !!window.app);
    return page;
}
const note = (p) => p.inputValue('#epr-note');
const badge = (p) => p.textContent('#priority-display');
const pick = async (p, text) => { await p.fill('#input-complaint', text); await p.press('#input-complaint', 'Enter'); };
const disc = (p, text) => p.locator('.discriminator', { hasText: text }).first().click();
const setObs = async (p, o) => { for (const [k, v] of Object.entries(o)) await p.fill(`#obs-${k}`, String(v)); };
const seg = (p, id, val) => p.click(`#${id} button[data-value="${val}"]`);
const allErrors = [];
let ml = '';

// 1. Blank screen: nothing assumed.
let p = await fresh();
check('Blank: NOT YET TRIAGED', (await badge(p)).includes('NOT YET TRIAGED'));
let n = await note(p);
check('Blank note: category not triaged', n.includes('TRIAGE CATEGORY: NOT YET TRIAGED'));
check('Blank note: pain not assessed', n.includes('Pain: Not assessed'));
check('Blank note: NEWS2 not calculated', n.includes('NEWS2: NOT CALCULATED'));
check('Blank note: no emoji / non-ASCII arrows', !/[⚠≥≤₂]/.test(n));
allErrors.push(...p.errors); await p.context().close();

// 2. Complaint search as nurses type.
p = await fresh();
for (const [q, want] of [['cp', 'Chest Pain'], ['sob', 'Shortness of Breath in Adults'], ['fall', 'Falls'], ['od', 'Overdose and Poisoning'], ['dib', 'Shortness of Breath in Adults'], ['head inj', 'Head Injury'], ['abdo', 'Abdominal Pain in Adults']]) {
    await p.fill('#input-complaint', q);
    const first = await p.locator('#complaint-list .combobox-option').first().getAttribute('data-name');
    check(`Search "${q}" -> ${want}`, first === want, first);
}
await p.fill('#input-complaint', 'chest pain');
check('Typing exact name in lower case selects it', await p.locator('.discriminator').count() > 5);
await p.fill('#patient-age', '4');
await p.fill('#input-complaint', 'sob');
check('Child: "sob" offers the children\'s chart first', (await p.locator('#complaint-list .combobox-option').first().getAttribute('data-name')) === 'Shortness of Breath in Children');
check('Child quick chips are paediatric', (await p.locator('#quick-actions-bar [data-chart]').first().getAttribute('data-chart')) === 'Unwell Child');
allErrors.push(...p.errors); await p.context().close();

// 3. Thunderclap headache stays on Headache and is Orange.
p = await fresh();
await p.fill('#patient-age', '45');
await pick(p, 'headache');
await p.click('#yn-assess-headache-sudden button[data-value="yes"]');
check('Thunderclap: still Headache flowchart', (await p.inputValue('#input-complaint')) === 'Headache');
check('Thunderclap: ORANGE', (await badge(p)).startsWith('ORANGE'));
await p.click('#yn-assess-headache-trauma button[data-value="yes"]');
check('Head trauma offers (not forces) switch', await p.locator('[data-action="switch-head-injury"]').count() === 1 && (await p.inputValue('#input-complaint')) === 'Headache');
allErrors.push(...p.errors); await p.context().close();

// 4. Ambulance 84y fall, no obs: never looks "normal".
p = await fresh();
await seg(p, 'seg-arrival', 'Ambulance');
await p.fill('#patient-age', '84');
await pick(p, 'Falls');
await disc(p, 'Able to weight bear');
n = await note(p);
check('Ambulance: mobility defaults to Trolley', (await p.getAttribute('#seg-mobility button.active', 'data-value')) === 'Trolley');
check('Ambulance: assumed Trolley is labelled in the note', n.includes('Mobility: Trolley (assumed from ambulance arrival, not confirmed)'));
await seg(p, 'seg-mobility', 'Trolley');
check('Ambulance: tapping the assumed Trolley confirms it', (await p.getAttribute('#seg-mobility button.active', 'data-value')) === 'Trolley' && !(await note(p)).includes('assumed'));
check('Ambulance fall: stream not Minors', !(await p.textContent('#stream-display')).includes('Minors'), await p.textContent('#stream-display'));
check('No obs: note says NEWS2 not calculated', n.includes('NEWS2: NOT CALCULATED'));
check('No obs: missing list asks for obs', (await p.textContent('#missing-list')).includes('Obs:'));
check('Crew handover card shown', await p.isVisible('#card-handover'));
allErrors.push(...p.errors); await p.context().close();

// 5. Afebrile SVT is not labelled sepsis unless infection is suspected.
p = await fresh();
await p.fill('#patient-age', '30');
await pick(p, 'Palpitations');
await setObs(p, { rr: 18, sats: 98, sbp: 118, hr: 182, temp: 36.8 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
n = await note(p);
check('SVT: no sepsis risk in note', !/Sepsis \(NICE NG253\): infection suspected/.test(n) && !/RED FLAG SEPSIS/.test(n));
check('SVT: infection question requested', (await p.textContent('#missing-list')).includes('Could this be an infection'));
check('SVT: NEWS2 complete 3 with single red param', n.includes('NEWS2: 3'), n.split('\n').find(l => l.startsWith('NEWS2')));
allErrors.push(...p.errors); await p.context().close();

// 6. Suspected infection + NEWS2 >= 7 = NG253 high risk.
p = await fresh();
await p.fill('#patient-age', '70');
await pick(p, 'Unwell Adult');
await setObs(p, { rr: 26, sats: 93, sbp: 95, hr: 125, temp: 38.9 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('#yn-assess-infection button[data-value="yes"]');
n = await note(p);
check('Sepsis high risk from NEWS2 >= 7', n.includes('High risk') && n.includes('within 1 hour'), n.split('\n').find(l => l.startsWith('Sepsis')));
check('NEWS2 7+ gives RED', (await badge(p)).startsWith('RED'));
check('Next obs: continuous', (await p.textContent('#next-obs-display')) === 'Continuous');
allErrors.push(...p.errors); await p.context().close();

// 7. MTS pain ruler.
p = await fresh();
await p.fill('#patient-age', '30');
await pick(p, 'Limb Problems');
await disc(p, 'Minor Injury');
await p.click('.pain-btn[data-score="4"]');
check('Pain 4 -> stays GREEN', (await badge(p)).startsWith('GREEN'));
await p.click('.pain-btn[data-score="6"]');
check('Pain 6 (moderate) -> YELLOW', (await badge(p)).startsWith('YELLOW'));
await p.click('.pain-btn[data-score="8"]');
check('Pain 8 (severe) -> ORANGE', (await badge(p)).startsWith('ORANGE'));
check('Orange see-by is 10 minutes', (await p.textContent('#seeby')).includes('10-minute target'));
allErrors.push(...p.errors); await p.context().close();

// 8. Febrile toddler: traffic light amber, never auto-Blue.
p = await fresh();
await p.fill('#patient-age', '3');
await setObs(p, { hr: 160, rr: 40, temp: 39.5 });
check('Toddler: provisional YELLOW from the NG143 amber floor (v21.10), not Blue', (await badge(p)).startsWith('YELLOW') && (await badge(p)).includes('provisional'), await badge(p));
check('Toddler: NICE traffic light AMBER', (await p.textContent('#ng143-result')).includes('AMBER'));
const screens = await p.evaluate(() => [...document.querySelectorAll('.screening-item')].filter(e => getComputedStyle(e).display !== 'none').map(e => e.id));
check('Toddler: no HIV / alcohol / veteran screening', !screens.some(s => /hiv|alcohol|veteran|homeless/.test(s)), screens.join(','));
allErrors.push(...p.errors); await p.context().close();

// 9. Paediatric dose guards.
p = await fresh();
await p.fill('#patient-age', '2'); await seg(p, 'seg-age-unit', 'Months');
await p.fill('#patient-weight', '5');
await p.click('#yn-assess-paeds-recentDose button[data-value="no"]');
check('2 months: no dose shown', (await p.textContent('#paeds-doses')).includes('Under 3 months'));
await p.fill('#patient-age', '4'); await p.fill('#patient-weight', '4.5');
check('4 months: per-kg guidance, not under 5 kg', (await p.textContent('#paeds-doses')).includes('Not under 5 kg'));
await p.fill('#patient-age', '4'); await seg(p, 'seg-age-unit', 'Years'); await p.fill('#patient-weight', '16');
check('4 years 16 kg: 15 mg/kg shown, no total', (await p.textContent('#paeds-doses')).includes('Paracetamol 15 mg/kg') && !(await p.textContent('#paeds-doses')).includes('240 mg'));
allErrors.push(...p.errors); await p.context().close();

// 10. NICE NG232 head injury.
p = await fresh();
await p.fill('#patient-age', '40');
await pick(p, 'Head Injury');
await p.check('input[data-path="assess.ng232.vomit"]');
check('Adult vomiting x2 -> CT within 1 hour', (await p.textContent('#ng232-result')).includes('within 1 hour'));
await p.fill('#patient-age', '8');
await p.check('input[data-path="assess.ng232.drowsy"]');
check('Child 1 risk factor -> observe 4 hours', (await p.textContent('#ng232-result')).includes('4 hours'));
allErrors.push(...p.errors); await p.context().close();

// 10b. NG232 and antiplatelets: aspirin alone is not a criterion; other antiplatelets are (adults and children).
for (const [meds, expectCT, label] of [['aspirin 75mg once per day', false, 'aspirin alone'], ['ASA 75mg, paracetamol 1g QDS per GP', false, 'ASA + paracetamol'], ['clopidogrel 75mg OD', true, 'clopidogrel'], ['aspirin, clopidogrel', true, 'aspirin + clopidogrel'], ['Brilique 90mg BD', true, 'ticagrelor (brand)']]) {
    p = await fresh();
    await p.fill('#patient-age', '70'); await p.fill('#meds', meds);
    await pick(p, 'Head Injury');
    const r = await p.textContent('#ng232-result');
    check(`NG232 ${label}: ${expectCT ? 'consider CT within 8 h' : 'no CT criterion'}`, expectCT ? r.includes('Consider CT head within 8 hours') : r.includes('No NG232 CT indication'));
    check(`NG232 ${label}: box ${expectCT ? 'ticked' : 'not ticked'}`, (await p.isChecked('#ng232-anticoag')) === expectCT);
    const alerts = await p.textContent('#meds-alert');
    check(`${label}: ${expectCT ? 'antiplatelet alert' : 'no high-risk alert'}`, expectCT ? alerts.includes('Antiplatelet') : !alerts.includes('Antiplatelet'));
    if (label === 'clopidogrel') check('Clopidogrel alone: no INR / warfarin bundle', !(await p.locator('.profile-check', { hasText: 'AE Head Injury on Warfarin' }).getAttribute('class')).includes('plan-suggested'));
    allErrors.push(...p.errors); await p.context().close();
}
p = await fresh();
await p.fill('#patient-age', '6'); await p.fill('#meds', 'warfarin');
await pick(p, 'Head Injury');
check('NG232 child on an anticoagulant: consider CT within 8 h', (await p.textContent('#ng232-result')).includes('Consider CT head within 8 hours'));
await p.check('input[data-path="assess.ng232.clotting"]');
check('NG232 child: 1 risk factor + anticoagulant: observe 4 h and consider CT', /4 hours.*consider CT/i.test(await p.textContent('#ng232-result')));
allErrors.push(...p.errors); await p.context().close();

// 11. NEWS2 scale 2 on air.
p = await fresh();
await p.fill('#patient-age', '70');
await setObs(p, { sats: 96 }); await seg(p, 'seg-o2', 'Air'); await p.check('#obs-scale2');
check('Scale 2, 96% on air scores 0', !(await p.textContent('#visual-ews-container')).includes('SpO2 (scale 2) 96'));
await seg(p, 'seg-o2', 'O2');
check('Scale 2, 96% on O2 scores 2', (await p.textContent('#visual-ews-container')).includes('SpO2 (scale 2) 96 (+2)'));
allErrors.push(...p.errors); await p.context().close();

// 12. Keyboard workflow.
p = await fresh();
await p.fill('#patient-age', '50');
await p.focus('#input-complaint');
await p.keyboard.type('cp');
await p.keyboard.press('Enter');
check('Keyboard: Enter picks complaint and focuses discriminators', await p.evaluate(() => document.activeElement.classList.contains('discriminator')));
await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');
await p.keyboard.press('Enter');
check('Keyboard: arrow + Enter selects a discriminator', await p.locator('.discriminator[aria-selected="true"]').count() === 1);
await p.focus('#obs-rr'); await p.keyboard.type('18'); await p.keyboard.press('Enter');
check('Keyboard: Enter moves RR -> SpO2', await p.evaluate(() => document.activeElement.id === 'obs-sats'));
await p.focus('#seg-avpu button[data-value="A"]'); await p.keyboard.press('v');
check('Keyboard: "v" sets ACVPU to V', await p.evaluate(() => window.app.state.obs.avpu === 'V'));
await p.focus('.pain-btn[data-score="0"]'); await p.keyboard.press('1'); await p.keyboard.press('0');
check('Keyboard: typing 1 then 0 sets pain 10', await p.evaluate(() => window.app.state.complaint.pain === 10));
await p.keyboard.press('Alt+n');
check('Alt+N starts a new patient', await p.evaluate(() => window.app.state.complaint.name === ''));
await p.locator('.toast button', { hasText: 'Undo' }).click();
check('Undo restores the previous patient', await p.evaluate(() => window.app.state.complaint.name === 'Chest Pain'));
await p.keyboard.press('Alt+c');
await p.waitForTimeout(200);
const clip = await p.evaluate(() => navigator.clipboard.readText());
check('Alt+C copies the note', clip.includes('TRIAGE NOTE'));
allErrors.push(...p.errors); await p.context().close();

// 13. SBAR, allergies, override, bloods, corridor care, chest pain ECG.
p = await fresh();
await p.fill('#patient-age', '72'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Chest Pain');
await disc(p, 'Cardiac-type chest pain at rest');
await p.fill('#allergies', 'Penicillin'); await p.fill('#allergy-reaction', 'anaphylaxis');
await p.click('#btn-sbar');
check('SBAR includes allergies', (await p.textContent('#sbar-b')).includes('Penicillin (anaphylaxis)'));
await p.click('#btn-close-sbar');
check('Chest pain: ECG due shown', (await p.textContent('#ecg-panel')).includes('Due by'));
await p.click('[data-action="ecg-done"]');
check('ECG done recorded in note', (await note(p)).includes('ECG: done'));
const acs = p.locator('.profile-check', { hasText: 'AE Acute Coronary Syndrome' });
check('Chest pain adult: ACS bundle suggested', (await acs.getAttribute('class')).includes('plan-suggested'));
check('Chest pain: ECG is "Do now" with the 10-minute timing', (await p.locator('#protocol-actions .protocol-check', { hasText: '12-lead ECG' }).getAttribute('class')).includes('plan-now') && (await p.textContent('#protocol-actions')).includes('Within 10 minutes'));
await acs.locator('input').check();
await acs.locator('.status-btn[data-status="Requested"]').click();
check('Bloods profile with status in note', (await note(p)).includes('AE Acute Coronary Syndrome (Requested)'));
await p.click('#btn-override-toggle'); await p.selectOption('#sel-override', 'Orange'); await p.fill('#txt-override', 'Looks unwell');
check('Override applies with reason', (await badge(p)).startsWith('ORANGE') && (await note(p)).includes('OVERRIDE: Looks unwell'));
await p.selectOption('#sel-disposition', 'Held on Ambulance');
check('Corridor care checklist appears', await p.isVisible('#corridor-panel'));
check('Pregnancy test universal check for 12-55 female (not 72)', !(await p.isVisible('#universal-checks-container')));
allErrors.push(...p.errors); await p.context().close();

// 13b. Nursing plan: bundles, triggers, cannula, placement, no imaging, pregnancy test.
p = await fresh();
check('Pregnancy test offered while age and sex are unknown', await p.isVisible('#universal-checks-container') && (await p.textContent('#universal-checks-container')).includes('Pregnancy test'));
await seg(p, 'seg-sex', 'Male');
check('No pregnancy test for a male patient', !(await p.isVisible('#universal-checks-container')));
await p.fill('#patient-age', '82'); await p.fill('#meds', 'Apixaban 5mg BD');
await pick(p, 'Head Injury');
const warf = p.locator('.profile-check', { hasText: 'AE Head Injury on Warfarin' });
check('Head injury on anticoagulant: Warfarin bundle suggested', (await warf.getAttribute('class')).includes('plan-suggested'));
check('Bundle shows its ICE contents', (await warf.textContent()).includes('Clotting Screen (INR)'));
await pick(p, 'Falls');
const nof = p.locator('.profile-check', { hasText: 'AE Fractured Neck of Femur' });
check('Falls: NOF bundle only "consider" before the discriminator', (await nof.getAttribute('class')).includes('plan-consider'));
await disc(p, 'Suspected neck of femur fracture');
check('Falls + suspected #NOF: NOF bundle suggested', (await nof.getAttribute('class')).includes('plan-suggested'));
check('Orange #NOF: cannula recommended with reasons', (await p.textContent('#protocol-actions')).includes('Cannula: Recommended') && (await p.textContent('.cannula-reasons')).includes('Suspected hip fracture'));
check('82-year-old: no urine dip for infection, culture only if suspected', !(await p.textContent('#protocol-actions')).includes('Urine dip') && (await p.textContent('#protocol-actions')).includes('Urine sample for culture'));
check('Note records the cannula decision', (await note(p)).includes('Cannula decision support: Recommended'));
check('Orange adult: Majors suggested', (await p.textContent('#placement-suggest')).includes('Majors cubicle'));
let planText = '';
for (const c of ['Chest Pain', 'Major Trauma', 'Abdominal Pain in Adults', 'Suspected DVT / PE']) { await pick(p, c); planText += await p.textContent('#card-plan'); }
check('Plan section has no imaging', !/x-?ray|\bCT\b|CTPA|FAST scan|ultrasound|MRI/i.test(planText));
await disc(p, 'Shock / haemodynamic collapse');
check('Red: Resus suggested', (await p.textContent('#placement-suggest')).includes('Resus'));
await p.locator('#placement-suggest .place-row', { hasText: 'Resus' }).first().locator('button').click();
check('"Use" sets the placement and the note', (await p.inputValue('#sel-disposition')) === 'Resus' && (await note(p)).includes('Placement: Resus'));
await pick(p, 'Abdominal Pain in Children');
await p.fill('#patient-age', '9'); await p.fill('#obs-bm', '16');
const ket = p.locator('#protocol-actions .protocol-check', { hasText: 'Capillary blood ketones' });
check('Child abdominal pain + high BM: ketones suggested', (await ket.getAttribute('class')).includes('plan-suggested'));
check('Child: cannula not needed now', (await p.textContent('#protocol-actions')).includes('Cannula: Not needed now'));
await p.fill('#obs-ketones', '4.1');
check('Child BM 16 + ketones 4.1: cannula now and gas now', (await p.textContent('#protocol-actions')).includes('Cannula: Insert now') && (await p.locator('#protocol-actions .protocol-check', { hasText: 'Venous blood gas' }).getAttribute('class')).includes('plan-now'));
await p.fill('#obs-ketones', '');
await pick(p, 'Rash');
const psep = p.locator('.profile-check', { hasText: 'AE - Sepsis (Paediatric)' });
check('Child rash: sepsis bloods not suggested for a blanching rash', (await psep.getAttribute('class')).includes('plan-consider'));
await disc(p, 'Non-blanching');
check('Child non-blanching rash: paediatric sepsis bloods suggested', (await psep.getAttribute('class')).includes('plan-suggested'));
allErrors.push(...p.errors); await p.context().close();
p = await fresh();
await p.fill('#patient-age', '60'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Sore Throat');
await p.click('#yn-assess-infection button[data-value="yes"]');
const sep = p.locator('.profile-check', { hasText: 'AE - Sepsis' });
check('Sore throat, infection yes, normal obs: sepsis bloods only "consider"', (await sep.getAttribute('class')).includes('plan-consider'));
await setObs(p, { rr: 24, sats: 95, sbp: 105, hr: 115, temp: 38.6 }); await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
check('Sore throat with NEWS2 7 (high risk): sepsis bloods "do now"', (await sep.getAttribute('class')).includes('plan-now'));
check('High risk sepsis: blood cultures do now, with a NICE source link', (await p.locator('#protocol-actions .protocol-check', { hasText: 'Blood cultures' }).getAttribute('class')).includes('plan-now') && await p.locator('#protocol-actions a[href*="nice.org.uk/guidance/ng253"]').count() > 0);
check('High risk sepsis: cannula insert now', (await p.textContent('#protocol-actions')).includes('Cannula: Insert now'));
allErrors.push(...p.errors); await p.context().close();

// 13b2. NICE NG254 for a 9-year-old with suspected infection.
p = await fresh();
await p.fill('#patient-age', '9'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Unwell Child');
await p.click('#yn-assess-infection button[data-value="yes"]');
check('NG254: sepsis panel for ages 5 to 15', (await p.textContent('#sepsis-screen-container')).includes('NICE NG254, aged 5 to 11'));
await setObs(p, { rr: 20, sats: 98, hr: 95, temp: 37.4, crt: 2 }); await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
check('NG254: normal obs = low risk', (await p.textContent('#sepsis-result')).startsWith('Low risk'), await p.textContent('#sepsis-result'));
await setObs(p, { rr: 27 });
check('NG254: RR 27 at age 9 = high risk', (await p.textContent('#sepsis-result')).startsWith('High risk'), await p.textContent('#sepsis-result'));
check('NG254 high risk: gas do now', (await p.locator('#protocol-actions .protocol-check', { hasText: 'Venous blood gas' }).getAttribute('class')).includes('plan-now'));
check('NG254 high risk: paediatric sepsis bloods do now with an NG254 link', (await p.locator('.profile-check', { hasText: 'AE - Sepsis (Paediatric)' }).getAttribute('class')).includes('plan-now') && await p.locator('#protocol-actions a[href*="nice.org.uk/guidance/ng254"]').count() > 0);
check('NG254 high risk: in the note', (await note(p)).includes('Sepsis (NICE NG254): infection suspected - High risk'));
allErrors.push(...p.errors); await p.context().close();

// 13b3. NICE NG254 table 1 for a 2-year-old and a 2-month-old with suspected infection.
p = await fresh();
await p.fill('#patient-age', '2'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Unwell Child');
await p.click('#yn-assess-infection button[data-value="yes"]');
check('NG254 under 5: sepsis panel uses table 1', (await p.textContent('#sepsis-screen-container')).includes('NICE NG254, under 5'));
check('NG254 under 5: table 1 tick boxes shown', (await p.textContent('#sepsis-screen-container')).includes('Grunting'));
await setObs(p, { rr: 30, sats: 98, hr: 120, temp: 37.4, crt: 2 }); await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
check('NG254 under 5: normal obs = low risk', (await p.textContent('#sepsis-result')).startsWith('Low risk'), await p.textContent('#sepsis-result'));
await setObs(p, { hr: 150 });
check('NG254 under 5: HR 150 at age 2 = high risk', (await p.textContent('#sepsis-result')).startsWith('High risk'), await p.textContent('#sepsis-result'));
check('NG254 under 5: paediatric sepsis bloods do now', (await p.locator('.profile-check', { hasText: 'AE - Sepsis (Paediatric)' }).getAttribute('class')).includes('plan-now'));
check('NG254 under 5: fever traffic light still in the Paediatric card', await p.locator('#ng143-result').count() === 1);
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '2'); await seg(p, 'seg-age-unit', 'Months');
await pick(p, 'Unwell Child');
await p.click('#yn-assess-infection button[data-value="yes"]');
await setObs(p, { rr: 45, sats: 98, hr: 140, temp: 38.2, crt: 2 }); await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
check('NG254: 2 months with temp 38.2 = high risk', (await p.textContent('#sepsis-result')).startsWith('High risk'), await p.textContent('#sepsis-result'));
check('NG254: under 3 months antibiotic advice shown', (await p.textContent('#sepsis-actions')).includes('Under 3 months'));
allErrors.push(...p.errors); await p.context().close();

// 13c. Clinical Frailty Scale.
p = await fresh();
await p.fill('#patient-age', '81');
check('CFS: 65+ without a score is flagged as missing', (await p.textContent('#missing-list')).includes('Clinical Frailty Scale') && (await note(p)).includes('Clinical Frailty Scale: NOT RECORDED'));
check('CFS criteria hidden until asked for', !(await p.isVisible('#cfs-guide')));
await p.click('#btn-cfs-guide');
check('CFS criteria expand with all 9 levels', await p.isVisible('#cfs-guide') && (await p.locator('#cfs-guide .cfs-row').count()) === 9);
await p.locator('#cfs-guide .cfs-row[data-cfs="6"]').click();
check('CFS chosen from the criteria list', (await p.textContent('#cfs-readout')).includes('6 - living with moderate frailty') && (await note(p)).includes('Clinical Frailty Scale: 6 - Living with moderate frailty'));
check('CFS shown in the decision panel', (await p.textContent('#status-list')).includes('CFS 6'));
await p.focus('.cfs-btn[data-cfs="6"]'); await p.keyboard.press('4');
check('CFS keyboard entry', await p.evaluate(() => window.app.state.frailty.cfs === 4));
await p.click('.cfs-btn[data-cfs="4"]');
check('CFS cleared by clicking the chosen score again', await p.evaluate(() => window.app.state.frailty.cfs === null));
await p.fill('#patient-age', '8');
check('CFS hidden for children', !(await p.isVisible('#frailty-section')));
allErrors.push(...p.errors); await p.context().close();

// 14. Stroke & MEWS.
p = await fresh();
await p.fill('#patient-age', '66');
await pick(p, 'Suspected Stroke');
check('ROSIER blank = not done, not 0', (await p.textContent('#rosier-result')).includes('ROSIER not done') && (await note(p)).includes('ROSIER not done'));
ml = await p.textContent('#missing-list');
check('Stroke: LKW, ROSIER and BM listed as still to record', ml.includes('time last known well') && ml.includes('ROSIER') && ml.includes('Stroke: BM'));
await p.check('input[data-path="assess.stroke.rosier.face"]'); await p.check('input[data-path="assess.stroke.rosier.arm"]');
check('ROSIER part-done shows score so far', (await p.textContent('#rosier-result')).includes('incomplete (score so far 2)'));
await p.click('#btn-rosier-done');
check('ROSIER 2 = stroke likely', (await p.textContent('#rosier-result')).includes('ROSIER 2'));
allErrors.push(...p.errors); await p.context().close();
p = await fresh();
await p.fill('#patient-age', '28'); await seg(p, 'seg-sex', 'Female'); await p.check('#check-pregnant');
check('Pregnant, blank obs: MEWS not a false red', (await note(p)).includes('MEWS (national): NOT CALCULATED') && (await badge(p)).includes('NOT YET TRIAGED'));
await seg(p, 'seg-avpu', 'U');
check('Pregnant, unresponsive: escalates', (await badge(p)).startsWith('ORANGE'));
allErrors.push(...p.errors); await p.context().close();

// 15. Recent patients, local ref, shared-computer mode.
p = await fresh();
await p.fill('#patient-ref', 'C12'); await p.fill('#patient-age', '45'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Chest Pain');
await p.waitForTimeout(1000);
await p.click('#btn-history');
check('Recent patients labelled by local ref', (await p.textContent('#history-list')).includes('C12'));
allErrors.push(...p.errors); await p.context().close();
p = await fresh(943, { shared: true });
check('Shared computer: Recent button hidden', !(await p.isVisible('#btn-history')));
allErrors.push(...p.errors); await p.context().close();

// 16. Section numbering follows what is on screen.
p = await fresh();
const order = () => p.evaluate(() => [...document.querySelectorAll('.workflow > .card')].filter(c => getComputedStyle(c).display !== 'none').map(c => c.id));
check('Self order (HPC card for walk-ins too)', JSON.stringify(await order()) === JSON.stringify(['card-patient', 'card-handover', 'card-complaint', 'card-obs', 'card-history', 'card-screening', 'card-plan']), JSON.stringify(await order()));
check('Walk-in: HPC card titled for history, no crew-only fields', (await p.textContent('#handover-title')) === 'History of presenting complaint' && await p.isVisible('#ph-hpc') && !(await p.isVisible('#ph-tx')));
await seg(p, 'seg-arrival', 'Ambulance');
check('Ambulance: crew handover as section 2 with crew fields', (await order())[1] === 'card-handover' && (await p.textContent('#handover-title')) === 'Crew handover' && await p.isVisible('#ph-tx'));
allErrors.push(...p.errors); await p.context().close();

// 16b. The decision panel stays on screen when scrolled (side-by-side, full screen, narrow).
for (const w of [943, 1920, 700]) {
    p = await fresh(w);
    await p.evaluate(() => window.scrollTo(0, 1500));
    await p.waitForTimeout(100);
    const top = await p.evaluate(() => document.getElementById('priority-display').getBoundingClientRect().top);
    check(`Category stays visible when scrolled at ${w}px`, top >= 0 && top < 300, `top=${top}`);
    check(`No horizontal scroll at ${w}px`, await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    allErrors.push(...p.errors); await p.context().close();
}

// 16c. Provisional NEWS2 from partial obs: labelled, lists what is not scored, never reassures.
p = await fresh();
await p.fill('#patient-age', '70');
await setObs(p, { rr: 24, sats: 93, hr: 112 });
let ews = await p.textContent('#visual-ews-container');
check('Partial obs: provisional NEWS2 shown with a minimum', ews.includes('Provisional NEWS2 at least 6 (3 of 7 obs)'), ews);
check('Partial obs: risk is "or higher"', ews.includes('Medium risk or higher'), ews);
check('Partial obs: missing obs named, not scored as 0', /Not scored yet: [^<]*Systolic BP/.test(ews) && ews.includes('not</strong> counted as 0'.replace(/<\/?strong>/g, '')), ews);
check('Partial obs: sticky strip shows provisional NEWS2', (await p.textContent('#ews-mini')).includes('provisional') && await p.isVisible('#ews-mini'));
n = await note(p);
check('Partial obs: note says PROVISIONAL and lists missing', n.includes('NEWS2: PROVISIONAL - at least 6 from 3 of 7 obs') && n.includes('Not yet recorded, not scored: Air/O2, Systolic BP, Consciousness, Temp'), n.split('\n').find(l => l.includes('NEWS2')));
check('Partial obs: note still ASCII only', !/[^\x00-\x7f]/.test(n.split('\n').find(l => l.includes('NEWS2')) || ''));
await p.fill('#obs-hr', '80');
ews = await p.textContent('#visual-ews-container');
check('Low partial score never reassures', ews.includes('Risk not known yet') && !/Low risk/.test(ews), ews);
check('Low partial score: next obs not pushed hours away', (await p.textContent('#next-obs-display')).includes('Finish the obs'), await p.textContent('#next-obs-display'));
await seg(p, 'seg-o2', 'Air'); await p.fill('#obs-sbp', '130'); await seg(p, 'seg-avpu', 'A'); await p.fill('#obs-temp', '37');
ews = await p.textContent('#visual-ews-container');
check('All 7 obs: full NEWS2, no longer provisional', ews.includes('NEWS2 4') && !ews.includes('Provisional'), ews);
allErrors.push(...p.errors); await p.context().close();

// 16d. Fewer taps: one-tap sex and mobility, obs run on without reaching for the next box.
p = await fresh();
await seg(p, 'seg-sex', 'Female'); await seg(p, 'seg-mobility', 'Walking');
n = await note(p);
check('One tap sets sex and mobility', n.includes('Female') && n.includes('\nMobility: Walking'), n.split('\n').find(l => l.startsWith('Patient:')));
await seg(p, 'seg-sex', 'Female');
check('Tapping the chosen sex again clears it', (await note(p)).includes('sex not recorded'));
await seg(p, 'seg-o2', 'Air');
check('Choosing Air/O2 moves straight to systolic BP', await p.evaluate(() => document.activeElement && document.activeElement.id === 'obs-sbp'));
await p.click('#obs-rr'); await p.keyboard.type('18'); await p.keyboard.press('Enter'); await p.keyboard.type('97'); await p.keyboard.press('Enter');
await p.keyboard.press('o');
check('Keyboard: "o" on Air/O2 records O2 and moves on', await p.evaluate(() => window.app.state.obs.o2 === 'O2' && document.activeElement.id === 'obs-sbp'));
await p.click('#seg-avpu button[data-value="A"]'); await p.keyboard.press('v');
check('Keyboard: ACVPU key records and moves on', await p.evaluate(() => window.app.state.obs.avpu === 'V' && document.activeElement.id === 'obs-crt'));
check('Obs boxes show a Next key on phones', (await p.getAttribute('#obs-rr', 'enterkeyhint')) === 'next');
allErrors.push(...p.errors); await p.context().close();

// 16e. Phone width: provisional NEWS2 sits in the pinned bar.
p = await fresh(412);
await setObs(p, { rr: 30 });
check('Phone: provisional NEWS2 visible in pinned bar', await p.isVisible('#ews-mini') && (await p.textContent('#ews-mini')).includes('provisional'));
allErrors.push(...p.errors); await p.context().close();

// 17. Missing initials is flagged.
p = await fresh(943, { initials: '' });
check('Missing initials flagged', (await p.textContent('#missing-list')).includes('initials'));
allErrors.push(...p.errors); await p.context().close();

// 25. EPR note formatting (v21.4): plain + formatted copies, sections, settings switch; workflow fixes.
p = await fresh();
await seg(p, 'seg-arrival', 'Ambulance');
await seg(p, 'seg-arrival', 'Self');
check('Back to Self clears an assumed Trolley', await p.evaluate(() => window.app.state.patient.mobility === ''));
await p.fill('#patient-age', '30'); await seg(p, 'seg-sex', 'Female');
await p.check('#check-pregnant');
await seg(p, 'seg-sex', 'Male');
check('Male clears a hidden pregnancy tick (no MEWS)', await p.evaluate(() => !window.app.state.patient.pregnant && window.app.derived.ews.type === 'NEWS2'));
await pick(p, 'Chest Pain'); await disc(p, 'Pleuritic chest pain');
await p.fill('#allergies', 'Penicillin <test> & co');
n = await note(p);
check('Note: category sits above the complaint', n.indexOf('TRIAGE CATEGORY:') > 0 && n.indexOf('TRIAGE CATEGORY:') < n.indexOf('PRESENTING COMPLAINT'));
check('Note: sections separated by a blank line', n.includes('\n\nPRESENTING COMPLAINT\n') && n.includes('\n\nHISTORY\n'));
await p.click('#btn-copy'); await p.waitForTimeout(200);
const fmt = await p.evaluate(async () => { const o = {}; for (const it of await navigator.clipboard.read()) for (const t of it.types) o[t] = await (await it.getType(t)).text(); return o; });
check('Copy puts plain text and HTML on the clipboard', !!fmt['text/plain'] && !!fmt['text/html'], Object.keys(fmt).join(','));
check('Plain copy matches the note', (fmt['text/plain'] || '').includes('TRIAGE NOTE') && !(fmt['text/plain'] || '').includes('<strong>'));
check('HTML copy has bold headings and labels', /<strong><u>PRESENTING COMPLAINT<\/u><\/strong>/.test(fmt['text/html'] || '') && (fmt['text/html'] || '').includes('<strong>Allergies:</strong>'));
check('HTML copy escapes typed text', (fmt['text/html'] || '').includes('Penicillin &lt;test&gt; &amp; co'));
check('Formatted preview is shown', (await p.innerHTML('#epr-note-formatted')).includes('<strong>'));
await p.click('#btn-settings'); await p.check('#set-plain-copy'); await p.click('#modal-settings [data-close-modal]');
await p.click('#btn-copy'); await p.waitForTimeout(200);
const plainOnly = await p.evaluate(async () => { const o = []; for (const it of await navigator.clipboard.read()) o.push(...it.types); return o; });
check('"Plain text only" copies no HTML', !plainOnly.includes('text/html'), plainOnly.join(','));
await pick(p, 'Shortness of Breath in Adults');
await p.fill('#patient-age', '4');
check('Adult flowchart for a child is flagged', (await p.textContent('#missing-list')).includes('Check the flowchart'));
allErrors.push(...p.errors); await p.context().close();

// 26. IPC: "No IPC flags" is a button the nurse taps, not the default.
p = await fresh();
await p.fill('#patient-age', '40');
check('IPC: not screened is listed as still to record', (await p.textContent('#missing-list')).includes('No IPC flags'));
check('IPC: note says not screened', (await note(p)).includes('Infection control: NOT SCREENED'));
await p.click('#ipc-result button');
check('IPC: tapping "No IPC flags" records it', (await note(p)).includes('Infection control: no IPC flags (screened)') && !(await p.textContent('#missing-list')).includes('No IPC flags'));
await p.locator('#ipc-panel label', { hasText: 'Diarrhoea' }).locator('input').check();
check('IPC: ticking a flag replaces "no flags"', await p.evaluate(() => window.app.state.assess.ipcNone === false) && (await note(p)).includes('Infection control: D&V'));
allErrors.push(...p.errors); await p.context().close();

// 27. High-risk medicine groups and child safeguarding need a positive "none" too.
p = await fresh();
await p.fill('#patient-age', '6');
ml = await p.textContent('#missing-list');
check('High-risk groups: blank is listed as still to record', ml.includes('High-risk medicine groups'));
check('Safeguarding: blank is listed for a child', ml.includes('Child safeguarding'));
check('High-risk groups: note says NOT CHECKED', (await note(p)).includes('High-risk medicine groups: NOT CHECKED'));
await p.click('#btn-hr-none');
check('High-risk groups: "None of these" recorded', (await note(p)).includes('High-risk medicine groups: none of these (checked)') && !(await p.textContent('#missing-list')).includes('High-risk medicine groups'));
await p.locator('#high-risk-meds-grid input').first().check();
check('High-risk groups: ticking one hides "None" and clears it', await p.evaluate(() => !window.app.state.history.riskNone) && !(await p.isVisible('#btn-hr-none')));
await p.click('#sg-result button');
check('Safeguarding: "No safeguarding concerns" recorded', (await note(p)).includes('safeguarding concerns: none (checked)') && !(await p.textContent('#missing-list')).includes('Child safeguarding'));
await p.locator('#paeds-content label', { hasText: 'non-mobile' }).locator('input').check();
check('Safeguarding: ticking a concern replaces "no concerns"', await p.evaluate(() => !window.app.state.assess.paeds.safeguardingNone) && (await p.textContent('#sg-result')).includes('Concern recorded'));
allErrors.push(...p.errors); await p.context().close();

// 28. Fast triage mode folds what doesn't decide the category, and the note says so.
p = await fresh();
check('Fast triage: full form by default', await p.isVisible('#pmh') && await p.isVisible('#cfs-btn-container'));
await p.click('#btn-quick-mode');
check('Fast triage: PMH, medicines, CFS, local ref and screening folded', !(await p.isVisible('#pmh')) && !(await p.isVisible('#meds')) && !(await p.isVisible('#cfs-btn-container')) && !(await p.isVisible('#patient-ref')) && !(await p.isVisible('#screening-container')));
check('Fast triage: essentials still shown', await p.isVisible('#allergies') && await p.isVisible('#obs-rr') && await p.isVisible('#input-complaint') && await p.isVisible('#ipc-panel') && await p.isVisible('#pain-btn-container'));
await p.fill('#patient-age', '80');
ml = await p.textContent('#missing-list');
check('Fast triage: folded items listed "for later", not dropped', ml.includes('Fast triage - for later') && ml.includes('Clinical Frailty Scale'));
check('Fast triage: note records the mode', (await note(p)).includes('Triage mode: fast triage'));
await p.locator('#card-history .quick-more').click();
check('Fast triage: "Show" opens one folded section', await p.isVisible('#pmh') && !(await p.isVisible('#cfs-btn-container')));
await p.click('#btn-quick-mode');
check('Fast triage off: everything back, no mode line in note', await p.isVisible('#cfs-btn-container') && !(await note(p)).includes('Triage mode'));
allErrors.push(...p.errors); await p.context().close();

// 29. v21.5 stress-test fixes.
p = await fresh();
await p.fill('#patient-age', '-3');
check('Impossible age refused', await p.evaluate(() => window.app.state.patient.ageValue === null) && (await p.textContent('#missing-list')).includes('Age: -3 is not possible'));
await p.fill('#patient-age', '58'); await seg(p, 'seg-sex', 'Male');
await p.fill('#obs-sats', '150'); await p.fill('#obs-hr', '-5');
n = await note(p);
check('SpO2 150 and HR -5 not scored or in the note', await p.evaluate(() => window.app.state.obs.sats === null && window.app.state.obs.hr === null) && !n.includes('SpO2 150') && !n.includes('HR -5'));
check('Impossible obs: box says re-enter and listed', (await p.textContent('#card-obs')).includes('Not possible - re-enter') && (await p.textContent('#missing-list')).includes('SpO2: 150 is not possible'));
await p.fill('#obs-sats', '97');
check('Corrected value accepted and message cleared', await p.evaluate(() => window.app.state.obs.sats === 97) && !(await p.textContent('#missing-list')).includes('SpO2: 150'));
await p.fill('#obs-hr', '');
await p.fill('#obs-rr', '28'); await p.fill('#obs-hr', '130');
check('Partial NEWS2 that escalates: finish the obs first', (await p.textContent('#next-obs-display')).startsWith('Finish the obs now'));
await pick(p, 'Chest Pain');
await p.fill('#meds', 'aspirin, ramipril');
check('Aspirin alone: no high-risk alert, button stays "None of these"', (await p.textContent('#btn-hr-none')) === 'None of these' && !(await p.textContent('#meds-alert')).includes('Antiplatelet'));
await p.fill('#meds', 'aspirin, clopidogrel, ramipril');
check('High-risk button becomes "No other groups" when the list found one', (await p.textContent('#btn-hr-none')) === 'No other groups');
await p.click('#btn-hr-none');
n = await note(p);
check('No contradiction between ALERTS and high-risk groups', n.includes('found in the medicines list (see ALERTS); other groups none (checked)') && !n.includes('none of these (checked)'));
const sb = await p.evaluate(() => window.app.sbarText());
check('SBAR flags the outstanding ECG', sb.includes('ECG not yet done'));
await p.click('#btn-override-toggle');
await p.selectOption('#sel-override', 'Orange');
check('Override without a reason says what it needs', (await p.textContent('#override-msg')).includes('Type a reason'));
// Reload keeps the patient
await p.reload(); await p.waitForFunction(() => !!window.app);
check('Reload keeps the patient being triaged', await p.evaluate(() => window.app.state.complaint.name === 'Chest Pain' && window.app.state.patient.ageValue === 58) && (await p.inputValue('#meds')) === 'aspirin, clopidogrel, ramipril');
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await seg(p, 'seg-arrival', 'Ambulance'); await p.fill('#patient-age', '40');
n = await note(p);
check('Ambulance note: triage decision comes before the crew handover', n.indexOf('TRIAGE NOTE') < n.indexOf('RAA - AMBULANCE HANDOVER') && n.startsWith('TRIAGE NOTE'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '30'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Abdominal Pain in Adults');
check('Testicular torsion not offered for a female patient', !(await p.textContent('#discriminator-container')).includes('Testicular'));
await seg(p, 'seg-sex', 'Male');
check('...but offered for a male patient', (await p.textContent('#discriminator-container')).includes('Testicular'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '28'); await seg(p, 'seg-sex', 'Female'); await p.check('#check-pregnant');
const lmp = await p.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 30 * 7); return d.toISOString().slice(0, 10); });
await p.fill('#date-lmp', lmp);
await pick(p, 'Pregnancy'); await disc(p, 'Abdo Pain');
check('30 weeks: maternity triage, not EPU', (await p.textContent('#placement-suggest')).includes('Maternity triage') && !(await p.textContent('#placement-suggest')).includes('Early pregnancy unit'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '2');
await pick(p, 'Unwell Child');
check('Child: temperature listed as still to record', (await p.textContent('#missing-list')).includes('Temp (child'));
allErrors.push(...p.errors); await p.context().close();

// 30. MTS alignment (v21.5): cardiac pain Orange, hot child, RCEM 60-minute repeat, licensed ibuprofen bands.
p = await fresh();
await p.fill('#patient-age', '58'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Chest Pain'); await disc(p, 'Cardiac-type chest pain at rest');
check('MTS: cardiac chest pain is ORANGE', (await badge(p)).startsWith('ORANGE'), await badge(p));
await setObs(p, { rr: 22, sats: 97, sbp: 140, hr: 96, temp: 36.8 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
const nx = await p.textContent('#next-obs-display');
check('RCEM: abnormal adult obs repeated within 60 min', nx.includes('within 60 min'), nx);
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '3');
await pick(p, 'Unwell Child'); await disc(p, 'Viral symptoms');
await setObs(p, { temp: 38.7 });
check('MTS v3.8: hot child aged 3 (38.5 or above) is YELLOW', (await badge(p)).startsWith('YELLOW'), await badge(p));
await p.fill('#obs-temp', '41.2');
check('MTS v3.8: very hot child (41 or above) is ORANGE', (await badge(p)).startsWith('ORANGE'), await badge(p));
await p.fill('#obs-temp', '38.7'); await p.fill('#patient-age', '8'); await seg(p, 'seg-age-unit', 'Months');
check('MTS v3.8: hot baby (under 1 year, 38.5 or above) is ORANGE', (await badge(p)).startsWith('ORANGE'), await badge(p));
n = await note(p);
check('Note stays ASCII with a temperature reason', !/[^\x00-\x7f]/.test(n), n.match(/[^\x00-\x7f]/g)?.join(''));
allErrors.push(...p.errors); await p.context().close();

// v21.8: sepsis safety floors - a high-risk sepsis result never sits in Blue/Green on "None of these apply".
p = await fresh();
await p.fill('#patient-age', '55'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Unwell Adult');
await p.check('#high-risk-meds-grid input[data-cat-id="chemo"]');
await setObs(p, { rr: 18, sats: 97, sbp: 120, hr: 98, temp: 35.9 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('.none-apply');
check('Chemotherapy + temp 35.9 + none apply: ORANGE (CG151 floor), not Blue', (await badge(p)).startsWith('ORANGE'), await badge(p));
check('Neutropenic floor reason in the note', (await note(p)).includes('Possible neutropenic sepsis'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '1'); await seg(p, 'seg-age-unit', 'Months'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Unwell Child');
await setObs(p, { rr: 45, sats: 98, hr: 150, temp: 38.1, crt: 2 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('.none-apply');
check('1 month old 38.1C + none apply: ORANGE (NG143 red floor), not Blue', (await badge(p)).startsWith('ORANGE'), await badge(p));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '8'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Unwell Child');
check('8-year-old: "Hot baby" (under 1 year) not offered', await p.locator('.discriminator', { hasText: 'Hot baby' }).count() === 0);
await setObs(p, { rr: 20, sats: 97, hr: 100, temp: 38.0, crt: 2 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('#yn-assess-infection button[data-value="yes"]');
await p.check('input[data-path="assess.ng254.appears_ill"]');
await p.click('.none-apply');
check('8-year-old NG254 high risk + none apply: ORANGE, not Blue', (await badge(p)).startsWith('ORANGE'), await badge(p));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '12'); await seg(p, 'seg-sex', 'Female');
await p.click('#check-pregnant');
await pick(p, 'Abdominal Pain in Children');
check('Pregnant 12-year-old: safeguarding referral prompt', (await p.textContent('#sg-note')).includes('under 13'));
check('Pregnant 12-year-old: in the note', (await note(p)).includes('PREGNANT AND UNDER 13'));
await p.fill('#patient-age', '');
check('No age: patient line reads "Age not recorded, Female"', (await note(p)).includes('Patient: Age not recorded, Female'));
allErrors.push(...p.errors); await p.context().close();

// v21.9: ED minimum obs every 4 hours (Jake, 6 November 2026), even at NEWS2 0.
p = await fresh();
await p.fill('#patient-age', '66');
await pick(p, 'Suspected Stroke');
await setObs(p, { rr: 16, sats: 97, sbp: 130, hr: 80, temp: 36.5 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
{
    const nx = await p.textContent('#next-obs-display');
    const m = nx.match(/(\d{2}):(\d{2})/);
    const now = new Date(); const due = new Date(now); if (m) due.setHours(+m[1], +m[2], 0, 0); if (due < now) due.setDate(due.getDate() + 1);
    check('NEWS2 0: next obs within 4 hours (ED minimum), not 12', nx.includes('ED minimum') && m && (due - now) <= 4 * 3600000 + 60000, nx);
}
allErrors.push(...p.errors); await p.context().close();

// v21.9: national MEWS for pregnancy (NHS England chart, 2023).
p = await fresh();
await p.fill('#patient-age', '30'); await seg(p, 'seg-sex', 'Female'); await p.check('#check-pregnant');
await pick(p, 'Pregnancy');
await setObs(p, { rr: 16, sats: 98, sbp: 150, dbp: 100, hr: 115, temp: 36.8 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
n = await note(p);
check('MEWS: BP 150/100 + HR 115 = 5, medium concern', n.includes('MEWS (national): 5 - Medium level of concern'), n.split('\n').find(l => l.startsWith('MEWS')));
check('MEWS medium: floor ORANGE', (await badge(p)).startsWith('ORANGE') || (await badge(p)).startsWith('RED'), await badge(p));
check('MEWS medium: next obs within 15 min', (await p.textContent('#next-obs-display')).includes('within 15 min'), await p.textContent('#next-obs-display'));
await p.check('#check-postnatal48');
check('Postnatal 48 h+: HR 115 scores 2 on the postnatal bands', (await note(p)).includes('Pulse (48 h+ after birth) 115 +2'));
allErrors.push(...p.errors); await p.context().close();

// v21.10: YELLOW floors for NG254 moderate to high risk and NG143 AMBER (Jake, 8 November 2026).
p = await fresh();
await p.fill('#patient-age', '2'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Unwell Child');
await setObs(p, { rr: 30, sats: 98, hr: 120, temp: 38.2, crt: 3 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('.none-apply');
check('2-year-old NG143 AMBER (CRT 3s) + none apply: YELLOW, not Blue', (await badge(p)).startsWith('YELLOW'), await badge(p));
check('NG143 amber floor reason in the note', (await note(p)).includes('NG143 fever traffic light AMBER'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '8'); await seg(p, 'seg-sex', 'Male');
await pick(p, 'Unwell Child');
await setObs(p, { rr: 20, sats: 97, hr: 100, temp: 37.0, crt: 3 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
await p.click('#yn-assess-infection button[data-value="yes"]');
await p.click('.none-apply');
check('8-year-old 1 NG254 moderate criterion + none apply: no YELLOW floor', !(await note(p)).includes('NG254 moderate to high risk sepsis (app safety floor)'), await badge(p));
await setObs(p, { rr: 20, sats: 97, hr: 110, temp: 37.0, crt: 3 });
check('8-year-old 2 NG254 moderate criteria + none apply: YELLOW', (await badge(p)).startsWith('YELLOW'), await badge(p));
check('NG254 moderate floor reason in the note', (await note(p)).includes('NG254 moderate to high risk sepsis (app safety floor)'));
allErrors.push(...p.errors); await p.context().close();

// v21.11: clocks strip, questions still to ask, nursing actions.
p = await fresh();
await p.fill('#patient-age', '70'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Unwell Adult');
await setObs(p, { rr: 26, sats: 93, sbp: 95, hr: 125, temp: 38.9 });
await seg(p, 'seg-o2', 'Air'); await seg(p, 'seg-avpu', 'A');
check('v21.11 clocks: no antibiotics clock before infection is answered', !(await p.isVisible('#clocks-strip [data-clock="abx"]')));
await p.click('#yn-assess-infection button[data-value="yes"]');
let abx = p.locator('#clocks-strip [data-clock="abx"]');
check('v21.11 clocks: NG253 high risk starts a 1-hour antibiotics clock', await abx.isVisible() && /Antibiotics within 1 hour/.test(await abx.textContent()) && /(59|60) min left/.test(await abx.textContent()), await abx.textContent());
check('v21.11 clocks: next obs clock not shown when continuous', !(await p.isVisible('#clocks-strip [data-clock="obs"]')));
check('v21.11 note: antibiotics not yet given', (await note(p)).includes('Antibiotics: not yet given'));
await abx.locator('button[data-action="abx-given"]').click();
check('v21.11 clocks: antibiotics given shows Done', /Done \d\d:\d\d/.test(await abx.textContent()));
check('v21.11 note: antibiotics given time', /Antibiotics: given \d\d:\d\d/.test(await note(p)));
await p.click('.pain-btn[data-score="6"]');
check('v21.11 clocks: analgesia button offered at pain 6', await p.isVisible('#clocks-strip button[data-action="analgesia-given"]'));
await p.click('#clocks-strip button[data-action="analgesia-given"]');
const painClock = p.locator('#clocks-strip [data-clock="pain"]');
check('v21.11 clocks: pain re-check 30 min after analgesia', /(29|30) min left/.test(await painClock.textContent()), await painClock.textContent());
await painClock.locator('button[data-action="pain-rechecked"]').click();
check('v21.11 note: analgesia and re-check times', /Analgesia: given \d\d:\d\d; pain re-checked \d\d:\d\d/.test(await note(p)));
const na = await p.textContent('#nursing-actions');
check('v21.11 nursing actions: NEWS2 7+ continuous monitoring (RCP)', na.includes('continuous monitoring') && na.includes('Royal College of Physicians'));
check('v21.11 nursing actions: oxygen target for sats 93 on air (BTS)', na.includes('94-98%') && na.includes('British Thoracic Society'));
check('v21.11 nursing actions: no imaging', !/x-?ray|imaging|\bCT\b/i.test(na));
const ask = await p.textContent('#ask-panel');
check('v21.11 questions: Unwell Adult questions shown', ask.includes('When were they last well?'));
check('v21.11 questions: infection prompt shown', ask.includes('travel abroad'));
const before = await p.locator('#ask-panel .ask-list li').count();
await p.locator('#ask-panel button[data-action="ask-done"]').first().click();
check('v21.11 questions: "Asked" removes one', (await p.locator('#ask-panel .ask-list li').count()) === before - 1);
check('v21.11 questions: not in the note', !(await note(p)).includes('When were they last well'));
allErrors.push(...p.errors); await p.context().close();

p = await fresh();
await p.fill('#patient-age', '30'); await seg(p, 'seg-sex', 'Female');
await pick(p, 'Back Pain');
let askText = await p.textContent('#ask-panel');
check('v21.11 questions: back pain asks about bladder and saddle numbness', askText.includes('bladder or bowel') && askText.includes('back passage'));
check('v21.11 questions: back pain at 30 asks about pregnancy', askText.includes('Could they be pregnant'));
await seg(p, 'seg-sex', 'Male');
check('v21.11 questions: no pregnancy question for a male', !(await p.textContent('#ask-panel')).includes('Could they be pregnant'));
await pick(p, 'Chest Pain');
check('v21.11 clocks: ECG clock for chest pain', /ECG/.test(await p.textContent('#clocks-strip [data-clock="ecg"]')));
await p.locator('#clocks-strip button[data-action="ecg-done"]').click();
check('v21.11 clocks: ECG done in the strip matches the ECG panel', /Done/.test(await p.textContent('#clocks-strip [data-clock="ecg"]')) && /Done/.test(await p.textContent('#ecg-panel')));
check('v21.11 settings: dictation warns about sending audio', (await p.textContent('#modal-settings')).includes('do not dictate names'));
allErrors.push(...p.errors); await p.context().close();

// v21.16: boxes that are not always needed start folded and open by themselves when they apply.
p = await fresh(943, { folds: true });
const vis = (sel) => p.isVisible(sel);
check('v21.16 folds: local ref, weight, social, CFS, extra obs and treatment folded for a blank walk-in', !(await vis('#patient-ref')) && !(await vis('#patient-weight')) && !(await vis('#ph-social')) && !(await vis('#cfs-btn-container')) && !(await vis('#obs-bm')) && !(await vis('#obs-gcs-e')) && !(await vis('#treatment-notes')));
check('v21.16 folds: essentials still shown', await vis('#patient-age') && await vis('#obs-rr') && await vis('#obs-temp') && await vis('#seg-avpu') && await vis('#obs-scale2') && await vis('#allergies') && await vis('#pmh') && await vis('#meds') && await vis('#high-risk-meds-grid') && await vis('#ipc-panel') && await vis('#screening-container'));
const moreBtn = p.locator('#card-patient .fold-more');
check('v21.16 folds: "+" button names what is folded', (await moreBtn.textContent()).includes('local ref') && (await moreBtn.textContent()).includes('weight'), await moreBtn.textContent());
await moreBtn.click();
check('v21.16 folds: tapping it opens the folded boxes', await vis('#patient-ref') && await vis('#patient-weight'));
await p.fill('#patient-ref', 'C4');
await moreBtn.click();
check('v21.16 folds: a box with something in it stays open after folding', await vis('#patient-ref') && !(await vis('#patient-weight')));
await p.fill('#patient-age', '7');
check('v21.16 folds: child opens weight, extra obs and treatment given', await vis('#patient-weight') && await vis('#obs-crt') && await vis('#obs-bm') && await vis('#treatment-notes'));
await p.fill('#patient-age', '72');
check('v21.16 folds: CFS opens by itself at 65 and over', await vis('#cfs-btn-container'));
await p.fill('#patient-age', '40');
check('v21.16 folds: CFS folded under 65', !(await vis('#cfs-btn-container')));
await seg(p, 'seg-sex', 'Male');
await pick(p, 'Head Injury');
check('v21.16 folds: head injury opens GCS, BM and pupils', await vis('#obs-gcs-e') && await vis('#obs-bm') && await vis('#obs-pupils'));
await pick(p, 'Wounds');
check('v21.16 folds: wounds keeps extra obs folded', !(await vis('#obs-gcs-e')));
await p.click('#seg-avpu button[data-value="V"]');
check('v21.16 folds: ACVPU not Alert opens GCS and BM', await vis('#obs-gcs-e') && await vis('#obs-bm'));
await p.click('#seg-avpu button[data-value="V"]');
await pick(p, 'Suspected Stroke');
check('v21.16 folds: stroke opens BM', await vis('#obs-bm'));
await pick(p, 'Chest Pain');
// Keyboard obs entry skips folded boxes.
await p.focus('#seg-avpu button'); await p.keyboard.press('a');
check('v21.16 folds: keyboard ACVPU does not jump into a folded box', await p.evaluate(() => !document.activeElement.closest('.fold-hidden')));
// Questions still to ask: folded to one line.
check('v21.16 questions: folded to a header with the count', await vis('#ask-panel') && !(await vis('#ask-panel .ask-list')) && /\d+ to ask/.test(await p.textContent('#ask-panel')));
await p.click('#ask-panel .ask-toggle');
check('v21.16 questions: tap opens the list', await vis('#ask-panel .ask-list'));
// Plan: sources folded behind one button.
check('v21.16 plan: sources and intro hidden by default', !(await p.locator('#card-plan .protocol-source').first().isVisible()) && !(await vis('#card-plan .plan-intro')));
check('v21.16 plan: reasons still shown', await p.locator('#card-plan .cannula-reasons').first().isVisible());
await p.click('#btn-plan-sources');
check('v21.16 plan: "Show sources" shows them', await p.locator('#card-plan .protocol-source').first().isVisible() && await vis('#card-plan .plan-intro'));
await p.click('#btn-plan-sources');
// NEWS2: one line for the obs not yet scored.
check('v21.16 obs: missing obs in one line', (await p.locator('#visual-ews-container .news-tag.missing').count()) === 1);
// Screening: No to all the rest.
await p.click('#toggle-smoking button[data-value="Yes"]');
await p.click('#btn-screen-rest-no');
const scr = await p.evaluate(() => window.app.state.screening);
check('v21.16 screening: "No to all the rest" answers the blank yes/no questions', scr.smoking === 'Yes' && scr.mental_health === 'No' && scr.domestic_violence === 'No' && scr.veteran === 'No' && scr.learning_disability === 'No' && scr.homeless === 'No', JSON.stringify(scr));
check('v21.16 screening: HIV testing and alcohol left alone', !scr.hiv && !scr.alcohol, JSON.stringify(scr));
check('v21.16 screening: button goes once nothing is blank', !(await vis('#btn-screen-rest-no')));
check('v21.16 screening: answers in the note', (await note(p)).includes('Mental Health / Capacity Concern: No'));
// Settings: show everything.
await p.click('#btn-settings'); await p.check('#set-show-all'); await p.click('#modal-settings [data-close-modal]');
check('v21.16 settings: "Show every box" unfolds everything', await vis('#patient-weight') && await vis('#ph-social') && await vis('#cfs-btn-container') && await vis('#obs-crt') && await vis('#ask-panel .ask-list') && await p.locator('#card-plan .protocol-source').first().isVisible());
await p.click('#btn-settings'); await p.uncheck('#set-show-all'); await p.click('#modal-settings [data-close-modal]');
// New patient folds again.
await p.click('#btn-reset');
check('v21.16 folds: new patient starts folded again', !(await vis('#patient-ref')) && !(await vis('#obs-bm')));
check('v21.17 version shown in header and footer', (await p.textContent('.version-tag')).startsWith('v21.17') && (await p.textContent('footer')).includes('v21.17'));
allErrors.push(...p.errors); await p.context().close();

// v21.16 fast triage still works alongside folds.
p = await fresh(943, { folds: true });
await p.click('#btn-quick-mode');
await p.locator('#card-history .quick-more').click();
check('v21.16 fast triage: "Show" on history also shows treatment given', await p.isVisible('#pmh') && await p.isVisible('#treatment-notes'));
await p.click('#btn-quick-mode');
allErrors.push(...p.errors); await p.context().close();

// v21.16 phone: folded layout is much shorter.
p = await fresh(412, { folds: true });
await p.fill('#patient-age', '54'); await seg(p, 'seg-sex', 'Male'); await pick(p, 'Chest Pain');
const foldedH = await p.evaluate(() => document.documentElement.scrollHeight);
await p.click('#btn-settings'); await p.check('#set-show-all'); await p.click('#modal-settings [data-close-modal]');
const fullH = await p.evaluate(() => document.documentElement.scrollHeight);
check('v21.16 phone: folded page is shorter than everything shown', foldedH < fullH - 400, `${foldedH} vs ${fullH}`);
allErrors.push(...p.errors); await p.context().close();

// v21.17: after an update, a one-line note instead of the What's new box over the form.
p = await fresh(943, { newVersion: true });
check('v21.17 update: What\'s new box does not open by itself', !(await p.isVisible('#modal-whatsnew .modal-box')));
check('v21.17 update: one-line note shown', await p.isVisible('#update-note'));
await p.click('#update-note-open');
check('v21.17 update: the note opens What\'s new', await p.isVisible('#modal-whatsnew .modal-box') && !(await p.isVisible('#update-note')));
allErrors.push(...p.errors); await p.context().close();
p = await fresh(943);
check('v21.17 update: no note once seen', !(await p.isVisible('#update-note')));
allErrors.push(...p.errors); await p.context().close();

// v21.17: on a touch screen every visible control in the form and header is at least 44 px tall (48 px set; a few are inside a 48 px box).
p = await fresh(412, { touch: true });
await p.fill('#patient-age', '54'); await seg(p, 'seg-sex', 'Male'); await pick(p, 'Chest Pain');
const small = await p.evaluate(() => [...document.querySelectorAll('header button, header input, main button, main input:not([type=checkbox]):not([type=radio]), main select')]
    .filter(el => el.offsetParent && !el.closest('.hidden, .modal') && !el.matches('.info-btn'))
    .filter(el => el.getBoundingClientRect().height < 44)
    .map(el => el.id || el.textContent.trim().slice(0, 20) || el.className));
check('v21.17 touch: no visible control under 44 px', small.length === 0, `${small.length}: ${small.slice(0, 12).join(' | ')}`);
const hdr = await p.evaluate(() => Math.round(document.getElementById('btn-settings').getBoundingClientRect().height));
check('v21.17 touch: header buttons 48 px', hdr >= 48, String(hdr));
// The small "i" reference buttons keep their look but get a 44 px invisible touch area.
check('v21.17 touch: "i" buttons have a 44 px touch area', await p.evaluate(() => { const b = document.querySelector('.info-btn'); return !b || parseFloat(getComputedStyle(b, '::before').width) >= 44; }));
allErrors.push(...p.errors); await p.context().close();

// Security policy: the start-up script still runs from its file, and the service worker registers under the policy.
p = await fresh();
check('Service worker registers under the security policy', await p.evaluate(async () => !!(await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(() => r(null), 5000))]))));
check('An inline script is refused by the security policy', await p.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.__inlineRan = true'; document.head.appendChild(s); return window.__inlineRan !== true; }));
allErrors.push(...p.errors.filter(e => !/inline script/i.test(e))); await p.context().close();

check('No JavaScript errors in any scenario', allErrors.length === 0, allErrors.join(' | '));

await browser.close();
server.close();
const failed = results.filter(r => !r.ok);
results.forEach(r => console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  -> ${r.detail}` : ''}`));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
