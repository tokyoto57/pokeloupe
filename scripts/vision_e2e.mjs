// Test de bout en bout : le vrai vision-worker.js et les vraies règles de app.js (langue, base, vote), sur des images préparées par vision_e2e.py
import fs from 'node:fs'; import vm from 'node:vm'; import { createRequire } from 'node:module';
const R=process.cwd()+'/'; const require=createRequire(import.meta.url);
let ort; try { ort=require(process.env.ORT); } catch(e){ console.error('noort',e.message); process.exit(1); }
let done; const ctx={ console, performance, setTimeout, self:{location:{href:'http://x/'}}, URL, ort:{...ort, env:{wasm:{}}, InferenceSession:{create:(b)=>ort.InferenceSession.create(b,{intraOpNumThreads:1})}}, importScripts(){}, postMessage(m){ if(m.t!=='load') done(m); }, fetch:async u=>{ const b=fs.readFileSync(R+u.split('?')[0]); let s=0; return {ok:true, body:{getReader:()=>({read:async()=>s++?{done:true}:{done:false,value:new Uint8Array(b)}})}}; },
 Float32Array,Int8Array,Uint8Array,Int32Array,Float64Array,Array,Math,Promise,Error,Set,Object,String,parseInt,JSON };
vm.createContext(ctx); vm.runInContext(fs.readFileSync(R+'vision-worker.js','utf8')+'\n;globalThis.__on=typeof onmessage!=="undefined"?onmessage:self.onmessage;',ctx);
const m=JSON.parse(fs.readFileSync(R+'data/vision/cards.json')); const call=d=>new Promise(r=>{done=r; ctx.__on({data:d});});
const rr=await call({t:'init',v:m.v,files:m.files,dim:m.dim,off:m.off,txt:m.txt,tw:m.tw,keys:m.cards.map(c=>c[0]),size:m.size,scale:m.scale,base:m.cards.map(c=>({j:2,c:3})[c[0][0]]||1)}); if(rr.t!=='ready') throw new Error(JSON.stringify(rr));
// Règles de l'appli, lues dans app.js
const A=fs.readFileSync(R+'app.js','utf8'), cut=(a,b)=>{ const i=A.indexOf(a); if(i<0) throw new Error(a); return A.slice(i,A.indexOf(b,i)); };
const src=["const baseLang=()=>'fr', scanLang='auto', scanZh='zh-cn', idb={}, visMeta=M;", A.match(/^const INTL = .*$/m)[0], A.match(/^const isAsia = .*$/m)?.[0]||"const isAsia=l=>ASIA.includes(l);", A.match(/^const VT = .*$/m)[0], A.match(/^const isGood = .*$/m)?.[0]||cut('function isGood','\n}')+'\n}', cut('const NET_LANGS =','function bindScanLangs'), 'return {readLang,candsOf,isGood,VT};'].join('\n');
const {readLang,candsOf,isGood,VT}=new Function('M',src)(m);
const items=JSON.parse(fs.readFileSync(process.argv[2]+'.json')), fd=fs.openSync(process.argv[2]), NF=+process.argv[4], SZ=720*1008*4, out=[]; let t0=performance.now();
for(let n=0;n<items.length;n++){ let votes=[], ans=null, last=null;
  for(let f=0;f<NF&&!ans;f++){ const b=Buffer.alloc(SZ); fs.readSync(fd,b,0,SZ,(n*NF+f)*SZ); const r=await call({t:'look',n,px:new Uint8ClampedArray(b.buffer),W:720,H:1008}); if(r.t==='err') throw new Error(r.m);
    if(r.p<.5) continue; last=r; const good=isGood(r.f)||isGood(r.j)||isGood(r.c); votes.push(good?r:null); if(!good) continue;
    const vs=votes.filter(Boolean),{l:L,p:lp}=readLang(vs),ls=vs.map(v=>new Map(candsOf(v,L))),sum=new Map(); for(const v of ls)for(const[i,s]of v)sum.set(i,(sum.get(i)||0)+s);
    const rk=[...sum].sort((a,b)=>b[1]-a[1]),k=ls.length,best=rk[0]?.[0],lead=ls.filter(v=>v.size&&Math.max(...v.values())-(v.get(best)??0)<VT.amb).length,need=rk[0][1]/k>=.68&&(rk[0][1]-(rk[1]?.[1]??0))/k>=.08?2:3,avg=rk.slice(0,2).map(([i,x])=>[i,x/k]),lt=[...ls[k-1]].sort((a,b)=>b[1]-a[1])[0];
    if(lead>=need&&isGood(avg)&&lt[1]-(ls[k-1].get(best)??0)<VT.amb) ans={k:m.cards[best][0],L,lp,f:f+1,no:vs.map(v=>v.no).filter(Boolean).pop()}; }
  out.push({...items[n],ans,l1:last&&last.lang&&readLang([last]).l}); }
fs.writeFileSync(process.argv[3],JSON.stringify(out)); console.log('ms/image',Math.round((performance.now()-t0)/items.length/NF));
