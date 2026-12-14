// Pulls card/question data out of the old artifact HTML files into one JSON.
// Usage: node extract.js <srcdir> <out.json>
const fs = require("fs"), vm = require("vm"), path = require("path");
const [src, out] = process.argv.slice(2);
const rd = f => fs.readFileSync(path.join(src, f), "utf8");

// --- Somm Flashcards: DECKS + CARDS
function flash() {
  const h = rd("flash.html");
  const s = h.slice(h.indexOf("const DECKS"), h.indexOf('const KEY="somm-fc-v1"'));
  const ctx = {}; vm.runInNewContext(s + ";this.D=DECKS;this.C=CARDS;", ctx);
  return ctx.C.map(c => ({ type: "card", src: "Somm Flashcards", topic: ctx.D[c.d].replace(/^[A-Z] · /, ""), f: c.f, b: c.b, w: c.w || "" }));
}
// --- Somm Question Bank: TOPICS + QUESTIONS (first <script>)
function qbank() {
  const h = rd("qbank.html");
  const a = h.indexOf("<script>") + 8, z = h.indexOf("</script>", a);
  const ctx = {}; vm.runInNewContext(h.slice(a, z) + ";this.T=TOPICS;this.Q=QUESTIONS;", ctx);
  return ctx.Q.map(q => ({ type: "mcq", src: "Somm Question Bank", topic: ctx.T[q.t] || q.t, q: q.q, o: q.o, c: q.c, e: q.e || "",
    w: q.w ? Object.fromEntries(Object.entries(q.w).map(([k, v]) => [String(k), v])) : {} }));
}
// --- Mock / practice exams: const Q=[[topic,stem,opts,correct,expl],...]
function exam(file, name) {
  const h = rd(file);
  const a = h.indexOf("const Q=["), z = h.indexOf('const L="ABCD"');
  const ctx = {}; vm.runInNewContext(h.slice(a, z) + ";this.Q=Q;", ctx);
  return ctx.Q.map(r => ({ type: "mcq", src: name, topic: r[0], q: r[1], o: r[2], c: r[3], e: r[4] || "", w: {} }));
}
let all = [...flash(), ...qbank()];
for (let i = 1; i <= 5; i++) all.push(...exam(`mock${i}.html`, `CMS Intro Mock Exam ${i}`));
all.push(...exam("prac1.html", "CMS Intro Practice Exam 1"), ...exam("prac2.html", "CMS Intro Practice Exam 2"));

// De-duplicate questions that appear in more than one exam (same stem + same correct answer)
const seen = new Map(); const kept = [];
const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
for (const x of all) {
  const k = x.type === "card" ? "c|" + norm(x.f) + "|" + norm(x.b) : "q|" + norm(x.q) + "|" + norm(x.o[x.c]);
  if (seen.has(k)) { seen.get(k).alsoIn = [...(seen.get(k).alsoIn || []), x.src]; continue; }
  seen.set(k, x); kept.push(x);
}
const counts = {}; for (const x of all) counts[x.src] = (counts[x.src] || 0) + 1;
console.log("raw", all.length, "kept", kept.length, counts);
fs.writeFileSync(out, JSON.stringify(kept));
