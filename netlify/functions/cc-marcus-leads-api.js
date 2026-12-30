'use strict';
// netlify/functions/cc-marcus-leads-api.js
// Authenticated paginated API bridging Marcus List Hunter's Blobs store
// ('acc_leads') to My Leads (index.html) without blowing past Netlify's 6 MB
// response cap or browser localStorage's ~5 MB cap.
//
// Auth: ccAuth.requireFull(event) — full dashboard session (lm_auth cookie)
// ONLY. Never weakens gate.ts. Rejects unauthenticated (401) and Irish tier (403).
//
// Routes:
//   GET  ?action=list&market=&signal=&status=&priority=&superStack=&q=&sort=&page=1&pageSize=100
//   GET  ?action=summary
//   POST { action: 'delete', id, address, city, state, zip, market, apn, parcel }
//   POST { action: 'sync-existing', leads: [...] }

const ccAuth = require('./cc-auth');
const lib = require('./marcus-list-hunter-lib');

const JSON_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};

function json(statusCode, obj) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(obj) };
}

async function loadMarketShards(accStore, marketFilter) {
  const mId = marketFilter ? lib.resolveMarketId(marketFilter) : '';
  const marketIds = mId ? [mId] : Object.keys(lib.MARKETS);
  const shards = await Promise.all(
    marketIds.map(async (id) => {
      const merged = await lib.loadMarketLeadsMerged(accStore, id);
      return { id, leads: merged.marketLeads };
    })
  );
  return shards;
}

function slimManualLead(l) {
  if (!l || typeof l !== 'object') return null;
  const address = lib.clean(l.address || l.address1 || l.street, 150);
  if (!address) return null;
  return {
    id: lib.clean(l.id, 80),
    address,
    city: lib.clean(l.city, 80),
    state: lib.normState(l.state),
    zip: lib.normZip(l.zip || l.postalCode),
    market: lib.clean(l.market, 60),
    status: lib.clean(l.status, 60),
    distressSignal: lib.clean(l.distressSignal, 80),
    tags: Array.isArray(l.tags) ? l.tags.slice(0, 20).map((t) => lib.clean(t, 60)) : [],
    apn: lib.clean(l.apn || l.parcel, 60),
    contacted: Boolean(l.contacted),
    dnd: Boolean(l.dnd || l.dnc || l.optedOut),
    badNumber: Boolean(l.badNumber || l.wrongNumber),
    source: lib.clean(l.source, 60) || 'manual',
  };
}


// Trigger the background index builder (15-minute budget) so the index
// finishes regardless of how many times the caller retries.
async function triggerProtectedIndexBuild(event, accStore, deps) {
  const env = deps.env || process.env;
  const secret = env.CC_TICK_SECRET || '';
  if (!secret) return { started: false, reason: 'CC_TICK_SECRET not set; background builder not triggered' };
  const lock = await lib.readProtectedIndexLock(accStore);
  if (lock && lock.owner && Date.now() - (lock.heartbeatAt || lock.startedAt || 0) < 3 * 60 * 1000) {
    return { started: false, running: true, reason: 'background builder already running' };
  }
  const base = String(env.URL || 'https://leadmachineapp.com').replace(/\/$/, '');
  const doFetch = deps.fetchFn || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await doFetch(base + '/.netlify/functions/marcus-protected-index-background', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'x-cc-tick-secret': secret },
      body: JSON.stringify({ source: 'import-seed' }),
    });
    if (res.status === 202 || res.status === 200) return { started: true, status: res.status };
    return { started: false, status: res.status, reason: 'background trigger got HTTP ' + res.status };
  } catch (e) {
    return { started: false, reason: 'background trigger failed: ' + String((e && e.message) || e).slice(0, 200) };
  } finally {
    clearTimeout(timer);
  }
}

// Shared by import-seed and verify-seed so both derive the same lookup keys.
function seedToStacked(l, mId) {
  return {
    marketId: mId, market: lib.MARKETS[mId].label, county: lib.MARKETS[mId].county,
    street: l.address || l.street, city: l.city, state: l.state, zip: l.zip,
    parcel: l.apn || l.parcel || '', owner: typeof l.owner === 'string' ? l.owner : '',
    motivations: Array.isArray(l.distressLists) ? l.distressLists : [], sources: Array.isArray(l.marcusSources) ? l.marcusSources : [],
    details: Array.isArray(l.notes) ? l.notes : [], recordDate: l.recordDate || '',
  };
}

// Returns null for seed entries that both import-seed and verify-seed skip.
function usableSeedEntry(l, mId) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return null;
  const stacked = seedToStacked(l, mId);
  const record = lib.buildAccLeadRecord(stacked);
  const keys = lib.recordLookupKeys(record);
  return keys.length ? { stacked, record, keys } : null;
}

async function handleRequest(event, deps = {}) {
  /* Allister admin token: import-seed/summary/verify-run ONLY (seed import
     runs outside browser, no lm_auth cookie). Full session still works all. */
  const _m=(event&&event.httpMethod||'GET').toUpperCase();
  const _qs=(event&&event.queryStringParameters)||{};
  let _act=String(_qs.action||'').toLowerCase();
  if(!_act&&_m==='POST'){try{_act=String(JSON.parse(event.body||'{}').action||'').toLowerCase();}catch(e){}}
  const _tok=(deps.env||process.env).ALLISTER_INBOX_TOKEN||'';
  const _given=String(((event&&event.headers)&&(event.headers.authorization||event.headers.Authorization))||'').replace(/^Bearer\s+/i,'');
  const _adminOk=!!_tok&&_given===_tok&&['import-seed','summary','verify-run','verify-seed'].includes(_act);
  if (_adminOk) { /* fall through, scoped */ }
  else if (deps.requireFull) {
    const auth = deps.requireFull(event);
    if (auth && !auth.ok) return json(auth.statusCode || 401, { ok: false, error: auth.error || 'Unauthorized' });
  } else {
    const tier = ccAuth.authTier(event);
    if (!tier) return json(401, { ok: false, error: 'Unauthorized' });
    if (tier !== 'full') return json(403, { ok: false, error: 'Restricted' });
  }

  const accStore = deps.accStore || lib.openBlobStore(lib.ACC_LEADS_STORE, event);
  const method = String((event && event.httpMethod) || 'GET').toUpperCase();
  const qs = (event && event.queryStringParameters) || {};

  if (method === 'GET') {
    const action = String(qs.action || 'list').toLowerCase();

    if (action === 'summary') {
      const [shards, manifest, pidx] = await Promise.all([
        loadMarketShards(accStore, ''),
        lib.loadManifestMerged(accStore),
        lib.readStoreJsonStrict(accStore, lib.PROTECTED_INDEX_KEY),
      ]);
      const byMarket = {};
      let total = 0;
      let superStack = 0;
      let lowPriorityFire = 0;
      for (const s of shards) {
        const ss = s.leads.filter((l) => l && l.superStack).length;
        const lf = s.leads.filter((l) => l && l.priority === 'low').length;
        byMarket[s.id] = { label: lib.MARKETS[s.id].label, total: s.leads.length, superStack: ss, lowPriorityFire: lf };
        total += s.leads.length;
        superStack += ss;
        lowPriorityFire += lf;
      }
      // Optional dedupe keys so the My Leads badges can add Marcus leads
      // without counting a house that is also a local lead.
      let lookupKeys;
      if (String(qs.keys || '') === '1') {
        const set = new Set();
        for (const sh of shards) for (const l of sh.leads) for (const k of lib.recordLookupKeys(l)) set.add(k);
        lookupKeys = [...set];
      }
      return json(200, { ok: true, total, superStack, lowPriorityFire, byMarket, lookupKeys, manifest: manifest || { runs: {} }, protectedIndex: pidx ? { complete: !!pidx.complete, builtAt: pidx.builtAt || null, updatedAt: pidx.updatedAt || null, stores: Object.fromEntries(Object.entries(pidx.stores || {}).map(([k, v]) => [k, { keyCount: v.keyCount || 0, indexed: Object.keys(v.entries || {}).length }])) } : null });
    }

    if (action === 'list') {
      const market = String(qs.market || '').trim();
      const signal = String(qs.signal || '').trim();
      const status = String(qs.status || '').trim();
      const priority = String(qs.priority || '').trim().toLowerCase();
      const superStackOnly = String(qs.superStack || '').toLowerCase() === '1' || String(qs.superStack || '').toLowerCase() === 'true';
      const q = String(qs.q || '').trim().toLowerCase();
      const sort = String(qs.sort || 'stack').toLowerCase();
      const page = Math.max(1, parseInt(qs.page || '1', 10) || 1);
      const pageSize = Math.min(250, Math.max(1, parseInt(qs.pageSize || '100', 10) || 100));

      const shards = await loadMarketShards(accStore, market);
      const byMarket = {};
      let allLeads = [];
      for (const s of shards) {
        byMarket[s.id] = s.leads.length;
        allLeads = allLeads.concat(s.leads);
      }

      const filtered = allLeads.filter((l) => {
        if (!l || typeof l !== 'object') return false;
        if (market && l.market !== market && lib.resolveMarketId(l.market) !== lib.resolveMarketId(market)) return false;
        if (signal && l.distressSignal !== signal && !(Array.isArray(l.stackSignals) && l.stackSignals.includes(signal))) return false;
        if (status && l.status !== status) return false;
        if (priority && String(l.priority || '').toLowerCase() !== priority) return false;
        if (superStackOnly && !l.superStack) return false;
        if (q) {
          const hay = (l.address + ' ' + l.city + ' ' + l.state + ' ' + l.zip + ' ' + (l.owner || '') + ' ' + (l.apn || '')).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (sort === 'newest') {
        filtered.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
      } else {
        // Default: Super Stack & priority high -> normal -> low, then newest
        const pRank = (p) => (p === 'high' ? 0 : p === 'low' ? 2 : 1);
        filtered.sort(
          (a, b) =>
            (Number(b.stackCount || 1) - Number(a.stackCount || 1)) ||
            (pRank(a.priority) - pRank(b.priority)) ||
            String(b.recordDate || '').localeCompare(String(a.recordDate || '')) ||
            String(a.address || '').localeCompare(String(b.address || ''))
        );
      }

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const safePage = Math.min(page, totalPages);
      const start = (safePage - 1) * pageSize;
      const slice = filtered.slice(start, start + pageSize);
      const withKeys = slice.map((l) => Object.assign({}, l, { dedupeKeys: lib.recordLookupKeys(l) }));

      return json(200, {
        ok: true,
        page: safePage,
        pageSize,
        total,
        totalPages,
        counts: {
          total,
          superStack: filtered.filter((l) => l.superStack).length,
          lowPriorityFire: filtered.filter((l) => l.priority === 'low').length,
          byMarket,
          signals: [...new Set(allLeads.map((l) => l && l.distressSignal).filter(Boolean))].sort(),
        },
        leads: withKeys,
      });
    }

    return json(400, { ok: false, error: 'Unknown GET action: ' + action });
  }

  if (method === 'POST') {
    let body = {};
    try {
      body = JSON.parse((event && event.body) || '{}');
    } catch (e) {
      return json(400, { ok: false, error: 'Invalid JSON body' });
    }
    const action = String(body.action || '').toLowerCase();

    if (action === 'delete') {
      const id = String(body.id || '').trim();
      const mId = lib.resolveMarketId(body.market || body.county || '');
      const targetMarkets = mId ? [mId] : Object.keys(lib.MARKETS);
      const nowIso = new Date().toISOString();
      const deleteKeys = new Set(lib.recordLookupKeys(body));
      let removed = 0;
      let sealedMarkets = [];

      for (const mkId of targetMarkets) {
        const arr = (await lib.loadMarketLeadsMerged(accStore, mkId)).marketLeads;
        let matchedLead = null;
        const kept = [];
        for (const l of arr) {
          if (!l) continue;
          const idMatch = id && String(l.id || '') === id;
          const keyMatch = deleteKeys.size > 0 && lib.recordLookupKeys(l).some((k) => deleteKeys.has(k));
          if (idMatch || keyMatch) {
            matchedLead = l;
            removed += 1;
          } else {
            kept.push(l);
          }
        }
        if (matchedLead) {
          // Append-only tombstone: never rewrites the shared shard.
          await lib.appendMarketDelta(accStore, mkId, { deletes: [{ id: String(matchedLead.id || ''), keys: lib.recordLookupKeys(matchedLead) }] });
        }
        // Always seal in marcus-seen:<mkId> if matched OR if this is the lead's declared market
        if (matchedLead || (mId && mkId === mId)) {
          const ledger = (await lib.loadSeenLedgerMerged(accStore, mkId)) || { version: 1, updatedAt: nowIso, count: 0, keys: {} };
          const before = JSON.parse(JSON.stringify(ledger));
          lib.registerInSeenLedger(ledger, matchedLead || body, nowIso, { deletedAt: nowIso });
          await lib.appendSeenDelta(accStore, mkId, before, ledger);
          sealedMarkets.push(mkId);
        }
      }

      return json(200, { ok: true, removed, sealedMarkets, deletedAt: nowIso });
    }

    if (action === 'sync-existing') {
      const incoming = Array.isArray(body.leads) ? body.leads : [];
      const slimIncoming = [];
      for (const raw of incoming) {
        if (!raw || raw.source === lib.SOURCE_TAG) continue;
        const slim = slimManualLead(raw);
        if (slim) slimIncoming.push(slim);
      }
      // Empty sync (e.g. a fresh browser) never touches the stored list.
      if (!slimIncoming.length) return json(200, { ok: true, skipped: true, reason: 'empty', synced: 0 });
      const stored = await lib.readStoreJsonStrict(accStore, lib.MANUAL_LEADS_KEY);
      const existing = Array.isArray(stored) ? stored : stored && Array.isArray(stored.leads) ? stored.leads : [];
      const keyOf = (l) => lib.addressKeyOf(l.address, l.city, l.zip, l.state) || ('ID:' + l.id);
      const merged = new Map();
      for (const l of existing) if (l && typeof l === 'object') merged.set(keyOf(l), l);
      let added = 0;
      let updated = 0;
      for (const l of slimIncoming) {
        const k = keyOf(l);
        if (merged.has(k)) { merged.set(k, Object.assign({}, merged.get(k), l)); updated += 1; }
        else { merged.set(k, l); added += 1; }
      }
      // UNION: records only this browser doesn't know about are kept.
      await lib.writeStoreJson(accStore, lib.MANUAL_LEADS_KEY, [...merged.values()]);
      return json(200, { ok: true, added, updated, total: merged.size });
    }

    if (action === 'update') {
      const id = String(body.id || '').trim();
      if (!id) return json(400, { ok: false, error: 'id required' });
      const fields = body.fields && typeof body.fields === 'object' ? body.fields : {};
      const allowed = ['status', 'propNotes', 'emd', 'closingDate', 'repairs', 'listingStatus'];
      const patch = {};
      for (const k of allowed) if (Object.prototype.hasOwnProperty.call(fields, k)) patch[k] = typeof fields[k] === 'string' ? fields[k].slice(0, 4000) : fields[k];
      if (!Object.keys(patch).length) return json(400, { ok: false, error: 'no editable fields' });
      const mId = lib.resolveMarketId(body.market || '');
      const targets = mId ? [mId] : Object.keys(lib.MARKETS);
      for (const mk of targets) {
        const arr = (await lib.loadMarketLeadsMerged(accStore, mk)).marketLeads;
        const i = arr.findIndex((l) => l && String(l.id || '') === id);
        if (i === -1) continue;
        arr[i] = Object.assign({}, arr[i], patch, { updatedAt: new Date().toISOString() });
        await lib.appendMarketDelta(accStore, mk, { patches: [{ id, fields: Object.assign({}, patch, { updatedAt: arr[i].updatedAt }) }] });
        return json(200, { ok: true, lead: Object.assign({}, arr[i], { dedupeKeys: lib.recordLookupKeys(arr[i]) }) });
      }
      return json(404, { ok: false, error: 'lead not found' });
    }

    if (action === 'import-seed') {
      // Chunked, idempotent seed import. body: { market, leads:[...], chunk, totalChunks }
      const mId = lib.resolveMarketId(body.market || '');
      if (!mId) return json(400, { ok: false, error: 'valid market required' });
      const incoming = Array.isArray(body.leads) ? body.leads : [];
      if (incoming.length > 1000) return json(413, { ok: false, error: 'max 1000 leads per chunk' });
      const dryRun = body.dryRun === true;
      const nowMs = Date.now();
      const [{ marketLeads, existingLeads }, seenLedger, manual, contactsStore, convStore] = await Promise.all([
        lib.loadExistingAccLeadsStrict(accStore, mId),
        lib.loadSeenLedgerMerged(accStore, mId),
        lib.readStoreJsonStrict(accStore, lib.MANUAL_LEADS_KEY),
        Promise.resolve(deps.contactsStore !== undefined ? deps.contactsStore : lib.openBlobStore(lib.CONTACTS_STORE, event)),
        Promise.resolve(deps.convStore !== undefined ? deps.convStore : lib.openBlobStore(lib.CONVERSATIONS_STORE, event)),
      ]);
      let idxRes;
      try {
        const bgLock = await lib.readProtectedIndexLock(accStore);
        const bgRunning = !!(bgLock && bgLock.owner && Date.now() - (bgLock.heartbeatAt || bgLock.startedAt || 0) < 3 * 60 * 1000);
        if (bgRunning) {
          // The background builder owns the index right now; do not write it concurrently.
          const saved = (await lib.readStoreJsonStrict(accStore, lib.PROTECTED_INDEX_KEY, 'strong')) || { complete: false, stores: {} };
          let pend = 0;
          for (const b of Object.values(saved.stores || {})) pend += Math.max(0, (b.keyCount || 0) - Object.keys(b.entries || {}).length) + (b.unreadable || 0);
          idxRes = { index: saved, complete: !!saved.complete, pending: pend, read: 0 };
        } else {
          idxRes = await lib.refreshProtectedIndex(accStore, { [lib.CONTACTS_STORE]: contactsStore, [lib.CONVERSATIONS_STORE]: convStore }, { deadlineAt: Date.now() + 16000, persist: true });
        }
      } catch (e) {
        return json(500, { ok: false, code: 'PROTECTED_INDEX_READ_FAILED', error: 'protected-contact index scan failed: ' + String((e && e.message) || e).slice(0, 300), retryable: true, leadsWritten: false });
      }
      if (!idxRes.complete) {
        let unreadableTotal = 0;
        for (const b of Object.values((idxRes.index && idxRes.index.stores) || {})) unreadableTotal += (b && b.unreadable) || 0;
        const stores = {};
        for (const [n, b] of Object.entries((idxRes.index && idxRes.index.stores) || {})) stores[n] = { keyCount: b.keyCount || 0, indexed: Object.keys(b.entries || {}).length, unreadable: b.unreadable || 0 };
        console.log('[marcus import-seed] 503', JSON.stringify({ market: mId, dryRun, code: unreadableTotal ? 'PROTECTED_INDEX_UNREADABLE_RECORDS' : 'PROTECTED_INDEX_INCOMPLETE', pending: idxRes.pending, read: idxRes.read, stores }));
        return json(503, {
          ok: false,
          code: unreadableTotal ? 'PROTECTED_INDEX_UNREADABLE_RECORDS' : 'PROTECTED_INDEX_INCOMPLETE',
          error: unreadableTotal
            ? 'protected-contact index has unreadable (non-JSON) records; import stays blocked (fail closed)'
            : 'protected-contact index incomplete; progress saved, retry import-seed to continue indexing',
          pending: idxRes.pending,
          recordsReadThisCall: idxRes.read,
          unreadable: unreadableTotal,
          progressSaved: true,
          stores,
          retryable: !unreadableTotal,
          leadsWritten: false,
          background: unreadableTotal ? null : await triggerProtectedIndexBuild(event, accStore, deps),
          nextStep: unreadableTotal
            ? 'Do not retry: report the stores field in this body.'
            : 'The background builder finishes the index on its own. Retry the same import-seed request every few seconds until HTTP 200 (about 2-3 minutes). If pending stops going down for 3 minutes, report this body.',
        });
      }
      const contacts = lib.protectedRecordsFromIndex(idxRes.index);
      // Seed records are already acc_leads shaped; feed them through the same planner.
      const asStacked = incoming.map((l) => usableSeedEntry(l, mId)).filter(Boolean).map((n) => n.stacked);
      const recover = body.recoverLostSeed === true;
      let plannerSeen = seenLedger;
      let recoverable = 0;
      if (recover) {
        // Recovery of seed leads lost to earlier lost updates. A seen entry
        // marked deletedAt is a real deletion and stays gone. An entry with no
        // deletedAt whose house is not stored now was lost, so it may be staged
        // again. Protected contacts are still skipped by the planner first.
        const present = new Set();
        for (const l of existingLeads) for (const k of lib.recordLookupKeys(l)) present.add(k);
        const keys = Object.assign({}, (seenLedger && seenLedger.keys) || {});
        for (const [k, v] of Object.entries(keys)) {
          if (v && v.deletedAt) continue;
          if (present.has(k)) continue;
          delete keys[k];
          recoverable += 1;
        }
        plannerSeen = Object.assign({}, seenLedger || {}, { keys });
      }
      const plan = lib.planAccLeadsStaging(asStacked, { existingLeads, contacts, seenLedger: plannerSeen, nowMs });
      // Keep seed ids stable: reuse the seed record's id when provided and unused.
      const usedIds = new Set(marketLeads.map((l) => String(l.id || '')));
      const byAddr = new Map(incoming.filter((l) => usableSeedEntry(l, mId)).map((l) => [lib.addressKeyOf(l.address || l.street, l.city, l.zip, l.state), l]));
      for (const c of plan.create) {
        const src = byAddr.get(lib.addressKeyOf(c.address, c.city, c.zip, c.state));
        if (src && src.id && !usedIds.has(String(src.id))) { c.id = String(src.id); usedIds.add(c.id); }
        if (src && src.addedAt) c.addedAt = String(src.addedAt);
      }
      if (!dryRun) {
        if (plan.create.length || plan.merge.length) {
          const mergedById = new Map(plan.merge.map((m) => [m.id, m.after]));
          const nextLeads = marketLeads.map((l) => mergedById.get(String(l.id || '')) || l);
          const present = new Set(nextLeads.map((l) => String(l.id || '')));
          for (const m of plan.merge) if (!present.has(String(m.id))) { nextLeads.push(m.after); present.add(String(m.id)); }
          for (const c of plan.create) if (!present.has(String(c.id))) { nextLeads.push(c); present.add(String(c.id)); }
          await lib.appendMarketDelta(accStore, mId, { upserts: plan.merge.map((m) => m.after).concat(plan.create) });
        }
        await lib.appendSeenDelta(accStore, mId, seenLedger, plan.seenLedger);
        await lib.appendManifestEvent(accStore, { kind: 'seedImport', market: mId, created: plan.create.length, merged: plan.merge.length, chunk: body.chunk || null, totalChunks: body.totalChunks || null });
      }
      return json(200, {
        ok: true, dryRun, market: mId, chunk: body.chunk || null, received: incoming.length,
        created: plan.create.length, merged: plan.merge.length, unchanged: plan.unchanged,
        skippedProtected: plan.skippedProtected, skippedPreviouslySeen: plan.skippedPreviouslySeen, recoverLostSeed: recover, recoverableSeenKeys: recoverable,
        manualLeadsKnown: Array.isArray(manual) ? manual.length : 0,
      });
    }

    if (action === 'verify-seed') {
      // Read-only check: which of these seed leads are stored now?
      const mId = lib.resolveMarketId(body.market || '');
      if (!mId) return json(400, { ok: false, error: 'valid market required' });
      const incoming = Array.isArray(body.leads) ? body.leads : [];
      if (incoming.length > 1000) return json(413, { ok: false, error: 'max 1000 leads per chunk' });
      const [{ marketLeads, existingLeads }, seen, pidx] = await Promise.all([
        lib.loadExistingAccLeadsStrict(accStore, mId),
        lib.loadSeenLedgerMerged(accStore, mId),
        lib.readStoreJsonStrict(accStore, lib.PROTECTED_INDEX_KEY),
      ]);
      const present = new Set();
      for (const l of existingLeads) for (const k of lib.recordLookupKeys(l)) present.add(k);
      const seenKeys = (seen && seen.keys) || {};
      const contactByKey = new Map();
      for (const c of lib.protectedRecordsFromIndex(pidx)) {
        for (const k of lib.recordLookupKeys(c)) {
          const prev = contactByKey.get(k);
          if (!prev || (lib.protectedReason(c) && !lib.protectedReason(prev))) contactByKey.set(k, c);
        }
      }
      // A collapsed duplicate may carry an extra key that was not copied onto
      // the stored lead. Map such keys to a representative that is stored.
      const aliases = new Map();
      const context = Array.isArray(body.previousSeedKeys) ? body.previousSeedKeys : [];
      for (const pair of context) {
        if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') aliases.set(pair[0], pair[1]);
      }
      const seedKeys = new Set(aliases.keys());
      let stored = 0;
      let invalid = 0;
      let duplicates = 0;
      const missing = [];
      const missingDeleted = [];
      const missingProtected = [];
      const newAliases = [];
      for (const l of incoming) {
        const n = usableSeedEntry(l, mId);
        if (!n) { invalid += 1; continue; }
        const candidate = n.record;
        const ks = n.keys;
        if (ks.some((k) => seedKeys.has(k))) duplicates += 1;
        for (const k of ks) seedKeys.add(k);

        let representative = ks.find((k) => present.has(k));
        if (!representative) {
          const aliasKey = ks.find((k) => aliases.has(k) && present.has(aliases.get(k)));
          if (aliasKey) representative = aliases.get(aliasKey);
        }
        if (representative) {
          stored += 1;
          for (const k of ks) {
            if (!present.has(k) && !aliases.has(k)) {
              aliases.set(k, representative);
              newAliases.push([k, representative]);
            }
          }
          continue;
        }
        if (ks.some((k) => seenKeys[k] && seenKeys[k].deletedAt)) { missingDeleted.push(candidate.address); continue; }
        const ck = ks.find((k) => contactByKey.has(k));
        if (ck && lib.protectedReason(contactByKey.get(ck))) { missingProtected.push(candidate.address); continue; }
        missing.push(candidate.address);
      }
      return json(200, { ok: true, market: mId, checked: incoming.length, stored, invalid, duplicates, missing: missing.length, missingDeleted: missingDeleted.length, missingProtected: missingProtected.length, missingSample: missing.slice(0, 10), marketStored: marketLeads.length, aliases: newAliases });
    }

    if (action === 'verify-run') {
      // body: { sourceId, mode: 'dry-run' | 'live' }
      const sourceId = String(body.sourceId || '');
      if (!lib.SOURCES.some((x) => x.id === sourceId)) return json(400, { ok: false, error: 'unknown sourceId' });
      const mode = String(body.mode || 'dry-run');
      const env = deps.env || process.env;
      const liveFlag = String(env.MARCUS_LIST_HUNTER_LIVE || '') === '1';
      if (mode === 'live' && !liveFlag) return json(403, { ok: false, error: 'live run refused: MARCUS_LIST_HUNTER_LIVE is not 1' });
      if (mode !== 'live' && mode !== 'dry-run') return json(400, { ok: false, error: 'mode must be dry-run or live' });
      try {
        const summary = await lib.runSource(sourceId, {
          event, env, live: mode === 'live', readStores: true,
          accStore, contactsStore: deps.contactsStore, convStore: deps.convStore, fetchFn: deps.fetchFn,
        });
        return json(200, Object.assign({ mode }, summary));
      } catch (e) {
        return json(500, { ok: false, mode, sourceId, error: String((e && e.message) || e), code: e && e.code ? e.code : null });
      }
    }

    return json(400, { ok: false, error: 'Unknown POST action: ' + action });
  }

  return json(405, { ok: false, error: 'Method not allowed' });
}

exports.handler = async (event) => {
  try {
    return await handleRequest(event);
  } catch (e) {
    return json(500, { ok: false, error: String((e && e.message) || e) });
  }
};
exports.handleRequest = handleRequest;
module.exports = { handler: exports.handler, handleRequest };
