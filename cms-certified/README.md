# CMS Certified — theory flashcards

Spaced-repetition flashcards for the Court of Master Sommeliers Certified exam. Install it on iPhone and Mac; study offline; progress syncs through Firebase.

**Live:** https://grantpaterakos.github.io/Apps/cms-certified/

## What each file does

| File | In plain terms |
| --- | --- |
| `index.html` | The page itself: layout, colors, the four tabs. |
| `app.js` | Everything that happens: picks the next card, schedules reviews, draws Progress, handles Settings. |
| `sync.js` | Talks to Firebase: sign-in, and copying your progress to and from the cloud. |
| `firebase-config.js` | Which Firebase project to use (Dartly). Not secret: the security rules protect your data. |
| `vendor/firebase.js` | Google's Firebase library, packed into one file so it works offline (Apache-2.0). |
| `data/cards.json` | The 1,374 built-in cards and questions. |
| `sw.js` | The service worker: saves the app on your device so it opens with no connection. |
| `manifest.webmanifest` + `icons/` | What makes it installable: name, icon, full-screen mode. |
| `firestore.rules` | The rules to paste into Firebase so only your account can touch your data. |

## How the scheduling works

Anki-style SM-2. New cards go through two short steps (1 min, 10 min), then graduate to 1 day. After that, each **Good** multiplies the gap by the card's ease (starts at 2.5×). **Again** sends the card back to relearning and lowers its ease; **Easy** raises it. A card counts as **solid** once its gap reaches 21 days. The study day rolls over at 4 am.

## Quiz tab

The question-bank workflow: **Practice** (pick topics, 10/20/40 questions, pull from all, unseen or missed-before, instant feedback with why each wrong option is wrong), **Retry queue** (a missed question needs two clean right answers to clear; a right-but-guessed answer keeps it in), **Drill weakest** (20 from your three lowest-accuracy topics) and **Exam simulation** (70 questions across all topics, no feedback until you submit, pass line 60%). Tap **I'm guessing** before answering to separate true knowledge from lucky guesses. Quiz answers don't change flashcard review dates.

In the Study tab, multiple-choice questions also appear one at a time and grade themselves: wrong = Again; right = you pick Hard (guessed), Good or Easy.

## Where your data lives

- On each device: `localStorage` (the app's own copy) plus Firestore's offline cache.
- In the cloud: `sommApp/{your uid}/progress`, `/days`, `/mycards`, `/quiz`, `/sittings`, `/meta/settings` in the Dartly Firestore database.

If two devices review the same card while offline, the most recent review wins.

## Adding cards

- One at a time: Decks → Add a card.
- In bulk: Account → Import cards, with a JSON list like
  `[{"f": "Front", "b": "Back", "w": "Why (optional)", "deck": "France", "lvl": "cert"}]`
  or `[{"q": "Question", "o": ["A", "B", "C", "D"], "c": 0, "e": "Explanation", "deck": "Italy"}]`.

## Updating the app

Change files, bump `VERSION` in `sw.js` and `__appVersion` in `index.html`, push. Open devices show **Update ready: tap to reload**.

To rebuild `data/cards.json`: `node tools/build-cards.js tools/imported.json tools/extra.js data/cards.json`. `imported.json` is the content pulled from the Somm Flashcards, Somm Question Bank and CMS Intro mock/practice exam artifacts (via `extract.js`); `extra.js` holds the review-doc, project-flashcard and Certified starter cards.
