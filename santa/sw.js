/* Secret Santa: keeps the app's own files on the phone so it opens offline. No user data passes through here. */
var CACHE="pixorasanta-v11";
var SHELL=["./","index.html","app.js","manifest.webmanifest","../cloud.js","../pixora-usage.js","../firebase-app-compat.js","../firebase-auth-compat.js","../firebase-firestore-compat.js","../icon-180.png","../icon-192.png","../icon-512.png"];
self.addEventListener("install",function(e){e.waitUntil(caches.open(CACHE).then(function(c){return c.addAll(SHELL);}).then(function(){return self.skipWaiting();}));});
self.addEventListener("activate",function(e){e.waitUntil(caches.keys().then(function(ks){return Promise.all(ks.filter(function(k){return k.indexOf("pixorasanta-")===0&&k!==CACHE;}).map(function(k){return caches.delete(k);}));}).then(function(){return self.clients.claim();}));});
self.addEventListener("fetch",function(e){
  var u=new URL(e.request.url);
  if(e.request.method!=="GET"||u.origin!==location.origin||u.pathname.indexOf("/pixora/")!==0)return;
  e.respondWith(fetch(u.href,{cache:"no-cache",credentials:"same-origin"}).then(function(r){if(r&&r.ok){var copy=r.clone();caches.open(CACHE).then(function(c){c.put(e.request,copy);});}return r;}).catch(function(){
    return caches.match(e.request,{ignoreSearch:true}).then(function(m){return m||(e.request.mode==="navigate"?caches.match("./"):Response.error());});
  }));
});
