self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
importScripts('worker.js');
