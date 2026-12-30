'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const legal = require(path.join(ROOT, 'netlify/functions/cc-county-legal.js'));

test('p0-21: cc-county-legal resolves Chocowinity/Beaufort via fast NCPTS without hitting degraded NC OneMap', async () => {
  const calls = [];
  const mockFetch = async (url, opts) => {
    calls.push({ url, tenant: opts && opts.headers && opts.headers['X-Tenant'] });
    if (String(url).includes('SimpleParcelSearch')) {
      return {
        ok: true,
        json: async () => ({
          totalCount: 1,
          results: [{
            id: '12083',
            formattedPin: '5654-54-8024.001',
            propertyAddress1: '1310 TAYLOR RD',
            propertyDescription: 'DW/MH ON LEASED LAND',
            owners: [{ completeName: 'CANNON, SHIRLEY' }],
            totalPropertyValue: 95690,
          }],
        }),
      };
    }
    if (String(url).includes('getParcelDetails')) {
      return {
        ok: true,
        json: async () => ({
          formattedPin: '5654-54-8024.001',
          propertyDescription: 'DW/MH ON LEASED LAND',
          primaryOwnerName: 'CANNON, SHIRLEY',
          propertyAddress: '1310 TAYLOR RD',
          city: 'Chocowinity',
          zipCode: '27817',
          totalPropertyValue: 95690,
        }),
      };
    }
    throw new Error('Unexpected fallback fetch to ' + url);
  };
  const out = await legal.lookup({ street: '1310 Taylor Rd', city: 'Chocowinity', state: 'NC', zip: '27817' }, mockFetch);
  assert.equal(out.found, true);
  assert.equal(out.apn, '5654-54-8024.001');
  assert.equal(out.legal, 'DW/MH ON LEASED LAND');
  assert.equal(out.county, 'Beaufort County, NC');
  assert.equal(calls.every(c => c.url.includes('lrcpwa.ncptscloud.com') && c.tenant === 'Beaufort'), true);
});

test('p0-21: index.html re-renders main subject card after compMergePayloadSubject merges APN/legal', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.equal(html.includes("compMergePayloadSubject(addr, d)){ const _mp=(compDetailData&&compDetailData.property)||null; if(_mp && typeof renderCompSubjectCard==='function') renderCompSubjectCard(_mp, addr"), true);
  assert.equal(html.includes('if(!sa) return false;'), true);
});

test('p0-21: two NCPTS parcels at one address are ambiguous, never the first one', async () => {
  const row = (id, pin, legal, owner) => ({ id, formattedPin: pin, propertyAddress1: '1310 TAYLOR RD', propertyDescription: legal, owners: [{ completeName: owner }] });
  const mockFetch = async (url) => {
    if (!String(url).includes('SimpleParcelSearch')) throw new Error('unexpected ' + url);
    return { ok: true, json: async () => ({ results: [row('1', '5654-54-8024.001', 'DW/MH ON LEASED LAND', 'A'), row('2', '5654-54-8024', 'LOT #5 DUNBAR FARM S/D', 'B')] }) };
  };
  const out = await legal.lookup({ street: '1310 Taylor Rd', city: 'Chocowinity', state: 'NC', zip: '27817' }, mockFetch);
  assert.equal(out.found, false);
  assert.equal(out.ambiguous, 2);
  assert.equal(out.apn, null);
  assert.equal(out.owner, null);
});
