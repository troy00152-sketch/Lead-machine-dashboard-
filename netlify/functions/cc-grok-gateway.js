'use strict';
// Grok MCP gateway handler (local build Dec 29, 2026 — NOT deployed, NOT activated).
// Fails closed without GROK_GATEWAY_TOKEN env. Read/analysis/proposal only.
const lib=require('./cc-grok-gateway-lib.js');
const hits=new Map();
function rateOk(id,now){const w=hits.get(id)||[];const recent=w.filter(t=>now-t<60000);recent.push(now);hits.set(id,recent);return recent.length<=60;}
exports.handler=async(event)=>{
 const {connectLambda}=require('@netlify/blobs');
 connectLambda(event);
 const now=Date.now();
 const auth=lib.authGrok(event.headers&&(event.headers.authorization||event.headers.Authorization),process.env);
 if(!auth.ok)return{statusCode:401,body:JSON.stringify({error:auth.error})};
 if(!rateOk(auth.identity,now))return{statusCode:429,body:JSON.stringify({error:'rate limited'})};
 let body={};try{body=JSON.parse(event.body||'{}');}catch(e){return{statusCode:400,body:JSON.stringify({error:'bad json'})};}
 if(body.tool==='handoff_ping'){const st=require('@netlify/blobs').getStore('cc-allister-inbox');const {blobs}=await st.list();let latest=null;for(const b of blobs){const r=await st.get(b.key,{type:'json'});if(r&&(!latest||r.createdAt>latest.createdAt))latest={id:r.id,createdAt:r.createdAt,status:r.status};}return{statusCode:200,body:JSON.stringify({count:blobs.length,latest})};}
 const store=()=>require('@netlify/blobs').getStore('cc-allister-inbox');
 // Allister-only inbox tools (separate token, never Grok's)
 if(body.tool==='inbox_list'||body.tool==='inbox_update'){
   const tok=process.env.ALLISTER_INBOX_TOKEN||'';const given=String((event.headers&&(event.headers.authorization||event.headers.Authorization))||'').replace(/^Bearer\s+/i,'');
   if(!tok||given!==tok)return{statusCode:401,body:JSON.stringify({error:'unauthorized'})};
   const st=store();
   if(body.tool==='inbox_list'){const {blobs}=await st.list();const items=[];for(const b of blobs){const r=await st.get(b.key,{type:'json'});if(r)items.push({id:r.id,title:r.title,status:r.status,createdAt:r.createdAt,base_commit:r.base_commit,files_changed:r.files_changed});}return{statusCode:200,body:JSON.stringify({items})};}
   const rec=await st.get(body.id,{type:'json'});if(!rec)return{statusCode:404,body:JSON.stringify({error:'not found'})};
   rec.status=body.status||rec.status;rec.note=body.note||rec.note;rec.commit=body.commit||rec.commit;rec.deployId=body.deployId||rec.deployId;rec.publishedAt=body.publishedAt||rec.publishedAt;
   rec.log=rec.log||[];rec.log.push({ts:new Date(now).toISOString(),identity:'allister',status:rec.status,note:body.note||''});
   await st.setJSON(body.id,rec);return{statusCode:200,body:JSON.stringify({id:rec.id,status:rec.status})};
 }
 const cls=lib.toolClass(body.tool);
 if(!cls)return{statusCode:400,body:JSON.stringify({error:'tool not allowed',tool:body.tool||null})};
 const AGENTS=['comps-auditor','buyer-quality','market-intel','system-health','duplicate-cleaner'];
 const agent=AGENTS.includes(body.agent)?body.agent:'grok-main';
 const audit={ts:new Date(now).toISOString(),identity:auth.identity,agent,tool:body.tool,class:cls,source:'grok-gateway'};
 if(body.tool==='handoff_to_allister'){
   const a=body.args||body;const v=lib.validateHandoff(a);
   if(!v.ok)return{statusCode:400,body:JSON.stringify({audit,error:v.error})};
   const id='ho_'+require('crypto').randomUUID();
   const rec={id,title:a.title,summary:a.summary||'',base_commit:a.base_commit||'',patch:a.patch,patch_sha256:v.sha,files_changed:a.files_changed||[],tests_run:a.tests_run||[],troy_approval:a.troy_approval||'none',status:'pending',createdAt:new Date(now).toISOString(),log:[{ts:new Date(now).toISOString(),identity:'grok-service',agent,status:'pending'}]};
   await store().setJSON(id,rec);
   return{statusCode:200,body:JSON.stringify({audit,id,status:'pending',note:'Stored as data. Nothing executed.'})};
 }
 if(body.tool==='get_handoff_status'){
   const rec=await store().get((body.args&&body.args.id)||body.id,{type:'json'});
   if(!rec)return{statusCode:404,body:JSON.stringify({audit,error:'not found'})};
   return{statusCode:200,body:JSON.stringify({audit,id:rec.id,status:rec.status,note:rec.note||'',commit:rec.commit||'',deployId:rec.deployId||'',publishedAt:rec.publishedAt||''})};
 }
 if(cls==='prepare'){
   const rec=lib.makeApprovalRequest(body.operation||{},now);
   return{statusCode:200,body:JSON.stringify({audit,approvalRequest:rec,note:'Proposal only. No production change executed. Troy approval required.'})};
 }
 if(body.tool==='search_buyer_records'||body.tool==='get_buyer_profile'){
   const buyers=require('./buyers-data.js');const q=String((body.args&&body.args.query)||'').toLowerCase();
   const found=buyers.filter(b=>!q||String(b.n||'').toLowerCase().includes(q)).slice(0,body.tool==='get_buyer_profile'?1:20)
     .map(b=>({name:b.n,cities:b.ct,states:b.st,zip:b.z,purchases:b.pc,flips:b.fl,avgPrice:b.ap}));
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,count:found.length,buyers:found,note:'Read only. Phone/email withheld from Grok by default.'})};
 }
 if(body.tool==='get_system_health'){
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,health:{gateway:'ok',tools:lib.ALL.length,executePath:false},note:'Local build health.'})};
 }
 if(body.tool==='detect_duplicate_records'){
   const buyers=require('./buyers-data.js');const seen={},dups=[];
   for(const b of buyers){const k=String(b.n||'').toLowerCase().trim();if(seen[k])dups.push(b.n);seen[k]=1;}
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,duplicateNames:dups.slice(0,50),count:dups.length,note:'Findings only. No records changed.'})};
 }
 if(body.tool==='generate_executive_report'){
   const buyers=require('./buyers-data.js');
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,report:{buyers:buyers.length,gatewayTools:lib.ALL.length,executePath:false,generatedAt:new Date(now).toISOString()}})};
 }
 return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,status:'pending-wiring',note:'Tool allowed, data source wiring next round.'})};
};
