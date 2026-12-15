/**
 * firebase-log.js — writes sign-in audit events to Firebase.
 * Loaded as a module; exposes window.nhFirebaseLog(event, data) for the
 * classic scripts used by the app shell.
 *
 * NEVER log passwords, ID tokens or session tokens — only metadata.
 */
import { initializeApp, getApps } from "firebase/app";
import { getAnalytics, logEvent, setUserId } from "firebase/analytics";
import { getFirestore, collection, addDoc, serverTimestamp } from "firebase/firestore";

const firebaseConfig = {
  apiKey: "AIzaSyCOJTYD1aqp2phB0ZqAosJl5und6lGcFoY",
  authDomain: "nexhigh-linux.firebaseapp.com",
  projectId: "nexhigh-linux",
  storageBucket: "nexhigh-linux.firebasestorage.app",
  messagingSenderId: "930521293017",
  appId: "1:930521293017:web:3a9484a1f6b7392f9c5ec8",
  measurementId: "G-5D6YNC8JVK"
};

const SENSITIVE = /password|token|secret|credential|idToken/i;
const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);

let analytics = null;
let firestore = null;
try { analytics = getAnalytics(app); } catch (_) {}
try { firestore = getFirestore(app); } catch (_) {}

window.nhFirebaseLogReady = true;

// Stable per-browser session id so an auth attempt can be correlated across events.
const sessionId = (() => {
  let id = sessionStorage.getItem('nh_device_session');
  if (!id) { id = 'ds_' + Math.random().toString(36).slice(2) + Date.now().toString(36); sessionStorage.setItem('nh_device_session', id); }
  return id;
})();

window.nhFirebaseLog = async function logAuthEvent(event, data = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (SENSITIVE.test(k)) continue;
    if (v === undefined || v === null) continue;
    clean[k] = (typeof v === 'object') ? JSON.stringify(v) : v;
  }

  // Analytics gives a实时 event stream in the Firebase console.
  if (analytics) {
    try {
      const params = { method: 'google', source: 'nexhigh-accounts', ...clean };
      for (const k of Object.keys(params)) {
        if (typeof params[k] === 'boolean') params[k] = String(params[k]);
      }
      if (clean.uid) { try { setUserId(analytics, String(clean.uid)); } catch (_) {} }
      logEvent(analytics, event, params);
    } catch (_) {}
  }

  // Firestore keeps a durable, queryable audit trail.
  if (firestore) {
    try {
      await addDoc(collection(firestore, 'sign_in_logs'), {
        event,
        ...clean,
        sessionId,
        userAgent: navigator.userAgent,
        platform: navigator.platform || '',
        language: navigator.language || '',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
        screen: `${window.screen?.width || 0}x${window.screen?.height || 0}`,
        hardwareConcurrency: navigator.hardwareConcurrency || 0,
        deviceMemory: navigator.deviceMemory || 0,
        referrer: document.referrer || '',
        localTime: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
    } catch (_) { /* Firestore rules may not be configured yet — Analytics still logs */ }
  }
};
