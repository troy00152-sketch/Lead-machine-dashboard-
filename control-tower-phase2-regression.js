'use strict';const assert=require('assert'),fs=require('fs'),vm=require('vm');
const ct=require('./netlify/functions/cc-control-tower')._test;let n=0;const t=(name,fn)=>{fn();n++;console.log('ok',name);};
// Mon Dec21 2026 12:00 ET =17UTC window open; Sun closed
t('window open Mon noon ET',()=>assert.equal(ct.windowState({window:{timezone:'America/New_York'}},new Date('2026-12-21T17:00:00Z')).open,true));
t('window closed Sunday',()=>assert.equal(ct.windowState({window:{timezone:'America/New_York'}},new Date('2026-12-20T17:00:00Z')).open,false));
t('empty queue alerts before dry',()=>{const f=ct.forecastQueue({queued:0,dripPerDay:300,window:{open:true,minutesLeft:240}});assert(f.alertBeforeDry&&/EMPTY/.test(f.forecast));});
t('small queue will run dry',()=>assert(ct.forecastQueue({queued:10,dripPerDay:300,window:{open:true,minutesLeft:240}}).alertBeforeDry));
t('full queue enough',()=>assert.equal(ct.forecastQueue({queued:500,dripPerDay:300,window:{open:true,minutesLeft:240}}).alertBeforeDry,false));
t('retry delivered blocked duplicate',()=>assert.equal(ct.retryDecision({status:'delivered'}).allow,false));
t('retry sealed blocked',()=>assert.equal(ct.retryDecision({status:'failed',dnd:true}).allow,false));
t('retry limit dead-letter',()=>assert.equal(ct.retryDecision({status:'failed',attempts:3}).allow,false));
t('retry failed undelivered allowed',()=>assert.equal(ct.retryDecision({status:'failed',attempts:1}).allow,true));
t('alerts queue+backup+store',()=>{const a=ct.buildAlerts({markets:[{market:'florida',queued:0,forecast:{alertBeforeDry:true,forecast:'EMPTY'}}],flags:[],backup:{lastRunAgeHours:40},departments:[{name:'X',ok:false,store:'s',error:'down'}]});assert.equal(a.length,3);});
t('recommendations refill',()=>assert(ct.recommendations({markets:[{market:'florida',endedError:2,forecast:{alertBeforeDry:true,forecast:'EMPTY'}}],flags:[]}).length>=2));
t('departments cover spec',()=>{const names=ct.DEPTS.map(x=>x[0]).join('|');for(const s of['Amber','Sam','Triple','Irish','Attorney','Self-Learning','Skip','County','Contracts','Buyer'])assert(names.includes(s),s);});
t('page inline script parses + controls confirm',()=>{const h=fs.readFileSync(__dirname+'/control-tower.html','utf8');const m=h.match(/<script>([\s\S]*)<\/script>/);new vm.Script(m[1]);assert(h.includes('confirm(')&&h.includes('Retry preview'));});
t('backend admin+confirm gates',()=>{const s=fs.readFileSync(__dirname+'/netlify/functions/cc-control-tower.js','utf8');assert(s.includes('ccAuth.isAdmin')&&s.includes('Confirmation required')&&s.includes('connectLambda'));});
t('nav linked',()=>assert(fs.readFileSync(__dirname+'/index.html','utf8').includes('/control-tower.html')));
console.log(n+'/'+n+' control-tower phase2');
