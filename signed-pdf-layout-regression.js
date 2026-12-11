// signed-pdf-layout-regression.js - Troy Dec 11 2026: Paula signature floated above line, BUYER block split p3/p4.
'use strict';
const zlib=require('zlib');
const {contractPdf,signatureImage,trimToInk,signatureBaselineRow,signaturePlacement}=require('./netlify/functions/contract-pdf.js');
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
// Round 2 (Troy: "Paula's is not sitting on the line"): baseline,
// not ink bottom. Script shape = dense letter body, sparse
// descender tips below (live Paula: 441x73, baseline row 63).
function inkImg(w,h,paint){const rgb=Buffer.alloc(w*h*3,255);
 const set=(x,y)=>{if(x>=0&&x<w&&y>=0&&y<h){const i=(y*w+x)*3;rgb[i]=rgb[i+1]=rgb[i+2]=20;}};
 paint(set);return{w,h,rgb};}
const script=inkImg(441,73,set=>{for(let y=10;y<=63;y++)for(let x=20;x<420;x+=2)set(x,y);
 for(let y=64;y<=69;y++)for(const x of [30,180,400])for(let d=0;d<4;d++)set(x+d,y);});
t('script baseline is letter body (63), not descender tip (69)',signatureBaselineRow(script)===63,signatureBaselineRow(script));
const sp2=signaturePlacement(script);
t('script descenders cross below rule, size capped 32pt/190pt',sp2.belowRule>2&&sp2.h<=32.01&&sp2.w<=190.01,JSON.stringify(sp2));
const hand=inkImg(700,190,set=>{for(let y=5;y<=188;y++)for(let x=10;x<690;x+=3)set(x,y);});
t('hand-drawn dense to bottom does not sink',signatureBaselineRow(hand)===188,signatureBaselineRow(hand));
const stray=inkImg(400,100,set=>{for(let y=5;y<=60;y++)for(let x=10;x<390;x+=2)set(x,y);set(200,99);});
t('stray dot below cannot bury signature (18% cap)',99-signatureBaselineRow(stray)<=18,signatureBaselineRow(stray));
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
 for(const [head,sig,foot,seed] of [['Brenda Onfroy','/Sig_seller1','Printed Name: Brenda',11],['Kamal Malik','/Sig_seller2','Printed Name: Kamal',97],['BUYER:','/Sig_buyer','Authorized Representative',41]]){
   checked++;
   // heading may also occur in audit; use page containing sig and require head+foot there
   const sp=find(sig);
   if(sp<0||!texts[sp].includes(head)||!texts[sp].includes(foot)) splits++;
   else {
     const m=pages[sp].match(new RegExp('([\\d.]+) 0 0 ([\\d.]+) ([\\d.]+) ([\\d.]+) cm '+sig.replace('/','\\/')));
     const rule=[...pages[sp].matchAll(/0\.7 w ([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/g)];
     const below=signaturePlacement(signatureImage({signatureDataUrl:signaturePng(seed)})).belowRule;
     if(!m||+m[2]>32.01||+m[1]>190.01||!rule.some(r=>Math.abs((+m[4])-((+r[2])-below))<0.2)) floats++;
   }
 }
}
t('no signer block splits at any page-bottom offset ('+checked+' blocks)', splits===0, splits);
t('every signature letter baseline sits on its rule, capped size (not ink bottom)', floats===0, floats);
console.log('signed-pdf-layout: '+pass+'/'+(pass+fail));
process.exit(fail?1:0);
