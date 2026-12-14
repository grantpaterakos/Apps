// Merge imported + new content into the app's data/cards.json
// Usage: node build-cards.js <imported.json> <extra.js> <out.json>
const fs = require("fs");
const [impPath, extraPath, out] = process.argv.slice(2);
const imported = JSON.parse(fs.readFileSync(impPath, "utf8"));
const extra = require(require("path").resolve(extraPath));

// Topic → deck
const DECK = {
  "The 23 misses": "Past misses", "Level Check misses": "Past misses",
  "Appellations": "Wine law & labels",
  "France": "France", "Bordeaux": "France", "Alsace": "France", "Loire": "France", "Burgundy": "France",
  "Italy": "Italy",
  "Spain & Portugal": "Spain & Portugal", "Spain": "Spain & Portugal", "Portugal": "Spain & Portugal",
  "Germany & Austria": "Germany, Austria & Europe", "Germany": "Germany, Austria & Europe", "Austria": "Germany, Austria & Europe",
  "Hungary": "Germany, Austria & Europe", "Greece": "Germany, Austria & Europe",
  "New World": "New World", "Argentina": "New World", "USA": "New World", "North America": "New World", "Australia": "New World",
  "New Zealand": "New World", "South Africa": "New World", "Chile": "New World", "South America": "New World",
  "Soils": "Viticulture & climate", "Climate": "Viticulture & climate", "Climate & viticulture": "Viticulture & climate", "Viticulture": "Viticulture & climate",
  "Grape markers": "Grapes & tasting", "Grapes": "Grapes & tasting", "Tasting & structure": "Grapes & tasting", "Tasting": "Grapes & tasting",
  "Winemaking": "Winemaking", "Faults": "Winemaking",
  "Fortified, sweet & sparkling": "Fortified, sweet & sparkling",
  "Service & pairing": "Service & pairing", "Pairing": "Service & pairing", "Service": "Service & pairing",
  "Spirits, beer, sake": "Spirits, beer & sake", "Spirits, beer & sake": "Spirits, beer & sake", "Spirits": "Spirits, beer & sake", "Beer & Sake": "Spirits, beer & sake",
  "Review": "Mixed review", "People": "Mixed review",
};
const CERT_DECK = {
  "Burgundy (Certified)": ["France", "Burgundy"], "Bordeaux (Certified)": ["France", "Bordeaux"],
  "Champagne (Certified)": ["Fortified, sweet & sparkling", "Champagne"], "Rhône & southern France (Certified)": ["France", "Rhône & South"],
  "Loire (Certified)": ["France", "Loire"], "Italy (Certified)": ["Italy", ""], "Spain & Portugal (Certified)": ["Spain & Portugal", ""],
  "Germany, Austria & Europe (Certified)": ["Germany, Austria & Europe", ""], "New World (Certified)": ["New World", ""],
  "Viticulture & winemaking (Certified)": ["Winemaking", "Viticulture & winemaking"],
  "Tasting & service (Certified)": ["Service & pairing", "Tasting & service"], "Spirits, beer & sake (Certified)": ["Spirits, beer & sake", ""],
};

// Stable short id from text (FNV-1a 32-bit, two passes → 12 chars)
function hid(s) {
  let h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 ^ c, 2246822519); }
  return ((h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)).padEnd(12, "0").slice(0, 12);
}
const cards = [], ids = new Set();
function add(o, key) {
  let id = hid(key); while (ids.has(id)) id = hid(key + "#" + id);
  ids.add(id); cards.push({ id, ...o });
}

for (const x of imported) {
  const fr = /^France — /.test(x.topic);
  const deck = fr ? "France" : DECK[x.topic]; if (!deck) throw new Error("unmapped topic " + x.topic);
  const base = { deck, sub: fr ? x.topic.replace("France — ", "") : "", lvl: "intro", src: x.src };
  if (x.type === "card") {
    let b = x.b;
    if (x.f === "Tuscany") b = b.replace("Chianti / Chianti Classico (≥70%)", "Chianti (≥70%), Chianti Classico (≥80%)");
    add({ ...base, t: "c", f: x.f, b, w: x.w }, "c|" + x.src + "|" + x.f);
  } else {
    add({ ...base, t: "q", q: x.q, o: x.o, c: x.c, e: x.e, ww: x.w }, "q|" + x.q + "|" + x.o[x.c]);
  }
}
for (const [deck, list] of Object.entries(extra.REVIEW))
  for (const [f, b, w] of list) add({ deck, sub: "Intro exam review", lvl: "intro", src: "32 Unsure Questions review", t: "c", f, b, w: w || "" }, "r|" + f);
for (const [deck, list] of Object.entries(extra.PROJECT))
  for (const [f, b, w] of list) add({ deck, sub: "", lvl: "intro", src: "Project flashcards", t: "c", f, b, w: w || "" }, "p|" + f);
for (const [k, list] of Object.entries(extra.CERT)) {
  const [deck, sub] = CERT_DECK[k]; if (!deck) throw new Error("unmapped " + k);
  for (const [f, b, w] of list) add({ deck, sub, lvl: "cert", src: "Certified starter deck", t: "c", f, b, w: w || "" }, "k|" + f);
}
// drop empty fields to keep the file small
for (const c of cards) for (const k of Object.keys(c)) if (c[k] === "" || (k === "ww" && !Object.keys(c[k]).length)) delete c[k];
fs.writeFileSync(out, JSON.stringify({ version: 1, built: new Date().toISOString().slice(0, 10), cards }));
const by = {}; for (const c of cards) { const k = c.deck + " / " + c.lvl; by[k] = (by[k] || 0) + 1; }
console.log(cards.length, "cards"); console.log(by);
