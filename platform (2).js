/* Mein Ort · Plattform-Schicht für die eigenständige App
   Ersetzt die claude.ai-Funktionen: Speicher + Abgleich (Google Drive), Kalender (Google Calendar, nur lesen),
   KI (aus / Claude-Chat kopieren), Datei-Downloads. */
(function(){
  "use strict";
  const CFG = window.MEINORT_CONFIG || {};
  const LS = {
    get(k,d){ try{ const v=localStorage.getItem(k); return v==null?d:JSON.parse(v); }catch(e){ return d; } },
    set(k,v){ try{ localStorage.setItem(k,JSON.stringify(v)); }catch(e){} },
    del(k){ try{ localStorage.removeItem(k); }catch(e){} }
  };
  /* Modus: volle App oder „Küche“ (nur Essen, Einkauf, Rezepte) für den Partner */
  const MODE = typeof window.MO_MODE_EARLY==="string" ? window.MO_MODE_EARLY : (/[?&]essen\b/.test(location.search) ? "essen" : "");
  window.MO_MODE = MODE;
  const SCOPES = MODE==="essen"
    ? "https://www.googleapis.com/auth/drive.file"
    : "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.appdata https://www.googleapis.com/auth/drive.file";
  const clientId = () => (LS.get("mo-gclient","") || CFG.googleClientId || "").trim();
  const redirectUri = () => location.origin + location.pathname.replace(/[^/]*$/,"");

  /* ---------- Rückkehr von Google (Token im Hash) ---------- */
  (function readRedirect(){
    const h = location.hash.slice(1);
    if(!/(^|&)(access_token|error)=/.test(h)) return;
    const p = new URLSearchParams(h);
    let back = "heute", m="";
    try{ const st=JSON.parse(atob(p.get("state")||"")); back = st.v || "heute"; m=st.m||""; }catch(e){}
    if(p.get("access_token")){
      LS.set("mo-gtoken",{t:p.get("access_token"),exp:Date.now()+(Number(p.get("expires_in"))||3600)*1000-60000});
      LS.set("mo-gconnected",true); LS.del("mo-gerror");
    } else {
      LS.set("mo-gerror",p.get("error")||"unbekannt");
    }
    history.replaceState(null,"",redirectUri()+(m==="essen"?"kueche.html":"")+"#"+back);
  })();

  const token = () => { const t=LS.get("mo-gtoken",null); return t&&t.exp>Date.now()?t.t:null; };
  function googleLogin(silent){
    const id=clientId(); if(!id) return false;
    const st=btoa(JSON.stringify({v:(location.hash.slice(1)||"heute"),m:MODE}));
    const u=new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search=new URLSearchParams({client_id:id,redirect_uri:redirectUri(),response_type:"token",scope:SCOPES,include_granted_scopes:"true",state:st,...(silent?{prompt:"none"}:{prompt:"consent"})}).toString();
    if(silent) LS.set("mo-gsilent",Date.now());
    location.assign(u.toString()); return true;
  }
  /* Beim Öffnen: abgelaufenes Token still erneuern (höchstens alle 10 Minuten versuchen) */
  function maybeSilentRefresh(){
    if(!clientId()||token()||!LS.get("mo-gconnected",false)||!navigator.onLine) return;
    if(LS.get("mo-gerror","")==="interaction_required"||LS.get("mo-gerror","")==="login_required"||LS.get("mo-gerror","")==="consent_required") return;
    if(Date.now()-LS.get("mo-gsilent",0)<10*60000) return;
    googleLogin(true);
  }
  async function gfetch(url,opt){
    const t=token(); if(!t){ const e=new Error("Nicht mit Google verbunden"); e.code="needs_reauth"; throw e; }
    const r=await fetch(url,{...(opt||{}),headers:{...((opt&&opt.headers)||{}),Authorization:"Bearer "+t}});
    if(r.status===401){ LS.del("mo-gtoken"); const e=new Error("Google-Anmeldung abgelaufen"); e.code="needs_reauth"; throw e; }
    if(!r.ok){ const e=new Error("Google meldet Fehler "+r.status); e.code="tool_error"; e.retryable=r.status>=500||r.status===429; throw e; }
    return r;
  }

  /* ---------- Speicher + Abgleich über Google Drive (App-Datenordner) ---------- */
  const FILE="meinort-daten.json";
  let fileId=LS.get("mo-gfile",null), lastRemote=null;
  async function findFile(){
    if(fileId) return fileId;
    const r=await gfetch("https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,name,modifiedTime)&q="+encodeURIComponent(`name='${FILE}'`));
    const j=await r.json(); fileId=j.files&&j.files[0]?j.files[0].id:null; if(fileId) LS.set("mo-gfile",fileId); return fileId;
  }
  async function readRemote(){
    const id=await findFile(); if(!id) return null;
    try{ const r=await gfetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`); return await r.json(); }
    catch(e){ if(String(e.message).includes("404")){ fileId=null; LS.del("mo-gfile"); return null; } throw e; }
  }
  async function writeRemote(data){
    const body=JSON.stringify(data);
    const id=await findFile();
    if(id){ await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`,{method:"PATCH",headers:{"Content-Type":"application/json"},body}); return; }
    const meta={name:FILE,parents:["appDataFolder"],mimeType:"application/json"};
    const b="mo"+Math.random().toString(36).slice(2);
    const multipart=`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${body}\r\n--${b}--`;
    const r=await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+b},body:multipart});
    const j=await r.json(); fileId=j.id; LS.set("mo-gfile",fileId);
  }
  const snap=(data)=>({exists:!!data,data:()=>data});
  const dbApi={
    doc(){ return {
      onSnapshot(cb,err){
        if(!token()){ setTimeout(()=>err&&err(new Error("offline")),0); return ()=>{}; }
        (async()=>{
          try{
            if(LS.get("mo-pending",false)){ // Änderungen auf diesem Gerät, die noch nicht hochgeladen sind, gewinnen
              const local=LS.get("meinort-state-v1",null); if(local){ await writeRemote(local); LS.set("mo-pending",false); lastRemote=JSON.stringify(local); cb(snap(local)); }
            } else { const d=await readRemote(); lastRemote=d?JSON.stringify(d):null; cb(snap(d)); }
            LS.set("mo-synced",true);
          }catch(e){ err&&err(e); return; }
          const poll=async()=>{ if(document.hidden||!token()) return; try{ const d=await readRemote(); const j=d?JSON.stringify(d):null; if(j&&j!==lastRemote){ lastRemote=j; cb(snap(d)); } }catch(e){} };
          setInterval(poll,45000); document.addEventListener("visibilitychange",()=>{ if(!document.hidden) poll(); });
        })();
        return ()=>{};
      },
      async set(data){
        if(!token()){ if(LS.get("mo-synced",false)) LS.set("mo-pending",true); throw Object.assign(new Error("offline"),{code:"offline"}); }
        try{ await writeRemote(data); lastRemote=JSON.stringify(data); LS.set("mo-pending",false); }
        catch(e){ if(LS.get("mo-synced",false)) LS.set("mo-pending",true); throw e; }
      }
    }; }
  };


  /* ---------- Gemeinsamer Essensteil (geteilte Datei in Google Drive) ---------- */
  const SH_NAME="Mein Ort – Essen (geteilt).json";
  const isObj=v=>v&&typeof v==="object"&&!Array.isArray(v);
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const hasIds=a=>Array.isArray(a)&&a.length>0&&a.every(x=>isObj(x)&&x.id!=null);
  const prim=a=>Array.isArray(a)&&a.every(x=>x==null||typeof x!=="object");
  function merge3(b,l,r){
    if(same(l,r)) return l;
    if(same(l,b)) return r;
    if(same(r,b)) return l;
    if((hasIds(l)||hasIds(r))&&(l==null||hasIds(l)||!l.length)&&(r==null||hasIds(r)||!r.length)){
      const B=new Map((Array.isArray(b)?b:[]).filter(isObj).map(x=>[x.id,x])), Lm=new Map((l||[]).map(x=>[x.id,x])), Rm=new Map((r||[]).map(x=>[x.id,x]));
      const order=[...(r||[]).map(x=>x.id),...(l||[]).map(x=>x.id).filter(id=>!Rm.has(id))], out=[];
      for(const id of order){ const bi=B.get(id), li=Lm.get(id), ri=Rm.get(id);
        if(li&&ri){ out.push(merge3(bi,li,ri)); continue; }
        if(li&&!ri){ if(bi&&same(li,bi)) continue; out.push(li); continue; }
        if(!li&&ri){ if(bi&&same(ri,bi)) continue; out.push(ri); } }
      return out;
    }
    if(Array.isArray(l)&&Array.isArray(r)&&prim(l)&&prim(r)&&l.length!==7&&r.length!==7){
      const bs=new Set(Array.isArray(b)?b.map(String):[]), ls=new Set(l.map(String)), rs=new Set(r.map(String)), out=[], seen=new Set();
      for(const x of [...r,...l]){ const k=String(x); if(seen.has(k)) continue; seen.add(k);
        const inL=ls.has(k), inR=rs.has(k), inB=bs.has(k);
        if((inL&&inR)||(inL&&!inB)||(inR&&!inB)) out.push(x); }
      return out;
    }
    if(Array.isArray(l)&&Array.isArray(r)){ const n=Math.max(l.length,r.length), bb=Array.isArray(b)?b:[], out=[];
      for(let i=0;i<n;i++) out.push(merge3(bb[i],l[i],r[i])); return out; }
    if(isObj(l)&&isObj(r)){ const bb=isObj(b)?b:{}, out={};
      for(const k of new Set([...Object.keys(r),...Object.keys(l)])){
        const inL=k in l, inR=k in r, inB=k in bb;
        if(inL&&inR){ const v=merge3(bb[k],l[k],r[k]); if(v!==undefined) out[k]=v; }
        else if(inL){ if(inB&&same(l[k],bb[k])) continue; out[k]=l[k]; }
        else if(inR){ if(inB&&same(r[k],bb[k])) continue; out[k]=r[k]; } }
      return out; }
    if(l===undefined&&same(r,b)) return undefined;
    if(r===undefined&&same(l,b)) return undefined;
    return l!==undefined?l:r;
  }
  const SH={
    keys:()=>(window.MO_APP&&MO_APP.keys)||[],
    id(){ return LS.get("mo-shared-id",null)||(window.MO_APP&&MO_APP.get().sharedFileId)||null; },
    part(){ const st=window.MO_APP?MO_APP.get():{}, o={}; SH.keys().forEach(k=>{ if(st[k]!==undefined) o[k]=JSON.parse(JSON.stringify(st[k])); }); return o; },
    busy:false, again:false, err:"", t:0, last:0
  };
  let shBy="";
  async function shRead(id){ const r=await gfetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`); const j=await r.json(); shBy=isObj(j)&&typeof j.by==="string"?j.by:""; return isObj(j)&&isObj(j.data)?j.data:{}; }
  async function shWrite(id,data){ await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${id}?uploadType=media`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({v:1,app:"Mein Ort",updated:new Date().toISOString(),by:(window.MO_APP&&MO_APP.who&&MO_APP.who())||"",data})}); }
  async function sharedSync(){
    const id=SH.id(); if(!id||!token()||!window.MO_APP) return;
    if(SH.busy){ SH.again=true; return; } SH.busy=true;
    try{
      const R=await shRead(id), L=SH.part(), B=LS.get("mo-shared-base",null);
      const M=B?merge3(B,L,R):Object.assign({},R,Object.fromEntries(Object.entries(L).filter(([k])=>!(k in R))));
      SH.keys().forEach(k=>{ if(M[k]===undefined) delete M[k]; });
      if(!same(M,L)){ const lines=B&&MO_APP.describe?MO_APP.describe(L,M):[]; const by=shBy; MO_APP.applyShared(M); if(lines.length&&MO_APP.notice) MO_APP.notice(by,lines); }
      if(!same(M,R)){ await shWrite(id,M); const chk=await shRead(id); if(same(chk,M)) LS.set("mo-shared-base",M); else { LS.set("mo-shared-base",R); SH.again=true; } }
      else LS.set("mo-shared-base",M);
      SH.err=""; SH.last=Date.now();
    }catch(e){ SH.err=e&&e.code==="needs_reauth"?"reauth":(String(e.message).includes("403")||String(e.message).includes("404"))?"access":"net"; }
    finally{ SH.busy=false; if(SH.again){ SH.again=false; setTimeout(sharedSync,800); } }
  }
  window.MO_SHARED={
    active:()=>!!SH.id(),
    touch(){ if(!SH.id()) return; clearTimeout(SH.t); SH.t=setTimeout(sharedSync,1500); },
    sync:sharedSync, status:()=>({id:SH.id(),err:SH.err,last:SH.last}),
    async create(email){
      if(!token()) throw Object.assign(new Error("Bitte zuerst mit Google verbinden."),{code:"needs_reauth"});
      const data=SH.part(), meta={name:SH_NAME,mimeType:"application/json",description:"Gemeinsamer Essensteil von „Mein Ort“: Einkauf, Wochenplan, Rezepte, Vorrat."};
      const b="mo"+Math.random().toString(36).slice(2);
      const body=`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify({v:1,app:"Mein Ort",updated:new Date().toISOString(),data})}\r\n--${b}--`;
      let id=SH.id();
      if(!id){ const r=await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+b},body}); id=(await r.json()).id;
        LS.set("mo-shared-id",id); LS.set("mo-shared-base",data); MO_APP.setMeta({sharedFileId:id}); }
      if(email){ await gfetch(`https://www.googleapis.com/drive/v3/files/${id}/permissions?sendNotificationEmail=true&emailMessage=${encodeURIComponent("Hier ist unsere gemeinsame Essensliste aus „Mein Ort“. Öffne "+location.origin+location.pathname.replace(/[^/]*$/,"")+"kueche.html und wähle die Datei einmal aus.")}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({role:"writer",type:"user",emailAddress:email})});
        MO_APP.setMeta({sharedWith:email}); }
      return id;
    },
    stop(){ LS.del("mo-shared-id"); LS.del("mo-shared-base"); window.MO_APP&&MO_APP.setMeta({sharedFileId:null}); },
    /* Gemeinsame Datei ohne Auswahlfenster finden (klappt, sobald das Konto sie einmal ausgewählt hat, egal auf welchem Gerät) */
    async find(){
      if(!token()) return null;
      try{ const r=await gfetch("https://www.googleapis.com/drive/v3/files?pageSize=10&orderBy=modifiedTime%20desc&fields=files(id,name)&q="+encodeURIComponent(`name='${SH_NAME.replace(/'/g,"\\'")}' and trashed=false`));
        if(!r.ok) return null; const j=await r.json(); const f=j.files&&j.files[0]; if(!f) return null;
        LS.set("mo-shared-id",f.id); LS.del("mo-shared-base"); sharedSync(); return f.id; }catch(e){ return null; }
    },
    async pick(){
      const found=await this.find(); if(found) return found;
      const key=(CFG.googleApiKey||"").trim(), appId=(CFG.googleProjectNumber||String(clientId()).split("-")[0]||"").trim();
      if(!key) throw new Error("Für die Dateiauswahl fehlt noch der API-Schlüssel in config.js.");
      if(!token()) throw Object.assign(new Error("Bitte zuerst mit Google anmelden."),{code:"needs_reauth"});
      if(!window.gapi) await new Promise((res,rej)=>{ const sc=document.createElement("script"); sc.src="https://apis.google.com/js/api.js"; sc.onload=res; sc.onerror=()=>rej(new Error("Die Google-Dateiauswahl konnte nicht geladen werden.")); document.head.appendChild(sc); });
      await new Promise(res=>gapi.load("picker",res));
      return new Promise((res,rej)=>{
        const P=google.picker;
        const shared=new P.DocsView(P.ViewId.DOCS).setMimeTypes("application/json").setOwnedByMe(false).setMode(P.DocsViewMode.LIST).setQuery("Mein Ort");
        const all=new P.DocsView(P.ViewId.DOCS).setMimeTypes("application/json").setMode(P.DocsViewMode.LIST).setQuery("Mein Ort");
        new P.PickerBuilder().setTitle("Gemeinsame Essensliste auswählen").setLocale("de").addView(shared).addView(all).setOAuthToken(token()).setDeveloperKey(key).setAppId(appId)
          .setCallback(d=>{ if(d.action===P.Action.PICKED){ const id=d.docs[0].id; LS.set("mo-shared-id",id); LS.del("mo-shared-base"); res(id); sharedSync(); } else if(d.action===P.Action.CANCEL) rej(Object.assign(new Error("Abgebrochen"),{code:"cancelled"})); }).build().setVisible(true);
      });
    }
  };
  setInterval(()=>{ if(!document.hidden) sharedSync(); },25000);
  document.addEventListener("visibilitychange",()=>{ if(!document.hidden) sharedSync(); });
  addEventListener("load",()=>setTimeout(()=>{ if(MODE==="essen"&&!LS.get("mo-shared-id",null)&&token()) window.MO_SHARED.find().then(id=>{ if(id) setTimeout(()=>window.render&&window.render(),1500); }); else sharedSync(); },1200));

  /* ---------- Fotos (Gerät + Google Drive App-Ordner) ---------- */
  const IDB=()=>new Promise((res,rej)=>{ const r=indexedDB.open("meinort-fotos",1); r.onupgradeneeded=()=>r.result.createObjectStore("fotos"); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
  const idbDo=async(mode,fn)=>{ const db=await IDB(); return new Promise((res,rej)=>{ const tx=db.transaction("fotos",mode); const st=tx.objectStore("fotos"); const rq=fn(st); tx.oncomplete=()=>res(rq&&rq.result); tx.onerror=()=>rej(tx.error); }); };
  const pmap=()=>LS.get("mo-photomap",{}), setPmap=m=>LS.set("mo-photomap",m);
  async function findPhotoFile(id){ const m=pmap(); if(m[id]) return m[id];
    const r=await gfetch("https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id)&q="+encodeURIComponent(`name='foto-${id}.jpg'`)); const j=await r.json();
    const fid=j.files&&j.files[0]?j.files[0].id:null; if(fid){ m[id]=fid; setPmap(m); } return fid; }
  async function uploadPhoto(id,blob){
    const meta={name:`foto-${id}.jpg`,parents:["appDataFolder"],mimeType:"image/jpeg"};
    const b="mo"+Math.random().toString(36).slice(2);
    const body=new Blob([`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: image/jpeg\r\n\r\n`,blob,`\r\n--${b}--`]);
    const r=await gfetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id",{method:"POST",headers:{"Content-Type":"multipart/related; boundary="+b},body});
    const j=await r.json(); const m=pmap(); m[id]=j.id; setPmap(m);
  }
  async function flushPhotos(){
    if(!token()) return; const pend=LS.get("mo-photo-pending",[]); if(!pend.length) return; const left=[];
    for(const id of pend){ try{ const blob=await idbDo("readonly",st=>st.get(id)); if(blob) await uploadPhoto(id,blob); }catch(e){ left.push(id); } }
    LS.set("mo-photo-pending",left);
    const dels=LS.get("mo-photo-deletes",[]), dleft=[];
    for(const id of dels){ try{ const fid=await findPhotoFile(id); if(fid) await gfetch(`https://www.googleapis.com/drive/v3/files/${fid}`,{method:"DELETE"}); const m=pmap(); delete m[id]; setPmap(m); }catch(e){ dleft.push(id); } }
    LS.set("mo-photo-deletes",dleft);
  }
  window.MO_PHOTOS={
    async put(id,blob){ await idbDo("readwrite",st=>st.put(blob,id)); const p=LS.get("mo-photo-pending",[]); p.push(id); LS.set("mo-photo-pending",p); flushPhotos().catch(()=>{}); },
    async get(id){ let blob=null; try{ blob=await idbDo("readonly",st=>st.get(id)); }catch(e){}
      if(blob) return blob; if(!token()) return null;
      const fid=await findPhotoFile(id); if(!fid) return null;
      const r=await gfetch(`https://www.googleapis.com/drive/v3/files/${fid}?alt=media`); blob=await r.blob();
      try{ await idbDo("readwrite",st=>st.put(blob,id)); }catch(e){} return blob; },
    async del(id){ try{ await idbDo("readwrite",st=>st.delete(id)); }catch(e){}
      LS.set("mo-photo-pending",LS.get("mo-photo-pending",[]).filter(x=>x!==id));
      const d=LS.get("mo-photo-deletes",[]); d.push(id); LS.set("mo-photo-deletes",d); flushPhotos().catch(()=>{}); }
  };
  addEventListener("load",()=>setTimeout(()=>flushPhotos().catch(()=>{}),2500));
  document.addEventListener("visibilitychange",()=>{ if(!document.hidden) flushPhotos().catch(()=>{}); });

  /* ---------- Google Kalender (nur lesen) ---------- */
  const calCache=LS.get("mo-calcache",{});
  const rfc=s=>{ const d=new Date(s); return isNaN(d)?s:d.toISOString(); };
  const mcpApi={
    async callTool(server,tool,input){
      const key=tool+"|"+JSON.stringify(input||{});
      try{
        let payload;
        if(tool==="list_calendars"){
          const r=await gfetch("https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250");
          const j=await r.json(); payload={calendars:(j.items||[]).map(c=>({id:c.id,summary:c.summaryOverride||c.summary||"",primary:!!c.primary}))};
        } else if(tool==="list_events"){
          const q=new URLSearchParams({timeMin:rfc(input.startTime),timeMax:rfc(input.endTime),singleEvents:"true",orderBy:"startTime",maxResults:String(input.pageSize||250)});
          const r=await gfetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.calendarId)}/events?`+q);
          const j=await r.json(); payload={events:j.items||[]};
        } else throw Object.assign(new Error("Unbekannt"),{code:"tool_error"});
        calCache[key]={p:payload,at:Date.now()}; try{ localStorage.setItem("mo-calcache",JSON.stringify(calCache)); }catch(e){}
        return {payload};
      }catch(e){
        if(calCache[key]) return {payload:calCache[key].p,cache:{storedAt:calCache[key].at}};
        throw e;
      }
    },
    async invalidate(){}
  };

  /* ---------- KI: aus / Claude-Chat (kopieren und einfügen) ---------- */
  const aiCfg=()=>{ const c=LS.get("mo-ai",{mode:"chat"}); return {mode:c.mode==="off"?"off":"chat"}; };
  function extractJSON(t){
    t=String(t||"").trim(); const f=t.match(/```(?:json)?\s*([\s\S]*?)```/); if(f) t=f[1].trim();
    const a=t.search(/[\[{]/); if(a>0) t=t.slice(a);
    const end=Math.max(t.lastIndexOf("}"),t.lastIndexOf("]")); if(end>=0) t=t.slice(0,end+1);
    return JSON.parse(t);
  }
  function viaChat(prompt,wantJSON){
    return new Promise((resolve,reject)=>{
      const dlg=document.createElement("dialog"); dlg.className="mo-chat";
      const full=prompt+(wantJSON?"\n\n(Bitte antworte ausschließlich mit dem JSON, ohne weiteren Text.)":"");
      dlg.innerHTML=`<form method="dialog"><h2>✨ Mit Claude fragen</h2>
        <ol class="mo-steps"><li>Tippe auf <strong>„Frage kopieren & Claude öffnen“</strong>.</li><li>Füge die Frage in Claude ein und schick sie ab.</li><li>Kopiere Claudes Antwort, komm zurück und füge sie unten ein.</li></ol>
        <p><button type="button" class="btn primary" data-mo="copy">Frage kopieren & Claude öffnen</button></p>
        <details><summary>Frage anzeigen</summary><textarea readonly class="mo-q"></textarea></details>
        <label class="f" for="mo-ans">Claudes Antwort hier einfügen</label><textarea id="mo-ans" placeholder="{ … }" style="min-height:120px"></textarea>
        <p class="mo-err muted" aria-live="polite"></p>
        <div class="dlg-actions"><button type="button" class="btn" data-mo="cancel">Abbrechen</button><button type="button" class="btn primary" data-mo="ok">Übernehmen</button></div></form>`;
      document.body.appendChild(dlg); dlg.querySelector(".mo-q").value=full; dlg.showModal();
      const done=(fn,v)=>{ dlg.close(); dlg.remove(); fn(v); };
      dlg.addEventListener("cancel",e=>{ e.preventDefault(); done(reject,Object.assign(new Error("Abgebrochen"),{code:"cancelled"})); });
      dlg.addEventListener("click",async e=>{
        const b=e.target.closest("[data-mo]"); if(!b) return;
        if(b.dataset.mo==="copy"){ try{ await navigator.clipboard.writeText(full); b.textContent="Kopiert ✓ Claude wird geöffnet …"; }catch(err){ dlg.querySelector("details").open=true; const q=dlg.querySelector(".mo-q"); q.focus(); q.select(); b.textContent="Bitte Frage unten markieren und kopieren"; } window.open("https://claude.ai/new","_blank"); }
        if(b.dataset.mo==="cancel") done(reject,Object.assign(new Error("Abgebrochen"),{code:"cancelled"}));
        if(b.dataset.mo==="ok"){ const t=dlg.querySelector("#mo-ans").value; if(!t.trim()) return;
          if(!wantJSON) return done(resolve,t);
          try{ done(resolve,extractJSON(t)); }catch(err){ dlg.querySelector(".mo-err").textContent="Das sieht nicht wie Claudes JSON-Antwort aus. Bitte die ganze Antwort kopieren."; } }
      });
    });
  }
  function makeSample(){
    const ask=async(input,wantJSON)=>{
      const prompt=Array.isArray(input)?input.map(m=>m.content).join("\n\n"):String(input);
      const c=aiCfg();
      return viaChat(prompt,wantJSON);
    };
    const sample=async(input)=>({text:await ask(input,false),truncated:false});
    sample.json=(input)=>ask(input,true);
    sample.limits=async()=>({images:false});
    return sample;
  }

  /* ---------- Downloads ---------- */
  const dlApi={ async save({filename,data}){ const blob=data instanceof Blob?data:new Blob([data],{type:/\.pdf$/i.test(filename)?"application/pdf":"application/octet-stream"}); const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=filename; document.body.appendChild(a); a.click(); setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },4000); } };

  /* ---------- window.claude-Ersatz ---------- */
  window.claude={ use: async (name)=>{
    if(name==="db") return MODE==="essen"?null:dbApi;
    if(name==="user") return {id:async()=>"me"};
    if(name==="mcp") return MODE==="essen"?null:mcpApi;
    if(name==="downloads") return dlApi;
    if(name==="sample") return aiCfg().mode==="off"?null:makeSample();
    return null;
  }};

  /* ---------- Einstellungen „App & Verbindungen“ ---------- */
  const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const isIOS=/iphone|ipad|ipod/i.test(navigator.userAgent), standalone=window.navigator.standalone||matchMedia("(display-mode: standalone)").matches;
  const appLink=()=>location.origin+location.pathname.replace(/[^/]*$/,"")+"kueche.html";
  function shareHTML(){
    const st=window.MO_SHARED.status(), me=window.MO_APP?MO_APP.get():{};
    if(!st.id) return `<h2>Essen gemeinsam nutzen</h2><p class="muted">Teile Einkauf, Wochenplan, Rezepte und Vorrat mit deinem Partner. Er bekommt eine eigene App nur mit dem Essensteil, eure Änderungen gleichen sich gegenseitig ab.</p>
      <form data-plat-form="share" class="addrow"><input type="email" name="email" required placeholder="Google-Adresse deines Partners" aria-label="Google-Adresse deines Partners" autocomplete="email"><button class="btn primary">Teilen</button></form><p class="muted" data-share-msg aria-live="polite"></p>`;
    return `<h2>Essen gemeinsam nutzen</h2><p class="muted">✅ Geteilt${me.sharedWith?` mit ${esc(me.sharedWith)}`:""}.${st.err==="reauth"||st.err==="access"?" ⚠️ Der Abgleich braucht eine neue Anmeldung: tippe oben auf „Neu verbinden“.":st.last?` Zuletzt abgeglichen um ${new Date(st.last).toLocaleTimeString("de-DE",{hour:"2-digit",minute:"2-digit"})} Uhr.`:""}</p>
      <p class="muted">Link für deinen Partner: <code>${esc(appLink())}</code></p>
      <p><button type="button" class="btn" data-plat="share-copy">Link kopieren</button> <button type="button" class="btn" data-plat="share-sync">Jetzt abgleichen</button></p>
      <form data-plat-form="share" class="addrow"><input type="email" name="email" placeholder="Weitere Person einladen (Google-Adresse)" aria-label="Weitere Person einladen"><button class="btn">Einladen</button></form><p class="muted" data-share-msg aria-live="polite"></p>`;
  }
  window.MO_PLATFORM={
    kitchenSetupHTML(){
      const t=token(), st=window.MO_SHARED.status();
      if(st.id&&t) return st.err==="access"?`<div class="mo-kitchen"><p>⚠️ Auf die gemeinsame Liste kann gerade nicht zugegriffen werden.</p><p><button class="btn primary" data-plat="pick">Liste neu auswählen</button></p></div>`:"";
      return `<div class="mo-kitchen"><h2>Willkommen in der Küche 🍲</h2><p>Hier teilt ihr Einkauf, Wochenplan, Rezepte und Vorrat. So verbindest du dich einmalig:</p>
        <ol><li>${t?"✅ Mit Google angemeldet":`<button class="btn primary" data-plat="glogin">Mit Google anmelden</button>`}</li>
        <li>${st.id?"✅ Gemeinsame Liste verbunden":`<button class="btn ${t?"primary":""}" data-plat="pick" ${t?"":"disabled"}>Gemeinsame Liste auswählen</button><br><small class="muted">Wähle die Datei „Mein Ort – Essen (geteilt)“, die mit dir geteilt wurde.<br>Meldet Google „Zugriff nicht möglich“: Öffne diese Seite einmal am Computer (oder in Safari), melde dich an und wähle die Datei dort aus. Danach findet die App auf dem Handy die Liste von selbst.</small>`}</li></ol><p class="muted" data-share-msg aria-live="polite"></p></div>`;
    },
    settingsHTML(){
      const c=aiCfg(), t=token(), con=LS.get("mo-gconnected",false), err=LS.get("mo-gerror",""), pend=LS.get("mo-pending",false);
      const gstat=!clientId()?"Noch keine Google-Client-ID eingetragen.":t?(MODE==="essen"?"✅ Angemeldet. Die gemeinsame Liste wird abgeglichen.":"✅ Verbunden. Kalender und Abgleich laufen."):con?"⏸️ Anmeldung abgelaufen. Tippe auf „Mit Google verbinden“.":"Nicht verbunden.";
      return `<section class="mo-set">
        ${isIOS&&!standalone?`<div class="mo-hint">📲 <strong>Als App installieren:</strong> Tippe in Safari unten auf <strong>Teilen</strong> und dann auf <strong>„Zum Home-Bildschirm“</strong>.</div>`:""}
        <h2>${MODE==="essen"?"Google-Anmeldung":"Google (Kalender & Abgleich)"}</h2>
        <p class="muted">${esc(gstat)}${err&&!t?` <small>(${esc(err)})</small>`:""}${pend?" Es gibt Änderungen, die noch nicht abgeglichen sind.":""}</p>
        ${MODE==="essen"?"":`<form data-plat-form="gclient" class="addrow"><input type="text" name="cid" value="${esc(clientId())}" placeholder="Google-Client-ID (…apps.googleusercontent.com)" aria-label="Google-Client-ID"><button class="btn">ID speichern</button></form>`}
        <p><button type="button" class="btn primary" data-plat="glogin">${t?"Neu verbinden":"Mit Google verbinden"}</button> ${con?`<button type="button" class="btn" data-plat="glogout">Trennen</button>`:""}</p>
        ${MODE==="essen"&&window.MO_SHARED.status().id?`<p><button type="button" class="btn" data-plat="share-sync">Jetzt abgleichen</button> <button type="button" class="btn" data-plat="pick">Andere Liste auswählen</button></p>`:""}
        ${MODE==="essen"?"":shareHTML()}
        <h2>KI-Funktionen</h2>
        <form data-plat-form="ai" class="mo-ai">
          <label><input type="radio" name="mode" value="off" ${c.mode==="off"?"checked":""}> <span><strong>Aus</strong>: alles manuell, die Eingabeleiste sortiert nach festen Regeln</span></label>
          <label><input type="radio" name="mode" value="chat" ${c.mode==="chat"?"checked":""}> <span><strong>Mit Claude-Chat</strong> (kostenlos): Frage kopieren, in Claude einfügen, Antwort zurückkopieren</span></label>
          <p><button class="btn">Speichern</button></p></form>
        <h2>Sicherung</h2>
        <p class="muted">Lade ab und zu eine Sicherung herunter. Damit kannst du deine Daten jederzeit wiederherstellen.</p>
        <p><button type="button" class="btn" data-plat="backup">⬇️ Sicherung herunterladen</button> <label class="btn" style="display:inline-block">⬆️ Sicherung einspielen<input type="file" accept="application/json,.json" data-plat-file hidden></label></p>
      </section>`;
    }
  };
  document.addEventListener("click",e=>{
    const b=e.target.closest("[data-plat]"); if(!b) return;
    const a=b.dataset.plat;
    if(a==="glogin"){ LS.del("mo-gerror"); if(!googleLogin(false)) alert("Bitte zuerst die Google-Client-ID eintragen."); }
    if(a==="glogout"){ LS.del("mo-gtoken"); LS.set("mo-gconnected",false); LS.del("mo-gfile"); location.reload(); }
    if(a==="share-copy"){ navigator.clipboard&&navigator.clipboard.writeText(appLink()).then(()=>{ b.textContent="Kopiert ✓"; }).catch(()=>{}); }
    if(a==="share-sync"){ b.textContent="Gleiche ab …"; window.MO_SHARED.sync().then(()=>window.render&&window.render()); }
    if(a==="pick"){ const m=document.querySelector("[data-share-msg]"); window.MO_SHARED.pick().then(()=>{ if(m) m.textContent="Verbunden ✓ Die Liste wird geladen …"; setTimeout(()=>window.render&&window.render(),1500); }).catch(e=>{ if(m&&e.code!=="cancelled") m.textContent=e.message; }); }
    if(a==="backup"){ const data=localStorage.getItem("meinort-state-v1")||"{}"; dlApi.save({filename:`Mein Ort Sicherung ${new Date().toISOString().slice(0,10)}.json`,data:new Blob([data],{type:"application/json"})}); }
  });
  document.addEventListener("submit",e=>{
    const f=e.target.closest("[data-plat-form]"); if(!f) return; e.preventDefault(); e.stopImmediatePropagation();
    const fd=Object.fromEntries(new FormData(f).entries());
    if(f.dataset.platForm==="gclient"){ LS.set("mo-gclient",(fd.cid||"").trim()); alert("Gespeichert."); window.render&&window.render(); }
    if(f.dataset.platForm==="share"){ const m=f.parentNode.querySelector("[data-share-msg]"); const email=(fd.email||"").trim(); if(m) m.textContent="Wird geteilt …";
      window.MO_SHARED.create(email).then(()=>{ if(m) m.textContent=email?`Geteilt ✓ ${email} bekommt eine E-Mail von Google.`:"Geteilt ✓"; window.MO_SHARED.sync(); setTimeout(()=>window.render&&window.render(),800); })
        .catch(e=>{ if(m) m.textContent=e.code==="needs_reauth"||String(e.message).includes("403")?"Dafür braucht die App eine zusätzliche Erlaubnis. Tippe oben auf „Neu verbinden“ und dann noch einmal auf „Teilen“.":"Das Teilen hat nicht geklappt: "+e.message; }); }
    if(f.dataset.platForm==="ai"){ LS.set("mo-ai",{mode:fd.mode==="off"?"off":"chat"}); location.reload(); }
  },true);
  document.addEventListener("change",e=>{
    const inp=e.target.closest("[data-plat-file]"); if(!inp||!inp.files[0]) return;
    const rd=new FileReader(); rd.onload=()=>{ try{ const d=JSON.parse(rd.result); if(!d||typeof d!=="object"||!("todos" in d||"recipes" in d)) throw 0;
      if(!confirm("Sicherung einspielen? Die aktuellen Daten in der App werden dabei ersetzt.")) return;
      localStorage.setItem("meinort-state-v1",JSON.stringify(d)); LS.set("mo-pending",true); location.reload(); }catch(err){ alert("Diese Datei ist keine gültige Mein-Ort-Sicherung."); } };
    rd.readAsText(inp.files[0]);
  });

  /* ---------- Offline-Fähigkeit ---------- */
  if("serviceWorker" in navigator) addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{}));
  addEventListener("load",()=>setTimeout(maybeSilentRefresh,300));
})();
