// netlify/functions/cc-sam-number-import.js
// Guarded admin: import SIP-trunk numbers into ElevenLabs and assign
// them to Sam, mirroring the existing Sam numbers exactly (inbound
// digest auth from env, media allowed, outbound sip.telnyx.com TLS).
// Exists because the SIP digest password lives only in Netlify env
// (SAM_SIP_AUTH_USER / SAM_SIP_AUTH_PASS) and cannot be copied
// between dashboards — the import must happen server-side.
//
// Auth: header x-sam-init-secret must equal SAM_INIT_SECRET (same
// secret as cc-sam-init) — FAIL CLOSED: unset secret = 503, wrong
// secret = 401. gate.ts bypasses this path; this check is the gate.
// Body: { numbers: ["+12058209612", ...] } (E.164, max 10).
// Idempotent: existing numbers are skipped (agent assignment is
// repaired via PATCH if missing). Secrets are never logged/returned.
'use strict';

const crypto = require('crypto');

const API = 'https://api.elevenlabs.io/v1/convai/phone-numbers';
const SAM_AGENT_ID = 'agent_7701m8dnprvpe77rf8dee90z2q07';

let fetchImpl = null;
function doFetch(url, opts) {
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!f) throw new Error('fetch is not available in this runtime');
  return f(url, opts);
}

function respond(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(obj),
  };
}

function secretOk(event) {
  const secret = String(process.env.SAM_INIT_SECRET || '');
  if (!secret) return 'unset';
  const got = String(
    (event.headers && (event.headers['x-sam-init-secret'] || event.headers['X-Sam-Init-Secret'])) || ''
  );
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function agentId() {
  return String(process.env.SAM_AGENT_ID || process.env.ELEVENLABS_SAM_AGENT_ID || SAM_AGENT_ID).trim() || SAM_AGENT_ID;
}

function labelFor(number) {
  return 'Birmingham ' + number.slice(-4) + ' — Sam inbound';
}

// Payload mirrors the live Sam numbers read back from the API:
// inbound allowed_addresses 0.0.0.0/0, media allowed, digest creds;
// outbound sip.telnyx.com / tls / media allowed, no outbound creds.
function importPayload(number, cfg) {
  return {
    provider: 'sip_trunk',
    phone_number: number,
    label: labelFor(number),
    supports_inbound: true,
    supports_outbound: true,
    agent_id: cfg.agentId,
    inbound_trunk_config: {
      allowed_addresses: ['0.0.0.0/0'],
      media_encryption: 'allowed',
      credentials: { username: cfg.sipUser, password: cfg.sipPass },
    },
    outbound_trunk_config: {
      address: 'sip.telnyx.com',
      transport: 'tls',
      media_encryption: 'allowed',
    },
  };
}

async function api(method, url, apiKey, body) {
  const res = await doFetch(url, {
    method,
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (e) { data = null; }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, data };
}

function summarize(entry, agent) {
  if (!entry) return null;
  return {
    phone_number: entry.phone_number || null,
    label: entry.label || null,
    phone_number_id: entry.phone_number_id || null,
    provider: entry.provider || null,
    assigned_agent_id: (entry.assigned_agent && entry.assigned_agent.agent_id) || null,
    assigned_to_sam: !!(entry.assigned_agent && entry.assigned_agent.agent_id === agent),
    inbound_auth_username: (entry.inbound_trunk && entry.inbound_trunk.username) || null,
    inbound_has_auth: !!(entry.inbound_trunk && entry.inbound_trunk.has_auth_credentials),
    inbound_media_encryption: (entry.inbound_trunk && entry.inbound_trunk.media_encryption) || null,
    outbound_address: (entry.outbound_trunk && entry.outbound_trunk.address) || null,
    outbound_transport: (entry.outbound_trunk && entry.outbound_trunk.transport) || null,
  };
}

exports.handler = async (event) => {
  const auth = secretOk(event);
  if (auth === 'unset') return respond(503, { error: 'SAM_INIT_SECRET is not configured' });
  if (!auth) return respond(401, { error: 'unauthorized' });
  if (event.httpMethod !== 'POST') return respond(405, { error: 'POST only' });

  const apiKey = String(process.env.ELEVENLABS_API_KEY || '');
  const sipUser = String(process.env.SAM_SIP_AUTH_USER || '');
  const sipPass = String(process.env.SAM_SIP_AUTH_PASS || '');
  const missing = [];
  if (!apiKey) missing.push('ELEVENLABS_API_KEY');
  if (!sipUser) missing.push('SAM_SIP_AUTH_USER');
  if (!sipPass) missing.push('SAM_SIP_AUTH_PASS');
  if (missing.length) return respond(503, { error: 'missing env: ' + missing.join(', ') });

  let body = {};
  try { body = event.body ? JSON.parse(event.body) : {}; } catch (e) { body = {}; }
  const numbers = Array.isArray(body.numbers) ? body.numbers.map(String) : [];
  if (!numbers.length || numbers.length > 10) return respond(400, { error: 'numbers: 1-10 E.164 numbers required' });
  for (const n of numbers) {
    if (!/^\+1\d{10}$/.test(n)) return respond(400, { error: 'not E.164 US number: ' + n });
  }

  const cfg = { agentId: agentId(), sipUser, sipPass };
  try {
    const list1 = await api('GET', API, apiKey);
    if (!list1.ok) return respond(502, { error: 'ElevenLabs list failed', status: list1.status });
    const existing = new Map();
    for (const e of Array.isArray(list1.data) ? list1.data : []) {
      if (e && e.phone_number) existing.set(e.phone_number, e);
    }

    const results = [];
    for (const number of numbers) {
      const found = existing.get(number);
      if (found) {
        let action = 'already-imported';
        if (!found.assigned_agent || found.assigned_agent.agent_id !== cfg.agentId) {
          const patch = await api('PATCH', API + '/' + encodeURIComponent(found.phone_number_id), apiKey, { agent_id: cfg.agentId });
          action = patch.ok ? 'already-imported, agent assigned' : 'already-imported, agent assign FAILED ' + patch.status;
        }
        results.push({ number, action, phone_number_id: found.phone_number_id || null });
        continue;
      }
      const created = await api('POST', API, apiKey, importPayload(number, cfg));
      if (!created.ok) {
        // Error body may echo request fields — return status + a
        // scrubbed detail only, never credentials.
        let detail = '';
        try {
          detail = JSON.stringify(created.data || {}).replaceAll(sipPass, '<redacted>').slice(0, 300);
        } catch (e) { detail = ''; }
        results.push({ number, action: 'import FAILED', status: created.status, detail });
        continue;
      }
      const id = (created.data && (created.data.phone_number_id || created.data.id)) || null;
      results.push({ number, action: 'imported', phone_number_id: id });
    }

    const list2 = await api('GET', API, apiKey);
    const after = new Map();
    for (const e of Array.isArray(list2.data) ? list2.data : []) {
      if (e && e.phone_number) after.set(e.phone_number, e);
    }
    const verification = numbers.map((n) => summarize(after.get(n), cfg.agentId));
    const allOk = verification.every((v) => v && v.assigned_to_sam && v.inbound_has_auth);
    return respond(allOk ? 200 : 502, { ok: allOk, results, verification });
  } catch (e) {
    console.error('[cc-sam-number-import]', (e && e.message) || e);
    return respond(502, { error: 'import failed: ' + String((e && e.message) || e).slice(0, 200) });
  }
};

exports._test = {
  importPayload,
  labelFor,
  secretOk,
  summarize,
  setFetch: (f) => { fetchImpl = f; },
};
