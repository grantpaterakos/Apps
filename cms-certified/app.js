// app.js — everything you see and the spaced-repetition logic.
//
// How the pieces fit:
//  • data/cards.json holds the built-in cards (never changes on your device).
//  • P (progress) holds, per card, when it's next due and how well you know it.
//  • DAYS holds per-day counters for the Progress tab.
//  • Everything is saved to localStorage on this device immediately, and mirrored to
//    Firestore through sync.js when you're signed in.

import * as Sync from "./sync.js";

// ---------- tiny helpers ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MIN = 60e3, DAY = 864e5, ROLL = 4; // study day rolls over at 4 am
const now = () => Date.now();
const dayStart = (t = now()) => { const d = new Date(t - ROLL * 36e5); d.setHours(ROLL, 0, 0, 0); return d.getTime(); };
const dayKey = (t = now()) => { const d = new Date(t - ROLL * 36e5); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const fmtIvl = (ms) => ms < 60 * MIN ? Math.max(1, Math.round(ms / MIN)) + "m" : ms < DAY ? Math.round(ms / 36e5) + "h" : ms < 30 * DAY ? Math.round(ms / DAY) + "d" : ms < 365 * DAY ? (ms / (30 * DAY)).toFixed(1).replace(".0", "") + "mo" : (ms / (365 * DAY)).toFixed(1).replace(".0", "") + "y";

// ---------- state ----------
const LS = "cmsc-v1";
let BUILTIN = [], MY = [], CARDS = [], BYID = new Map();
let P = {}, DAYS = {}, SET = { newPerDay: 20, decks: [], lvl: "all", order: "cert", t: 0 };
let session = { done: 0, again: 0, history: [] };
let current = null; // {card, shown, mcq:{order, picked}}
let browsing = null, view = "study", syncState = "off", authUser = null, mergedOnce = false;

function loadLocal() {
  try { const s = JSON.parse(localStorage.getItem(LS) || "{}"); P = s.P || {}; DAYS = s.DAYS || {}; MY = s.MY || []; if (s.SET) SET = { ...SET, ...s.SET }; } catch (e) {}
}
let saveTimer = null;
function saveLocal() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { localStorage.setItem(LS, JSON.stringify({ P, DAYS, MY, SET })); } catch (e) { toast("Couldn't save on this device: storage full?"); } }, 150); }
function rebuildCards() { CARDS = BUILTIN.concat(MY); BYID = new Map(CARDS.map((c) => [c.id, c])); }

// ---------- the scheduler (an Anki-style SM-2 variant) ----------
// Each card's progress: s = state (learn / review / relearn), d = due time, i = interval in days,
// e = ease (how fast intervals grow, starts 2.5), st = learning step, r = reviews, l = lapses (times forgotten), t = last review.
const LEARN = [1, 10], RELEARN = [10];
const fuzz = (i) => i < 3 ? i : Math.round(i * (0.95 + Math.random() * 0.1));
function next(p0, g, t = now()) { // g: 1 Again, 2 Hard, 3 Good, 4 Easy
  const p = p0 ? { ...p0 } : { s: "learn", st: 0, i: 0, e: 2.5, r: 0, l: 0 };
  p.r = (p.r || 0) + 1; p.t = t;
  const grad = (ivl) => { p.s = "review"; p.i = ivl; p.st = 0; p.d = dayStart(t) + ivl * DAY; };
  if (p.s === "learn" || p.s === "relearn") {
    const steps = p.s === "learn" ? LEARN : RELEARN;
    if (g === 1) { p.st = 0; p.d = t + steps[0] * MIN; }
    else if (g === 2) { p.d = t + Math.min(steps[p.st] * 1.5, steps[p.st] + 24 * 60) * MIN; }
    else if (g === 3) { p.st++; if (p.st >= steps.length) grad(p.s === "learn" ? 1 : Math.max(1, p.i)); else p.d = t + steps[p.st] * MIN; }
    else grad(p.s === "learn" ? 4 : Math.max(2, p.i + 1));
  } else {
    const i = p.i || 1;
    if (g === 1) { p.l = (p.l || 0) + 1; p.e = Math.max(1.3, p.e - 0.2); p.i = Math.max(1, Math.round(i * 0.2)); p.s = "relearn"; p.st = 0; p.d = t + RELEARN[0] * MIN; }
    else if (g === 2) { p.e = Math.max(1.3, p.e - 0.15); grad(Math.min(1095, Math.max(i + 1, fuzz(Math.round(i * 1.2))))); }
    else if (g === 3) grad(Math.min(1095, Math.max(i + 1, fuzz(Math.round(i * p.e)))));
    else { p.e += 0.15; grad(Math.min(1095, Math.max(i + 2, fuzz(Math.round(i * p.e * 1.3))))); }
  }
  p.e = Math.round(p.e * 100) / 100;
  return p;
}
const preview = (p, g) => fmtIvl(next(p, g).d - now());

// ---------- which cards to show ----------
function inScope(c) {
  if (P[c.id] && P[c.id].x) return false; // suspended
  if (SET.lvl !== "all" && c.lvl !== SET.lvl) return false;
  if (SET.decks.length && !SET.decks.includes(c.deck)) return false;
  return true;
}
const prio = (c) => c.deck === "Past misses" ? 0 : SET.order === "cert" ? (c.lvl === "cert" ? 1 : 2) : 1;
function queues(t = now()) {
  const learn = [], review = [], fresh = [];
  for (const c of CARDS) {
    if (!inScope(c)) continue;
    const p = P[c.id];
    if (!p) fresh.push(c);
    else if (p.s === "review") { if (p.d <= t) review.push(c); }
    else learn.push(c);
  }
  learn.sort((a, b) => P[a.id].d - P[b.id].d);
  review.sort((a, b) => P[a.id].d - P[b.id].d);
  fresh.sort((a, b) => prio(a) - prio(b) || (a.id < b.id ? -1 : 1)); // ids are hashes → stable pseudo-random order on every device
  const today = DAYS[dayKey(t)] || {};
  const newLeft = Math.max(0, SET.newPerDay - (today.nw || 0));
  return { learn, review, fresh: fresh.slice(0, newLeft), freshTotal: fresh.length, newLeft };
}
function pickNext() {
  const t = now(), q = queues(t);
  const learnDue = q.learn.filter((c) => P[c.id].d <= t);
  if (learnDue.length) return learnDue[0];
  if (q.review.length && q.fresh.length) return (session.done % 4 === 3) ? q.fresh[0] : q.review[0];
  if (q.review.length) return q.review[0];
  if (q.fresh.length) return q.fresh[0];
  return null;
}

// ---------- answering ----------
function answer(g) {
  const c = current.card, before = P[c.id] ? { ...P[c.id] } : null;
  const wasNew = !before, wasReview = before && before.s === "review";
  const p = next(before, g);
  P[c.id] = p;
  const day = dayKey(), delta = { n: 1 };
  if (wasNew) delta.nw = 1;
  if (g === 1) delta.a = 1;
  if (wasReview) { delta.rv = 1; if (g > 1) delta.rvok = 1; }
  delta.ms = Math.min(5 * MIN, now() - (current.started || now()));
  const D = (DAYS[day] = DAYS[day] || {});
  for (const [k, v] of Object.entries(delta)) D[k] = (D[k] || 0) + v;
  session.done++; if (g === 1) session.again++;
  session.history.push({ id: c.id, before, day, delta });
  if (session.history.length > 30) session.history.shift();
  saveLocal(); Sync.putProgress(c.id, p); Sync.bumpDay(day, delta);
  current = null; render();
}
function undo() {
  const h = session.history.pop(); if (!h) return;
  if (h.before) { P[h.id] = h.before; Sync.putProgress(h.id, h.before); } else { delete P[h.id]; Sync.delProgress(h.id); }
  const D = DAYS[h.day] || {}, neg = {};
  for (const [k, v] of Object.entries(h.delta)) { D[k] = (D[k] || 0) - v; neg[k] = -v; }
  Sync.bumpDay(h.day, neg);
  session.done = Math.max(0, session.done - 1);
  saveLocal(); current = { card: BYID.get(h.id), shown: false, started: now() }; render(); toast("Undone");
}

// ---------- rendering ----------
function render() {
  document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-current", b.dataset.view === view ? "page" : "false"));
  renderSync();
  const main = $("#main");
  if (view === "study") main.innerHTML = `<div class="study-wrap">${studyView()}</div>`;
  else if (view === "decks") main.innerHTML = browsing != null ? browseView(browsing) : decksView();
  else if (view === "progress") main.innerHTML = progressView();
  else main.innerHTML = settingsView();
}
function counts() { const q = queues(); return { learn: q.learn.filter((c) => P[c.id].d <= now()).length, review: q.review.length, fresh: q.fresh.length, q }; }

function studyView() {
  const k = counts();
  const bar = `<div class="counts"><span class="new" title="New cards left today">${k.fresh} new</span><span class="lrn" title="Learning, due now">${k.learn} learning</span><span class="rev" title="Reviews due">${k.review} review</span>${session.history.length ? `<button class="link" id="undo">Undo</button>` : ""}</div>`;
  if (!current) { const c = pickNext(); if (c) current = { card: c, shown: false, started: now() }; }
  if (!current) {
    const pend = k.q.learn.filter((c) => P[c.id].d > now()).sort((a, b) => P[a.id].d - P[b.id].d)[0];
    const scope = SET.decks.length ? SET.decks.join(", ") : "all decks";
    return bar + `<section class="card done"><h2>${pend ? "Caught up for now" : "Done for today"}</h2>
      <p>${session.done ? `${session.done} answered this session${session.again ? `, ${session.again} missed` : ""}. ` : ""}${pend ? `Next learning card in ${fmtIvl(P[pend.id].d - now())}.` : k.q.freshTotal && !k.q.newLeft ? `You've hit today's ${SET.newPerDay} new cards.` : "Nothing else is due in " + esc(scope) + "."}</p>
      <div class="row">${pend ? `<button class="btn" id="ahead">Study ahead</button>` : ""}${k.q.freshTotal && !k.q.newLeft ? `<button class="btn ghost" id="more">+10 new today</button>` : ""}<button class="btn ghost" data-go="decks">Change decks</button></div></section>`;
  }
  const c = current.card, p = P[c.id];
  const tag = `<div class="eyebrow"><span>${esc(c.deck)}${c.sub ? " · " + esc(c.sub) : ""}</span><span>${c.lvl === "cert" ? '<b class="cert">Certified</b>' : "Intro"}${!p ? " · new" : p.l ? ` · missed ${p.l}×` : ""}</span></div>`;
  if (c.t === "q") return bar + mcqView(c, tag);
  const grades = current.shown ? gradeButtons(p) : `<div class="grades"><button class="btn show" id="show">Show answer <kbd>space</kbd></button></div>`;
  return bar + `<section class="card" id="cardbox" tabindex="0">${tag}
    <div class="front ${current.shown ? "small" : ""}">${esc(c.f)}</div>
    ${current.shown ? `<div class="back">${esc(c.b)}${c.w ? `<div class="because"><b>because</b> ${esc(c.w)}</div>` : ""}</div>` : `<div class="hint">Say it out loud, then tap</div>`}
    </section>${grades}<div class="meta">${esc(c.src || "")}</div>`;
}
function gradeButtons(p, only) {
  const g = (n, label, cls) => (!only || only.includes(n)) ? `<button class="btn g ${cls}" data-g="${n}"><span>${label}</span><small>${preview(p, n)}</small></button>` : "";
  return `<div class="grades">${g(1, "Again", "again")}${g(2, "Hard", "hard")}${g(3, "Good", "good")}${g(4, "Easy", "easy")}</div>`;
}
function mcqView(c, tag) {
  if (!current.order) { // shuffle options, but keep "… of the above" last
    const idx = c.o.map((_, i) => i), tail = idx.filter((i) => /of the above/i.test(c.o[i])), head = idx.filter((i) => !tail.includes(i));
    for (let i = head.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [head[i], head[j]] = [head[j], head[i]]; }
    current.order = head.concat(tail);
  }
  const picked = current.picked, L = "ABCD";
  const opts = current.order.map((oi, n) => {
    let cls = ""; if (picked != null) { if (oi === c.c) cls = "right"; else if (oi === picked) cls = "wrong"; else cls = "dim"; }
    const why = picked != null && oi !== c.c && c.ww && c.ww[oi] ? `<small>${esc(c.ww[oi])}</small>` : "";
    return `<button class="opt ${cls}" data-o="${oi}" ${picked != null ? "disabled" : ""}><b>${L[n]}</b><span>${esc(c.o[oi])}${why}</span></button>`;
  }).join("");
  const p = P[current.card.id];
  let foot = "";
  if (picked != null) {
    const right = picked === c.c;
    foot = `<div class="verdict ${right ? "ok" : "no"}">${right ? "Right." : "Not quite."} ${esc(c.e || "")}</div>` +
      (right ? `<p class="mini">Right, but guessed? Pick Hard.</p>${gradeButtons(p, [2, 3, 4])}` : gradeButtons(p, [1]));
  }
  return `<section class="card mcq">${tag}<div class="q">${esc(c.q)}</div><div class="opts">${opts}</div>${foot}</section><div class="meta">${esc(c.src || "")}</div>`;
}

function deckStats() {
  const decks = new Map(); const t = now();
  for (const c of CARDS) {
    const d = decks.get(c.deck) || { name: c.deck, total: 0, cert: 0, seen: 0, mature: 0, due: 0 }; decks.set(c.deck, d);
    d.total++; if (c.lvl === "cert") d.cert++;
    const p = P[c.id]; if (p) { d.seen++; if (p.s === "review" && p.i >= 21) d.mature++; if (p.d <= t && !p.x) d.due++; }
  }
  const order = ["Past misses", "France", "Italy", "Spain & Portugal", "Germany, Austria & Europe", "New World", "Fortified, sweet & sparkling", "Viticulture & climate", "Winemaking", "Grapes & tasting", "Service & pairing", "Spirits, beer & sake", "Wine law & labels", "Mixed review"];
  return [...decks.values()].sort((a, b) => (order.indexOf(a.name) + 1 || 99) - (order.indexOf(b.name) + 1 || 99));
}
function decksView() {
  const rows = deckStats().map((d) => {
    const on = !SET.decks.length || SET.decks.includes(d.name);
    return `<label class="deck ${on ? "on" : ""}"><input type="checkbox" data-deck="${esc(d.name)}" ${SET.decks.includes(d.name) ? "checked" : ""}>
      <span class="dn">${esc(d.name)}</span><span class="dc">${d.seen}/${d.total} seen · ${d.mature} solid${d.cert ? ` · ${d.cert} Certified` : ""}</span>
      <span class="bar"><i style="width:${(100 * d.seen / d.total).toFixed(1)}%"></i><i class="m" style="width:${(100 * d.mature / d.total).toFixed(1)}%"></i></span></label>`;
  }).join("");
  return `<section class="panel"><h2>What to study</h2>
    <div class="seg" role="group" aria-label="Level">${[["all", "All levels"], ["cert", "Certified only"], ["intro", "Intro only"]].map(([v, l]) => `<button data-lvl="${v}" aria-pressed="${SET.lvl === v}">${l}</button>`).join("")}</div>
    <p class="mini">Tick decks to focus on them; none ticked = all decks.${SET.decks.length ? ` <button class="link" id="alldecks">Clear selection</button>` : ""}</p>
    <div class="decks">${rows}</div>
    <div class="row"><button class="btn" data-go="study">Study these</button><button class="btn ghost" id="browse">Browse cards</button><button class="btn ghost" id="addcard">Add a card</button></div></section>`;
}

// ----- Browse (search all cards) -----
function browseView(qs = "") {
  const ql = qs.trim().toLowerCase();
  const hits = CARDS.filter((c) => !ql || [c.f, c.b, c.w, c.q, (c.o || []).join(" "), c.e, c.deck, c.sub].join(" ").toLowerCase().includes(ql)).slice(0, 200);
  const st = (c) => { const p = P[c.id]; if (!p) return "new"; if (p.x) return "suspended"; if (p.s !== "review") return "learning"; return (p.i >= 21 ? "solid" : "young") + " · due " + (p.d <= now() ? "now" : "in " + fmtIvl(p.d - now())); };
  return `<section class="panel"><h2>Browse <button class="link" id="endbrowse">Back to decks</button></h2><input id="q" type="search" placeholder="Search ${CARDS.length} cards" value="${esc(qs)}" autocomplete="off">
    <p class="mini">${hits.length === 200 ? "First 200 matches" : hits.length + " matches"}</p>
    <ul class="blist">${hits.map((c) => `<li data-id="${c.id}"><div><b>${esc(c.t === "q" ? c.q : c.f)}</b><span>${esc(c.t === "q" ? c.o[c.c] : c.b)}</span></div><small>${esc(c.deck)}${c.lvl === "cert" ? " · Certified" : ""} · ${st(c)}${c.mine ? " · yours" : ""}</small></li>`).join("")}</ul></section>`;
}
function cardDetail(id) {
  const c = BYID.get(id), p = P[id];
  modal(`<h3>${esc(c.t === "q" ? c.q : c.f)}</h3>${c.t === "q" ? `<ol type="A">${c.o.map((o, i) => `<li${i === c.c ? ' class="right"' : ""}>${esc(o)}</li>`).join("")}</ol><p>${esc(c.e || "")}</p>` : `<p>${esc(c.b)}</p>${c.w ? `<p class="mini"><b>because</b> ${esc(c.w)}</p>` : ""}`}
    <p class="mini">${esc(c.deck)} · ${esc(c.src || "")}${p ? ` · reviewed ${p.r}× · missed ${p.l || 0}× · interval ${p.i || 0}d` : " · not studied yet"}</p>
    <div class="row">${p ? `<button class="btn ghost" data-act="reset" data-id="${id}">Reset progress</button>` : ""}<button class="btn ghost" data-act="suspend" data-id="${id}">${p && p.x ? "Unsuspend" : "Suspend"}</button>${c.mine ? `<button class="btn ghost" data-act="edit" data-id="${id}">Edit</button><button class="btn ghost danger" data-act="delete" data-id="${id}">Delete</button>` : ""}<button class="btn" data-act="close">Close</button></div>`);
}

// ----- Add / edit your own card -----
function cardForm(c = null) {
  const decks = [...new Set(CARDS.map((x) => x.deck))];
  const isQ = c ? c.t === "q" : false;
  modal(`<h3>${c ? "Edit card" : "Add a card"}</h3>
    <form id="cardform" data-id="${c ? c.id : ""}">
      <div class="seg" role="group"><button type="button" data-ctype="c" aria-pressed="${!isQ}">Flashcard</button><button type="button" data-ctype="q" aria-pressed="${isQ}">Multiple choice</button></div>
      <input type="hidden" name="t" value="${isQ ? "q" : "c"}">
      <div class="fc" ${isQ ? "hidden" : ""}><label>Front<textarea name="f" rows="2">${esc(c && c.f)}</textarea></label>
        <label>Back<textarea name="b" rows="3">${esc(c && c.b)}</textarea></label>
        <label>Because (optional)<textarea name="w" rows="2">${esc(c && c.w)}</textarea></label></div>
      <div class="mc" ${isQ ? "" : "hidden"}><label>Question<textarea name="q" rows="2">${esc(c && c.q)}</textarea></label>
        ${[0, 1, 2, 3].map((i) => `<label class="optin"><input type="radio" name="c" value="${i}" ${c && c.c === i ? "checked" : i === 0 && !c ? "checked" : ""}> <input name="o${i}" placeholder="Option ${"ABCD"[i]}" value="${esc(c && c.o && c.o[i])}"></label>`).join("")}
        <p class="mini">Select the dot next to the right answer.</p>
        <label>Explanation<textarea name="e" rows="2">${esc(c && c.e)}</textarea></label></div>
      <label>Deck<input name="deck" list="decklist" value="${esc(c ? c.deck : SET.decks[0] || "France")}"><datalist id="decklist">${decks.map((d) => `<option value="${esc(d)}">`).join("")}</datalist></label>
      <label>Level<select name="lvl"><option value="cert" ${!c || c.lvl === "cert" ? "selected" : ""}>Certified</option><option value="intro" ${c && c.lvl === "intro" ? "selected" : ""}>Intro</option></select></label>
      <div class="row"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-act="close">Cancel</button></div></form>`);
}
function saveCardForm(form) {
  const f = new FormData(form), t = f.get("t");
  const id = form.dataset.id || "u" + now().toString(36) + Math.random().toString(36).slice(2, 6);
  const c = { id, mine: true, deck: (f.get("deck") || "My cards").trim(), lvl: f.get("lvl"), src: "My cards", t, made: now() };
  if (t === "c") { c.f = f.get("f").trim(); c.b = f.get("b").trim(); const w = f.get("w").trim(); if (w) c.w = w; if (!c.f || !c.b) return toast("Front and back are both needed"); }
  else { c.q = f.get("q").trim(); c.o = [0, 1, 2, 3].map((i) => f.get("o" + i).trim()); c.c = +f.get("c"); c.e = f.get("e").trim(); if (!c.q || c.o.some((o) => !o)) return toast("Fill in the question and all four options"); }
  MY = MY.filter((x) => x.id !== id).concat(c); rebuildCards(); saveLocal(); Sync.putMyCard(c);
  closeModal(); toast("Saved"); render();
}

// ----- Progress -----
function progressView() {
  const t = now(), today = dayKey(), D = DAYS[today] || {};
  let streak = 0; for (let i = 0; ; i++) { const k = dayKey(t - i * DAY); if ((DAYS[k] || {}).n > 0) streak++; else if (i > 0) break; }
  let rv = 0, ok = 0; for (let i = 0; i < 30; i++) { const d = DAYS[dayKey(t - i * DAY)] || {}; rv += d.rv || 0; ok += d.rvok || 0; }
  const st = { new: 0, learn: 0, young: 0, mature: 0, susp: 0 };
  for (const c of CARDS) { const p = P[c.id]; if (!p) st.new++; else if (p.x) st.susp++; else if (p.s !== "review") st.learn++; else if (p.i >= 21) st.mature++; else st.young++; }
  const total = CARDS.length;
  const cert = CARDS.filter((c) => c.lvl === "cert"), certSeen = cert.filter((c) => P[c.id]).length, certSolid = cert.filter((c) => P[c.id] && P[c.id].s === "review" && P[c.id].i >= 21).length;
  // last 30 days of answers
  const hist = []; for (let i = 29; i >= 0; i--) { const k = dayKey(t - i * DAY); const d = DAYS[k] || {}; hist.push({ k, n: d.n || 0, a: d.a || 0 }); }
  // next 14 days due forecast
  const fc = Array(14).fill(0); const s0 = dayStart(t);
  for (const c of CARDS) { const p = P[c.id]; if (!p || p.x) continue; const di = Math.max(0, Math.floor((p.d - s0) / DAY)); if (di < 14) fc[di]++; }
  const leeches = CARDS.filter((c) => P[c.id] && P[c.id].l >= 2).sort((a, b) => P[b.id].l - P[a.id].l).slice(0, 12);
  const mins = Math.round((D.ms || 0) / MIN);
  const stack = (k, cls) => `<i class="${cls}" style="width:${(100 * st[k] / total).toFixed(2)}%" title="${k}: ${st[k]}"></i>`;
  return `<section class="stats">
    <div class="tile"><b>${counts().review + counts().learn}</b><span>due now</span></div>
    <div class="tile"><b>${D.n || 0}</b><span>answered today${mins ? ` · ${mins} min` : ""}</span></div>
    <div class="tile"><b>${streak}</b><span>day streak</span></div>
    <div class="tile"><b>${rv ? Math.round(100 * ok / rv) + "%" : "–"}</b><span>review recall, 30 days</span></div>
  </section>
  <section class="grid2">
    <div class="panel"><h3>Certified readiness</h3>
      <p class="big">${certSolid}<small> / ${cert.length} Certified cards solid</small></p>
      <span class="bar tall"><i style="width:${(100 * certSeen / cert.length).toFixed(1)}%"></i><i class="m" style="width:${(100 * certSolid / cert.length).toFixed(1)}%"></i></span>
      <p class="mini">${certSeen} seen. "Solid" = remembered with a gap of 3+ weeks.</p>
      <h3>All ${total} cards</h3>
      <span class="bar tall stack">${stack("mature", "c-mat")}${stack("young", "c-yng")}${stack("learn", "c-lrn")}${stack("susp", "c-sus")}</span>
      <p class="legend"><span class="c-mat">solid ${st.mature}</span><span class="c-yng">young ${st.young}</span><span class="c-lrn">learning ${st.learn}</span><span class="c-new">new ${st.new}</span>${st.susp ? `<span class="c-sus">suspended ${st.susp}</span>` : ""}</p></div>
    <div class="panel"><h3>Answers per day, last 30 days</h3>${bars(hist.map((h) => [h.n, h.a]), hist.map((h) => h.k.slice(5)), ["answered", "missed"])}
      <h3>Coming due, next 14 days</h3>${bars(fc.map((n) => [n, 0]), fc.map((_, i) => i === 0 ? "today" : "+" + i), ["due"])}</div>
  </section>
  <section class="grid2">
    <div class="panel"><h3>By deck</h3><table class="dtable"><thead><tr><th>Deck</th><th>Seen</th><th>Solid</th><th>Due</th></tr></thead><tbody>${deckStats().map((d) => `<tr><td>${esc(d.name)}</td><td>${d.seen}/${d.total}</td><td>${Math.round(100 * d.mature / d.total)}%</td><td>${d.due}</td></tr>`).join("")}</tbody></table></div>
    <div class="panel"><h3>Keep missing</h3>${leeches.length ? `<ul class="blist">${leeches.map((c) => `<li data-id="${c.id}"><div><b>${esc(c.t === "q" ? c.q : c.f)}</b><span>${esc(c.t === "q" ? c.o[c.c] : c.b)}</span></div><small>missed ${P[c.id].l}× · ${esc(c.deck)}</small></li>`).join("")}</ul>` : `<p class="mini">Cards you miss twice or more show up here.</p>`}</div>
  </section>`;
}
// Simple SVG bar chart: rows = [[value, highlightValue]], labels under every few bars
function bars(rows, labels, names) {
  const W = 600, H = 120, pad = 18, max = Math.max(1, ...rows.map((r) => r[0])), bw = W / rows.length;
  const every = Math.ceil(rows.length / 7);
  return `<svg class="chart" viewBox="0 0 ${W} ${H + pad}" role="img" aria-label="${esc(names.join(" and "))} chart">
    <text x="0" y="10" class="ax">${max}</text><line x1="0" x2="${W}" y1="${H}" y2="${H}" class="base"/>
    ${rows.map(([v, a], i) => { const h = (v / max) * (H - 16), ha = (a / max) * (H - 16); return `<g><title>${esc(labels[i])}: ${v}${a ? ` (${a} missed)` : ""}</title><rect x="${i * bw + 2}" y="${H - h}" width="${bw - 4}" height="${h}" rx="2" class="b1"/>${a ? `<rect x="${i * bw + 2}" y="${H - ha}" width="${bw - 4}" height="${ha}" rx="2" class="b2"/>` : ""}${i % every === 0 ? `<text x="${i * bw + bw / 2}" y="${H + 14}" text-anchor="middle" class="ax">${esc(labels[i])}</text>` : ""}</g>`; }).join("")}
  </svg>${names.length > 1 ? `<p class="legend"><span class="c-b1">${names[0]}</span><span class="c-b2">${names[1]}</span></p>` : ""}`;
}

// ----- Settings -----
function settingsView() {
  const cfg = Sync.getConfig();
  const acct = !cfg ? `<p>Sync is off: this device keeps its own progress. Paste your Firebase web config below to turn it on.</p>`
    : authUser ? `<p>Signed in as <b>${esc(authUser.email)}</b>.</p><p class="mini">Your user ID (for the security rules): <code id="uid">${esc(authUser.uid)}</code> <button class="link" id="copyuid">Copy</button></p><div class="row"><button class="btn ghost" id="signout">Sign out</button></div>`
    : `<form id="login" class="stack"><label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="pw" type="password" autocomplete="current-password" required minlength="6"></label>
        <div class="row"><button class="btn" type="submit" name="mode" value="in">Sign in</button><button class="btn ghost" type="submit" name="mode" value="up">Create account</button><button class="link" type="button" id="forgot">Forgot password</button></div></form>`;
  return `<section class="grid2"><div class="panel"><h2>Sync</h2>${acct}
      <details ${cfg ? "" : "open"}><summary>Firebase connection ${cfg ? `(from ${cfg.from === "file" ? "the app's config file" : "this device"})` : ""}</summary>
        <p class="mini">Firebase console → Project settings → Your apps → web app → Config. Paste the whole snippet.</p>
        <textarea id="cfgtext" rows="5" placeholder='const firebaseConfig = { apiKey: "…", authDomain: "…", projectId: "dartly-284c2", … };'></textarea>
        <div class="row"><button class="btn" id="savecfg">Save and connect</button>${cfg && cfg.from === "device" ? `<button class="btn ghost" id="clearcfg">Remove from this device</button>` : ""}</div></details></div>
    <div class="panel"><h2>Study</h2>
      <label>New cards per day <input id="npd" type="number" min="0" max="200" value="${SET.newPerDay}"></label>
      <label>Order of new cards <select id="order"><option value="cert" ${SET.order === "cert" ? "selected" : ""}>Past misses, then Certified, then Intro</option><option value="mix" ${SET.order === "mix" ? "selected" : ""}>Past misses, then everything mixed</option></select></label>
      <h3>Backup</h3><div class="row"><button class="btn ghost" id="export">Export progress</button><label class="btn ghost file">Import progress<input type="file" id="import" accept="application/json" hidden></label></div>
      <h3>Add cards in bulk</h3><p class="mini">A JSON list of {"f","b","w","deck","lvl"} flashcards or {"q","o":[4],"c":index,"e","deck"} questions.</p>
      <label class="btn ghost file">Import cards<input type="file" id="importcards" accept="application/json" hidden></label>
      <p class="mini">${BUILTIN.length} built-in cards (built ${esc(window.__cardsBuilt || "")}) · ${MY.length} of yours · app ${esc(window.__appVersion || "")}</p></div></section>`;
}

// ----- sync status pill -----
function renderSync() {
  const el = $("#sync"); if (!el) return;
  const map = { off: ["Local only", "off"], out: ["Not signed in", "off"], pending: ["Saving… (offline ok)", "pend"], cache: [navigator.onLine ? "Connecting…" : "Offline · saved here", "pend"], synced: ["Synced", "ok"], error: ["Sync error", "err"] };
  const [txt, cls] = map[syncState] || map.off;
  el.textContent = txt; el.className = "pill " + cls;
}

// ---------- modal & toast ----------
function modal(html) { const m = $("#modal"); m.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`; m.hidden = false; }
function closeModal() { $("#modal").hidden = true; $("#modal").innerHTML = ""; }
let toastT; function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2600); }

// ---------- events ----------
function setSettings(patch) { SET = { ...SET, ...patch, t: now() }; saveLocal(); Sync.putSettings(SET); }
document.addEventListener("click", async (e) => {
  const el = e.target.closest("button, li[data-id], [data-go]"); if (!el) return;
  if (el.dataset.view) { view = el.dataset.view; browsing = null; render(); return; }
  if (el.dataset.go) { view = el.dataset.go; closeModal(); render(); return; }
  if (el.id === "show") { current.shown = true; render(); return; }
  if (el.dataset.g) { answer(+el.dataset.g); return; }
  if (el.dataset.o != null && current) { current.picked = +el.dataset.o; render(); return; }
  if (el.id === "undo") return undo();
  if (el.id === "ahead") { const p = queues().learn.sort((a, b) => P[a.id].d - P[b.id].d)[0]; if (p) { current = { card: p, shown: false, started: now() }; render(); } return; }
  if (el.id === "more") { const D = (DAYS[dayKey()] = DAYS[dayKey()] || {}); D.nw = Math.max(0, (D.nw || 0) - 10); Sync.bumpDay(dayKey(), { nw: -10 }); saveLocal(); render(); return; }
  if (el.dataset.lvl) { setSettings({ lvl: el.dataset.lvl }); current = null; render(); return; }
  if (el.id === "alldecks") { setSettings({ decks: [] }); current = null; render(); return; }
  if (el.id === "browse") { browsing = ""; render(); $("#q").focus(); return; }
  if (el.id === "endbrowse") { browsing = null; render(); return; }
  if (el.id === "addcard") return cardForm();
  if (el.matches("li[data-id]")) return cardDetail(el.dataset.id);
  if (el.dataset.ctype) { const f = $("#cardform"); f.t.value = el.dataset.ctype; f.querySelector(".fc").hidden = el.dataset.ctype !== "c"; f.querySelector(".mc").hidden = el.dataset.ctype !== "q"; f.querySelectorAll("[data-ctype]").forEach((b) => b.setAttribute("aria-pressed", b === el)); return; }
  if (el.dataset.act) {
    const id = el.dataset.id, a = el.dataset.act;
    if (a === "close") return closeModal();
    if (a === "reset") { if (!confirm("Reset this card to new?")) return; delete P[id]; Sync.delProgress(id); }
    if (a === "suspend") { const p = P[id] || { s: "review", i: 0, e: 2.5, r: 0, l: 0, d: now() }; p.x = !p.x; p.t = now(); P[id] = p; Sync.putProgress(id, p); }
    if (a === "edit") return cardForm(BYID.get(id));
    if (a === "delete") { if (!confirm("Delete this card?")) return; MY = MY.filter((c) => c.id !== id); rebuildCards(); Sync.delMyCard(id); delete P[id]; Sync.delProgress(id); }
    saveLocal(); closeModal(); if (current && current.card.id === id) current = null; render(); return;
  }
  if (el.id === "savecfg") { try { Sync.saveDeviceConfig($("#cfgtext").value); toast("Saved. Reloading…"); setTimeout(() => location.reload(), 600); } catch (err) { toast(err.message); } return; }
  if (el.id === "clearcfg") { Sync.clearDeviceConfig(); location.reload(); return; }
  if (el.id === "signout") { await Sync.signOut(); return; }
  if (el.id === "copyuid") { navigator.clipboard.writeText(authUser.uid).then(() => toast("Copied")); return; }
  if (el.id === "forgot") { const em = $("#login").email.value; if (!em) return toast("Type your email first"); try { await Sync.resetPassword(em); toast("Reset email sent"); } catch (err) { toast(authMsg(err)); } return; }
  if (el.id === "export") {
    const blob = new Blob([JSON.stringify({ app: "cms-certified", exported: new Date().toISOString(), P, DAYS, MY, SET }, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "cms-certified-backup-" + dayKey() + ".json"; a.click(); return;
  }
});
document.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.dataset.deck != null) { const d = el.dataset.deck; setSettings({ decks: el.checked ? [...new Set([...SET.decks, d])] : SET.decks.filter((x) => x !== d) }); current = null; render(); }
  if (el.id === "npd") { setSettings({ newPerDay: Math.max(0, Math.min(200, +el.value || 0)) }); current = null; toast("Saved"); }
  if (el.id === "order") { setSettings({ order: el.value }); current = null; toast("Saved"); }
  if (el.id === "import" && el.files[0]) {
    try { const s = JSON.parse(await el.files[0].text()); if (!s.P) throw 0; if (!confirm("Merge this backup into your progress? Newer reviews win.")) return;
      for (const [id, p] of Object.entries(s.P)) if (!P[id] || (p.t || 0) > (P[id].t || 0)) { P[id] = p; Sync.putProgress(id, p); }
      for (const [k, d] of Object.entries(s.DAYS || {})) if (!DAYS[k]) { DAYS[k] = d; Sync.bumpDay(k, d); }
      for (const c of s.MY || []) if (!MY.find((x) => x.id === c.id)) { MY.push(c); Sync.putMyCard(c); }
      rebuildCards(); saveLocal(); toast("Backup merged"); render();
    } catch (err) { toast("That file isn't a backup from this app"); }
  }
  if (el.id === "importcards" && el.files[0]) {
    try { const list = JSON.parse(await el.files[0].text()); let n = 0;
      for (const x of Array.isArray(list) ? list : list.cards || []) {
        const c = { id: "u" + now().toString(36) + Math.random().toString(36).slice(2, 7), mine: true, deck: x.deck || "My cards", lvl: x.lvl === "intro" ? "intro" : "cert", src: x.src || "Imported", made: now() };
        if (x.q && Array.isArray(x.o) && x.o.length >= 2 && Number.isInteger(x.c)) Object.assign(c, { t: "q", q: x.q, o: x.o, c: x.c, e: x.e || "" });
        else if (x.f && x.b) Object.assign(c, { t: "c", f: x.f, b: x.b, ...(x.w ? { w: x.w } : {}) });
        else continue;
        MY.push(c); Sync.putMyCard(c); n++;
      }
      rebuildCards(); saveLocal(); toast(n + " cards added"); render();
    } catch (err) { toast("Couldn't read that file as JSON"); }
  }
});
document.addEventListener("input", (e) => { if (e.target.id === "q") { const v = e.target.value, pos = e.target.selectionStart; browsing = v; $("#main").innerHTML = browseView(v); const q = $("#q"); q.focus(); q.setSelectionRange(pos, pos); } });
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (e.target.id === "cardform") return saveCardForm(e.target);
  if (e.target.id === "login") {
    const f = e.target, mode = e.submitter && e.submitter.value;
    try { if (mode === "up") await Sync.signUp(f.email.value, f.pw.value); else await Sync.signIn(f.email.value, f.pw.value); }
    catch (err) { toast(authMsg(err)); }
  }
});
function authMsg(err) {
  const c = (err && err.code) || "";
  return c.includes("invalid-credential") || c.includes("wrong-password") ? "Email or password is wrong" : c.includes("user-not-found") ? "No account with that email" :
    c.includes("email-already") ? "That email already has an account: sign in instead" : c.includes("network") ? "No connection: sign-in needs the internet once" :
    c.includes("operation-not-allowed") ? "Email/password sign-in isn't enabled in Firebase yet" : c.includes("api-key") ? "The Firebase API key isn't valid" : (err.message || "Something went wrong");
}
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, textarea, select") || !$("#modal").hidden || view !== "study" || !current) return;
  const k = e.key.toLowerCase();
  if (current.card.t === "c" && !current.shown && (k === " " || k === "enter")) { e.preventDefault(); current.shown = true; render(); return; }
  if (current.card.t === "q" && current.picked == null && "abcd".includes(k) && k) { const oi = current.order["abcd".indexOf(k)]; if (oi != null) { current.picked = oi; render(); } return; }
  const btn = $(`.grades [data-g="${k}"]`); if (btn) { answer(+k); return; }
  if (k === " " && current.picked != null) { const g = $(".grades [data-g]"); if (g) answer(current.picked === current.card.c ? 3 : 1); }
  if ((e.metaKey || e.ctrlKey) && k === "z") undo();
});
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });

// ---------- sync wiring ----------
const handlers = {
  onAuth(u) {
    authUser = u; mergedOnce = false;
    syncState = u ? "cache" : "out"; render();
  },
  onProgress(changes, fromCache) {
    for (const ch of changes) {
      if (ch.type === "removed") { RT.delete(ch.id); delete P[ch.id]; continue; }
      RT.set(ch.id, ch.data.t || 0);
      if (!P[ch.id] || (ch.data.t || 0) >= (P[ch.id].t || 0)) P[ch.id] = ch.data;
    }
    // First time we hear from the server after sign-in: push up anything newer on this device.
    if (!fromCache && !mergedOnce) {
      mergedOnce = true;
      const up = {}; for (const [id, p] of Object.entries(P)) if (!RT.has(id) || (p.t || 0) > RT.get(id)) up[id] = p;
      const myUp = MY;
      if (Object.keys(up).length || myUp.length) Sync.uploadAll({ progress: up, days: {}, mycards: myUp }).catch((e) => console.warn(e));
      for (const [k, d] of Object.entries(DAYS)) Sync.bumpDay(k, {}); // ensure day docs exist; counts merge below
    }
    saveLocal(); if (view !== "study" || !current) render(); else renderSync();
  },
  onDays(changes) {
    for (const ch of changes) {
      if (ch.type === "removed") continue;
      const L = DAYS[ch.id] || {}, R = ch.data, merged = { ...R };
      const lift = {};
      for (const k of Object.keys(L)) if ((L[k] || 0) > (R[k] || 0)) { lift[k] = L[k] - (R[k] || 0); merged[k] = L[k]; }
      if (Object.keys(lift).length && !mergedDays.has(ch.id)) Sync.bumpDay(ch.id, lift);
      mergedDays.add(ch.id); DAYS[ch.id] = merged;
    }
    saveLocal(); if (view === "progress") render();
  },
  onMyCards(changes) {
    for (const ch of changes) { MY = MY.filter((c) => c.id !== ch.id); if (ch.type !== "removed") MY.push(ch.data); }
    rebuildCards(); saveLocal(); if (view !== "study") render();
  },
  onSettings(s) { if ((s.t || 0) > (SET.t || 0)) { SET = { ...SET, ...s }; saveLocal(); if (view !== "study") render(); } },
  onStatus(s, err) { syncState = s; if (err) { console.warn(err); if (/permission/i.test(err.message)) toast("Firestore refused: check the security rules"); } renderSync(); },
};
const mergedDays = new Set(), RT = new Map(); // RT = last-review time of each card as the server has it

// ---------- boot ----------
async function boot() {
  loadLocal();
  try {
    const r = await fetch("data/cards.json"); const j = await r.json();
    BUILTIN = j.cards; window.__cardsBuilt = j.built;
  } catch (e) { $("#main").innerHTML = `<section class="panel"><h2>Couldn't load the cards</h2><p>Open the app once with a connection so it can save itself for offline use.</p></section>`; return; }
  rebuildCards();
  render();
  const on = await Sync.start(handlers).catch((e) => { console.warn(e); toast("Couldn't start sync"); return false; });
  syncState = on ? (Sync.user() ? "cache" : "out") : "off"; renderSync();
  window.addEventListener("online", renderSync); window.addEventListener("offline", renderSync);
  // When the app comes back to the foreground, refresh due counts (a card may have come due)
  document.addEventListener("visibilitychange", () => { if (!document.hidden && view === "study" && !current) render(); });
  setInterval(() => { if (view === "study" && !current) render(); }, 30e3);
}
boot();

// ---------- service worker (offline) ----------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then((reg) => {
    reg.addEventListener("updatefound", () => {
      const w = reg.installing; if (!w) return;
      w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) { const b = $("#update"); b.hidden = false; } });
    });
  });
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded) { reloaded = true; location.reload(); } });
  document.addEventListener("click", (e) => { if (e.target.id === "update") navigator.serviceWorker.getRegistration().then((r) => r && r.waiting && r.waiting.postMessage("skip")); });
}
