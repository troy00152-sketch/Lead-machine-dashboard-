'use strict';
// Grok MCP gateway handler (local build Dec 29, 2026 — NOT deployed, NOT activated).
// Fails closed without GROK_GATEWAY_TOKEN env. Read/analysis/proposal only.
const lib=require('./cc-grok-gateway-lib.js');
const hits=new Map();
function rateOk(id,now){const w=hits.get(id)||[];const recent=w.filter(t=>now-t<60000);recent.push(now);hits.set(id,recent);return recent.length<=60;}
exports.handler=async(event)=>{
 const now=Date.now();
 const auth=lib.authGrok(event.headers&&(event.headers.authorization||event.headers.Authorization),process.env);
 if(!auth.ok)return{statusCode:401,body:JSON.stringify({error:auth.error})};
 if(!rateOk(auth.identity,now))return{statusCode:429,body:JSON.stringify({error:'rate limited'})};
 let body={};try{body=JSON.parse(event.body||'{}');}catch(e){return{statusCode:400,body:JSON.stringify({error:'bad json'})};}
 const cls=lib.toolClass(body.tool);
 if(!cls)return{statusCode:400,body:JSON.stringify({error:'tool not allowed',tool:body.tool||null})};
 const AGENTS=['comps-auditor','buyer-quality','market-intel','system-health','duplicate-cleaner'];
 const agent=AGENTS.includes(body.agent)?body.agent:'grok-main';
 const audit={ts:new Date(now).toISOString(),identity:auth.identity,agent,tool:body.tool,class:cls,source:'grok-gateway'};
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
