/* Mein Ort · Offline-Speicher */
const VERSION="meinort-v8";
const SHELL=["./","./index.html","./platform.js","./config.js","./manifest.webmanifest","./fenster-180.png","./fenster-192.png","./fenster-512.png"];
self.addEventListener("install",e=>{ e.waitUntil(caches.open(VERSION).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting())); });
self.addEventListener("activate",e=>{ e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==VERSION).map(k=>caches.delete(k)))).then(()=>self.clients.claim())); });
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET") return;
  if(/googleapis\.com$|accounts\.google\.com$|anthropic\.com$|open-meteo\.com$|apis\.google\.com$|docs\.google\.com$/.test(u.hostname)&&!/fonts\.googleapis\.com$/.test(u.hostname)) return; // nie zwischenspeichern
  if(u.origin===location.origin){
    // App-Dateien: erst Netz (damit Updates sofort ankommen), sonst Offline-Kopie
    e.respondWith(fetch(e.request).then(r=>{ const c=r.clone(); caches.open(VERSION).then(ca=>ca.put(e.request,c)); return r; }).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||caches.match("./index.html"))));
    return;
  }
  // Schriften, PDF-Bibliothek: aus dem Speicher, sonst laden und merken
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(res=>{ const c=res.clone(); caches.open(VERSION).then(ca=>ca.put(e.request,c)); return res; })));
});
