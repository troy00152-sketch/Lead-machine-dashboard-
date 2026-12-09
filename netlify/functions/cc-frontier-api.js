// cc-frontier-api.js — Frontier modules API (Dec 9, 2026). Auth: lm_auth cookie.
// Records buyer outcomes/bids/deeds (Blobs cc-frontier), computes liquidity,
// Sam ladder (draft only, never sends), title pre-clearance flags, tenant validation.
'use strict';
const crypto=require('crypto');
const lib=require('./cc-frontier-lib');
let blobs=null; try{blobs=require('@netlify/blobs');}catch(e){}
const H={'Content-Type':'application/json','Cache-Control':'no-store'};
const json=(s,o)=>({statusCode:s,headers:H,body:JSON.stringify(o)});
function isAdmin(event){
  const secret=process.env.GATE_SECRET||process.env.DASHBOARD_PASSWORD; if(!secret)return false;
  const cookie=((event.headers||{}).cookie||(event.headers||{}).Cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('lm_auth='));
  if(!cookie)return false; const [expiry,sig]=cookie.slice(8).split('.');
  if(!expiry||!sig||Number(expiry)*1000<Date.now())return false;
  const exp=crypto.createHmac('sha256',secret).update(expiry).digest('hex');
  const a=Buffer.from(sig),b=Buffer.from(exp); return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
function openStore(event){ if(!blobs)throw new Error('blobs unavailable');
  try{if(blobs.connectLambda&&event)blobs.connectLambda(event);}catch(e){}
  return blobs.getStore('cc-frontier'); }
async function read(s){ try{const v=await s.get('records',{type:'json'}); if(v&&Array.isArray(v.records))return v.records;}catch(e){} return []; }
exports.handler=async(event)=>{
  if(event.httpMethod==='OPTIONS')return{statusCode:200,headers:H,body:''};
  if(!isAdmin(event))return json(401,{ok:false,error:'Not signed in — open the dashboard and sign in first.'});
  const action=(event.queryStringParameters||{}).action||'state';
  let body={}; try{body=JSON.parse(event.body||'{}');}catch(e){}
  try{
    if(action==='sam-plan'){const p=lib.samPlan(body);return json(p.ok?200:422,{ok:p.ok,plan:p,loiDraft:lib.loiDraft(p),send:'NOT SENT — Troy review / auto-LOI rules gate'});}
    if(action==='title-check')return json(200,{ok:true,result:lib.titlePreclear(body.signals||body)});
    if(action==='tenant-plan'){const r=lib.tenantPlan(body);return json(r.ok?200:422,{ok:r.ok,result:r});}
    const store=openStore(event); const records=await read(store);
    if(action==='state'){
      const zip=(event.queryStringParameters||{}).zip||body.zip;
      return json(200,{ok:true,records:records.slice(-200),liquidity:lib.liquidityIndex(records,zip),
        modules:{liquidity:'live — record outcomes/bids/deeds; county deed feed ingestion staged (free sources only)',
        sam:'live ladder + LOI draft; live Sam prompt/tool wiring staged — no auto-send',
        title:'live flagging from supplied signals; automated portal queries staged per county',
        tenant:'live validation/isolation design; provisioning + billing staged — internal pipeline untouched'}});
    }
    if(event.httpMethod!=='POST')return json(405,{ok:false,error:action+' requires POST'});
    if(action==='record'){
      const kind=['closed','bid','deed'].includes(body.kind)?body.kind:null;
      if(!kind)return json(422,{ok:false,error:'kind must be closed, bid, or deed'});
      const rec={id:crypto.randomUUID(),kind,zip:lib.zip5(body.zip||body.address),price:Number(body.price)||null,
        sqft:Number(body.sqft)||null,buyer:String(body.buyer||'').slice(0,120),address:String(body.address||'').slice(0,160),
        cash:body.cash===true,deedType:String(body.deedType||'').slice(0,60),
        resoldWithinDays:Number.isFinite(Number(body.resoldWithinDays))&&body.resoldWithinDays!==''?Number(body.resoldWithinDays):null,
        assignmentsMarketed:Number(body.assignmentsMarketed)||0,at:new Date().toISOString(),source:String(body.source||'manual').slice(0,60)};
      records.push(rec);
      await store.set('records',JSON.stringify({records:records.slice(-5000),updatedAt:Date.now()}),{contentType:'application/json'});
      return json(200,{ok:true,record:rec,liquidity:lib.liquidityIndex(records,rec.zip),
        deedSignal:kind==='deed'?lib.deedWatchSignal(rec,records.slice(0,-1)):null});
    }
    return json(404,{ok:false,error:'unknown action'});
  }catch(e){return json(503,{ok:false,error:'frontier store not ready',detail:String(e&&e.message||e)});}
};
exports._lib=lib;
