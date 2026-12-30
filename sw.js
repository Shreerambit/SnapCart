// Only storefront navigations have an offline fallback. Never store responses.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !['/', '/index.html'].includes(url.pathname)) return;
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SnapCart | Offline</title>
<style>
body{background:#0b1220;color:white;display:grid;place-items:center;min-height:100vh;margin:0;font:16px system-ui}
main{text-align:center;padding:24px}strong{color:#65afff;font-size:22px}
p{color:#c7d8ed;line-height:1.6}button{background:#0664cf;color:white;border:none;border-radius:12px;padding:14px 28px;font:inherit;cursor:pointer}
</style>
<main><strong>SnapCart</strong><h1>You're offline</h1>
<p>Reconnect to see current prices and availability.</p>
<button onclick="location.reload()">Try again</button></main></html>`,
    {headers: {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}})));
});
