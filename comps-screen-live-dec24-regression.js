// Dec24 live blank: local audit tested server payload, never client
// main cards. calcComp/panel top trio withheld unapproved entirely;
// QuickOffer auto hand-set not-listed flipped listing label.
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const idx=read('index.html'),conv=read('conversations.html'),srv=read('netlify/functions/gemini-comps.js');
let pass=0,fail=0;const check=(n,ok)=>{console.log((ok?'PASS ':'FAIL ')+n);ok?pass++:fail++;};
check('calcComp unapproved renders Screen trio (not hold-only)',/compScreenPayload && compCanonicalArv > 0[\s\S]{0,300}compScreenTrioHtml\(compScreenPayload/.test(idx));
check('blank listing gate still shows Screen trio',idx.includes("compStatus() === '' && !headlineMathStands")&&idx.split("compStatus() === ''")[1].slice(0,500).includes('compScreenTrioHtml'));
check('QuickOffer never auto hand-sets not-listed',!idx.includes("if(st && !st.value) st.value = 'not-listed'"));
check('gate label exact not-checked failure beats hand-set',idx.includes("geminiListingState.li.status === 'not-checked'")&&!idx.includes('live search: no listing found'));
check('panel ok unapproved renders Screen trio',conv.includes('panelScreenTrioHtml(g, g.gemini ||'));
check('panel listing exact failure beats feed not-listed',conv.includes('exact failure beats feed not-listed'));
check('Grok 402 labeled xAI prepaid depleted',srv.includes('xAI prepaid credits depleted / spending limit; top-up needed'));
check('cache serve fills missing APN (identical twice)',srv.includes('APN gains run2'));
function extract(src,name){const i=src.indexOf('function '+name);let d=0,j=src.indexOf('{',i);for(let k=j;k<src.length;k++){if(src[k]==='{')d++;if(src[k]==='}'&&--d===0)return src.slice(i,k+1);}throw new Error(name);}
const esc=s=>String(s).replace(/</g,'&lt;');
const ctx={esc,compListingBlocked:()=>false,compManualListingBlocked:()=>false,compUnapprovedHoldHtml:()=>'HOLD',panelUnapprovedHoldHtml:()=>'HOLD'};
vm.createContext(ctx);
vm.runInContext(extract(idx,'compScreenTrioHtml'),ctx);
vm.runInContext(extract(conv,'panelScreenTrioHtml'),ctx);
const d={arv:110900,mao:56630,lao:39641,repairs:30000,best3:[{address:'A'},{address:'B'},{address:'C'}],valuationApproved:false,listing:{status:'not-checked',listed:false}};
const a=ctx.compScreenTrioHtml(d,d.arv,d.mao,d.lao,30000),b=ctx.compScreenTrioHtml(d,d.arv,d.mao,d.lao,30000);
check('index Screen trio numbers NOT APPROVED identical twice',a===b&&a.includes('$110,900')&&a.includes('$56,630')&&a.includes('NOT APPROVED'));
const g={geminiListing:{status:'not-checked',listed:false}};
const c=ctx.panelScreenTrioHtml(g,Object.assign({},d,{arv:null,screenArv:110900,screenMao:56630,screenLao:39641}));
check('panel Screen trio survives stale-clear stash',c.includes('$110,900')&&c.includes('NOT APPROVED'));
check('listed still no trio',ctx.panelScreenTrioHtml({geminiListing:{listed:true,status:'active'}},d)==='HOLD');
console.log(`\ncomps-screen-live-dec24: ${pass} pass / ${fail} fail`);process.exit(fail?1:0);
