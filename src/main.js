import './app-shell.js';

// PWA Service Worker Registration
// Inside the Android app the files are already on the phone
if ('serviceWorker' in navigator && import.meta.env.PROD && !window.CronoAndroid) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('ServiceWorker registration failed:', err);
    });
  });
}
