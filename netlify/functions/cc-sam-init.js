// netlify/functions/cc-sam-init.js
// Conversation-initiation webhook for Sam (ElevenLabs ElevenAgents).
// ElevenLabs POSTs here at conversation start for inbound telephony
// (Twilio / Exotel / SIP trunk) and applies the returned JSON as
// dynamic variables — Sam greets a known seller by name and already
// knows the property address instead of re-asking for it.
//
// Configure in the ElevenLabs dashboard: Agents -> Sam -> Security
// tab -> enable "Fetch initiation client data from a webhook", URL =
// https://leadmachineapp.com/.netlify/functions/cc-sam-init, and set
// the custom header x-sam-init-secret to the SAM_INIT_SECRET value
// (Netlify env). gate.ts bypasses this path (same as the Telnyx
// webhooks) — ElevenLabs posts with no dashboard cookie.
//
// Request (ElevenLabs initiation payload): caller_id, called_number,
// call_sid (names vary by channel — read defensively). Response:
// {type: 'conversation_initiation_client_data', user_id, dynamic_variables}.
// user_id is the thread key — the post-call webhook (cc-sam-webhook)
// matches the transcript back to the same thread with it.
//
// Lookup errors return empty variables with 200 — Sam still talks,
// he just asks for the address. AUTH is the one exception (Dec 21,
// 2026 fail-safe): SAM_INIT_SECRET unset or a wrong header fails
// CLOSED with no seller data at all, same posture as cc-sam-tools /
// cc-sam-number-import. The old pilot posture (secret unset =
// unauthenticated name/address lookup for any caller_id posted)
// leaked seller context to anyone who found the URL. DEPLOY GATE:
// SAM_INIT_SECRET must be set in Netlify AND the same value in the
// ElevenLabs initiation-webhook header before this ships, or Sam
// starts every call with no context (ElevenLabs' handling of the
// 503 is external and unverified locally — no live call was made).
'use strict';

const store = require('./cc-sam-store');

function firstString(body, names) {
  for (const n of names) {
    const v = body && body[n];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (v && typeof v === 'object' && typeof v.number === 'string' && v.number.trim()) return v.number.trim();
  }
  return '';
}

function callerKey(callerId) {
  try {
    return store.phoneKey(callerId || '');
  } catch (e) {
    return '';
  }
}

function fullAddress(enr) {
  if (!enr) return '';
  const parts = [enr.address1 || '', enr.city || '', enr.state || '', enr.postalCode || '']
    .map((s) => String(s || '').trim())
    .filter(Boolean);
  return parts.join(', ');
}

function marketOf(thread, enr) {
  if (thread && thread.market) return String(thread.market);
  if (enr && Array.isArray(enr.tags)) {
    if (enr.tags.includes('carolina sms') || enr.tags.includes('carolina')) return 'carolina';
    if (enr.tags.includes('indianapolis sms')) return 'indianapolis';
    if (enr.tags.includes('kansas city sms')) return 'kansas city';
    if (enr.tags.includes('cleveland sms')) return 'cleveland';
    if (enr.tags.includes('florida sms')) return 'florida';
    if (enr.tags.includes('dayton sms')) return 'dayton';
  }
  return 'carolina';
}

function isSealed(thread, enr) {
  const recs = [thread, enr].filter(Boolean);
  return recs.some((r) =>
    r.dnd === true ||
    !!r.sealedAt ||
    (Array.isArray(r.tags) && r.tags.includes('dnc')) ||
    !!(r.dndChannels && r.dndChannels.call));
}

function respond(statusCode, obj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(obj),
  };
}

exports.handler = async (event) => {
  try {
    const secret = String(process.env.SAM_INIT_SECRET || '');
    if (!secret) {
      console.error('[cc-sam-init] SAM_INIT_SECRET unset — refusing initiation lookup (fail closed)');
      return respond(503, { error: 'Sam initiation is not configured (SAM_INIT_SECRET missing)' });
    }
    const got = String((event.headers && (event.headers['x-sam-init-secret'] || event.headers['X-Sam-Init-Secret'])) || '');
    if (got !== secret) return respond(401, { error: 'unauthorized' });
    let body = {};
    try {
      body = event.body ? JSON.parse(event.body) : {};
    } catch (e) {
      body = {};
    }
    const callerId = firstString(body, ['caller_id', 'callerId', 'system__caller_id', 'from', 'phone']);
    const calledNumber = firstString(body, ['called_number', 'calledNumber', 'system__called_number', 'to', 'dialed_number']);
    const key = callerKey(callerId);
    const vars = {
      seller_name: '',
      property_address: '',
      market: 'carolina',
      seller_phone: callerId || '',
      dialed_number: calledNumber || '',
      do_not_contact: '',
    };
    let userId = key || callerId || '';
    if (key) {
      try {
        const thread = await store.loadThread(key, event);
        const enr = await store.loadEnrollment(key, event);
        if (isSealed(thread, enr)) {
          // STOP/DND preserved into the voice surface: a sealed
          // caller is never greeted by name/address, and the agent
          // gets an explicit do_not_contact flag (prompt-side use
          // is external — see deploy gate in the header).
          vars.do_not_contact = 'true';
          vars.seller_phone = '';
          return respond(200, {
            type: 'conversation_initiation_client_data',
            user_id: (thread && thread.key) || userId,
            dynamic_variables: vars,
          });
        }
        if (thread && thread.name) vars.seller_name = String(thread.name);
        if (!vars.seller_name && enr && (enr.name || enr.firstName)) {
          vars.seller_name = String(enr.name || enr.firstName);
        }
        const addr = fullAddress(enr);
        if (addr) vars.property_address = addr;
        vars.market = marketOf(thread, enr);
        if (thread && thread.key) userId = thread.key;
      } catch (e) {
        console.error('[cc-sam-init] lookup failed for ' + key + ':', (e && e.message) || e);
      }
    }
    return respond(200, {
      type: 'conversation_initiation_client_data',
      user_id: userId,
      dynamic_variables: vars,
    });
  } catch (e) {
    console.error('[cc-sam-init]', e);
    return respond(200, {
      type: 'conversation_initiation_client_data',
      user_id: '',
      dynamic_variables: { seller_name: '', property_address: '', market: 'carolina', seller_phone: '', dialed_number: '' },
    });
  }
};

// Test hooks (not part of the deployed surface).
exports._test = {
  callerKey,
  fullAddress,
  marketOf,
  isSealed,
};
