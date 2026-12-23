// Installed from the production build. Never cache link pages, session responses or shared media.
const CACHE='stillcut-shell-__SHELL_ID__'
const ASSETS=/*asset-manifest*/[]
const WALLPAPERS=['/wallpapers/altai.png','/wallpapers/honeywave.jpg','/wallpapers/icecold.png','/wallpapers/altai-thumb.png','/wallpapers/honeywave-thumb.png','/wallpapers/icecold-thumb.png']
const SHELL=['/app','/stillcut.svg','/icon-192.png','/icon-512.png','/manifest.webmanifest','/glacier.svg','/tide.svg','/iris.svg','/ember.svg','/valley.webp','/summit.webp',...ASSETS]
const IMPORT='stillcut-import'
async function pruneImports(cache){
  for(const key of await cache.keys()){
    const response=await cache.match(key)
    if(!response||Date.now()-Number(response.headers.get('x-time'))>600000)await cache.delete(key)
  }
}
self.addEventListener('install',event=>event.waitUntil((async()=>{
  const shell=await caches.open(CACHE)
  await shell.addAll(SHELL.map(file=>new Request(file,{cache:'reload'})))
  // Let an existing editor finish. Activating before its last window closes
  // could delete the decoder and export chunks it still needs offline.
})()))
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key!==CACHE&&key.startsWith('stillcut-shell-'))await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('fetch',event=>{
  const r=event.request,u=new URL(r.url)
  if(u.origin!==self.location.origin)return
  if(r.method==='POST'&&u.pathname==='/app/import'){
    event.respondWith((async()=>{
      try{
        const f=(await r.formData()).get('capture')
        if(!(f instanceof File)||!(/^(image|video)\//).test(f.type))throw new Error()
        const id=crypto.randomUUID()
        const cache=await caches.open(IMPORT)
        await pruneImports(cache)
        await cache.put('/import-'+id,new Response(f,{headers:{'content-type':f.type,'x-time':String(Date.now())}}))
        return Response.redirect(u.origin+'/app?import='+id,303)
      }catch{return Response.redirect(u.origin+'/app?invalid=1',303)}
    })())
    return
  }
  if(r.method!=='GET')return
  if(WALLPAPERS.includes(u.pathname)&&!u.search){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE)
      const hit=await cache.match(u.pathname)
      if(hit)return hit
      const response=await fetch(r)
      if(response.ok&&response.status===200&&response.headers.get('content-type')?.startsWith('image/'))
        await cache.put(u.pathname,response.clone()).catch(()=>{})
      return response
    })())
    return
  }
  const app=u.pathname==='/app'||u.pathname==='/app/settings'
  if(!app&&!SHELL.includes(u.pathname))return
  if(app&&!u.searchParams.get('import'))event.waitUntil(caches.open(IMPORT).then(pruneImports).catch(()=>{}))
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE)
    const key=app?'/app':u.pathname
    // Keep an app document and its hashed modules on the same revision.
    // No API responses, shared media or cookies are stored in the shell.
    const hit=await cache.match(key)
    if(!hit)return fetch(r)
    // Keep redirect destinations such as /app?import=… intact when reusing
    // the same document. A cached Response carries its original URL.
    if(app&&hit.url!==r.url)return new Response(hit.body,hit)
    return hit
  })())
})
