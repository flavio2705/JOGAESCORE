/* JogaêScore SW v4 — rede primeiro pra casca (app.js/style.css/html),
   cache só como reserva offline. Dado ao vivo nunca cacheado.
   Bumpar a versão do CACHE a cada publicação que mexe na casca. */
const CACHE='jogaescore-v27';
self.addEventListener('install',e=>{self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(['index.html','style.css?v=27','app.js?v=27','icon-192.png','icon-512.png'])).catch(()=>{}));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>
  Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(u.pathname.startsWith('/api/'))return; // nunca cachear dado ao vivo
  if(e.request.mode==='navigate'){
    e.respondWith(fetch(e.request).then(r=>{
      const copia=r.clone();caches.open(CACHE).then(c=>c.put('index.html',copia));return r;
    }).catch(()=>caches.match('index.html')));return;}
  // casca: rede primeiro (atualização entra na hora), cache só se a rede falhar
  e.respondWith(fetch(e.request).then(r=>{
    if(r.ok){const copia=r.clone();caches.open(CACHE).then(c=>c.put(e.request,copia));}
    return r;
  }).catch(()=>caches.match(e.request,{ignoreSearch:true})));
});
