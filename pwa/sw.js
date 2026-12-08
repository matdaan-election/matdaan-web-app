"use strict";
const CACHE="matdaan-demo-shell-v1";
const ASSETS=["./index.html","./manifest.webmanifest","./icon.svg"];
self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(ASSETS))));
self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith("matdaan-demo-shell-")&&key!==CACHE).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",event=>{
  const req=event.request;
  if(req.method!=="GET"||new URL(req.url).origin!==self.location.origin)return;
  const urls=ASSETS.map(asset=>new URL(asset,self.registration.scope).href);
  if(req.mode==="navigate"&&[self.registration.scope,urls[0]].includes(req.url)){
    event.respondWith(fetch(req).catch(()=>caches.open(CACHE).then(cache=>cache.match(urls[0]))));
  }else if(urls.includes(req.url)){
    event.respondWith(caches.open(CACHE).then(cache=>cache.match(req)).then(response=>response||fetch(req)));
  }
});
