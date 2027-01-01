'use strict';
/* Premium UI layer only. All data/logic from PLATFORM/DB interfaces.
   Synthetic seed labeled; sending disabled; no fabricated stats. */
(function(){
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n||0).toLocaleString('en-US');
const money=n=>Number.isFinite(n)?'$'+fmt(n):'Unknown';
const NAV=[['overview','◈','Overview'],['search','⌕','Buyer Search'],['database','▦','Buyer Database'],['hunter','⌖','National Buyer Hunter'],['vault','⬣','Staging Vault'],['profiles','◉','Buyer Profiles'],['matching','◎','Property Matching'],['ranked','≣','Ranked Buyers'],['distribution','➤','Deal Distribution'],['engagement','↗','Engagement'],['market','⬢','Market Intelligence'],['analytics','▥','Analytics'],['quality','✓','Data Quality'],['settings','⚙','Settings']];
const TITLES={overview:'Buyer Intelligence Overview',search:'Nationwide Buyer Search',database:'Buyer Database',hunter:'National Buyer Hunter',vault:'National Staging Vault',profiles:'Buyer Profile',matching:'Property Matching',ranked:'Ranked Buyers',distribution:'Deal Distribution',engagement:'Engagement',market:'Market Intelligence',analytics:'Analytics',quality:'Data Quality & Coverage',settings:'Settings'};
function show(view){
 document.querySelectorAll&&document.querySelectorAll('.view').forEach(v=>v.classList.toggle('on',v.dataset.view===view));
 document.querySelectorAll&&document.querySelectorAll('#mainNav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
 if($('pageTitle'))$('pageTitle').textContent=TITLES[view]||view;
 const sb=$('sidebar');if(sb&&sb.classList)sb.classList.remove('open');
 if(typeof window!=='undefined'&&window.scrollTo)window.scrollTo(0,0);
}
function buildNav(){const nav=$('mainNav');if(!nav)return;
 nav.innerHTML=NAV.map(([v,i,l])=>`<button data-view="${v}" class="${v==='overview'?'active':''}"><span class="ico">${i}</span>${l}</button>`).join('');
 nav.querySelectorAll('button').forEach(b=>b.onclick=()=>show(b.dataset.view));
 const mb=$('menuBtn');if(mb)mb.onclick=()=>{const s=$('sidebar');if(s)s.classList.toggle('open');};
}
function property(){const v=(id,d)=>{const e=$(id);return e?e.value:d;};
 return{zip:v('pzip','32209'),city:v('pcity','Jacksonville'),county:v('pcounty','Duval'),state:v('pstate','FL'),
 price:Number(v('price',40000)),beds:Number(v('beds',3)),baths:Number(v('baths',1)),type:v('ptype','single-family')};}
function locs(p){return(p.criteria&&p.criteria.locations)||[];}
function locText(p){const l=locs(p)[0];if(!l)return'Location unknown';
 return[l.city,l.county?l.county+' County':'',l.state,l.zip].filter(Boolean).join(', ')||'Location unknown';}
function pill(text,kind){return `<span class="pill ${kind}">${esc(text)}</span>`;}
function consentPill(p){return p.consent==='proven'?pill('Consent proven','ok'):p.consent==='revoked'?pill('Consent revoked','bad'):pill('Consent unknown','warn');}
function verifyPill(p){const s=p.verification&&p.verification.status;
 return s==='verified'?pill('Verified','ok'):s==='partial'?pill('Partially verified','warn'):pill('Unverified','grey');}
function buyerCard(p,extra){
 const s=DB.score(p,property());const hist=(p.purchaseHistory||[]).length;
 return `<div class="buyer" data-id="${esc(p.canonicalId)}">
  <div style="display:flex;gap:14px;align-items:center;min-width:0"><div class="avatar">${esc(p.canonicalId.slice(3,5))}</div>
  <div><b style="color:var(--navy)">${esc(p.canonicalId)}</b> <span class="pill syn">synthetic</span><br>
  <span class="reasons">${esc(locText(p))} · ${esc(p.status)} · ${hist} purchase record${hist===1?'':'s'} · max ${money(p.criteria&&p.criteria.maxPrice)}</span><br>
  ${verifyPill(p)} ${consentPill(p)} ${DB.eligible(p.canonicalId)?pill('Distribution eligible','ok'):pill('Not eligible','grey')} ${p.dnd?pill('DND','bad'):''}
  ${extra?`<div class="reasons" style="margin-top:6px">${extra}</div>`:''}</div></div>
  <div style="display:flex;gap:14px;align-items:center"><div class="score"><b>${s.score}</b><small>match / 100</small><small>confidence ${Math.round(s.confidence*100)}%</small></div>
  <button class="btn ghost" data-profile="${esc(p.canonicalId)}">Profile</button></div></div>`;}
function bindProfiles(el){if(!el||!el.querySelectorAll)return;
 el.querySelectorAll('[data-profile]').forEach(b=>b.onclick=()=>{renderProfile(b.dataset.profile);show('profiles');});}
function bars(rows,amber){const max=Math.max(1,...rows.map(r=>r[1]));
 return rows.map(([l,v])=>`<div class="bar-row"><span>${esc(l)}</span><div class="bar${amber?' amber':''}"><i style="width:${Math.round(100*v/max)}%"></i></div><b>${esc(v)}</b></div>`).join('')||'<p class="hint">No data in synthetic seed.</p>';}
function kpi(label,num,note,chart){return `<div class="card kpi"><div class="lbl">${esc(label)}</div><div class="num">${esc(num)}</div><div class="note">${note}</div>${chart||''}</div>`;}
function spark(vals){const v=vals.map(x=>Number(x)||0);const mx=Math.max(1,...v);const pts=v.map((x,i)=>`${v.length<2?50:i*100/(v.length-1)},${36-30*x/mx}`).join(' ');
 return `<svg class="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="#22d3ee" stroke-width="2.5"/></svg>`;}
function cols(vals){const v=vals.map(x=>Number(x)||0);const mx=Math.max(1,...v);
 return `<div class="cols" aria-hidden="true">${v.map(x=>`<i style="height:${Math.max(10,Math.round(100*x/mx))}%"></i>`).join('')}</div>`;}

function renderOverview(){
 const el=$('overview');if(!el)return;
 const m=PLATFORM.market(),q=PLATFORM.quality(),a=PLATFORM.analytics(),profiles=PLATFORM.profiles();
 const live=profiles.filter(p=>p.status==='live');
 const ranked=PLATFORM.match(property());
 const verifiedPct=live.length?Math.round(100*m.verified/live.length):0;
 el.innerHTML=`
 <div class="grid g4">
  ${kpi('Canonical live IDs',fmt(PLATFORM.basis.liveIds),'Shadow basis — not yet imported live.',spark(profiles.map(p=>(p.purchaseHistory||[]).length)))}
  ${kpi('Reconciled records',fmt(PLATFORM.basis.reconciled),'Source records reconciled, zero unexplained.',cols(profiles.map(p=>(p.purchaseHistory||[]).length)))}
  ${kpi('Synthetic seed buyers',live.length+' live','Labeled test fixtures on this screen — not live buyers.',spark(live.map(p=>DB.score(p,property()).score)))}
  ${kpi('Distribution eligible',live.filter(p=>DB.eligible(p.canonicalId)).length,'Live + proven consent + not DND. Sending still disabled.',cols(live.map(p=>DB.eligible(p.canonicalId)?1:0)))}
 </div>
 <div class="grid g3" style="margin-top:16px">
  <div class="card"><h3>Verified vs unverified</h3><p class="hint">Synthetic seed, live records only.</p>
   <div class="donut" style="background:conic-gradient(var(--teal) 0 ${verifiedPct}%,rgba(148,163,184,.2) ${verifiedPct}% 100%)"><b>${verifiedPct}%</b></div>
   <p class="hint" style="text-align:center">${m.verified} verified · ${m.gaps.unverified} unverified of ${live.length} live seed buyers</p></div>
  <div class="card"><h3>Top markets</h3><p class="hint">Buyer demand locations in synthetic seed.</p>${bars(m.demandByCity)}${bars(m.demandByState)}
   <p class="hint">Coverage: ${q.coverage.statesCovered} of ${q.coverage.statesTotal} states in seed; canonical coverage unproven until import.</p></div>
  <div class="card"><h3>Purchase & activity</h3><p class="hint">Existing evidence only — inferred history is never called verified.</p>
   ${bars([['Purchase records',m.purchaseHistoryTotal],['Active ≤90 days',m.active90],['Consent proven',m.consentProven],['Engagement events',a.total]])}
   <p class="hint">Unique engaged buyers: ${a.uniqueBuyers} (synthetic events).</p></div>
 </div>
 <h2 class="sec">Matching performance — sample property</h2>
 <div class="card"><p class="hint">${esc(property().city)}, ${esc(property().state)} ${esc(property().zip)} · ${money(property().price)} · ${property().beds} bd / ${property().baths} ba · ${esc(property().type)} — ${ranked.length} ranked seed buyer(s). Open Property Matching to change the property.</p>
 ${ranked.slice(0,3).map((r,i)=>{const p=DB.profile(r.canonicalId);return buyerCard(p,`Rank #${i+1} · score ${r.score} · confidence ${Math.round(r.confidence*100)}% · ${esc(r.reasons.join(', '))}`);}).join('')||'<p class="hint">No matches.</p>'}</div>
 <h2 class="sec">Recent activity</h2><div class="card">${PLATFORM.engagement().map(e=>`<div class="bar-row"><span>${esc(e.canonicalId)}</span><span class="reasons">${esc(e.type)} (synthetic event)</span><span>${pill('seed','syn')}</span></div>`).join('')||'<p class="hint">No engagement events.</p>'}</div>`;
 bindProfiles(el);
}
function renderDatabase(){
 const el=$('database');if(!el)return;const profiles=PLATFORM.profiles();
 el.innerHTML=`<div class="card"><h3>Canonical Buyer Database</h3><p class="hint">Basis ${fmt(PLATFORM.basis.liveIds)} live IDs / ${fmt(PLATFORM.basis.reconciled)} reconciled (shadow). Rows below are the ${profiles.length} labeled synthetic seed records; tombstone/unresolved are excluded from matching and distribution.</p>
 <div class="tblwrap"><table><thead><tr><th>Canonical ID</th><th>Status</th><th>Location</th><th>Purchases</th><th>Max price</th><th>Verification</th><th>Consent</th><th></th></tr></thead><tbody>
 ${profiles.map(p=>`<tr><td><b>${esc(p.canonicalId)}</b></td><td>${esc(p.status)}</td><td>${esc(locText(p))}</td><td>${(p.purchaseHistory||[]).length}</td><td>${money(p.criteria&&p.criteria.maxPrice)}</td><td>${verifyPill(p)}</td><td>${consentPill(p)}</td><td><button class="btn ghost" data-profile="${esc(p.canonicalId)}">Profile</button></td></tr>`).join('')}
 </tbody></table></div></div>`;
 bindProfiles(el);
}
function renderProfile(id){
 const el=$('profile');if(!el)return;const p=DB.profile(id);
 if(!p){el.innerHTML='<div class="card">Buyer not found.</div>';return;}
 const s=DB.score(p,property()),sum=PLATFORM.purchaseSummary?PLATFORM.purchaseSummary(p):{},fr=PLATFORM.freshness?PLATFORM.freshness(p):{};
 const c=p.criteria||{},consent=DB.consentOf(id);
 el.innerHTML=`
 <div class="card" style="background:linear-gradient(135deg,rgba(8,47,73,.9),rgba(4,47,46,.85));color:#dbe7f5;border:0">
  <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div class="avatar" style="background:var(--teal);color:#04211c;width:56px;height:56px;font-size:16px">${esc(p.canonicalId.slice(3,5))}</div>
  <div style="flex:1;min-width:220px"><div class="eyebrow">Buyer intelligence report · synthetic</div>
  <h2 style="color:#fff;margin:4px 0;font-size:26px">${esc(p.canonicalId)}</h2>
  <div style="color:#a9c2df;font-size:13.5px">${esc(locText(p))} · status ${esc(p.status)} · contact details not in synthetic seed (never invented)</div></div>
  <div class="score"><b style="color:#fff;font-size:34px">${s.score}</b><small style="color:#a9c2df">quality / match score</small><small style="color:#a9c2df">confidence ${Math.round(s.confidence*100)}%</small></div></div>
  <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap">${verifyPill(p)}${consentPill(p)}${DB.eligible(id)?pill('Distribution eligible','ok'):pill('Not distribution eligible','grey')}${p.dnd?pill('DND','bad'):''}</div></div>
 <div class="grid g3" style="margin-top:16px">
  <div class="card"><h3>Purchase history</h3><p class="hint">Confirmed requires address + date + price + source; otherwise inferred, never verified.</p>
   ${bars([['Records',(p.purchaseHistory||[]).length],['Confirmed',sum.confirmed||0],['Inferred',sum.inferred||0]])}
   <div class="chips">${(p.purchaseHistory||[]).map(h=>`<span class="chip">${esc(h.zip||'ZIP unknown')}</span>`).join('')||'<span class="chip">No purchase records</span>'}</div></div>
  <div class="card"><h3>Buying criteria</h3>${bars([['Max price',Number.isFinite(c.maxPrice)?c.maxPrice/1000:0]])}
   <p class="reasons">Max price: <b>${money(c.maxPrice)}</b><br>Beds: ${esc(c.beds??'Unknown')} · Baths: ${esc(c.baths??'Unknown')}<br>Type: ${esc(c.type||'Unknown')}<br>Geography: ${esc(locText(p))}</p></div>
  <div class="card"><h3>Verification & freshness</h3><p class="reasons">Verification: <b>${esc((p.verification&&p.verification.status)||'unknown')}</b><br>
   Activity: ${Number.isFinite(p.activity&&p.activity.daysSinceActive)?p.activity.daysSinceActive+' days since active':'Unknown'}<br>
   Freshness: ${esc(fr.state||fr.status||'unknown')}<br>Consent record: ${esc(consent.state)}${consent.source?' · '+esc(consent.source):''}${consent.at?' · '+esc(consent.at):''}</p></div>
 </div>
 <div class="card" style="margin-top:16px"><h3>Explainable match — sample property</h3>
  <p class="reasons">${esc(property().city)}, ${esc(property().state)} ${esc(property().zip)} · ${money(property().price)} · score <b>${s.score}/100</b> · confidence ${Math.round(s.confidence*100)}%</p>
  <div class="chips">${s.reasons.map(r=>`<span class="chip">${esc(r)}</span>`).join('')||'<span class="chip">No scoring evidence</span>'}</div>
  <details style="margin-top:14px"><summary style="cursor:pointer;font-weight:700;color:#7dd3fc">Raw record (synthetic)</summary>
  <pre>${esc(JSON.stringify({purchaseHistory:p.purchaseHistory||[],criteria:c,verification:p.verification||{},activity:p.activity||{},consentRecord:consent,score:s},null,2))}</pre></details></div>`;
}
function doSearch(){
 const q={zip:($('zip')&&$('zip').value)||undefined,city:($('city')&&$('city').value)||undefined,
  county:($('county')&&$('county').value)||undefined,state:($('state')&&$('state').value)||undefined};
 let rows=DB.search(q);
 const ft=$('ftype')&&$('ftype').value,fp=$('fprice')&&$('fprice').value,fv=$('fverify')&&$('fverify').value,fh=$('fhist')&&$('fhist').value;
 if(ft)rows=rows.filter(p=>p.criteria&&p.criteria.type===ft);
 if(fp)rows=rows.filter(p=>Number.isFinite(p.criteria&&p.criteria.maxPrice)&&p.criteria.maxPrice>=Number(fp));
 if(fv)rows=rows.filter(p=>p.verification&&p.verification.status===fv);
 if(fh)rows=rows.filter(p=>(p.purchaseHistory||[]).length>=Number(fh));
 const el=$('results');if(!el)return;
 el.innerHTML=(rows.length?`<p class="reasons">${rows.length} live synthetic buyer(s) found.</p>`:'')+
  (rows.map(p=>buyerCard(p)).join('')||'<div class="card hint">No matches in synthetic seed. Try nationwide (blank filters).</div>');
 bindProfiles(el);
}
function doMatch(){
 const prop=property();const ranked=DB.match(prop);
 const el=$('ranked');
 if(el){el.innerHTML=ranked.map((r,i)=>{const p=DB.profile(r.canonicalId);
   return buyerCard(p,`Rank #${i+1} · score ${r.score} · confidence ${Math.round(r.confidence*100)}% · reasons: ${esc(r.reasons.join(', ')||'none')}`);}).join('')||'<div class="card hint">No matches.</div>';
  bindProfiles(el);}
 const ms=$('matchSummary');
 if(ms)ms.innerHTML=`<div class="grid g3">${kpi('Matching buyers',ranked.length,'Live, not DND, score above 0 (synthetic seed).')}
  ${kpi('Top score',ranked[0]?ranked[0].score:'—',ranked[0]?esc(ranked[0].canonicalId)+' leads this property.':'No ranked buyer.')}
  ${kpi('Property',money(prop.price),esc(prop.city)+', '+esc(prop.state)+' '+esc(prop.zip)+' · '+prop.beds+' bd / '+prop.baths+' ba')}</div>
  <div style="margin-top:14px"><button class="btn" id="goRanked">View ranked buyers →</button></div>`;
 const gr=$('goRanked');if(gr)gr.onclick=()=>show('ranked');
 const d=DB.distribution(prop);const dist=$('distribution');
 if(dist)dist.innerHTML=`Eligible ranked: <b>${d.ranked.map(r=>esc(r.canonicalId)).join(', ')||'none'}</b> · excluded ${d.excluded} · send=${d.send} · gate ${esc(d.gate)} · <b>Sending DISABLED</b>`;
 renderConsent();
}
function renderConsent(){
 const el=$('consentTable');if(!el)return;
 el.innerHTML=`<div class="card"><h3>Consent status by buyer (synthetic)</h3><div class="tblwrap"><table>
 <thead><tr><th>Buyer</th><th>Status</th><th>Consent</th><th>Source / date</th><th>DND</th><th>Eligible</th></tr></thead><tbody>
 ${PLATFORM.profiles().map(p=>{const c=DB.consentOf(p.canonicalId);
  return `<tr><td><b>${esc(p.canonicalId)}</b></td><td>${esc(p.status)}</td><td>${consentPill(p)}</td><td>${esc(c.source||'—')}${c.at?' · '+esc(c.at):''}</td><td>${p.dnd?'Yes':'No'}</td><td>${DB.eligible(p.canonicalId)?pill('Yes','ok'):pill('No','grey')}</td></tr>`;}).join('')}
 </tbody></table></div><p class="hint">Distribution history: none — sending has never been enabled. Revocation wins; absent consent is ineligible.</p></div>`;
}
function renderEngagement(){
 const el=$('engagement');if(!el)return;const a=PLATFORM.analytics();
 el.innerHTML=`<div class="grid g3">${kpi('Engagement events',a.total,'Synthetic events only.')}
 ${kpi('Unique buyers',a.uniqueBuyers,'Buyers with recorded synthetic engagement.')}
 ${kpi('Responses',(a.byType&&a.byType.response)||0,'Synthetic response events; no live messaging.')}</div>
 <div class="card" style="margin-top:16px"><h3>Activity</h3>${PLATFORM.engagement().map(e=>`<div class="bar-row"><span>${esc(e.canonicalId)}</span><span class="reasons">${esc(e.type)}</span>${pill('synthetic','syn')}</div>`).join('')||'<p class="hint">No events.</p>'}</div>`;
}
function renderAnalytics(){
 const el=$('analytics');if(!el)return;const a=PLATFORM.analytics();
 el.innerHTML=`<div class="grid g3">${kpi('Total events',a.total,'Synthetic engagement.')}
 ${kpi('Unique buyers',a.uniqueBuyers,'Distinct synthetic buyers engaged.')}
 ${kpi('Event types',Object.keys(a.byType||{}).length,'Response / interest in seed.')}</div>
 <div style="margin-top:16px">${bars(Object.entries(a.byType||{}))}</div>
 <details style="margin-top:12px"><summary style="cursor:pointer;font-weight:700">Raw analytics</summary><pre>${esc(JSON.stringify({analytics:a,events:PLATFORM.engagement()},null,2))}</pre></details>`;
}
function renderMarket(){
 const el=$('market');if(!el)return;const m=PLATFORM.market(),q=PLATFORM.quality();
 el.innerHTML=`<div class="notice">${esc(m.caveat)} — counts derive only from the labeled synthetic seed, never fabricated demand.</div>
 <div class="grid g3" style="margin-top:16px">
  <div class="card"><h3>Buyer concentration by state</h3>${bars(m.demandByState)}<p class="hint">Seed coverage ${q.coverage.statesCovered}/${q.coverage.statesTotal} states — a market gap until canonical import.</p></div>
  <div class="card"><h3>Active markets (city)</h3>${bars(m.demandByCity)}<h3 style="margin-top:16px">Property preferences</h3>${bars(m.propertyTypeDemand)}</div>
  <div class="card"><h3>Price bands (max price)</h3>${bars(Object.entries(m.priceBands))}
   <p class="hint">Purchase records ${m.purchaseHistoryTotal} · verified ${m.verified} · active ≤90d ${m.active90}</p></div>
 </div>
 <div class="card" style="margin-top:16px"><h3>Market gaps</h3>${bars([['Unverified',m.gaps.unverified],['Consent not proven',m.gaps.consentNotProven],['Price unknown',m.gaps.priceUnknown],['States not covered',q.coverage.missingStates.length]],true)}
 <p class="hint">Gaps are shown, not filled with invented buyers. Buyer trends require live imported history — not claimed here.</p></div>`;
}
function renderIntel(){
 const el=$('intel');if(!el)return;
 const q=PLATFORM.quality(),cov=PLATFORM.coverage(),m=PLATFORM.market();
 el.innerHTML=`<div class="grid g3">
  <div class="card"><h3>Data completeness</h3><p class="hint">Live synthetic seed records.</p>${bars(Object.entries(q.completeness).map(([k,v])=>[k,v]))}
   <p class="hint">Percent complete per field. Provenance/freshness absent = unknown, never invented.</p></div>
  <div class="card"><h3>Coverage</h3>${bars([['ZIPs',cov.zip],['Cities',cov.city],['Counties',cov.county],['States',cov.state]])}
   <p class="hint">${q.coverage.statesCovered} of ${q.coverage.statesTotal} states covered in seed. Auto-merge: <b>${q.autoMerge}</b> (never).</p></div>
  <div class="card"><h3>Quality gates</h3><p class="reasons">Verified: <b>${q.verified}</b> · Consent proven: <b>${q.consentProven}</b><br>
   Stale &gt;365d: ${q.staleOver365} · Shared contact signals: ${q.sharedContactSignals} (flag only, never merge)<br>
   Import: ${esc(PLATFORM.importManifest().note||'manifest available in Node package; no live import authorized')}</p>
   <p class="hint">${esc(q.caveat)}</p></div></div>
 <details style="margin-top:16px"><summary style="cursor:pointer;font-weight:700;color:#7dd3fc">Raw market / quality / coverage / import data</summary>
 <pre>${esc(JSON.stringify({market:m,quality:q,coverage:cov,importManifest:PLATFORM.importManifest(),sending:PLATFORM.sending},null,2))}</pre></details>`;
}
function renderSettings(){
 const el=$('settings');if(!el)return;
 el.innerHTML=`<div class="grid g2">
 <div class="card"><h3>Platform state</h3><p class="reasons">Mode: <b>Synthetic seed</b> · Sending: <b>DISABLED</b> (send=false)<br>
 Basis: ${fmt(PLATFORM.basis.liveIds)} live IDs / ${fmt(PLATFORM.basis.reconciled)} reconciled (shadow)<br>
 Live import, production storage, consent capture, enrollment and sending each require separate authorization.</p></div>
 <div class="card"><h3>Consent & security</h3><p class="reasons">Gate: live + proven opt-in + not DND. Revocation wins. Absent consent = ineligible.<br>
 Authentication and seller-system behavior are unchanged by this redesign.</p>
 <button class="btn" disabled>Send deal (disabled)</button></div></div>`;
}

function classPill(c){return c==='confirmed-buyer'?pill('Confirmed buyer','ok'):c==='probable-buyer'?pill('Probable buyer — unverified','warn'):pill('Candidate — not a verified buyer','grey');}
function renderHunter(){
 const el=$('hunter');if(!el||!PLATFORM.hunterDashboard)return;
 const d=PLATFORM.hunterDashboard(),cov=d.coverage,an=d.analytics,hist=d.history,plan=d.plan;
 const tile=s=>`<div class="tile ${s.kind==='verified-free-sale'?'sale':s.kind==='proxy-only'?'proxy':s.kind==='blocked'?'blocked':''}" title="${esc(s.counties.map(c=>c.county+' County — '+c.status).join('; ')||'No source yet')}"><b>${esc(s.state)}</b><small>${s.counties.length?esc(s.counties.map(c=>c.county).join(', ')):'no source yet'}</small></div>`;
 el.innerHTML=`<div class="notice"><b>National Buyer Hunter — live fetch DISABLED.</b> Discovery stacks property-sale <b>candidates</b> into the Staging Vault. A GIS/county sale record is <b>not proof of cash</b> and a candidate is <b>not a verified buyer</b>. No scheduled runs, production import, tracing, messaging or deployment until Troy separately authorizes each.</div>
 <div class="grid g4" style="margin-top:16px">
  ${kpi('Live hunt runs',hist.liveRuns,'None — synthetic dry-run only.',cols([0,0,0]))}
  ${kpi('Dry-run seen / stacked',hist.runs[0].seen+' / '+hist.runs[0].stacked,'Synthetic fixtures; duplicates flagged '+hist.runs[0].duplicates+'.',spark([hist.runs[0].seen,hist.runs[0].stacked,hist.runs[0].advancedToVerify]))}
  ${kpi('Counties with a source',cov.summary.counties,cov.summary.statesWithSaleSource+' states with sale fields · '+cov.summary.proxyOnly+' proxy-only · '+cov.summary.blocked+' blocked.')}
  ${kpi('Traced / contacted','0 / 0','Trace-later waits for Troy-approved Core 60K batches.')}
 </div>
 <h2 class="sec">County / source coverage map</h2>
 <div class="card"><div class="legend"><span>■ teal = verified-free sale source</span><span>■ amber = holdings proxy only (no sale layer)</span><span>■ red = blocked (owner data not free)</span><span>■ grey = no source yet — not covered</span></div>
 <div class="mapgrid">${cov.states.map(tile).join('')}</div>
 <p class="hint" style="margin-top:12px">${esc(cov.caveat)} ${cov.summary.noSourceYet} of ${cov.summary.statesTotal} states have no source yet — shown as gaps, never implied covered.</p>
 <div class="tblwrap"><table><thead><tr><th>Source</th><th>County</th><th>Status</th><th>Sale fields</th><th>Note</th></tr></thead><tbody>
 ${plan.sources.map(x=>`<tr><td><b>${esc(x.id)}</b></td><td>${esc(x.county)}, ${esc(x.state)}</td><td>${esc(x.status)}</td><td>${x.saleFields?'yes':'no — proxy/blocked'}</td><td>${esc(x.note)}</td></tr>`).join('')}
 </tbody></table></div></div>
 <h2 class="sec">Discovery history & run summaries</h2>
 <div class="card"><div class="tblwrap"><table><thead><tr><th>Run</th><th>Mode</th><th>Seen</th><th>Stacked</th><th>Accepted</th><th>Duplicates</th><th>To verify</th><th>Traced</th><th>Contacted</th><th>Spend</th></tr></thead><tbody>
 ${hist.runs.map(r=>`<tr><td><b>${esc(r.id)}</b></td><td>${pill('synthetic dry-run','syn')}</td><td>${r.seen}</td><td>${r.stacked}</td><td>${r.accepted}</td><td>${r.duplicates}</td><td>${r.advancedToVerify}</td><td>${r.traced}</td><td>${r.contacted}</td><td>$${r.spend}</td></tr>`).join('')}
 </tbody></table></div><p class="hint">${esc(hist.caveat)} Schedule: ${esc(plan.schedule)} · caps ${plan.caps.perRun}/run, ${plan.caps.perCounty}/county (proposed).</p></div>
 <h2 class="sec">Discovery & verification analytics</h2>
 <div class="grid g3">
  <div class="card"><h3>Discovery funnel (dry-run)</h3>${bars([['Seen',an.discovery.seen],['Stacked',an.discovery.stacked],['Duplicates flagged',an.discovery.duplicatesFlagged],['Advanced to verify',an.discovery.advancedToVerify],['Traced',0],['Contacted',0]])}</div>
  <div class="card"><h3>Classifications (vault seed)</h3>${bars([['Candidate',an.verification.classifications.candidate],['Probable buyer',an.verification.classifications['probable-buyer']],['Confirmed buyer',an.verification.classifications['confirmed-buyer']]])}<p class="hint">Confirmed requires manual verification — never inferred from a sale record. Seed confirmed: 0, honestly.</p></div>
  <div class="card"><h3>Verification</h3>${bars([['Evidence queue',an.verification.evidenceQueue],['Evidence complete',an.verification.evidenceComplete],['Evidence incomplete',an.verification.evidenceIncomplete],['Duplicates unresolved',an.verification.duplicatesUnresolved],['Trace-later',an.verification.traceLater]],true)}<p class="hint">${esc(an.caveat)}</p></div>
 </div>
 <div class="card" style="margin-top:16px"><h3>Authorization gates — all disabled</h3><p class="reasons">${Object.entries(d.gates).map(([k,v])=>esc(k)+': <b>'+(v?'ON':'OFF')+'</b>').join(' · ')}</p>
 <button class="btn" disabled>Run live hunt (disabled)</button> <button class="btn ghost" id="goVault">Open Staging Vault →</button></div>`;
 const gv=$('goVault');if(gv)gv.onclick=()=>show('vault');
}

function renderVault(){
 const el=$('vault');if(!el||!PLATFORM.vault)return;
 const v=PLATFORM.vault,sum=v.summary(),queues=v.queueByStateCounty();
 const stagePill=s=>pill(s,s==='trace-later'?'warn':s==='held'?'bad':s==='dedupe-review'?'warn':'syn');
 const rows=rs=>rs.map(r=>`<tr><td><b>${esc(r.vaultId)}</b></td><td>${esc(r.name)} <span class="pill syn">synthetic</span></td><td>${esc(r.city?r.city+', ':'')}${esc(r.county)} County, ${esc(r.state)}</td><td>${esc(r.source)}</td><td>${r.purchase&&r.purchase.address?esc(r.purchase.address):'No purchase evidence'}${r.duplicateOf?`<br><span class="reasons">Possible duplicate of ${esc(r.duplicateOf)} — flag only, never auto-merge</span>`:''}</td><td>${stagePill(r.stage)}</td><td>${classPill(v.classify(r))}<br>${pill('Unscored','grey')} ${pill('No contact','grey')}<br><button class="btn ghost" data-review="${esc(r.vaultId)}">Review candidate</button></td></tr>`).join('')||'<tr><td colspan="7">Queue empty.</td></tr>';
 const tbl=rs=>`<div class="tblwrap"><table><thead><tr><th>Vault ID</th><th>Candidate</th><th>Market</th><th>Source</th><th>Purchase evidence</th><th>Stage</th><th>Gates</th></tr></thead><tbody>${rows(rs)}</tbody></table></div>`;
 el.innerHTML=`<div class="notice"><b>National staging vault — synthetic fixtures only.</b> New-buyer candidates land here unscored and no-contact. Nothing is scored, contacted, traced or sent from the vault. Skip trace runs later, only for verified candidates, through Troy-approved PropertyReach Core 60K.</div>
 <div class="grid g4" style="margin-top:16px">
  ${kpi('In vault',sum.total,'Synthetic intake fixtures; no live import.')}
  ${kpi('States covered',sum.statesCovered+' / '+sum.statesTotal,'National intake organized by state + county.')}
  ${kpi('Duplicates flagged',sum.duplicates,'Flag only — never auto-merged.')}
  ${kpi('Trace-later queue',sum.byStage['trace-later'],'Confirmed purchase evidence required; trace not run.')}
 </div>
 <h2 class="sec">Intake queue by state / county</h2>
 <div class="card"><div class="tblwrap"><table><thead><tr><th>State</th><th>County</th><th>Total</th><th>Intake</th><th>Dedupe review</th><th>Verify</th><th>Trace later</th><th>Held</th></tr></thead><tbody>
 ${queues.map(q=>`<tr><td><b>${esc(q.state)}</b></td><td>${esc(q.county)}</td><td>${q.total}</td><td>${q.byStage.intake||0}</td><td>${q.byStage['dedupe-review']||0}</td><td>${q.byStage['verify-queue']||0}</td><td>${q.byStage['trace-later']||0}</td><td>${q.byStage.held||0}</td></tr>`).join('')}
 </tbody></table></div><p class="hint">${esc(sum.caveat)} Eligible: 0 · send=false.</p></div>
 <h2 class="sec">Intake — unscored / no-contact</h2><div class="card">${tbl(v.byStage('intake'))}</div>
 <h2 class="sec">Dedupe review</h2><div class="card">${tbl(v.byStage('dedupe-review'))}</div>
 <h2 class="sec">Verify queue</h2><div class="card">${tbl(v.byStage('verify-queue'))}</div>
 <h2 class="sec">Trace-later queue (not traced)</h2><div class="card">${tbl(v.traceQueue())}<p class="hint">Awaiting Troy-approved PropertyReach Core 60K trace. No phone/email is stored in the vault.</p></div>
 <div id="candidateReview"></div>
 <h2 class="sec">Classifications — strict separation</h2>
 <div class="grid g3">
  <div class="card"><h3>Candidate</h3><div class="num" style="font-size:30px;font-weight:800;color:#fff">${v.classificationCounts().candidate}</div><p class="hint">Property-sale candidate only. Not a verified buyer, not scored, no contact.</p></div>
  <div class="card"><h3>Probable buyer</h3><div class="num" style="font-size:30px;font-weight:800;color:#fff">${v.classificationCounts()['probable-buyer']}</div><p class="hint">Complete purchase evidence (address+date+price+source), still unverified. Cash not proven.</p></div>
  <div class="card"><h3>Confirmed buyer</h3><div class="num" style="font-size:30px;font-weight:800;color:#fff">${v.classificationCounts()['confirmed-buyer']}</div><p class="hint">Manual verification required — never inferred from GIS. Seed: 0.</p></div>
 </div>
 <h2 class="sec">Duplicate review — manual resolution (never auto-merge)</h2>
 <div class="card">${v.duplicateReview().map(d=>`<div class="bar-row" style="grid-template-columns:1fr auto"><span><b>${esc(d.vaultId)}</b> ${esc(d.record?d.record.name:'')} vs <b>${esc(d.duplicateOf)}</b> ${esc(d.original?d.original.name:'')}<br><span class="reasons">Resolution: ${esc(d.resolution)} · auto-merge: never · records are kept either way</span></span><span>${d.resolution==='unresolved'?`<button class="btn ghost" data-resolve="${esc(d.vaultId)}:keep-separate">Keep separate</button> <button class="btn ghost" data-resolve="${esc(d.vaultId)}:hold-duplicate">Hold duplicate</button>`:pill('resolved manually','ok')}</span></div>`).join('')||'<p class="hint">No duplicates flagged.</p>'}</div>
 <h2 class="sec">Purchase evidence verification queue</h2>
 <div class="card"><div class="tblwrap"><table><thead><tr><th>Candidate</th><th>Classification</th><th>Address</th><th>Date</th><th>Price</th><th>Source</th><th>Missing</th></tr></thead><tbody>
 ${v.evidenceQueue().map(r=>`<tr><td><b>${esc(r.vaultId)}</b> ${esc(r.name)}</td><td>${classPill(r.classification)}</td>${r.checklist.map(c=>`<td>${c.present?pill('present','ok'):pill('missing','bad')}</td>`).join('')}<td>${esc(r.missing.join(', ')||'none')}</td></tr>`).join('')}
 </tbody></table></div><p class="hint">Complete evidence makes a probable buyer only. Confirmed requires manual verification; a sale record never proves cash.</p></div>
 <h2 class="sec">Trace-later eligibility controls</h2>
 <div class="card"><p class="reasons">Batches run only on Troy's go (e.g. 10,000 at a time) through PropertyReach Core 60K. Controls below are disabled — no trace can start here.</p>
 ${v.traceQueue().map(r=>{const t=v.traceEligibility(r.vaultId);return `<p class="reasons"><b>${esc(r.vaultId)}</b> ${esc(r.name)} — ${classPill(t.classification)}<br>${t.checks.map(c=>(c.pass?'✓ ':'✗ ')+esc(c.gate)).join('<br>')}<br>Ready pending authorization: <b>${t.readyPendingAuthorization}</b> · traceAuthorized: <b>false</b></p>`;}).join('')||'<p class="hint">Trace-later queue empty.</p>'}
 <label>Batch size</label><select disabled><option>10,000 (Troy-approved batches only)</option></select>
 <div style="margin-top:12px"><button class="btn" disabled>Approve trace batch (disabled — separate authorization)</button></div></div>
 <h2 class="sec">Discovery & verification analytics</h2>
 <div class="card">${(()=>{const an=PLATFORM.discoveryAnalytics();return bars([['Vault total',an.verification.vaultTotal],['Candidates',an.verification.classifications.candidate],['Probable buyers',an.verification.classifications['probable-buyer']],['Confirmed buyers',an.verification.classifications['confirmed-buyer']],['Evidence complete',an.verification.evidenceComplete],['Duplicates unresolved',an.verification.duplicatesUnresolved],['Trace-later',an.verification.traceLater]])+'<p class="hint">'+esc(an.caveat)+'</p>';})()}</div>
 <h2 class="sec">Held</h2><div class="card">${tbl(v.byStage('held'))}</div>`;
 if(el.querySelectorAll){
  el.querySelectorAll('[data-review]').forEach(b=>b.onclick=()=>{const r=v.reviewCandidate(b.dataset.review);const c=$('candidateReview');
   if(c&&r.ok)c.innerHTML=`<div class="card" style="margin-top:16px"><h3>Candidate review — ${esc(r.record.vaultId)} ${esc(r.record.name)}</h3><p class="reasons">${classPill(r.classification)} · stage ${esc(r.record.stage)} · ${esc(r.record.county)} County, ${esc(r.record.state)}<br>Evidence: ${r.evidence.map(e=>esc(e.field)+' '+(e.present?'✓':'✗')).join(' · ')}<br>${esc(r.cashLabel)}<br>Gates: unscored · no contact · eligible=false · send=false · traceAuthorized=false · autoMerge=false</p></div>`;});
  el.querySelectorAll('[data-resolve]').forEach(b=>b.onclick=()=>{const[id,dec]=b.dataset.resolve.split(':');v.resolveDuplicate(id,dec);renderVault();});
 }
}

/* Option B live display: autonomous hunter API (Blobs). Gate closed or
   unreachable -> labeled synthetic seed above stays; nothing fabricated.
   Live records are candidates/probable only, unscored/no-contact/send=false. */
function renderLiveHunter(d){
 const rows=(d.vault||[]).map(r=>`<tr><td><b>${esc(r.vaultId)}</b></td><td>${esc(r.name)}</td><td>${esc(r.county)} County, ${esc(r.state)}</td><td>${esc(r.verifiedPurchases||'')} verified purchases</td><td>${esc(r.purchase&&r.purchase.address||'')}</td><td>${esc(r.stage)}${r.duplicateOf?`<br><span class="reasons">Possible duplicate of ${esc(r.duplicateOf)} — flag only, never auto-merge</span> <button class="btn ghost" data-live-resolve="${esc(r.vaultId)}:keep-separate">Keep separate</button> <button class="btn ghost" data-live-resolve="${esc(r.vaultId)}:hold-duplicate">Hold duplicate</button>`:''}</td><td>${classPill(window.SV?SV.classify(r):'candidate')}</td></tr>`).join('');
 const runs=(d.runs||[]).map(r=>`<tr><td>${esc(r.dateET)}</td><td>${r.seen}</td><td>${r.stacked}</td><td>${r.duplicates}</td><td>${r.excludedBelowThreshold}</td><td>$${r.spend}</td></tr>`).join('');
 const a=d.analytics||{};
 const html=`<div class="notice"><b>Autonomous hunter LIVE</b> — once a week (first 8:00 AM ET run of the week, Monday start; later mornings retry only if that week has not run), repeat buyers only (4+ verified purchases), new buyers deduped against all held buyers, caps 500/run · 200/county · $0. New buyers are saved only to this Staging Vault as unverified. Candidates stack unscored/no-contact; GIS sale is not proof of cash; sending/tracing disabled.</div>
 <div class="card" style="margin-top:16px"><button class="btn" id="hunterKick">Run Hunter now</button> <span class="hint" id="hunterKickStatus">Manual test kick — same caps/gates as the 8 AM run, $0, no tracing/sending.</span></div>
 <div class="grid g4" style="margin-top:16px">${kpi('Live vault',a.vaultTotal,'Repeat buyers stacked automatically.')}${kpi('Live runs',a.liveRuns,'Seen '+(a.seen||0)+' · stacked '+(a.stacked||0)+'.')}${kpi('Ledger buyers',a.ledgerBuyers,(a.ledgerAtThreshold||0)+' at 4+ threshold.')}${kpi('Duplicates unresolved',a.duplicatesUnresolved,'Manual review only — never auto-merge.')}</div>
 ${(()=>{const w=d.latestWeeklyReport;if(!w)return '<h2 class="sec">Weekly report</h2><div class="card"><p class="hint">No weekly pull recorded yet.</p></div>';
  const mk=Object.entries(w.byMarket||{}).map(([k,m])=>`<tr><td>${esc(k)}</td><td>${esc(m.rows)}</td><td>${esc(m.status||'')}</td><td>${esc(m.repeatBuyers4Plus||0)}</td><td>${esc(m.newBuyers||0)}</td><td>${esc(m.duplicatesSkipped||0)}</td></tr>`).join('');
  return `<h2 class="sec">Weekly report — week of ${esc(w.week)}</h2><div class="card">${kpi('New buyers saved',w.newBuyers,'Saved to the Staging Vault only, unverified.')}${kpi('Duplicates skipped',w.duplicatesSkipped,'Already held in Master Buyers, BuyerVault, contacted/blast lists, vault or seen-ledger.')+(w.cappedNotSaved?kpi('Over weekly cap',w.cappedNotSaved,'4+ buyers not saved because of the 500/run or 200/county cap.'):'')}<div class="tblwrap"><table><thead><tr><th>Market</th><th>Rows</th><th>Source status</th><th>4+ buyers</th><th>New saved</th><th>Duplicates skipped</th></tr></thead><tbody>${mk}</tbody></table></div></div>`;})()}
 <h2 class="sec">Live staging vault</h2><div class="card"><div class="tblwrap"><table><thead><tr><th>Vault ID</th><th>Candidate</th><th>Market</th><th>Pattern</th><th>Latest purchase</th><th>Stage</th><th>Class</th></tr></thead><tbody>${rows||'<tr><td colspan="7">No repeat buyers stacked yet.</td></tr>'}</tbody></table></div></div>
 <h2 class="sec">Live run history</h2><div class="card"><div class="tblwrap"><table><thead><tr><th>Date (ET)</th><th>Seen</th><th>Stacked</th><th>Duplicates</th><th>Below 4+</th><th>Spend</th></tr></thead><tbody>${runs||'<tr><td colspan="6">No live runs yet.</td></tr>'}</tbody></table></div><p class="hint">${esc(a.caveat||'')}</p></div>`;
 ['hunter','vault'].forEach(id=>{const el=$(id);if(el)el.innerHTML=html;
  const kick=el&&el.querySelector?el.querySelector('#hunterKick'):null;
  if(kick)kick.onclick=async()=>{kick.disabled=true;const st=el.querySelector('#hunterKickStatus');
   if(st)st.textContent='Running hunt…';
   try{const r=await fetch('/.netlify/functions/cc-buyer-hunter-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'run-hunt'})});
    const out=await r.json().catch(()=>null);
    if(st)st.textContent=out&&out.ok?('Done — seen '+(out.run.seen||0)+', stacked '+(out.run.stacked||0)+'. Reloading…')
      :('Hunt failed: '+((out&&(out.reason||out.error))||('HTTP '+r.status))+' — no run recorded, safe to retry.');
    if(out&&out.ok)loadLiveHunter();else kick.disabled=false;
   }catch(e){if(st)st.textContent='Hunt failed: '+e.message+' — safe to retry.';kick.disabled=false;}};
  if(el&&el.querySelectorAll)el.querySelectorAll('[data-live-resolve]').forEach(b=>b.onclick=async()=>{
   const[vid,dec]=b.dataset.liveResolve.split(':');
   await fetch('/.netlify/functions/cc-buyer-hunter-api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'resolve-duplicate',vaultId:vid,decision:dec})});
   loadLiveHunter();});});
}
function loadLiveHunter(){
 if(typeof fetch==='undefined')return;
 fetch('/.netlify/functions/cc-buyer-hunter-api').then(r=>r.ok?r.json():null)
  .then(d=>{if(d&&d.enabled)renderLiveHunter(d);}).catch(()=>{});
}
buildNav();renderOverview();renderHunter();renderVault();renderDatabase();renderConsent();renderEngagement();renderAnalytics();renderMarket();renderIntel();renderSettings();loadLiveHunter();
const sb=$('search');if(sb)sb.onclick=doSearch;
const qs=$('quickSearch');if(qs)qs.onclick=()=>{const v=($('q')&&$('q').value||'').trim();
 if($('zip'))$('zip').value=/^\d{5}$/.test(v)?v:'';
 if($('state'))$('state').value=/^[A-Za-z]{2}$/.test(v)?v.toUpperCase():'';
 if($('city'))$('city').value=(v&&!/^\d{5}$/.test(v)&&!/^[A-Za-z]{2}$/.test(v))?v:'';
 if($('county'))$('county').value='';doSearch();};
const mb=$('match');if(mb)mb.onclick=doMatch;
if(typeof location!=='undefined'&&location.hash){const v=location.hash.slice(1);if(TITLES[v])show(v);}
})();
