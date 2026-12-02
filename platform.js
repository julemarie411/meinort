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
  const SCOPES = "https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/drive.appdata";
  const clientId = () => (LS.get("mo-gclient","") || CFG.googleClientId || "").trim();
  const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/,"");

  /* ---------- Rückkehr von Google (Token im Hash) ---------- */
  (function readRedirect(){
    const h = location.hash.slice(1);
    if(!/(^|&)(access_token|error)=/.test(h)) return;
    const p = new URLSearchParams(h);
    let back = "heute";
    try{ back = JSON.parse(atob(p.get("state")||"")).v || "heute"; }catch(e){}
    if(p.get("access_token")){
      LS.set("mo-gtoken",{t:p.get("access_token"),exp:Date.now()+(Number(p.get("expires_in"))||3600)*1000-60000});
      LS.set("mo-gconnected",true); LS.del("mo-gerror");
    } else {
      LS.set("mo-gerror",p.get("error")||"unbekannt");
    }
    history.replaceState(null,"",redirectUri()+"#"+back);
  })();

  const token = () => { const t=LS.get("mo-gtoken",null); return t&&t.exp>Date.now()?t.t:null; };
  function googleLogin(silent){
    const id=clientId(); if(!id) return false;
    const st=btoa(JSON.stringify({v:(location.hash.slice(1)||"heute")}));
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
    if(name==="db") return dbApi;
    if(name==="user") return {id:async()=>"me"};
    if(name==="mcp") return mcpApi;
    if(name==="downloads") return dlApi;
    if(name==="sample") return aiCfg().mode==="off"?null:makeSample();
    return null;
  }};

  /* ---------- Einstellungen „App & Verbindungen“ ---------- */
  const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const isIOS=/iphone|ipad|ipod/i.test(navigator.userAgent), standalone=window.navigator.standalone||matchMedia("(display-mode: standalone)").matches;
  window.MO_PLATFORM={
    settingsHTML(){
      const c=aiCfg(), t=token(), con=LS.get("mo-gconnected",false), err=LS.get("mo-gerror",""), pend=LS.get("mo-pending",false);
      const gstat=!clientId()?"Noch keine Google-Client-ID eingetragen.":t?"✅ Verbunden. Kalender und Abgleich laufen.":con?"⏸️ Anmeldung abgelaufen. Tippe auf „Mit Google verbinden“.":"Nicht verbunden.";
      return `<section class="mo-set">
        ${isIOS&&!standalone?`<div class="mo-hint">📲 <strong>Als App installieren:</strong> Tippe in Safari unten auf <strong>Teilen</strong> und dann auf <strong>„Zum Home-Bildschirm“</strong>.</div>`:""}
        <h2>Google (Kalender & Abgleich)</h2>
        <p class="muted">${esc(gstat)}${err&&!t?` <small>(${esc(err)})</small>`:""}${pend?" Es gibt Änderungen, die noch nicht abgeglichen sind.":""}</p>
        <form data-plat-form="gclient" class="addrow"><input type="text" name="cid" value="${esc(clientId())}" placeholder="Google-Client-ID (…apps.googleusercontent.com)" aria-label="Google-Client-ID"><button class="btn">ID speichern</button></form>
        <p><button type="button" class="btn primary" data-plat="glogin">${t?"Neu verbinden":"Mit Google verbinden"}</button> ${con?`<button type="button" class="btn" data-plat="glogout">Trennen</button>`:""}</p>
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
    if(a==="backup"){ const data=localStorage.getItem("meinort-state-v1")||"{}"; dlApi.save({filename:`Mein Ort Sicherung ${new Date().toISOString().slice(0,10)}.json`,data:new Blob([data],{type:"application/json"})}); }
  });
  document.addEventListener("submit",e=>{
    const f=e.target.closest("[data-plat-form]"); if(!f) return; e.preventDefault(); e.stopImmediatePropagation();
    const fd=Object.fromEntries(new FormData(f).entries());
    if(f.dataset.platForm==="gclient"){ LS.set("mo-gclient",(fd.cid||"").trim()); alert("Gespeichert."); window.render&&window.render(); }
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
