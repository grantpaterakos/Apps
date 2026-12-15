// sync.js — the bridge between this app and Firebase.
//
// Plain-English version: the app keeps everything on the device first. When you are
// signed in, this file mirrors each change into Firestore (Google's cloud database).
// Firestore keeps its own offline copy on the device, so on a plane every change is
// queued and uploaded when you land. Other devices signed into the same account get
// the changes through "listeners" (onSnapshot) that fire whenever data changes.
//
// Data layout in Firestore (all under your user id, nothing shared):
//   sommApp/{uid}/progress/{cardId}  spaced-repetition state for one card
//   sommApp/{uid}/days/{YYYY-MM-DD}  counters for one study day (for the Progress tab)
//   sommApp/{uid}/mycards/{cardId}   cards you add yourself
//   sommApp/{uid}/quiz/{cardId}      quiz-mode record for one question (attempts, right, guesses, retry)
//   sommApp/{uid}/sittings/{id}      one finished quiz or exam simulation
//   sommApp/{uid}/meta/settings      your settings

import { firebaseConfig as fileConfig } from "./firebase-config.js";

const DEVICE_CFG_KEY = "cmsc-firebase-config";
let fb = null, auth = null, db = null, uid = null, unsubs = [], started = false;

export function getConfig() {
  if (fileConfig && fileConfig.apiKey && !/^PASTE/.test(fileConfig.apiKey)) return { cfg: fileConfig, from: "file" };
  try { const c = JSON.parse(localStorage.getItem(DEVICE_CFG_KEY) || "null"); if (c && c.apiKey) return { cfg: c, from: "device" }; } catch (e) {}
  return null;
}

// Accepts the snippet Firebase shows you (const firebaseConfig = { apiKey: "...", ... })
// or plain JSON, and keeps only the key: "value" pairs.
export function saveDeviceConfig(text) {
  const cfg = {}; const re = /["']?(\w+)["']?\s*:\s*["']([^"']+)["']/g; let m;
  while ((m = re.exec(text))) cfg[m[1]] = m[2];
  if (!cfg.apiKey || !cfg.projectId) throw new Error("Couldn't find apiKey and projectId in what you pasted.");
  localStorage.setItem(DEVICE_CFG_KEY, JSON.stringify(cfg));
  return cfg;
}
export function clearDeviceConfig() { localStorage.removeItem(DEVICE_CFG_KEY); }

export const isOn = () => !!db;
export const user = () => (auth && auth.currentUser) || null;

// Start Firebase. h = handlers the app supplies: onAuth(user), onProgress(changes, meta),
// onDays(changes), onMyCards(changes), onSettings(data), onStatus(text)
export async function start(h) {
  const c = getConfig(); if (!c || started) return false;
  started = true;
  fb = await import("./vendor/firebase.js");
  const app = fb.initializeApp(c.cfg);
  auth = fb.getAuth(app);
  // persistentLocalCache = Firestore keeps a copy in the browser's IndexedDB, so reads work
  // offline and writes are queued. The tab manager lets two open tabs share that copy.
  db = fb.initializeFirestore(app, { localCache: fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() }) });
  fb.onAuthStateChanged(auth, (u) => {
    unsubs.forEach((f) => f()); unsubs = [];
    uid = u ? u.uid : null;
    h.onAuth(u);
    if (u) listen(h);
  });
  return true;
}

function base() { return "sommApp/" + uid; }

function listen(h) {
  const col = (name) => fb.collection(db, base(), name);
  const changes = (snap) => snap.docChanges().map((c) => ({ id: c.doc.id, type: c.type, data: c.doc.data() }));
  const status = (snap) => h.onStatus(snap.metadata.hasPendingWrites ? "pending" : snap.metadata.fromCache ? "cache" : "synced");
  unsubs.push(fb.onSnapshot(col("progress"), { includeMetadataChanges: true }, (s) => { h.onProgress(changes(s), s.metadata.fromCache); status(s); }, (e) => h.onStatus("error", e)));
  unsubs.push(fb.onSnapshot(col("days"), (s) => h.onDays(changes(s)), (e) => h.onStatus("error", e)));
  unsubs.push(fb.onSnapshot(col("mycards"), (s) => h.onMyCards(changes(s)), (e) => h.onStatus("error", e)));
  unsubs.push(fb.onSnapshot(col("quiz"), (s) => h.onQuiz(changes(s)), (e) => h.onStatus("error", e)));
  unsubs.push(fb.onSnapshot(col("sittings"), (s) => h.onSittings(changes(s)), (e) => h.onStatus("error", e)));
  unsubs.push(fb.onSnapshot(fb.doc(db, base(), "meta", "settings"), (s) => s.exists() && h.onSettings(s.data()), (e) => h.onStatus("error", e)));
}

// ---- writes (all fire-and-forget: Firestore queues them while offline) ----
const ok = () => db && uid;
const quiet = (p) => p.catch((e) => console.warn("sync write failed", e));
export function putProgress(id, p) { if (ok()) quiet(fb.setDoc(fb.doc(db, base(), "progress", id), p)); }
export function delProgress(id) { if (ok()) quiet(fb.deleteDoc(fb.doc(db, base(), "progress", id))); }
export function bumpDay(day, delta) {
  if (!ok()) return;
  const d = {}; for (const [k, v] of Object.entries(delta)) d[k] = fb.increment(v);
  quiet(fb.setDoc(fb.doc(db, base(), "days", day), d, { merge: true }));
}
export function putMyCard(c) { if (ok()) quiet(fb.setDoc(fb.doc(db, base(), "mycards", c.id), c)); }
export function delMyCard(id) { if (ok()) quiet(fb.deleteDoc(fb.doc(db, base(), "mycards", id))); }
export function putQuiz(id, q) { if (ok()) quiet(fb.setDoc(fb.doc(db, base(), "quiz", id), q)); }
export function putSitting(s) { if (ok()) quiet(fb.setDoc(fb.doc(db, base(), "sittings", s.id), s)); }
export function putSettings(s) { if (ok()) quiet(fb.setDoc(fb.doc(db, base(), "meta", "settings"), s)); }

// Upload a whole local snapshot in batches of 400 (used on first sign-in to carry over
// anything studied before signing in).
export async function uploadAll({ progress, days, mycards, quiz = {}, sittings = [] }) {
  if (!ok()) return;
  const ops = [];
  for (const [id, p] of Object.entries(progress)) ops.push(["progress", id, p, false]);
  for (const [d, v] of Object.entries(days)) ops.push(["days", d, v, true]);
  for (const c of mycards) ops.push(["mycards", c.id, c, false]);
  for (const [id, q] of Object.entries(quiz)) ops.push(["quiz", id, q, false]);
  for (const s of sittings) ops.push(["sittings", s.id, s, false]);
  for (let i = 0; i < ops.length; i += 400) {
    const b = fb.writeBatch(db);
    for (const [col, id, data, merge] of ops.slice(i, i + 400)) b.set(fb.doc(db, base(), col, id), data, merge ? { merge: true } : undefined);
    await b.commit();
  }
}

// ---- account ----
export const signIn = (email, pw) => fb.signInWithEmailAndPassword(auth, email, pw);
export const signUp = (email, pw) => fb.createUserWithEmailAndPassword(auth, email, pw);
export const signOut = () => fb.signOut(auth);
export const resetPassword = (email) => fb.sendPasswordResetEmail(auth, email);
