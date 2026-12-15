// cc-dossier-api.js — Second Brain Phase 1 (Troy go Dec 14, 2026
// 10:34 PM ET): Unified Deal Dossier + AI Pre-Call & Dispo Brief.
//
//   GET  ?address=..&phone=..   merged chronological timeline:
//        stored dossier events (cc-dossier-lib) + read-through
//        backfill from existing stores — Amber/manual SMS + notes +
//        call/voicemail rows from the cc-conversations thread,
//        deal-room offers/walkthroughs (VICTORIA dispo), seller-photo
//        sessions. Read-through never writes; nothing is invented.
//   POST {action:'brief', address, phone, numbers}  4-line brief.
//        Gemini via cc-model-router (engine pinned 'gemini', key in
//        Netlify env only). Gemini down/capped/unparseable -> honest
//        fallback built from dossier facts, labeled as fallback.
//   POST {action:'note', address, phone, body}  manual note event +
//        bell/push alert to Troy only (never Halima).
//   POST {action:'event', address, type, title, body, meta}
//        generic stored event (hooks: underwriting/buyer/county).
//   POST {action:'delete-event', address, id}  remove stored event.
//
// Rules locked: sold comps only (brief never prices), $749 admin,
// buyer copy never shows contract price (brief is internal-only and
// still never prints contract price), $10-15K assignment floor is a
// FLAG only — never blocks/kills a deal (Troy decision pending).
// All actions require lm_auth cookie. Sends nothing to sellers/buyers.
'use strict';

const crypto = require('crypto');
const lib = require('./cc-dossier-lib');

let blobs = null;
try { blobs = require('@netlify/blobs'); } catch (e) { blobs = null; }

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store',
};
const json = (status, obj) => ({ statusCode: status, headers: JSON_HEADERS, body: JSON.stringify(obj) });
const ok = (obj) => json(200, obj);
const bad = (msg) => json(400, { error: msg });
const unauth = () => json(401, { error: 'Not signed in — open the dashboard and sign in first.' });

function getCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}
function isAdmin(event) {
  const secret = process.env.GATE_SECRET || process.env.DASHBOARD_PASSWORD;
  if (!secret) return false;
  const headers = event.headers || {};
  const cookie = getCookie(headers.cookie || headers.Cookie || '', 'lm_auth');
  if (!cookie) return false;
  const [expiry, sig] = cookie.split('.');
  if (!expiry || !sig) return false;
  const exp = parseInt(expiry, 10);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = crypto.createHmac('sha256', secret).update(expiry).digest('hex');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const deps = { stores: {}, router: null, geminiAudio: null };
function store(name, event) {
  if (deps.stores[name]) return deps.stores[name]();
  if (!blobs) throw new Error('The @netlify/blobs module is not installed.');
  try { if (typeof blobs.connectLambda === 'function' && event) blobs.connectLambda(event); } catch (e) { /* best-effort */ }
  return blobs.getStore(name);
}
async function readJson(s, key) {
  try {
    const v = await s.get(key, { type: 'json' });
    return v && typeof v === 'object' ? v : null;
  } catch (e) { return null; }
}
function phoneKey(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length === 11 && d[0] === '1' ? d.slice(1) : d;
}
const money = (v) => {
  const n = Number(v);
  return v != null && v !== '' && isFinite(n) && n > 0 ? '$' + Math.round(n).toLocaleString() : null;
};

// ---- read-through backfill ----
function threadEvents(thread) {
  const out = [];
  const msgs = thread && Array.isArray(thread.messages) ? thread.messages : [];
  for (const m of msgs) {
    if (!m || typeof m.at !== 'number') continue;
    const body = String(m.body || '').slice(0, 1000);
    if (m.kind === 'note') {
      out.push({ id: 'thread-note-' + (m.id || m.at), at: m.at, type: 'note', source: 'thread', title: 'Internal note', body, meta: {} });
    } else if (m.kind === 'dnd-event') {
      continue;
    } else if (/voicemail|call/i.test(String(m.kind || m.type || '')) || m.voicemail) {
      out.push({ id: 'thread-call-' + (m.id || m.at), at: m.at, type: 'call', source: 'sam/voice', title: m.dir === 'in' ? 'Inbound call / voicemail' : 'Call', body, meta: {} });
    } else if (body) {
      out.push({
        id: 'thread-sms-' + (m.id || m.at), at: m.at, type: 'sms',
        source: m.dir === 'in' ? 'seller' : (m.kind === 'manual' ? 'troy' : 'amber'),
        title: m.dir === 'in' ? 'Seller text' : 'Text sent', body, meta: {},
      });
    }
  }
  return out;
}

async function dealRoomEvents(address, event, collect) {
  const out = [];
  try {
    const s = store('deal-rooms', event);
    const idx = await readJson(s, 'deal:index');
    const ids = idx && Array.isArray(idx.ids) ? idx.ids.slice(-60) : [];
    const want = lib.normalizeAddress(address);
    for (const id of ids) {
      const d = await readJson(s, 'deal:' + id);
      if (!d || lib.dossierKey(d.address) !== lib.dossierKey(address)) continue;
      out.push({
        id: 'room-' + id, at: d.createdAt || d.updatedAt || 0, type: 'buyer',
        source: 'victoria', title: 'Deal room opened (VICTORIA dispo)',
        body: [money(d.askingPrice) ? 'Asking ' + money(d.askingPrice) : '', money(d.arv) ? 'ARV ' + money(d.arv) : '', money(d.estRepairs) ? 'Repairs ' + money(d.estRepairs) : ''].filter(Boolean).join(' · '),
        meta: { dealId: id },
      });
      if (collect) {
        if (!collect.numbers) collect.numbers = {};
        if (d.askingPrice) collect.numbers.asking = d.askingPrice;
        if (d.arv) collect.numbers.arv = d.arv;
        if (d.estRepairs) collect.numbers.repairs = d.estRepairs;
      }
      const offers = await readJson(s, 'deal:' + id + ':offers');
      for (const o of Array.isArray(offers) ? offers : []) {
        out.push({
          id: 'offer-' + id + '-' + (o.at || o.amount), at: o.at || 0, type: 'buyer',
          source: 'victoria', title: 'Buyer offer — ' + String(o.buyerName || 'buyer').slice(0, 80),
          body: money(o.amount) || '', meta: { amount: o.amount || null, buyerPhone: o.buyerPhone || o.phone || '' },
        });
      }
      const walks = await readJson(s, 'deal:' + id + ':walkthroughs');
      for (const w of Array.isArray(walks) ? walks : []) {
        out.push({
          id: 'walk-' + id + '-' + (w.at || w.buyerName), at: w.at || 0, type: 'buyer',
          source: 'victoria', title: 'Walkthrough — ' + String(w.buyerName || 'buyer').slice(0, 80),
          body: String(w.notes || w.feedback || '').slice(0, 1000), meta: {},
        });
      }
    }
  } catch (e) { /* backfill is best-effort */ }
  return out;
}

async function photoEvents(address, phone, event) {
  const out = [];
  try {
    const s = store('seller-photos', event);
    const listing = await s.list();
    const keys = ((listing && listing.blobs) || [])
      .map((b) => b && b.key)
      .filter((k) => typeof k === 'string' && k.endsWith('/manifest.json'))
      .slice(0, 100);
    const want = lib.normalizeAddress(address);
    const pk = phoneKey(phone);
    for (const key of keys) {
      const m = await readJson(s, key);
      if (!m) continue;
      const match = (want && lib.dossierKey(m.address) === lib.dossierKey(address))
        || (pk && phoneKey(m.phone) === pk);
      if (!match) continue;
      const at = Date.parse(m.createdAt || '') || 0;
      out.push({
        id: 'photos-' + key, at, type: 'photo', source: 'seller-photos',
        title: 'Seller photo link' + (m.complete ? ' — completed' : ''),
        body: (Array.isArray(m.photos) ? m.photos.length : 0) + ' photo(s)' + (m.notes ? ' · ' + String(m.notes).slice(0, 300) : ''),
        meta: {},
      });
    }
  } catch (e) { /* best-effort */ }
  return out;
}

async function mergedTimeline(address, phone, event) {
  const stored = await lib.loadDossier(address, event);
  let derived = [];
  const collect = {};
  const roomEvents = await dealRoomEvents(address, event, collect);
  // Safe linkage only: explicit linkedPhones, buyer-activity phones
  // for this address, deal-room offer phones. Never guessed.
  const phones = new Set();
  if (phoneKey(phone)) phones.add(phoneKey(phone));
  for (const pk of (stored.linkedPhones || [])) phones.add(phoneKey(pk));
  let buyers = {};
  try { buyers = await lib.buyerActivityFor([], address, event); } catch (e) { buyers = {}; }
  for (const k of Object.keys(buyers)) if (buyers[k].buyerPhone) phones.add(phoneKey(buyers[k].buyerPhone));
  for (const e of roomEvents) if (e.meta && e.meta.buyerPhone) phones.add(phoneKey(e.meta.buyerPhone));
  for (const pk of phones) {
    if (!pk) continue;
    try {
      const thread = await readJson(store('cc-conversations', event), pk);
      derived = derived.concat(threadEvents(thread).map((e) => Object.assign({}, e, { id: e.id + '-' + pk, meta: Object.assign({}, e.meta, { phone: pk }) })));
    } catch (e) { /* best-effort */ }
  }
  derived = derived.concat(roomEvents);
  derived = derived.concat(await photoEvents(address, phone, event));
  // buyer activity as timeline events
  for (const k of Object.keys(buyers)) {
    for (const a of (buyers[k].activity || [])) {
      if (a.addressKey && a.addressKey !== lib.dossierKey(address)) continue;
      derived.push({ id: 'bid-' + a.id, at: a.at, type: 'buyer', source: 'victoria',
        title: 'Buyer ' + a.kind + ' — ' + (a.buyerName || a.buyerPhone || 'buyer'),
        body: [money(a.amount), a.note].filter(Boolean).join(' · '), meta: { amount: a.amount, kind: a.kind } });
    }
  }
  const seen = new Set();
  const all = [];
  for (const e of (stored.events || []).concat(derived)) {
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    all.push(e);
  }
  all.sort((a, b) => (a.at || 0) - (b.at || 0));
  // numbers: deal-room + latest stored underwriting meta
  const numbers = Object.assign({}, collect.numbers || {});
  for (const e of all) {
    if (e.type === 'underwriting' && e.meta) {
      for (const f of ['arv', 'repairs', 'mao', 'lao', 'asking']) if (e.meta[f]) numbers[f] = e.meta[f];
    }
  }
  return { address: stored.address || address, events: all.slice(-200), numbers, buyers, linkedPhones: [...phones] };
}

// ---- brief ----
function numbersLine(numbers) {
  const n = numbers || {};
  const parts = [];
  if (money(n.arv)) parts.push('ARV ' + money(n.arv));
  if (money(n.repairs)) parts.push('repairs ' + money(n.repairs));
  if (money(n.mao)) parts.push('MAO ceiling ' + money(n.mao));
  if (money(n.lao)) parts.push('LAO opening ' + money(n.lao));
  if (money(n.asking)) parts.push('asking ' + money(n.asking));
  let line = parts.length ? parts.join(' · ') : 'No underwriting numbers on file yet — run OLIVE comps before quoting.';
  // $10-15K floor: flag only, never kill (Troy decision pending).
  const ask = Number(n.asking); const contract = Number(n.contractPrice);
  if (isFinite(ask) && isFinite(contract) && ask > 0 && contract > 0) {
    const spread = ask - contract;
    if (spread < 10000) line += ' · ⚠️ spread ' + money(spread) + ' is below the $10–15K assignment floor (flag only, deal stays live)';
  }
  return line;
}

function fallbackBrief(events, numbers) {
  const last = events.length ? events[events.length - 1] : null;
  const sellerTexts = events.filter((e) => e.type === 'sms' && e.source === 'seller');
  const condition = events.filter((e) => /roof|hvac|ac |furnace|fire|smoke|damage|repair/i.test((e.title || '') + ' ' + (e.body || ''))).slice(-1)[0];
  return [
    'Last touch: ' + (last ? last.title + (last.body ? ' — ' + String(last.body).slice(0, 140) : '') : 'no touchpoints logged yet') + '. Promise on file: none recorded — confirm on the call.',
    'Motivation/timeline: ' + (sellerTexts.length ? 'from seller texts: "' + String(sellerTexts[sellerTexts.length - 1].body).slice(0, 140) + '"' : 'not recorded yet — ask first, condition before a number.'),
    'Condition: ' + (condition ? String(condition.body || condition.title).slice(0, 180) : 'no verified roof/HVAC ages on file — get exact ages and photos.'),
    'Numbers/next move: ' + numbersLine(numbers) + ' Next: pull seller price first, then anchor at LAO.',
  ];
}

const BRIEF_SYSTEM = [
  'You are the Second Brain pre-call briefer for Troy, a real estate wholesaler (Direct Property Buyers).',
  'Given a chronological deal dossier for ONE property, reply with EXACTLY 4 lines, no headings, no extra text:',
  'Line 1 starts "Last touch:" — last touchpoint and any promise made (or "no promise recorded").',
  'Line 2 starts "Motivation:" — seller core motivation and timeline (or "not recorded").',
  'Line 3 starts "Condition:" — verified repair/condition notes including exact roof/HVAC ages if present (or "roof/HVAC ages not on file").',
  'Line 4 starts "Numbers/next move:" — copy the underwriting numbers given verbatim, then the single next tactical move.',
  'Use ONLY facts in the dossier. Never invent a price, age, date, or promise. Never state a contract purchase price. Sold comps only; never suggest condos/townhomes/mobile homes/red tags/flood zones/failed perc.',
].join(' ');

function parseBrief(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 4) return null;
  const labels = [/^last touch:/i, /^motivation:/i, /^condition:/i, /^numbers\/next move:/i];
  for (let i = 0; i < 4; i++) if (!labels[i].test(lines[i])) return null;
  return lines;
}

async function buildBrief(address, phone, numbers, event) {
  const tl = await mergedTimeline(address, phone, event);
  const events = tl.events;
  numbers = Object.assign({}, tl.numbers || {}, Object.fromEntries(Object.entries(numbers || {}).filter(([, v]) => v != null && v !== '' && Number(v) > 0)));
  const fallback = fallbackBrief(events, numbers);
  const router = deps.router || require('./cc-model-router');
  const dossierText = events.slice(-60).map((e) =>
    new Date(e.at || 0).toISOString().slice(0, 16) + ' [' + e.type + '/' + e.source + '] ' + e.title + (e.body ? ': ' + String(e.body).slice(0, 300) : '')
  ).join('\n').slice(0, 12000);
  try {
    const result = await router.complete({
      job: 'thread-summarize',
      engine: 'gemini',
      messages: [
        { role: 'system', content: BRIEF_SYSTEM },
        { role: 'user', content: 'Property: ' + address + '\nUnderwriting (OLIVE, copy verbatim): ' + numbersLine(numbers) + '\n\nDossier:\n' + (dossierText || '(empty)') },
      ],
      maxTokens: 600,
      timeoutMs: 20000,
    });
    if (result && result.ok) {
      const parsed = parseBrief(result.content);
      if (parsed) return { lines: parsed, source: 'gemini', model: result.model || null, eventCount: events.length };
    }
    return { lines: fallback, source: 'fallback', reason: (result && (result.status || result.error)) || 'unparseable', eventCount: events.length };
  } catch (e) {
    return { lines: fallback, source: 'fallback', reason: String((e && e.message) || e).slice(0, 120), eventCount: events.length };
  }
}


// ---- Phase 2 voice-memo walkthrough ----
function maoTier(arv) {
  if (!arv || arv <= 0) return null;
  if (arv < 120000) return 0.70;
  if (arv < 220000) return 0.80;
  if (arv < 300000) return 0.815;
  if (arv < 400000) return 0.829;
  return 0.849;
}
function recalc(arv, repairs) {
  const t = maoTier(Number(arv));
  if (!t || !isFinite(Number(repairs))) return null;
  const mao = Math.round((Number(arv) - Number(repairs)) * t);
  return { arv: Number(arv), repairs: Number(repairs), mao, lao: Math.round(mao * 0.70) };
}
function parseVoiceJson(text) {
  try {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const num = (v) => (isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    return {
      transcript: String(j.transcript || '').slice(0, 6000),
      updated_repair_estimate: num(j.updated_repair_estimate),
      repair_line_items: Array.isArray(j.repair_line_items) ? j.repair_line_items.slice(0, 30).map((x) => String(x).slice(0, 200)) : [],
      roof_age: j.roof_age != null ? String(j.roof_age).slice(0, 60) : '',
      hvac_age: j.hvac_age != null ? String(j.hvac_age).slice(0, 60) : '',
      property_condition_notes: String(j.property_condition_notes || '').slice(0, 2000),
      access_instructions: String(j.access_instructions || '').slice(0, 500),
    };
  } catch (e) { return null; }
}
const VOICE_PROMPT = 'Transcribe this walkthrough voice memo and extract ONLY what was said. Reply with JSON only: {"transcript":"","updated_repair_estimate":null,"repair_line_items":[],"roof_age":"","hvac_age":"","property_condition_notes":"","access_instructions":""}. Numbers only when stated; null/empty when not stated. Never invent.';
async function geminiAudio(body) {
  if (deps.geminiAudio) return deps.geminiAudio(body);
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY not set');
  const models = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];
  let lastErr = null;
  for (const model of models) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ parts: [
          { text: VOICE_PROMPT },
          { inlineData: { mimeType: String(body.mimeType || 'audio/webm').slice(0, 60), data: body.audioBase64 } },
        ] }], generationConfig: { maxOutputTokens: 2000 } }),
      });
      const j = await r.json().catch(() => ({}));
      const text = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts
        ? j.candidates[0].content.parts.map((x) => x.text || '').join('') : '';
      const parsed = parseVoiceJson(text);
      if (parsed) return parsed;
      lastErr = new Error('Gemini audio unparseable (' + r.status + ')');
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('Gemini audio failed');
}
async function voiceMemo(address, body, event) {
  let extracted = null, source = 'gemini';
  if (body.audioBase64) {
    if (String(body.audioBase64).length > 8000000) throw new Error('Recording too large — keep walkthrough notes under ~4 minutes.');
    extracted = await geminiAudio(body);
  } else if (body.transcript) {
    source = 'transcript-only';
    extracted = parseVoiceJson(JSON.stringify({ transcript: body.transcript, property_condition_notes: body.transcript })) || { transcript: String(body.transcript).slice(0, 6000), updated_repair_estimate: null, repair_line_items: [], roof_age: '', hvac_age: '', property_condition_notes: '', access_instructions: '' };
  } else throw new Error('audioBase64 or transcript required');
  const tl = await mergedTimeline(address, body.phone || '', event);
  const arv = Number(body.arv) > 0 ? Number(body.arv) : (tl.numbers && tl.numbers.arv);
  const proposed = extracted.updated_repair_estimate ? recalc(arv, extracted.updated_repair_estimate) : null;
  const victoriaDraft = 'VICTORIA draft (not sent): ' + address + ' — ' + (extracted.property_condition_notes || 'condition update on file')
    + (extracted.roof_age ? ' Roof: ' + extracted.roof_age + '.' : '') + (extracted.hvac_age ? ' HVAC: ' + extracted.hvac_age + '.' : '')
    + ' As-is. Reply for photos and access.';
  const saved = await lib.appendEvent(address, {
    type: 'voice', source: 'voice-memo', title: '🎙️ Walkthrough voice note — PROPOSED, awaiting Troy approval',
    body: extracted.transcript || extracted.property_condition_notes,
    meta: { extracted, proposed, status: 'pending', victoriaDraft },
  }, event);
  const alert = await lib.alertTroy({ address, phone: body.phone || '', title: '🎙️ Voice note needs your approval', preview: extracted.property_condition_notes || extracted.transcript }, event);
  return { event: saved.event, extracted, source, alert };
}
async function voiceDecide(address, body, event) {
  const approve = body.decision === 'approve';
  if (!approve && body.decision !== 'reject') throw new Error('decision approve|reject required');
  const stored = await lib.loadDossier(address, event);
  const ev = (stored.events || []).find((e) => e && e.id === body.id);
  if (!ev || !ev.meta || ev.meta.status !== 'pending') return { decided: false, status: ev && ev.meta ? ev.meta.status : 'not-found' };
  const status = approve ? 'approved' : 'rejected';
  await lib.updateEventMeta(address, body.id, { status, decidedAt: Date.now() }, event);
  let underwriting = null;
  if (approve && ev.meta.proposed) {
    const p = ev.meta.proposed;
    const saved = await lib.appendEvent(address, {
      type: 'underwriting', source: 'olive', title: 'OLIVE recalc approved by Troy',
      body: 'ARV ' + money(p.arv) + ' · repairs ' + money(p.repairs) + ' · MAO ' + money(p.mao) + ' · LAO ' + money(p.lao),
      meta: { arv: p.arv, repairs: p.repairs, mao: p.mao, lao: p.lao },
    }, event);
    underwriting = saved.event;
  }
  await lib.alertTroy({ address, title: 'Voice note ' + status + ' by Troy', preview: ev.title }, event);
  return { decided: true, status, underwriting };
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: JSON_HEADERS, body: '' };
    if (!isAdmin(event)) return unauth();
    if (event.httpMethod === 'GET') {
      const qs = event.queryStringParameters || {};
      const address = String(qs.address || '').trim();
      if (!address) return bad('address required');
      const t = await mergedTimeline(address, qs.phone || '', event);
      return ok({ ok: true, address: t.address, events: t.events, numbers: t.numbers || {}, buyers: t.buyers || {}, linkedPhones: t.linkedPhones || [] });
    }
    if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
    let body;
    try { body = JSON.parse(event.body || '{}'); } catch (e) { return bad('Bad JSON body'); }
    const address = String(body.address || '').trim();
    if (!address && body.action !== 'bid-list' && body.action !== 'seed-dec14') return bad('address required');
    if (body.action === 'brief') {
      const brief = await buildBrief(address, body.phone || '', body.numbers || {}, event);
      return ok({ ok: true, brief });
    }
    if (body.action === 'note' || body.action === 'event') {
      const input = body.action === 'note'
        ? { type: 'note', source: 'troy', title: 'Note', body: body.body }
        : { type: body.type, source: body.source, title: body.title, body: body.body, meta: body.meta, at: body.at, id: body.id };
      const saved = await lib.appendEvent(address, input, event);
      let alert = null;
      if (!saved.deduped) {
        alert = await lib.alertTroy({
          address, phone: body.phone || '', market: body.market || '',
          title: saved.event.title, preview: saved.event.body,
          url: body.phone ? '/conversations.html?thread=' + encodeURIComponent(phoneKey(body.phone)) : '/conversations.html',
        }, event);
      }
      return ok({ ok: true, event: saved.event, deduped: saved.deduped, alert });
    }

    if (body.action === 'link-phone') {
      const r = await lib.linkPhone(address, body.phone || '', event);
      return ok({ ok: true, linked: r.linked, linkedPhones: r.linkedPhones || [] });
    }
    if (body.action === 'bid-log') {
      const saved = await lib.logBuyerActivity({
        id: body.id, at: body.at, kind: body.kind, buyerName: body.buyerName,
        buyerPhone: body.buyerPhone, address, amount: body.amount, asking: body.asking,
        note: body.note, rehabTolerance: body.rehabTolerance, source: body.source || 'manual',
      }, event);
      if (body.buyerPhone) await lib.linkPhone(address, body.buyerPhone, event);
      let alert = null;
      if (!saved.deduped) alert = await lib.alertTroy({ address, phone: body.buyerPhone || '', title: 'Buyer ' + saved.record.kind + ' — ' + (saved.record.buyerName || saved.record.buyerPhone), preview: [money(saved.record.amount), saved.record.note].filter(Boolean).join(' · ') }, event);
      return ok({ ok: true, record: saved.record, deduped: saved.deduped, alert });
    }
    if (body.action === 'bid-list') {
      const buyers = await lib.buyerActivityFor(Array.isArray(body.phones) ? body.phones.slice(0, 120) : [], body.address || '', event);
      return ok({ ok: true, buyers });
    }
    if (body.action === 'seed-dec14') {
      // Exact Dec 14 records, source-labeled, idempotent by id.
      const seeds = [
        { id: 'seed-20261214-jakob-bid', kind: 'bid', buyerName: 'Jakob Mahler', buyerPhone: '9048590568', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 40000, asking: 49000, note: 'Firm $40K Dec 14; Troy held $45K', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-0985-bid', kind: 'bid', buyerName: '', buyerPhone: '9045020985', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 40000, asking: 49000, note: 'Offered $40,000 Dec 14 (per Troy)', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-brad-pass', kind: 'pass', buyerName: 'Brad Cecil', buyerPhone: '9042405902', address: '2224 W 44th St, Jacksonville, FL 32209', amount: 10000, asking: 49000, note: '$10K offer/pass Dec 14, decline sent', source: 'manual-seed-dec14' },
        { id: 'seed-20261214-arlanda-walk', kind: 'walk', buyerName: 'Arlanda Sistrunk', buyerPhone: '9045711962', address: '2224 W 44th St, Jacksonville, FL 32209', amount: null, asking: 49000, note: 'Walk Tue Dec 15 3:00 PM ET; 3 flips / 2 holds', source: 'manual-seed-dec14' },
      ];
      const out = [];
      for (const sd of seeds) { const r = await lib.logBuyerActivity(sd, event); await lib.linkPhone(sd.address, sd.buyerPhone, event); out.push({ id: sd.id, deduped: r.deduped }); }
      return ok({ ok: true, seeded: out });
    }
    if (body.action === 'voice-memo') {
      const r = await voiceMemo(address, body, event);
      return ok({ ok: true, event: r.event, extracted: r.extracted, source: r.source, alert: r.alert });
    }
    if (body.action === 'voice-decide') {
      const r = await voiceDecide(address, body, event);
      return ok({ ok: true, decided: r.decided, status: r.status, underwriting: r.underwriting || null });
    }
    if (body.action === 'delete-event') {
      const r = await lib.deleteEvent(address, String(body.id || ''), event);
      return ok({ ok: true, deleted: r.deleted });
    }
    return bad('Unknown action');
  } catch (e) {
    return json(503, { error: 'Dossier unavailable', detail: String((e && e.message) || e).slice(0, 200) });
  }
};

exports._test = {
  threadEvents, fallbackBrief, parseBrief, numbersLine, mergedTimeline, buildBrief,
  setStore(name, fn) { deps.stores[name] = fn || null; },
  setRouter(r) { deps.router = r || null; },
  setGeminiAudio(fn) { deps.geminiAudio = fn || null; },
  recalc, parseVoiceJson, voiceMemo, voiceDecide,
  reset() { deps.stores = {}; deps.router = null; deps.geminiAudio = null; },
};
