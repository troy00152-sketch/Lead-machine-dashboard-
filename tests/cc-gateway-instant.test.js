'use strict';
// Gateway instant messaging tests (Dec 30, 2026). Mocked blobs + mocked fetch. No network.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('crypto');
const Module=require('module');

// ---- in-memory @netlify/blobs mock ----
const stores=new Map();
function mem(name){if(!stores.has(name))stores.set(name,new Map());return stores.get(name);}
const blobsMock={connectLambda(){},getStore(name){const m=mem(name);return{
 async list(){return{blobs:[...m.keys()].map(key=>({key}))};},
 async get(key){return m.has(key)?JSON.parse(JSON.stringify(m.get(key))):null;},
 async setJSON(key,v){m.set(key,JSON.parse(JSON.stringify(v)));},
};}};
const origLoad=Module._load;
Module._load=function(req){if(req==='@netlify/blobs')return blobsMock;return origLoad.apply(this,arguments);};

const GROK='test-grok-token-not-real';
const ALLI='test-allister-token-not-real';
process.env.GROK_GATEWAY_TOKEN=GROK;
process.env.ALLISTER_INBOX_TOKEN=ALLI;
process.env.ASH_WEBHOOK_URL='https://example.invalid/ash-hook';

const calls=[];
let fetchMode='ok';
globalThis.fetch=async(url,opts)=>{
 calls.push({url,opts});
 if(url.includes('api2.cursor.sh'))throw new Error('live webhook must never be called in tests');
 if(fetchMode==='ok')return{ok:true,status:200};
 if(fetchMode==='500')return{ok:false,status:500};
 if(fetchMode==='throw')throw new Error('ECONNRESET');
 if(fetchMode==='hang')return new Promise((res,rej)=>{opts.signal&&opts.signal.addEventListener('abort',()=>{const e=new Error('aborted');e.name='AbortError';rej(e);});});
};

const gw=require('../netlify/functions/cc-grok-gateway.js');
const lib=require('../netlify/functions/cc-grok-gateway-lib.js');

function reset(){stores.clear();calls.length=0;fetchMode='ok';}
async function call(body,token){const headers=token?{authorization:'Bearer '+token}:{};const r=await gw.handler({headers,body:typeof body==='string'?body:JSON.stringify(body)});return{status:r.statusCode,json:JSON.parse(r.body)};}
const inbox=()=>mem('cc-allister-inbox');
const backup=()=>mem('cc-ash-messages');

function expectedSig(t,raw){const key=crypto.createHmac('sha256',GROK).update('ash-instant-webhook-v1').digest('hex');return crypto.createHmac('sha256',key).update(t+'.'+raw).digest('hex');}

test('existing: bad json, grok auth, unknown tool',async()=>{reset();
 assert.equal((await call('{bad',GROK)).status,400);
 assert.equal((await call({tool:'get_system_health'})).status,401);
 assert.equal((await call({tool:'get_system_health'},'wrong')).status,401);
 assert.equal((await call({tool:'rm_rf'},GROK)).status,400);
 const h=await call({tool:'get_system_health'},GROK);assert.equal(h.status,200);assert.equal(h.json.health.executePath,false);
});

test('existing: handoff_to_allister + status + ping + inbox',async()=>{reset();
 const patch='diff --git a/x b/x\n';const sha=crypto.createHash('sha256').update(patch).digest('hex');
 const h=await call({tool:'handoff_to_allister',args:{title:'T',patch,patch_sha256:sha}},GROK);
 assert.equal(h.status,200);assert.match(h.json.id,/^ho_/);
 const bad=await call({tool:'handoff_to_allister',args:{title:'T',patch,patch_sha256:'00'}},GROK);assert.equal(bad.status,400);
 const p=await call({tool:'handoff_ping'},ALLI);assert.equal(p.json.count,1);assert.equal(p.json.latest.id,h.json.id);
 assert.equal((await call({tool:'inbox_list'},GROK)).status,401);
 const l=await call({tool:'inbox_list'},ALLI);assert.equal(l.json.items.length,1);
 const u=await call({tool:'inbox_update',id:h.json.id,status:'received',note:'ok'},ALLI);
 assert.equal(u.status,200);assert.equal(u.json.status,'received');
 const s=await call({tool:'get_handoff_status',args:{id:h.json.id}},GROK);assert.equal(s.json.status,'received');assert.equal(s.json.note,'ok');
 assert.equal((await call({tool:'inbox_update',id:'nope',status:'x'},ALLI)).status,404);
 assert.equal(calls.length,1); // only the status/note change pushes
});

test('message_to_ash: auth is Allister-only',async()=>{reset();
 const b={tool:'message_to_ash',args:{message_id:'m1',subject:'hi',message:'hello'}};
 assert.equal((await call(b)).status,401);
 assert.equal((await call(b,GROK)).status,401);
 assert.equal((await call(b,'wrong')).status,401);
 assert.equal(calls.length,0);assert.equal(backup().size,0);
});

test('message_to_ash: stores backup, pushes signed body with agreed fields',async()=>{reset();
 const r=await call({tool:'message_to_ash',args:{message_id:'m1',subject:'Reply',message:'Patch looks good',handoff_id:'ho_abc'}},ALLI);
 assert.equal(r.status,200);assert.equal(r.json.delivered,true);assert.equal(r.json.stored,true);assert.equal(r.json.duplicate,false);
 assert.equal(backup().size,1);assert.equal(inbox().size,0); // backup never lands in Allister's inbox
 assert.equal(calls.length,1);
 const c=calls[0];assert.equal(c.url,'https://example.invalid/ash-hook');assert.equal(c.opts.method,'POST');
 assert.equal(c.opts.headers['Content-Type'],'application/json');
 const body=JSON.parse(c.opts.body);
 assert.deepEqual(Object.keys(body),['from','message_id','sent_at','subject','message','handoff_id','status','commit','deploy_id','published_at']);
 assert.equal(body.from,'allister');assert.equal(body.message_id,'m1');assert.equal(body.subject,'Reply');assert.equal(body.message,'Patch looks good');assert.equal(body.handoff_id,'ho_abc');
 assert.ok(!Number.isNaN(Date.parse(body.sent_at)));
 const hdr=c.opts.headers['X-Ash-Signature'];const m=/^t=(\d+),v1=([0-9a-f]{64})$/.exec(hdr);assert.ok(m,'header format');
 assert.ok(Math.abs(Number(m[1])-Date.now()/1000)<60);
 assert.equal(m[2],expectedSig(m[1],c.opts.body));
 const key=lib.deriveAshSigningKey(GROK);
 assert.equal(lib.verifyAshSignature(key,hdr,c.opts.body,Math.floor(Date.now()/1000)),true);
 assert.equal(lib.verifyAshSignature(key,hdr,c.opts.body+' ',Math.floor(Date.now()/1000)),false);
 assert.equal(lib.verifyAshSignature(lib.deriveAshSigningKey('other'),hdr,c.opts.body),false);
 assert.equal(lib.verifyAshSignature(key,'t=1,v1='+'0'.repeat(64),c.opts.body),false);
 assert.equal(lib.verifyAshSignature(key,hdr,c.opts.body,Number(m[1])+1000,300),false); // stale timestamp rejected
 // signing key never leaks
 const dump=JSON.stringify(r.json)+JSON.stringify([...backup().values()]);
 assert.ok(!dump.includes(key));assert.ok(!dump.includes(GROK));
});

test('message_to_ash: default URL constant is the agreed webhook',()=>{
 assert.equal(lib.ASH_WEBHOOK_DEFAULT,'https://api2.cursor.sh/automations/webhook/b0740913-058f-5f38-a4c2-aa92f5fb922e');
 assert.equal(lib.PUSH_TIMEOUT_MS,4000);
});

test('message_to_ash: dedupe on message_id; delivered repeats do not push again',async()=>{reset();
 const b={tool:'message_to_ash',args:{message_id:'dup1',subject:'s',message:'m'}};
 await call(b,ALLI);const r2=await call(b,ALLI);
 assert.equal(r2.status,200);assert.equal(r2.json.duplicate,true);assert.equal(r2.json.delivered,true);
 assert.equal(calls.length,1);assert.equal(backup().size,1);
});

test('message_to_ash: failed push never fails the call, retry allowed',async()=>{reset();
 const b={tool:'message_to_ash',args:{message_id:'f1',subject:'s',message:'m'}};
 fetchMode='500';
 let r=await call(b,ALLI);assert.equal(r.status,200);assert.equal(r.json.delivered,false);assert.equal(r.json.stored,true);
 assert.equal(backup().get('f1').delivered,false);
 fetchMode='throw';
 r=await call(b,ALLI);assert.equal(r.status,200);assert.equal(r.json.delivered,false);assert.equal(r.json.duplicate,true);
 fetchMode='ok';
 r=await call(b,ALLI);assert.equal(r.json.delivered,true);assert.equal(r.json.attempts,3);
 r=await call(b,ALLI);assert.equal(r.json.duplicate,true);assert.equal(r.json.delivered,true);
 assert.equal(calls.length,3);
});

test('message_to_ash: push timeout ~4s reports delivered false',async()=>{reset();
 fetchMode='hang';const t0=Date.now();
 const r=await call({tool:'message_to_ash',args:{message_id:'t1',subject:'s',message:'m'}},ALLI);
 const dt=Date.now()-t0;
 assert.equal(r.status,200);assert.equal(r.json.delivered,false);assert.equal(r.json.push_error,'timeout');
 assert.ok(dt>=3900&&dt<6000,'timeout took '+dt);
});

test('message_to_ash: validation, size limits, redaction',async()=>{reset();
 assert.equal((await call({tool:'message_to_ash',args:{subject:'s',message:'m'}},ALLI)).status,400);
 assert.equal((await call({tool:'message_to_ash',args:{message_id:'bad id!',subject:'s'}},ALLI)).status,400);
 assert.equal((await call({tool:'message_to_ash',args:{message_id:'x1'}},ALLI)).status,400);
 assert.equal((await call({tool:'message_to_ash',args:{message_id:'x2',message:'a'.repeat(20001)}},ALLI)).status,400);
 assert.equal((await call({tool:'message_to_ash',args:{message_id:'x3',subject:'a'.repeat(301)}},ALLI)).status,400);
 assert.equal(calls.length,0);
 const r=await call({tool:'message_to_ash',args:{message_id:'x4',subject:'keys',message:'Authorization: Bearer abcdefgh12345 and api_key=SECRETVALUE99 plus token: zzzzzzzz'}},ALLI);
 assert.equal(r.status,200);
 const sent=calls[0].opts.body;
 for(const s of ['abcdefgh12345','SECRETVALUE99','zzzzzzzz']){assert.ok(!sent.includes(s),s);assert.ok(!JSON.stringify(backup().get('x4')).includes(s),s);}
 assert.ok(sent.includes('[redacted]'));
});

test('message_to_ash: top-level fields accepted too',async()=>{reset();
 const r=await call({tool:'message_to_ash',message_id:'top1',subject:'s',message:'m'},ALLI);
 assert.equal(r.status,200);assert.equal(r.json.delivered,true);
});

test('inbox_update: pushes only when status or note actually changes; stable id',async()=>{reset();
 inbox().set('ho_1',{id:'ho_1',title:'Build',status:'pending',createdAt:'2026-12-30T00:00:00.000Z',log:[]});
 let u=await call({tool:'inbox_update',id:'ho_1',status:'received',note:'working on it'},ALLI);
 assert.equal(u.status,200);assert.equal(u.json.id,'ho_1');assert.equal(u.json.push.delivered,true);
 assert.equal(calls.length,1);
 let body=JSON.parse(calls[0].opts.body);
 assert.equal(body.handoff_id,'ho_1');assert.equal(body.status,'received');assert.equal(body.message,'working on it');
 const mid1=body.message_id;assert.match(mid1,/^upd_ho_1_[0-9a-f]{16}$/);
 // same status + note again: no change, no push, original response shape
 u=await call({tool:'inbox_update',id:'ho_1',status:'received',note:'working on it'},ALLI);
 assert.deepEqual(u.json,{id:'ho_1',status:'received'});assert.equal(calls.length,1);
 // commit only: no push
 u=await call({tool:'inbox_update',id:'ho_1',commit:'abc123'},ALLI);
 assert.equal(u.json.push,undefined);assert.equal(calls.length,1);
 // note changes: push, includes commit
 u=await call({tool:'inbox_update',id:'ho_1',note:'deployed',deployId:'d1',publishedAt:'2026-12-30T06:00:00Z'},ALLI);
 assert.equal(u.json.push.delivered,true);assert.equal(calls.length,2);
 body=JSON.parse(calls[1].opts.body);assert.equal(body.commit,'abc123');assert.equal(body.deploy_id,'d1');assert.equal(body.published_at,'2026-12-30T06:00:00Z');
 assert.notEqual(body.message_id,mid1);
 assert.equal(inbox().size,1);assert.equal(backup().size,2);
});

test('inbox_update: failed push retried on repeat of same update',async()=>{reset();
 inbox().set('ho_2',{id:'ho_2',title:'B',status:'pending',createdAt:'2026-12-30T00:00:00.000Z',log:[]});
 fetchMode='500';
 let u=await call({tool:'inbox_update',id:'ho_2',status:'done',note:'finished'},ALLI);
 assert.equal(u.status,200);assert.equal(u.json.push.delivered,false);
 fetchMode='ok';
 u=await call({tool:'inbox_update',id:'ho_2',status:'done',note:'finished'},ALLI);
 assert.equal(u.json.push.delivered,true);assert.equal(u.json.push.duplicate,true);
 u=await call({tool:'inbox_update',id:'ho_2',status:'done',note:'finished'},ALLI);
 assert.equal(u.json.push,undefined);
 assert.equal(calls.length,2);
 assert.equal(inbox().get('ho_2').status,'done');
});

test('message_to_allister: grok auth, stored in Allister inbox shape, wakes ping',async()=>{reset();
 const b={tool:'message_to_allister',args:{message_id:'a1',subject:'Question',message:'Which store?',handoff_id:'ho_9'}};
 assert.equal((await call(b)).status,401);
 assert.equal((await call(b,ALLI)).status,401);
 const before=await call({tool:'handoff_ping'},ALLI);assert.equal(before.json.count,0);
 const r=await call(b,GROK);assert.equal(r.status,200);assert.equal(r.json.id,'msg_a1');assert.equal(r.json.duplicate,false);
 const rec=inbox().get('msg_a1');
 for(const k of ['id','title','summary','base_commit','patch','patch_sha256','files_changed','tests_run','troy_approval','status','createdAt','log'])assert.ok(k in rec,k);
 assert.equal(rec.kind,'message');assert.equal(rec.troy_approval,'none');assert.equal(rec.status,'pending');
 assert.equal(rec.title,'Question');assert.equal(rec.summary,'Which store?');assert.equal(rec.handoff_id,'ho_9');
 const p=await call({tool:'handoff_ping'},ALLI);assert.equal(p.json.count,1);assert.equal(p.json.latest.id,'msg_a1');
 const l=await call({tool:'inbox_list'},ALLI);assert.equal(l.json.items[0].id,'msg_a1');
 const s=await call({tool:'get_handoff_status',args:{id:'msg_a1'}},GROK);assert.equal(s.status,200);
 // dedupe
 const r2=await call(b,GROK);assert.equal(r2.json.duplicate,true);assert.equal(inbox().size,1);
 // Allister replies via inbox_update on the message -> pushes to Ash
 const u=await call({tool:'inbox_update',id:'msg_a1',status:'received',note:'Answer: store X'},ALLI);
 assert.equal(u.json.push.delivered,true);assert.equal(JSON.parse(calls[0].opts.body).handoff_id,'msg_a1');
 assert.equal(calls.length,1); // message_to_allister itself never calls out
});

test('message_to_allister: troy_approval forced none, validation, redaction',async()=>{reset();
 const r=await call({tool:'message_to_allister',args:{message_id:'a2',subject:'s',message:'password=hunter2xyz',troy_approval:'approved'}},GROK);
 assert.equal(r.status,200);assert.equal(inbox().get('msg_a2').troy_approval,'none');
 assert.ok(!inbox().get('msg_a2').summary.includes('hunter2xyz'));
 assert.equal((await call({tool:'message_to_allister',args:{subject:'s'}},GROK)).status,400);
});

test('list_ash_messages: grok read of backups, newest first',async()=>{reset();
 await call({tool:'message_to_ash',args:{message_id:'b1',subject:'one',message:'1'}},ALLI);
 await new Promise(r=>setTimeout(r,5));
 await call({tool:'message_to_ash',args:{message_id:'b2',subject:'two',message:'2'}},ALLI);
 assert.equal((await call({tool:'list_ash_messages'},ALLI)).status,401);
 const r=await call({tool:'list_ash_messages',args:{limit:10}},GROK);
 assert.equal(r.status,200);assert.equal(r.json.count,2);assert.equal(r.json.messages[0].message_id,'b2');
 assert.equal(lib.toolClass('list_ash_messages'),'read');
 const p=await call({tool:'handoff_ping'},ALLI);assert.equal(p.json.count,0); // backups do not wake Allister
});

test('prepare tools still proposal-only',async()=>{reset();
 const r=await call({tool:'prepare_deployment',operation:{action:'x'}},GROK);
 assert.equal(r.status,200);assert.equal(r.json.approvalRequest.executes,false);
});

test('inbox_get + long-poll ping: Allister token only',async()=>{reset();
 inbox().set('msg_x',{id:'msg_x',createdAt:'2026-12-30T06:00:00Z',status:'pending',title:'hi'});
 assert.equal((await call({tool:'inbox_get',id:'msg_x'})).status,401);
 assert.equal((await call({tool:'inbox_get',id:'msg_x'},GROK)).status,401);
 const g=await call({tool:'inbox_get',id:'msg_x'},ALLI);assert.equal(g.status,200);assert.equal(g.json.item.title,'hi');
 assert.equal((await call({tool:'inbox_get',id:'nope'},ALLI)).status,404);
 assert.equal((await call({tool:'handoff_ping'})).status,401);
 const t0=Date.now();const p=await call({tool:'handoff_ping',wait:1,since:'msg_x'},ALLI);
 assert.equal(p.json.latest.id,'msg_x');assert.ok(Date.now()-t0>=900,'long-poll waited');
 const p2=await call({tool:'handoff_ping',wait:5,since:'other'},ALLI);assert.equal(p2.json.count,1);
});
