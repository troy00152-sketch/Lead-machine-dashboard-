// netlify/functions/rentcast-listing.js
// Listing lookup proxy — DISABLED (Troy, Dec 11, 2026, 11:33 PM ET:
// "turn RentCast OFF completely" after RentCast emailed 100% of the
// Nov 17–Dec 17 API allowance used, overage next).
//
// Kill switch: this handler returns 503 RENTCAST_DISABLED immediately,
// before reading any key, address, or network — cached pages still
// calling this endpoint cannot reach RentCast and cannot bill overage.
// The RENTCAST_API_KEY env var is intentionally left in Netlify
// untouched (Troy may cancel the account himself); it is never read
// or exposed here. Re-enabling requires a deliberate code change and
// Troy's approval — there is no upstream call path left in this file.

exports.handler = async () => {
  return {
    statusCode: 503,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ error: 'RENTCAST_DISABLED', disabled: true })
  };
};
