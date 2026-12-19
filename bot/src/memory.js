// memory.js — structured conversation memory (Phase 3, Dec 19 2026 Troy).
// Deterministic extraction from thread history ONLY — every field is
// evidence the seller actually stated; nothing invented. Fed into Amber's
// prompt so she never re-asks what the seller already answered.
'use strict';
const TOPICS=[
 ['condition',/\b(condition|shape|repairs?|fix(ed|ing)? up|roof|hvac|furnace|plumbing|kitchen|bath(room)?s?|cosmetic|gut|renovat\w*|updated|remodel\w*)\b/i],
 ['motivation',/\b(why|what'?s got you|thinking about (selling|moving)|reason|motivat\w*|situation)\b/i],
 ['timeline',/\b(when|timeline|how soon|time ?frame|move (out|by)|closing date)\b/i],
 ['price',/\b(price|asking|how much|offer|number|ballpark)\b/i],
 ['occupancy',/\b(occupied|vacant|tenant|rented|living there|anyone (live|living))\b/i],
 ['appointment',/\b(call|talk|chat|appointment|meet|schedule|time works)\b/i],
];
function bodies(history,dir){return (history||[]).filter(m=>m&&m.body&&(!dir||m.direction===dir)).map(m=>String(m.body));}
function extractMemory(history){
 const inbound=bodies(history,'inbound'),outbound=bodies(history,'outbound');
 const allIn=inbound.join(' \n ');
 const mem={askingPrice:null,condition:[],timeline:null,motivation:[],occupancy:null,objections:[],askedTopics:[],answeredTopics:[],sellerQuestions:[],summary:null};
 // Asking price: seller-stated $ figure or bare "90k" style.
 for(const t of inbound){const m=t.match(/\$\s?([\d,]{4,})|(?<![\d$])(\d{2,3})\s?k\b/i);
   if(m){const v=m[1]?parseInt(m[1].replace(/,/g,''),10):parseInt(m[2],10)*1000;
     if(v>=5000&&v<=2000000)mem.askingPrice=v;}}
 const condWords=['roof','hvac','furnace','plumbing','electrical','foundation','kitchen','bathroom','cosmetic','needs work','fixer','renovated','updated','move-in ready','fire damage','water damage','mold','vacant','trashed','clean'];
 for(const w of condWords)if(new RegExp('\\b'+w.replace(/[- ]/g,'[- ]')+'\\b','i').test(allIn))mem.condition.push(w);
 const tl=allIn.match(/\b(asap|right away|immediately|this month|next month|in (january|february|march|april|may|june|july|august|september|october|november|december)|by (january|february|march|april|may|june|july|august|september|october|november|december)|no rush|not in a hurry|\d+\s*(days?|weeks?|months?))\b/i);
 if(tl)mem.timeline=tl[0].toLowerCase();
 for(const w of ['inherited','probate','foreclosure','behind on payments','divorce','relocating','moving','downsizing','tired landlord','estate','vacant','taxes','liens','health','job'])
   if(new RegExp('\\b'+w+'\\b','i').test(allIn))mem.motivation.push(w);
 if(/\b(vacant|empty|nobody (lives|living)|no one (lives|living))\b/i.test(allIn))mem.occupancy='vacant';
 else if(/\b(tenant|rented|renting it|renter)\b/i.test(allIn))mem.occupancy='tenant-occupied';
 else if(/\b(i live|we live|living there|owner.?occupied)\b/i.test(allIn))mem.occupancy='owner-occupied';
 for(const w of ['too low','not interested','no interest','already listed','with a realtor','have an offer','under contract','stop','wrong number','not selling','keep it','rent it out'])
   if(allIn.toLowerCase().includes(w))mem.objections.push(w);
 for(const [name,re] of TOPICS){
   if(outbound.some(t=>re.test(t)&&t.includes('?')))mem.askedTopics.push(name);
 }
 if(mem.condition.length)mem.answeredTopics.push('condition');
 if(mem.timeline)mem.answeredTopics.push('timeline');
 if(mem.askingPrice)mem.answeredTopics.push('price');
 if(mem.motivation.length)mem.answeredTopics.push('motivation');
 if(mem.occupancy)mem.answeredTopics.push('occupancy');
 mem.sellerQuestions=inbound.filter(t=>t.includes('?')).slice(-5);
 const bits=[];
 if(mem.askingPrice)bits.push('ask $'+mem.askingPrice.toLocaleString('en-US'));
 if(mem.condition.length)bits.push('condition: '+mem.condition.join(', '));
 if(mem.timeline)bits.push('timeline: '+mem.timeline);
 if(mem.motivation.length)bits.push('motivation: '+mem.motivation.join(', '));
 if(mem.occupancy)bits.push(mem.occupancy);
 if(mem.objections.length)bits.push('objections: '+mem.objections.join(', '));
 mem.summary=bits.length?bits.join(' · '):null;
 return mem;
}
function memoryContextLines(history){
 const mem=extractMemory(history);
 if(!mem.summary&&!mem.askedTopics.length)return '';
 const lines=['— CONVERSATION MEMORY (seller already told us — NEVER re-ask these; answer their latest question first, one question at a time) —'];
 if(mem.summary)lines.push('Known: '+mem.summary+'.');
 if(mem.answeredTopics.length)lines.push('Already answered, do not ask again: '+mem.answeredTopics.join(', ')+'.');
 const unanswered=mem.askedTopics.filter(t=>!mem.answeredTopics.includes(t));
 if(unanswered.length)lines.push('You already asked about: '+unanswered.join(', ')+' — do not repeat the same question; engage with what they said.');
 if(mem.sellerQuestions.length)lines.push('Seller asked: '+mem.sellerQuestions.map(q=>'"'+q.slice(0,120)+'"').join(' '));
 return lines.join('\n');
}
module.exports={extractMemory,memoryContextLines,TOPICS};
