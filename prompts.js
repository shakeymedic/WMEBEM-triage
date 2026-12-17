// prompts.js - v21.11: clocks strip, questions still to ask, nursing actions.
// Rules-based only (no AI, nothing leaves the device). None of these change the triage category.
// Every item carries a source key: a national source from SOURCES (plan-engine.js), or 'local'
// (app default - adopt or change locally). Wording is our own.

const has = (v) => v !== null && v !== undefined && v !== '' && !Number.isNaN(Number(v));
const MIN = 60000;

// ------------------------------------------------------------------------------------------------
// 1. Clocks: every time-critical deadline in one place.
// Returns [{ key, label, start, due, elapsedOnly, done, doneAt, action, source, note }]
// ------------------------------------------------------------------------------------------------
export function clocks(f) {
    const out = [];
    const arrival = f.arrivalAt ? new Date(f.arrivalAt) : null;

    // Antibiotics: NG253 / NG254 high risk within 1 hour of high risk being identified; neutropenic sepsis immediately.
    if (f.neutropenic || f.sepsisHigh) {
        const start = f.sepsisHighAt ? new Date(f.sepsisHighAt) : null;
        out.push({
            key: 'abx',
            label: f.neutropenic ? 'Antibiotics - possible neutropenic sepsis: immediately' : `Antibiotics within 1 hour (${f.sepsisGuideline || 'NG253'} high risk)`,
            start, due: start ? new Date(start.getTime() + (f.neutropenic ? 0 : 60) * MIN) : null,
            done: !!f.antibioticsAt, doneAt: f.antibioticsAt || null,
            action: 'abx-given', actionLabel: 'Antibiotics given now',
            source: f.neutropenic ? 'cg151' : (f.sepsisGuideline === 'NG254' ? 'ng254' : 'ng253'),
            note: 'Clock starts when the app first found high risk'
        });
    }

    // ECG (complaints in assessmentTools.ecgTimer): 10 minutes from arrival is an app default (ESC; no UK standard).
    if (f.ecgTool && arrival) {
        out.push({
            key: 'ecg', label: 'ECG', start: arrival, due: new Date(arrival.getTime() + 10 * MIN),
            done: !!f.ecgDoneAt, doneAt: f.ecgDoneAt || null, action: 'ecg-done', actionLabel: 'ECG done now', source: 'local'
        });
    }

    // Stroke: NICE NG128 - alteplase within 4.5 hours of onset; thrombectomy can be up to 24 hours. Show the time since last known well.
    if (f.strokeTool && f.lkw) {
        const lkw = new Date(f.lkw);
        if (!Number.isNaN(lkw.getTime()) && lkw.getTime() <= (f.now || Date.now())) {
            out.push({
                key: 'stroke', label: 'Stroke: 4.5 hours from last known well', start: lkw, due: new Date(lkw.getTime() + 270 * MIN),
                done: false, source: 'ng128', note: 'Thrombectomy may still be possible up to 24 hours - alert the stroke team'
            });
        }
    }

    // Pain re-check after analgesia: 30 minutes (NICE CG124 for hip fracture; app default for everything else).
    if (f.analgesiaAt) {
        const a = new Date(f.analgesiaAt);
        out.push({
            key: 'pain', label: 'Pain re-check after analgesia', start: a, due: new Date(a.getTime() + 30 * MIN),
            done: !!f.painRecheckAt, doneAt: f.painRecheckAt || null, action: 'pain-rechecked', actionLabel: 'Pain re-checked',
            source: f.nof ? 'cg124' : 'local'
        });
    }

    // Next obs (from the NEWS2 / MEWS / sepsis / ED minimum rules already in app.js).
    if (f.nextObsAt) {
        out.push({ key: 'obs', label: 'Next obs', start: f.obsAt ? new Date(f.obsAt) : null, due: new Date(f.nextObsAt), done: false, source: null, note: f.nextObsNote || '' });
    }
    return out;
}

// Minutes until due (negative = overdue), rounded towards zero.
export function minsLeft(due, now = Date.now()) {
    if (!due) return null;
    const m = (new Date(due).getTime() - now) / MIN;
    return m >= 0 ? Math.floor(m) : -Math.floor(-m);
}

// ------------------------------------------------------------------------------------------------
// 2. Questions still to ask: short history prompts for the chosen flowchart and what is already recorded.
// Prompts only - answers go in the normal fields; they never change the category and are not in the note.
// ------------------------------------------------------------------------------------------------
const CHART_QUESTIONS = {
    'Chest Pain': [
        ['cp-now', 'Is the pain there now? When did it start, and did it come on at rest?'],
        ['cp-spread', 'Does it spread to the arm, jaw, neck or back?'],
        ['cp-assoc', 'Any breathlessness, sweating, sickness, fainting or palpitations with it?'],
        ['cp-tear', 'Was it sudden and tearing, going through to the back?'],
        ['cp-clot', 'Recent surgery, long journey, leg swelling or a past blood clot?']
    ],
    'Shortness of Breath in Adults': [
        ['sob-onset', 'Did it come on suddenly or gradually, and since when?'],
        ['sob-copd', 'Known COPD or other lung disease? Home oxygen? What are their usual sats?'],
        ['sob-assoc', 'Any chest pain, cough, fever or coloured phlegm?'],
        ['sob-clot', 'Calf swelling, recent surgery, travel or being bed-bound?'],
        ['sob-hf', 'Swollen ankles, or needing more pillows to sleep?']
    ],
    'Abdominal Pain in Adults': [
        ['ab-where', 'Where is the pain, when did it start and has it moved?'],
        ['ab-vomit', 'Any vomiting? Any blood, or green (bile) vomit?'],
        ['ab-bowel', 'When did they last open their bowels or pass wind? Any blood or black stools?'],
        ['ab-urine', 'Any pain or blood passing urine?']
    ],
    'Headache': [
        ['ha-mening', 'Any fever, stiff neck, rash, or dislike of bright light?'],
        ['ha-neuro', 'Any weakness, numbness, speech or vision change, or confusion?'],
        ['ha-new', 'Is this new or different from their usual headaches?']
    ],
    'Falls': [
        ['fa-before', 'What happened just before - blackout, dizziness, chest pain or palpitations?'],
        ['fa-head', 'Did they hit their head?'],
        ['fa-lie', 'How long were they on the floor?'],
        ['fa-walk', 'Can they get up and walk as they normally do?'],
        ['fa-count', 'How many falls in the last year?']
    ],
    'Head Injury': [
        ['hi-mech', 'How did it happen (fall from height, road collision, assault)?'],
        ['hi-loc', 'Any loss of consciousness, memory loss, vomiting or seizure since?']
    ],
    'Back Pain': [
        ['bp-bladder', 'Any new difficulty passing urine, or loss of bladder or bowel control?'],
        ['bp-saddle', 'Any numbness between the legs or around the back passage?'],
        ['bp-legs', 'Any new weakness or numbness in the legs?'],
        ['bp-flags', 'Fever, history of cancer, injecting drug use, or long-term steroids?']
    ],
    'Limb Problems': [
        ['li-how', 'How and when did it happen?'],
        ['li-use', 'Can they bear weight or use the limb?'],
        ['li-nv', 'Any numbness, tingling, or a pale or cold hand or foot?']
    ],
    'Wounds': [
        ['wo-how', 'How did it happen, and what caused it (glass, bite, dirty object)?'],
        ['wo-tet', 'When was their last tetanus vaccine?'],
        ['wo-nv', 'Any numbness or weakness beyond the wound?']
    ],
    'Overdose and Poisoning': [
        ['od-what', 'What was taken, how much, and when? All at once or over hours or days?'],
        ['od-other', 'Any alcohol or other drugs with it?'],
        ['od-harm', 'Any other self-harm (cuts, ligature)?'],
        ['od-now', 'Do they still want to harm themselves now? Are they likely to leave?']
    ],
    'Self Harm': [
        ['sh-what', 'What did they do, and when? Any tablets taken as well?'],
        ['sh-now', 'Do they still want to harm themselves now? Are they likely to leave?']
    ],
    'Palpitations': [
        ['pa-now', 'Is it happening now? When did it start?'],
        ['pa-faint', 'Did they faint or nearly faint?'],
        ['pa-assoc', 'Any chest pain or breathlessness with it?'],
        ['pa-hist', 'Known heart rhythm problem, or sudden death in the family under 40?']
    ],
    'Collapse': [
        ['co-before', 'What happened just before - any warning, chest pain or palpitations?'],
        ['co-exert', 'Did it happen during exercise or lying down?'],
        ['co-after', 'How long were they out? Any jerking, tongue biting or confusion afterwards?'],
        ['co-fam', 'Any sudden death in the family under 40?']
    ],
    'Unwell Adult': [
        ['ua-when', 'When were they last well?'],
        ['ua-source', 'Any cough, burning when passing urine, wound or skin infection, or diarrhoea?']
    ],
    'Diarrhoea and Vomiting': [
        ['dv-fluids', 'Keeping any fluids down? When did they last pass urine?'],
        ['dv-blood', 'Any blood in the vomit or stool?']
    ],
    'Unwell Child': [
        ['uc-fluids', 'How much have they drunk, and how many wet nappies or wees in the last 24 hours?'],
        ['uc-rash', 'Any rash? Does it fade when pressed with a glass?'],
        ['uc-imms', 'Are their immunisations up to date?']
    ],
    'Shortness of Breath in Children': [
        ['sc-fluids', 'Feeding or drinking less than half the usual amount?'],
        ['sc-hist', 'Known asthma? Any inhalers given today, and how many puffs?'],
        ['sc-fb', 'Could they have choked on something?']
    ],
    'Abdominal Pain in Children': [
        ['pc-vomit', 'Any vomiting? Is it green?'],
        ['pc-fluids', 'How much have they drunk, and when did they last wee?']
    ],
    'Suspected Stroke': [
        ['st-lkw', 'When were they last seen completely well (not when found)?'],
        ['st-base', 'What are they normally like - walking, talking, living independently?']
    ],
    'PV Bleeding': [
        ['pv-amount', 'How heavy is the bleeding (pads in the last hour), and any clots?'],
        ['pv-pain', 'Any tummy or shoulder-tip pain, dizziness or fainting?']
    ]
};

const PREGNANCY_ASK_CHARTS = /Abdominal Pain in Adults|Back Pain|Collapse|Urinary Problems|PV Bleeding|Unwell Adult|Diarrhoea and Vomiting/;
const ANTICOAG_ASK_CHARTS = /Head Injury|Falls|Gastrointestinal Bleeding|Limb Problems|Wounds|Major Trauma|Torso Injury|Assault|Headache|PV Bleeding/;

export function questions(f) {
    const out = [];
    const add = (id, text, source = 'local') => out.push({ id, text, source });
    (CHART_QUESTIONS[f.complaint] || []).forEach(([id, text]) => add(id, text));
    // Pregnancy status at 12-55 (Society of Radiographers inclusive pregnancy status range, used in plan-engine).
    if (f.sex === 'Female' && !f.pregnant && has(f.age) && f.age >= 12 && f.age <= 55 && PREGNANCY_ASK_CHARTS.test(f.complaint || '')) {
        add('dyn-preg', 'Could they be pregnant? When was the first day of their last period?', 'pregnancyEnquiry');
    }
    if (f.anticoag && ANTICOAG_ASK_CHARTS.test(f.complaint || '')) add('dyn-anticoag', 'Which blood thinner, and when was the last dose?');
    if (f.fourATNeeded && !f.fourATComplete) add('dyn-baseline', 'What are they normally like? Ask family or carers - the 4AT needs to know about an acute change.');
    if (f.infection === 'yes') add('dyn-ipc', 'Any recent hospital stay, antibiotics, or travel abroad?');
    return out;
}

// ------------------------------------------------------------------------------------------------
// 3. Nursing actions, from what is already recorded. Short and sourced; never prescribing, never imaging.
// ------------------------------------------------------------------------------------------------
export function nursingActions(f) {
    const out = [];
    const add = (id, text, source = 'local') => out.push({ id, text, source });
    const adult = has(f.age) && f.age >= 16;
    const news = f.ews && f.ews.type === 'NEWS2' ? f.ews : null;

    // Monitoring level and escalation (RCP NEWS2 clinical response).
    if (news && news.recorded) {
        if (news.score >= 7) add('mon-cont', 'NEWS2 7 or more: continuous monitoring; emergency assessment by the ED team now.', 'rcpNews2');
        else if (news.score >= 5 || news.redParam) add('mon-hourly', 'NEWS2 5-6 or a single score of 3: obs at least every hour; urgent review by the ED doctor.', 'rcpNews2');
        else add('esc', 'Tell the nurse in charge if NEWS2 reaches 5, any single observation scores 3, or you are worried.', 'rcpNews2');
    } else if (f.ews && f.ews.type === 'MEWS' && f.ews.recorded) {
        add('esc-mews', 'Escalate by the national MEWS level of concern; tell the maternity team about any pregnant patient in the ED.', 'local');
    } else if (f.ews && f.ews.type === 'PEWS' && f.ews.recorded) {
        add('esc-pews', 'Escalate by the local PEWS chart; listen to parents\' concern that their child is getting worse.', 'local');
    }

    // Oxygen target (adults on oxygen or with low sats).
    if (adult && f.obs && (f.obs.o2 === 'O2' || (has(f.obs.sats) && Number(f.obs.sats) < 94))) {
        add('o2', f.obs.scale2
            ? 'Oxygen target 88-92% (at risk of hypercapnic respiratory failure - NEWS2 scale 2).'
            : 'Oxygen target 94-98%; if at risk of hypercapnic respiratory failure (for example COPD), 88-92% instead.', 'btsO2');
    }

    // Hypoglycaemia (adults: below 4.0 mmol/L).
    if (adult && f.obs && has(f.obs.bm) && Number(f.obs.bm) < 4) add('hypo', `BM ${f.obs.bm}: treat hypoglycaemia now (local protocol) and re-check the BM.`, 'jbdsHypo');

    // Pain.
    if (has(f.pain) && Number(f.pain) >= 4 && !f.analgesiaAt) add('pain', 'Pain 4 or more: offer analgesia (PGD or local protocol), then re-check the pain score.', f.nof ? 'cg124' : 'local');

    // Delirium and falls.
    if (f.fourATScore !== null && f.fourATScore !== undefined && f.fourATScore >= 4) {
        add('delirium', 'Possible delirium (4AT 4 or more): tell the ED doctor; reorientate, involve family or carers, avoid moving bed spaces where possible.', 'cg103');
    }
    const fallsRisk = (has(f.age) && f.age >= 65 && /Falls|Elderly Care|Collapse/.test(f.complaint || '')) || (has(f.cfs) && f.cfs >= 6) || (f.fourATScore >= 4);
    if (fallsRisk) add('falls', 'Falls risk: trolley at its lowest, call bell in reach, help to walk, own footwear or non-slip socks.', 'local');

    // Pressure areas.
    if ((has(f.cfs) && f.cfs >= 7) || /lie|on the floor|long lie/i.test(f.discriminator || '') || (f.nof)) {
        add('pressure', 'Pressure areas: check the skin and use a pressure-relieving mattress if the wait will be long.', 'local');
    }

    // Allergies on record.
    if (f.allergies && !/^\s*(nkda|nka|nil|none|no known)/i.test(f.allergies)) add('allergy', 'Allergy recorded: allergy wristband on, and the allergy on the drug chart.', 'local');

    // Time-critical medicines.
    if (f.parkinsons) add('pd', 'Parkinson\'s medicine is time-critical: make sure the next dose is given on time.', 'local');
    if (f.insulin) add('insulin', 'Insulin: check when the next dose is due, and keep checking the BM.', 'local');

    return out;
}

export const PROMPT_SOURCES = {
    rcpNews2: { label: 'Royal College of Physicians NEWS2 (2017): clinical response to NEWS2 trigger thresholds', url: 'https://www.rcp.ac.uk/improving-care/resources/national-early-warning-score-news-2/' },
    btsO2: { label: 'British Thoracic Society guideline for oxygen use in healthcare and emergency settings (2017)', url: 'https://www.brit-thoracic.org.uk/quality-improvement/guidelines/emergency-oxygen/' },
    jbdsHypo: { label: 'JBDS-IP 01 The hospital management of hypoglycaemia in adults with diabetes (below 4.0 mmol/L)', url: 'https://abcd.care/resource/current/jbds-01-hospital-management-hypoglycaemia-adults-diabetes-mellitus' },
    cg103: { label: 'NICE CG103 Delirium: prevention, diagnosis and management', url: 'https://www.nice.org.uk/guidance/cg103/chapter/Recommendations' },
    cg124: { label: 'NICE CG124 Hip fracture (1.3 analgesia: assess pain within 30 minutes of analgesia)', url: 'https://www.nice.org.uk/guidance/cg124/chapter/Recommendations' }
};
