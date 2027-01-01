/* JogaêScore SW — página sempre da rede (dado ao vivo), cache só de casca. */
const CACHE='jogaescore-v1';
self.addEventListener('install',e=>{self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(['style.css','app.js','icon-192.png','icon-512.png'])));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>
  Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(u.pathname.startsWith('/api/'))return; // nunca cachear dado ao vivo
  if(e.request.mode==='navigate'){e.respondWith(fetch(e.request).catch(()=>caches.match('index.html')));return;}
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));
});
