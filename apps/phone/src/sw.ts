// A minimal service worker so the app can be added to the home screen. It caches only the app shell, never chat content.

interface ExtendableEvent extends Event {
  waitUntil(p: Promise<unknown>): void
}
interface FetchEvent extends ExtendableEvent {
  request: Request
  respondWith(r: Promise<Response>): void
}
const sw = self as unknown as {
  addEventListener(type: 'install' | 'activate', f: (e: ExtendableEvent) => void): void
  addEventListener(type: 'fetch', f: (e: FetchEvent) => void): void
  skipWaiting(): Promise<void>
}
const CACHE = 'dool2-shell-v4'
const SHELL = [
  './',
  './index.html',
  './app.js',
  './ui.css',
  './style.css',
  './manifest.webmanifest',
  './icons/icon192.png',
  './doori/idle.webp',
]

sw.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)))
  void sw.skipWaiting()
})
sw.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))),
  )
})
// Network first, then the cached shell
sw.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return
  e.respondWith(fetch(e.request).catch(async () => (await caches.match(e.request)) ?? Response.error()))
})
