// signed-pdf-layout-regression.js - Troy Dec 11 2026: Paula signature floated above line, BUYER block split p3/p4.
'use strict';
const zlib=require('zlib');
const {contractPdf,signatureImage,trimToInk}=require('./netlify/functions/contract-pdf.js');
let pass=0,fail=0; const t=(n,c,e)=>{c?pass++:(fail++,console.error('FAIL',n,e||''))};
function crc32(buf) {
  let c, table = crc32.table;
  if (!table) { table = crc32.table = []; for (let n = 0; n < 256; n++) { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c; } }
  let crc = 0xffffffff;
  for (const b of buf) crc = table[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function signaturePng(seed) {
  const w = 760, h = 220, raw = Buffer.alloc((w * 4 + 1) * h);
  for (let x = 40; x < 720; x++) {
    const y = Math.round(120 + Math.sin((x + seed) / 38) * 55 + Math.sin((x + seed) / 9) * 12);
    for (let dy = -2; dy <= 2; dy++) {
      const at = (y + dy) * (w * 4 + 1) + 1 + x * 4;
      raw[at] = 17; raw[at + 1] = 24; raw[at + 2] = 60; raw[at + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + png.toString('base64');
}

// ink is centred in a 760x220 canvas: raw placement floats it
const img=signatureImage({signatureDataUrl:signaturePng(11)});
t('signature trimmed to ink, canvas padding gone', img && img.w<700 && img.h<170, img&&img.w+'x'+img.h);
t('blank canvas trims to null', trimToInk({w:2,h:2,rgb:Buffer.alloc(12,255)})===null);
const signer=(role,label,name,seed)=>({role,label,name,status:'signed',typedName:name,signatureDataUrl:signaturePng(seed),signedDate:'2026-12-11',signedAt:'2026-12-11T18:32:20.000Z'});
function pagesOf(pdf){
  const out=[]; let s=pdf.toString('latin1');
  for(const m of s.matchAll(/stream\n/g)){ const a=m.index+7,b=s.indexOf('\nendstream',a);
    try{const d=zlib.inflateSync(pdf.slice(a,b)).toString('latin1'); if(d.includes(' Tf ')) out.push(d);}catch(e){} }
  return out;
}
// Sweep filler so signer blocks land at every page-bottom offset
let splits=0, floats=0, checked=0;
for(let n=0;n<70;n++){
 const filler=Array.from({length:n},(_,i)=>'Clause line '+(i+1)+' of the agreement text.').join('\n');
 const text=['AGREEMENT TO PURCHASE REAL ESTATE','',filler,'','SIGNATURES & EXECUTION:','',
  'Seller 1: Brenda Onfroy','Signature: ______________________________ Date: ______________','Printed Name: Brenda Onfroy','',
  'Seller 2: Kamal Malik','Signature: ______________________________ Date: ______________','Printed Name: Kamal Malik','',
  'BUYER: FITNESS LEAD MACHINE LLC (or assigns)','Signature: ______________________________ Date: ______________','Authorized Representative: Paula Thomas'].join('\n');
 const pdf=contractPdf({id:'fixture',kind:'purchase',templateName:'AGREEMENT TO PURCHASE REAL ESTATE FLORIDA',propertyAddress:'2224 W 44th St',contractText:text,
   signers:[signer('seller1','Seller 1','Brenda Onfroy',11),signer('seller2','Seller 2','Kamal Malik',97),signer('buyer','Buyer','Paula Thomas',41)]});
 const pages=pagesOf(pdf);
 const texts=pages.map(p=>[...p.matchAll(/\((?:\\.|[^\\()])*\) Tj/g)].map(m=>m[0].slice(1,-4).replace(/\\([()\\])/g,'$1')).join(''));
   const find=(x)=>pages.findIndex(p=>p.includes(x));
 for(const [head,sig,foot] of [['Brenda Onfroy','/Sig_seller1','Printed Name: Brenda'],['Kamal Malik','/Sig_seller2','Printed Name: Kamal'],['BUYER:','/Sig_buyer','Authorized Representative']]){
   checked++;
   // heading may also occur in audit; use page containing sig and require head+foot there
   const sp=find(sig);
   if(sp<0||!texts[sp].includes(head)||!texts[sp].includes(foot)) splits++;
   else {
     const m=pages[sp].match(new RegExp('([\\d.]+) 0 0 ([\\d.]+) ([\\d.]+) ([\\d.]+) cm '+sig.replace('/','\\/')));
     const rule=[...pages[sp].matchAll(/0\.7 w ([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/g)];
     if(!m||!rule.some(r=>Math.abs((+m[4])-(+r[2])-1)<0.2)) floats++;
   }
 }
}
t('no signer block splits at any page-bottom offset ('+checked+' blocks)', splits===0, splits);
t('every ink-trimmed signature bottom sits 1pt on its rule', floats===0, floats);
console.log('signed-pdf-layout: '+pass+'/'+(pass+fail));
process.exit(fail?1:0);
