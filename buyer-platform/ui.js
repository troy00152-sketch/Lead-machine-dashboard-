'use strict';
// Connected UI: all results from DB interface -> buyer-platform/engagement.
// No hardcoded results. Sending disabled.
(function(){
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function property(){return{zip:$('pzip').value,city:$('pcity').value,county:$('pcounty').value,
 state:$('pstate').value,price:Number($('price').value),beds:Number($('beds').value),
 baths:Number($('baths').value),type:$('ptype').value};}
function card(p,extra){return `<div class="card" data-id="${esc(p.canonicalId)}"><b>${esc(p.canonicalId)}</b>
 status ${esc(p.status)} consent ${esc(p.consent)} eligible ${DB.eligible(p.canonicalId)} ${extra||''}
 <button data-profile="${esc(p.canonicalId)}">Profile</button></div>`;}
function renderProfile(id){const p=DB.profile(id);if(!p){$('profile').innerHTML='Not found';return;}
 const s=DB.score(p,property());
 $('profile').innerHTML=card(p)+`<pre>${esc(JSON.stringify({purchaseHistory:p.purchaseHistory||[],
  criteria:p.criteria||{},verification:p.verification||{},activity:p.activity||{},
  consentRecord:DB.consentOf(id),score:s},null,2))}</pre>`;}
function bindProfiles(el){el.querySelectorAll('[data-profile]').forEach(b=>b.onclick=()=>renderProfile(b.dataset.profile));}
function renderAnalytics(){$('analytics').innerHTML='<pre>'+esc(JSON.stringify(
 {analytics:DB.analytics(),events:DB.engagement()},null,2))+'</pre>';}
$('search').onclick=()=>{const q={zip:$('zip').value||undefined,city:$('city').value||undefined,
 county:$('county').value||undefined,state:$('state').value||undefined};
 const rows=DB.search(q);
 $('results').innerHTML=rows.map(p=>card(p)).join('')||'No matches';bindProfiles($('results'));};
$('match').onclick=()=>{const prop=property();const ranked=DB.match(prop);
 $('ranked').innerHTML=ranked.map(r=>{const p=DB.profile(r.canonicalId);
  return card(p,`score ${r.score} confidence ${r.confidence} reasons ${esc(r.reasons.join(', '))}`);}).join('')||'No matches';
 bindProfiles($('ranked'));
 const d=DB.distribution(prop);
 $('distribution').innerHTML=`Eligible ranked: ${d.ranked.map(r=>esc(r.canonicalId)).join(', ')||'none'}
  · excluded ${d.excluded} · send=${d.send} · gate ${esc(d.gate)} · Sending DISABLED`;};
renderAnalytics();
if(typeof PLATFORM!=='undefined'&&$('intel'))$('intel').innerHTML='<pre>'+esc(JSON.stringify({market:PLATFORM.market(),quality:PLATFORM.quality(),coverage:PLATFORM.coverage(),importManifest:PLATFORM.importManifest(),sending:PLATFORM.sending},null,2))+'</pre>';
})();
