// v21.11 clocks, questions and nursing actions. Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PR from '../prompts.js';
import { clinicalData } from '../protocols.js';
import { SOURCES } from '../plan-engine.js';

const T0 = new Date('2026-12-16T10:00:00Z');
const at = (mins) => new Date(T0.getTime() + mins * 60000).toISOString();
const news = (score, extra = {}) => ({ type: 'NEWS2', score, recorded: 7, complete: true, redParam: false, ...extra });

test('every chart with questions is a real flowchart, and ids are unique', () => {
    const charts = Object.keys(clinicalData.mtsFlowcharts);
    const ids = new Set();
    for (const c of charts) {
        for (const q of PR.questions({ complaint: c })) { assert.ok(!ids.has(`${c}:${q.id}`)); ids.add(`${c}:${q.id}`); }
    }
    // The question list is keyed on names that must exist (a typo would silently show nothing).
    for (const name of ['Chest Pain', 'Back Pain', 'Overdose and Poisoning', 'Falls', 'Suspected Stroke', 'PV Bleeding', 'Shortness of Breath in Children']) {
        assert.ok(charts.includes(name), name);
        assert.ok(PR.questions({ complaint: name }).length >= 2, name);
    }
});

test('every source key used is defined', () => {
    const all = { ...SOURCES, ...PR.PROMPT_SOURCES };
    const facts = { age: 80, ews: news(7), obs: { o2: 'O2', sats: 90, bm: 3.1, scale2: true }, pain: 8, fourATScore: 6, cfs: 7, allergies: 'Penicillin', parkinsons: true, insulin: true, complaint: 'Falls', nof: true, sex: 'Female', infection: 'yes', anticoag: true, fourATNeeded: true };
    const used = [...PR.nursingActions(facts), ...PR.questions({ ...facts, age: 30, complaint: 'Abdominal Pain in Adults' }),
        ...PR.clocks({ arrivalAt: at(0), sepsisHigh: true, sepsisHighAt: at(5), ecgTool: true, strokeTool: true, lkw: at(-60), analgesiaAt: at(10), now: T0.getTime() + 3600000 })];
    for (const u of used) if (u.source && u.source !== 'local') assert.ok(all[u.source], u.source);
});

test('antibiotics clock: 1 hour for high risk (NG253 / NG254), immediately for neutropenic sepsis', () => {
    let c = PR.clocks({ sepsisHigh: true, sepsisHighAt: at(0), sepsisGuideline: 'NG253' }).find(x => x.key === 'abx');
    assert.equal(new Date(c.due).toISOString(), at(60));
    assert.equal(c.source, 'ng253');
    c = PR.clocks({ sepsisHigh: true, sepsisHighAt: at(0), sepsisGuideline: 'NG254' }).find(x => x.key === 'abx');
    assert.equal(c.source, 'ng254');
    c = PR.clocks({ neutropenic: true, sepsisHighAt: at(0) }).find(x => x.key === 'abx');
    assert.equal(new Date(c.due).toISOString(), at(0));
    assert.equal(c.source, 'cg151');
    assert.equal(PR.clocks({ sepsisHigh: true, sepsisHighAt: at(0), antibioticsAt: at(20) }).find(x => x.key === 'abx').done, true);
    assert.equal(PR.clocks({ sepsisHigh: false }).find(x => x.key === 'abx'), undefined);
});

test('ECG 10 min from arrival, stroke 4.5 h from last known well, pain re-check 30 min', () => {
    const list = PR.clocks({ arrivalAt: at(0), ecgTool: true, strokeTool: true, lkw: at(-30), analgesiaAt: at(5), nof: true, now: T0.getTime() });
    assert.equal(new Date(list.find(x => x.key === 'ecg').due).toISOString(), at(10));
    assert.equal(new Date(list.find(x => x.key === 'stroke').due).toISOString(), at(240));
    const pain = list.find(x => x.key === 'pain');
    assert.equal(new Date(pain.due).toISOString(), at(35));
    assert.equal(pain.source, 'cg124');
    // A last known well in the future is not a clock.
    assert.equal(PR.clocks({ strokeTool: true, lkw: at(30), now: T0.getTime() }).length, 0);
});

test('minsLeft rounds towards zero and goes negative when overdue', () => {
    assert.equal(PR.minsLeft(at(10), T0.getTime()), 10);
    assert.equal(PR.minsLeft(at(10), T0.getTime() + 30000), 9);
    assert.equal(PR.minsLeft(at(-3), T0.getTime()), -3);
    assert.equal(PR.minsLeft(null), null);
});

test('questions: pregnancy prompt only for females 12-55 not known pregnant, on relevant charts', () => {
    const q = (f) => PR.questions({ complaint: 'Abdominal Pain in Adults', ...f }).some(x => x.id === 'dyn-preg');
    assert.equal(q({ sex: 'Female', age: 30 }), true);
    assert.equal(q({ sex: 'Female', age: 60 }), false);
    assert.equal(q({ sex: 'Male', age: 30 }), false);
    assert.equal(q({ sex: 'Female', age: 30, pregnant: true }), false);
    assert.equal(PR.questions({ complaint: 'Wounds', sex: 'Female', age: 30 }).some(x => x.id === 'dyn-preg'), false);
});

test('questions: blood thinner, baseline (4AT) and infection prompts', () => {
    assert.ok(PR.questions({ complaint: 'Head Injury', anticoag: true }).some(x => x.id === 'dyn-anticoag'));
    assert.ok(!PR.questions({ complaint: 'Sore Throat', anticoag: true }).some(x => x.id === 'dyn-anticoag'));
    assert.ok(PR.questions({ complaint: 'Falls', fourATNeeded: true, fourATComplete: false }).some(x => x.id === 'dyn-baseline'));
    assert.ok(!PR.questions({ complaint: 'Falls', fourATNeeded: true, fourATComplete: true }).some(x => x.id === 'dyn-baseline'));
    assert.ok(PR.questions({ complaint: 'Unwell Adult', infection: 'yes' }).some(x => x.id === 'dyn-ipc'));
});

test('nursing actions: NEWS2 response bands (RCP)', () => {
    const ids = (f) => PR.nursingActions({ age: 50, ...f }).map(a => a.id);
    assert.ok(ids({ ews: news(7) }).includes('mon-cont'));
    assert.ok(ids({ ews: news(5) }).includes('mon-hourly'));
    assert.ok(ids({ ews: news(3, { redParam: true }) }).includes('mon-hourly'));
    assert.ok(ids({ ews: news(2) }).includes('esc'));
    assert.ok(!ids({ ews: { type: 'NEWS2', score: 0, recorded: 0 } }).includes('esc'));
});

test('nursing actions: oxygen targets (BTS), adults only', () => {
    const o2 = (f) => PR.nursingActions({ age: 70, ...f }).find(a => a.id === 'o2');
    assert.match(o2({ obs: { o2: 'O2', sats: 96 } }).text, /94-98%/);
    assert.match(o2({ obs: { o2: 'O2', sats: 90, scale2: true } }).text, /^Oxygen target 88-92%/);
    assert.ok(o2({ obs: { o2: 'Air', sats: 92 } }));
    assert.equal(o2({ obs: { o2: 'Air', sats: 97 } }), undefined);
    assert.equal(PR.nursingActions({ age: 5, obs: { o2: 'O2', sats: 90 } }).find(a => a.id === 'o2'), undefined);
});

test('nursing actions: hypoglycaemia below 4.0, pain, delirium, falls, pressure, allergy, time-critical medicines', () => {
    const ids = (f) => PR.nursingActions({ age: 80, ...f }).map(a => a.id);
    assert.ok(ids({ obs: { bm: 3.9 } }).includes('hypo'));
    assert.ok(!ids({ obs: { bm: 4.0 } }).includes('hypo'));
    assert.ok(ids({ pain: 4 }).includes('pain'));
    assert.ok(!ids({ pain: 3 }).includes('pain'));
    assert.ok(!ids({ pain: 8, analgesiaAt: at(0) }).includes('pain'));
    assert.ok(ids({ fourATScore: 4 }).includes('delirium'));
    assert.ok(!ids({ fourATScore: 3 }).includes('delirium'));
    assert.ok(ids({ complaint: 'Falls' }).includes('falls'));
    assert.ok(!PR.nursingActions({ age: 40, complaint: 'Falls' }).some(a => a.id === 'falls'));
    assert.ok(ids({ cfs: 7 }).includes('pressure'));
    assert.ok(ids({ allergies: 'Penicillin' }).includes('allergy'));
    assert.ok(!ids({ allergies: 'NKDA' }).includes('allergy'));
    assert.ok(ids({ parkinsons: true }).includes('pd'));
});

test('nursing actions never mention imaging or prescribe a named drug dose', () => {
    const all = PR.nursingActions({ age: 80, ews: news(9), obs: { o2: 'O2', sats: 85, bm: 2, scale2: false }, pain: 9, fourATScore: 8, cfs: 8, allergies: 'Latex', parkinsons: true, insulin: true, complaint: 'Falls', nof: true });
    for (const a of all) assert.doesNotMatch(a.text, /x-?ray|CT\b|scan|imaging|\d+\s?mg/i, a.text);
});
