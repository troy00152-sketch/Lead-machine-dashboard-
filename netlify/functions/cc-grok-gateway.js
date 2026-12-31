import lib from './cc-grok-gateway-lib.js';
import {getStore} from '@netlify/blobs';
import {randomUUID} from 'node:crypto';
// Grok MCP gateway handler (modern V2, Dec 30 2026 — NOT deployed).
// Fails closed without GROK_GATEWAY_TOKEN env. Read/analysis/proposal only.
// Fail-soft store: strong reads where supported, eventual fallback on throw
// (Lambda-compat runtime lacks uncachedEdgeURL and strong reads throw).
function store(name){
 let strong=null;try{strong=getStore({name,consistency:'strong'});}catch(e){}
 const ev=getStore(name);
 const wrap=(fnStrong,fnEv)=>async(...a)=>{if(strong){try{return await fnStrong(...a);}catch(e){}}return fnEv(...a);};
 return{
  get:wrap((k,o)=>strong.get(k,{...(o||{}),consistency:'strong'}),(k,o)=>{const{consistency,...r}=o||{};return ev.get(k,r);}),
  setJSON:wrap((k,v)=>strong.setJSON(k,v),(k,v)=>ev.setJSON(k,v)),
  list:wrap(()=>strong.list(),()=>ev.list()),
 };
}
async function setLatest(st,ptr){
 // count: prior pointer count +1 for new record (best effort; hook uses latest.id)
 let count=1;try{const prev=await st.get('__latest__',{type:'json'});if(prev&&prev.id!==ptr.id)count=(prev.count||0)+1;else if(prev)count=prev.count||1;}catch(e){}
 await st.setJSON('__latest__',{...ptr,count});
}
const hits=new Map();
function rateOk(id,now){const w=hits.get(id)||[];const recent=w.filter(t=>now-t<60000);recent.push(now);hits.set(id,recent);return recent.length<=60;}
const J=(statusCode,obj)=>({statusCode,body:JSON.stringify(obj)});
const ASH_BACKUP_STORE='cc-ash-messages';
// Store backup first, then push (unless this id was already delivered). Never throws on push failure.
async function storeAndPushToAsh(backup,now){
 const st=store(ASH_BACKUP_STORE);
 const prev=await st.get(backup.message_id,{type:'json'});
 if(prev&&prev.delivered)return{message_id:backup.message_id,stored:true,delivered:true,duplicate:true,attempts:prev.attempts||1};
 const rec=prev?{...prev}:{...backup,storedAt:new Date(now).toISOString(),delivered:false,attempts:0};
 if(!prev)await st.setJSON(backup.message_id,rec);
 const res=await lib.pushToAsh(rec,process.env);
 rec.delivered=!!res.delivered;rec.lastPushAt=new Date().toISOString();
 if(res.httpStatus)rec.lastHttpStatus=res.httpStatus;
 if(res.error)rec.lastError=res.error;else delete rec.lastError;
 rec.attempts=(prev?(prev.attempts||1):0)+1;
 await st.setJSON(backup.message_id,rec);
 const out={message_id:backup.message_id,stored:true,delivered:rec.delivered,duplicate:!!prev,attempts:rec.attempts};
 if(!rec.delivered&&res.error)out.push_error=res.error;
 return out;
}
async function handleEvent(event){
 const now=Date.now();
 let body={};try{body=JSON.parse(event.body||'{}');}catch(e){return{statusCode:400,body:JSON.stringify({error:'bad json'})};}
 if(body.tool==='handoff_ping'||body.tool==='inbox_get'){
   const tok=process.env.ALLISTER_INBOX_TOKEN||'';const given=String((event.headers&&(event.headers.authorization||event.headers.Authorization))||'').replace(/^Bearer\s+/i,'');
   if(!tok||given!==tok)return{statusCode:401,body:JSON.stringify({error:'unauthorized'})};
   const st=store('cc-allister-inbox');
   if(body.tool==='inbox_get'){const id=String(body.id||(body.args&&body.args.id)||'');if(!id)return J(400,{error:'id required'});const rec=await st.get(id,{type:'json',consistency:'strong'});if(!rec)return J(404,{error:'not found'});return J(200,{item:rec});}
   const args=body.args||body;let waitMs=+args.wait||0;if(waitMs>0&&waitMs<=30)waitMs*=1000;waitMs=Math.max(0,Math.min(20000,waitMs));
   const since=String(args.since||'');const deadline=Date.now()+waitMs;
   const snapshot=async()=>{try{const ptr=await st.get('__latest__',{type:'json',consistency:'strong'});if(ptr&&ptr.id)return{count:ptr.count||0,latest:{id:ptr.id,createdAt:ptr.createdAt,status:ptr.status||'pending'}};}catch(e){}const {blobs}=await st.list();let latest=null;let count=0;for(const b of blobs){if(b.key==='__latest__')continue;count++;let r;try{r=await st.get(b.key,{type:'json',consistency:'strong'});}catch(e){r=await st.get(b.key,{type:'json'});}if(r&&r.id&&(!latest||r.createdAt>latest.createdAt))latest={id:r.id,createdAt:r.createdAt,status:r.status};}return{count,latest};};
   let snap=await snapshot();
   while(waitMs>0&&Date.now()<deadline&&since&&snap.latest&&snap.latest.id===since){await new Promise(r=>setTimeout(r,Math.min(500,deadline-Date.now())));snap=await snapshot();}
   return J(200,snap);
 }
 const inbox=()=>store('cc-allister-inbox');
 // Allister-only inbox tools (separate token, never Grok's)
 if(body.tool==='inbox_list'||body.tool==='inbox_update'||body.tool==='message_to_ash'){
   const tok=process.env.ALLISTER_INBOX_TOKEN||'';const given=String((event.headers&&(event.headers.authorization||event.headers.Authorization))||'').replace(/^Bearer\s+/i,'');
   if(!tok||given!==tok)return{statusCode:401,body:JSON.stringify({error:'unauthorized'})};
   const st=inbox();
   if(body.tool==='message_to_ash'){
     const v=lib.validateMessage(body.args||body);
     if(!v.ok)return J(400,{error:v.error});
     const m=v.msg;let linked=null;
     if(m.handoff_id){try{linked=await st.get(m.handoff_id,{type:'json'});}catch(e){linked=null;}}
     const backup={from:'allister',kind:'message',message_id:m.message_id,sent_at:new Date(now).toISOString(),subject:m.subject,message:m.message,handoff_id:m.handoff_id,status:linked?(linked.status||''):'',commit:linked?(linked.commit||''):'',deploy_id:linked?(linked.deployId||''):'',published_at:linked?(linked.publishedAt||''):''};
     const out=await storeAndPushToAsh(backup,now);
     return J(200,{...out,note:'Stored as backup. Nothing executed.'});
   }
   if(body.tool==='inbox_list'){const {blobs}=await st.list();const items=[];for(const b of blobs){if(b.key==='__latest__')continue;const r=await st.get(b.key,{type:'json',consistency:'strong'});if(r)items.push(r);}return{statusCode:200,body:JSON.stringify({items})};}
   const rec=await st.get(body.id,{type:'json'});if(!rec)return{statusCode:404,body:JSON.stringify({error:'not found'})};
   const prevStatus=rec.status,prevNote=rec.note;
   rec.status=body.status||rec.status;rec.note=body.note||rec.note;rec.commit=body.commit||rec.commit;rec.deployId=body.deployId||rec.deployId;rec.publishedAt=body.publishedAt||rec.publishedAt;
   rec.log=rec.log||[];rec.log.push({ts:new Date(now).toISOString(),identity:'allister',status:rec.status,note:body.note||''});
   await st.setJSON(body.id,rec);
   try{const ptr=await st.get('__latest__',{type:'json'});if(ptr&&ptr.id===rec.id)await st.setJSON('__latest__',{...ptr,status:rec.status});}catch(e){}
   const changed=(rec.status||'')!==(prevStatus||'')||(rec.note||'')!==(prevNote||'');
   let push=null;
   try{
     const mid=lib.inboxUpdateMessageId(rec);
     const bst=store(ASH_BACKUP_STORE);
     const existing=changed?null:await bst.get(mid,{type:'json'});
     // Push on a real status/note change; also retry if the push for this exact state failed earlier.
     if(changed||(existing&&!existing.delivered)){
       const backup={from:'allister',kind:'inbox_update',message_id:mid,sent_at:new Date(now).toISOString(),subject:lib.clip(lib.redactSecrets('Handoff update: '+(rec.title||rec.id)),lib.MSG_LIMITS.subject),message:lib.clip(lib.redactSecrets(rec.note||''),lib.MSG_LIMITS.message),handoff_id:rec.id,status:rec.status||'',commit:rec.commit||'',deploy_id:rec.deployId||'',published_at:rec.publishedAt||''};
       push=await storeAndPushToAsh(backup,now);
     }
   }catch(e){push={delivered:false,push_error:'backup failed'};}
   return{statusCode:200,body:JSON.stringify(push?{id:rec.id,status:rec.status,push}:{id:rec.id,status:rec.status})};
 }
 const auth=lib.authGrok(event.headers&&(event.headers.authorization||event.headers.Authorization),process.env);
 if(!auth.ok)return{statusCode:401,body:JSON.stringify({error:auth.error})};
 if(!rateOk(auth.identity,now))return{statusCode:429,body:JSON.stringify({error:'rate limited'})};
 const cls=lib.toolClass(body.tool);
 if(!cls)return{statusCode:400,body:JSON.stringify({error:'tool not allowed',tool:body.tool||null})};
 const AGENTS=['comps-auditor','buyer-quality','market-intel','system-health','duplicate-cleaner'];
 const agent=AGENTS.includes(body.agent)?body.agent:'grok-main';
 const audit={ts:new Date(now).toISOString(),identity:auth.identity,agent,tool:body.tool,class:cls,source:'grok-gateway'};
 if(body.tool==='handoff_to_allister'){
   const a=body.args||body;const v=lib.validateHandoff(a);
   if(!v.ok)return{statusCode:400,body:JSON.stringify({audit,error:v.error})};
   const id='ho_'+randomUUID();
   const rec={id,title:a.title,summary:a.summary||'',base_commit:a.base_commit||'',patch:a.patch,patch_sha256:v.sha,files_changed:a.files_changed||[],tests_run:a.tests_run||[],troy_approval:a.troy_approval||'none',status:'pending',createdAt:new Date(now).toISOString(),log:[{ts:new Date(now).toISOString(),identity:'grok-service',agent,status:'pending'}]};
   const st2=inbox();await st2.setJSON(id,rec);await setLatest(st2,{id,createdAt:rec.createdAt,title:rec.title,kind:'handoff',status:'pending'});
   return{statusCode:200,body:JSON.stringify({audit,id,status:'pending',note:'Stored as data. Nothing executed.'})};
 }
 if(body.tool==='message_to_allister'){
   const v=lib.validateMessage(body.args||body);
   if(!v.ok)return J(400,{audit,error:v.error});
   const m=v.msg;const st=inbox();
   const id='msg_'+m.message_id;
   const existing=await st.get(id,{type:'json'});
   if(existing)return J(200,{audit,id,message_id:m.message_id,status:existing.status,duplicate:true,note:'Already stored. Nothing executed.'});
   const ts=new Date(now).toISOString();
   const rec={id,title:m.subject,summary:m.message,base_commit:'',patch:'',patch_sha256:'',files_changed:[],tests_run:[],troy_approval:'none',status:'pending',createdAt:ts,kind:'message',message_id:m.message_id,handoff_id:m.handoff_id,from:'ash',log:[{ts,identity:'grok-service',agent,status:'pending'}]};
   await st.setJSON(id,rec);await setLatest(st,{id,createdAt:rec.createdAt,title:rec.title,kind:'message',status:'pending'});
   return J(200,{audit,id,message_id:m.message_id,status:'pending',duplicate:false,note:'Stored as data for Allister. Nothing executed.'});
 }
 if(body.tool==='list_ash_messages'){
   const a=body.args||{};let limit=parseInt(a.limit,10);if(!(limit>0))limit=20;limit=Math.min(limit,100);
   const bst=store(ASH_BACKUP_STORE);
   const {blobs}=await bst.list();const items=[];
   for(const b of blobs){const r=await bst.get(b.key,{type:'json'});if(r)items.push(r);}
   items.sort((x,y)=>String(y.storedAt||'').localeCompare(String(x.storedAt||'')));
   let out=items;if(a.undelivered_only)out=out.filter(r=>!r.delivered);
   return J(200,{audit,tool:body.tool,count:out.length,messages:out.slice(0,limit),note:'Backup copies of messages Allister sent to Ash. Read only.'});
 }
 if(body.tool==='get_handoff_status'){
   const rec=await inbox().get((body.args&&body.args.id)||body.id,{type:'json'});
   if(!rec)return{statusCode:404,body:JSON.stringify({audit,error:'not found'})};
   return{statusCode:200,body:JSON.stringify({audit,id:rec.id,status:rec.status,note:rec.note||'',commit:rec.commit||'',deployId:rec.deployId||'',publishedAt:rec.publishedAt||''})};
 }
 if(cls==='prepare'){
   const rec=lib.makeApprovalRequest(body.operation||{},now);
   return{statusCode:200,body:JSON.stringify({audit,approvalRequest:rec,note:'Proposal only. No production change executed. Troy approval required.'})};
 }
 if(body.tool==='search_buyer_records'||body.tool==='get_buyer_profile'){
   const buyers=(await import('./buyers-data.js')).default;const q=String((body.args&&body.args.query)||'').toLowerCase();
   const found=buyers.filter(b=>!q||String(b.n||'').toLowerCase().includes(q)).slice(0,body.tool==='get_buyer_profile'?1:20)
     .map(b=>({name:b.n,cities:b.ct,states:b.st,zip:b.z,purchases:b.pc,flips:b.fl,avgPrice:b.ap}));
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,count:found.length,buyers:found,note:'Read only. Phone/email withheld from Grok by default.'})};
 }
 if(body.tool==='get_system_health'){
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,health:{gateway:'ok',tools:lib.ALL.length,executePath:false},note:'Local build health.'})};
 }
 if(body.tool==='detect_duplicate_records'){
   const buyers=(await import('./buyers-data.js')).default;const seen={},dups=[];
   for(const b of buyers){const k=String(b.n||'').toLowerCase().trim();if(seen[k])dups.push(b.n);seen[k]=1;}
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,duplicateNames:dups.slice(0,50),count:dups.length,note:'Findings only. No records changed.'})};
 }
 if(body.tool==='generate_executive_report'){
   const buyers=(await import('./buyers-data.js')).default;
   return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,report:{buyers:buyers.length,gatewayTools:lib.ALL.length,executePath:false,generatedAt:new Date(now).toISOString()}})};
 }
 return{statusCode:200,body:JSON.stringify({audit,tool:body.tool,status:'pending-wiring',note:'Tool allowed, data source wiring next round.'})};
}

export default async (req) => {
  const headers={}; req.headers.forEach((v,k)=>{headers[k]=v;});
  const body=await req.text();
  const res=await handleEvent({headers,body,httpMethod:req.method});
  return new Response(res.body,{status:res.statusCode,headers:{'content-type':'application/json'}});
};
// No config.path: default /.netlify/functions/cc-grok-gateway URL unchanged.
