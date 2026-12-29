// =========================================================
// DUA MATCH 〜 finds the cards whose words are closest to a pasted text.
//   Pure text work: no DOM, no network. Runs in the browser
//   (web/dua-check-ui.js) and in Node (tests/dua-match.test.js).
//   The cards come from web/dua-index.json (tools/build_index.js).
//
//   HOW A CARD IS SCORED
//   The text is compared with the best PASSAGE of a card about as long as
//   the text itself, not with the whole card. A long card holds nearly every
//   common letter group somewhere, so whole-card scoring let any English
//   sentence "match" the longest cards.
//     Arabic, transliteration   groups of 3 letters, so spelling slips and
//                               joined words still match
//     English                   whole words, because translations reword
//   Rare groups and words count more than common ones. The score is the
//   share of the reader's text found in that passage, 0 to 1.
//
//   A match is a pointer to compare, never a verdict on the dua.
// =========================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SomDuaMatch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STRONG = 0.85, POSSIBLE = 0.4;
  const BELOW_STRONG = 0.84;     // cap where only part of the evidence is there
  const COMMON_CARDS = 3;        // more strong cards than this = a shared phrase
  const MIN_WORDS = 3, MAX_CHARS = 5000, MAX_RESULTS = 3;

  // ── Normalising ────────────────────────────────────────
  const AR_LETTER = /[\u0621-\u064A\u0671-\u06D3]/;

  const normAr = s => s
    .replace(/[\uFDFA\uFDFB\uFDFD]/g, ' ')          // ﷺ ﷻ ﷽ are ornaments here, not words
    .normalize('NFKC')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/[ىیې]/g, 'ي').replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي').replace(/[ةہھە]/g, 'ه').replace(/ک/g, 'ك')
    .replace(/[^\u0621-\u064A]+/g, ' ').trim();

  const latin = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[ʿʾʼ'’‘`´-]/g, '').replace(/[^a-z]+/g, ' ').trim();

  // Transliteration has no one spelling. Fold the usual ones together:
  // deenik / dīnik, quloob / qulūb, tsabbit / thabbit, alaihi / ʿalayhi.
  const normLa = s => latin(s)
    .replace(/ee/g, 'i').replace(/oo|ou/g, 'u')
    .replace(/dh|dz|zh/g, 'z').replace(/th|ts/g, 's').replace(/sy/g, 'sh')
    .replace(/ay/g, 'ai').replace(/aw/g, 'au')
    .replace(/q/g, 'k').replace(/e/g, 'i').replace(/o/g, 'u')
    .replace(/([a-z])\1+/g, '$1').replace(/ah\b/g, 'a');

  const EN_STOP = new Set(('a an the and or of to in on at by for from with as is are was be been am it its this that these those ' +
    'i me my we us our you your he him his she her they them their who whom which what there here not no do does did ' +
    'have has had will would shall may can so if then than all any every more o oh').split(' '));
  const stem = w => w.replace(/(?:ings?|ed|es|s)$/, m => (w.length - m.length >= 3 ? '' : m));
  const enWords = s => latin(s).split(' ').filter(w => w && !EN_STOP.has(w)).map(stem);

  // ── Features: what is counted, in reading order ────────
  const squash = s => s.replace(/ /g, '');
  const trigrams = s => {
    const t = squash(s), out = [];
    for (let i = 0; i < t.length - 2; i++) out.push(t.slice(i, i + 3));
    return out;
  };
  const FIELDS = {
    ar: { features: s => trigrams(normAr(s)), slack: 1.3 },
    la: { features: s => trigrams(normLa(s)), slack: 1.3 },
    en: { features: enWords, slack: 2 },
  };

  function prepare(cards) {
    const fields = {};
    for (const [name, def] of Object.entries(FIELDS)) {
      const seqs = cards.map(c => (c[name] || []).map(def.features));
      const df = new Map();
      seqs.forEach(forms => new Set(forms.flat()).forEach(f => df.set(f, (df.get(f) || 0) + 1)));
      fields[name] = { seqs, df };
    }
    return { cards, fields, size: cards.map(c => normAr((c.ar || [])[0] || '').length) };
  }

  // Best passage: slide a window over the card, keep the heaviest set of matches in it.
  function bestPassage(seq, weights, total, span) {
    const inside = new Map();
    let sum = 0, best = 0, end = 0;
    for (let i = 0; i < seq.length; i++) {
      const w = weights.get(seq[i]);
      if (w) {
        const n = inside.get(seq[i]) || 0;
        inside.set(seq[i], n + 1);
        if (!n) sum += w;
      }
      const old = seq[i - span];
      if (i >= span && weights.has(old)) {
        const n = inside.get(old) - 1;
        inside.set(old, n);
        if (!n) sum -= weights.get(old);
      }
      if (sum > best + 1e-9) { best = sum; end = i; }
    }
    return { score: total ? Math.min(1, best / total) : 0, from: Math.max(0, end - span + 1), to: end + 1 };
  }

  function scoreField(index, name, text) {
    const { seqs, df } = index.fields[name];
    const features = FIELDS[name].features(text);
    const weights = new Map();
    let total = 0;
    for (const f of features) {
      if (weights.has(f)) continue;
      const w = Math.log(1 + index.cards.length / (df.get(f) || 0.5));
      weights.set(f, w);
      total += w;
    }
    const span = Math.ceil(features.length * FIELDS[name].slack) + 4;
    return seqs.map(forms => {
      let best = { score: 0, from: 0, to: 0, form: 0 };
      forms.forEach((seq, form) => {
        const p = bestPassage(seq, weights, total, span);
        if (p.score > best.score) best = { ...p, form };
      });
      return best;
    });
  }

  // ── The reader's text ──────────────────────────────────
  const words = s => s.split(/\s+/).filter(Boolean);
  const arWords = s => words(s).filter(w => normAr(w));
  const laWords = s => words(s).filter(w => latin(w));

  function scoreAll(index, text) {
    const raw = String(text || '').slice(0, MAX_CHARS);
    const ar = arWords(raw);
    const input = ar.length >= MIN_WORDS ? 'arabic' : 'latin';
    const shown = input === 'arabic' ? ar : laWords(raw);
    if (shown.length < MIN_WORDS) return { input, shown, scores: [], short: true };

    const pick = input === 'arabic' ? arWords : laWords;
    const whole = shown.join(' ');
    // A post often wraps the dua in a caption, so each longer line is also
    // tried alone. The rest did not match, so a line alone is never "strong".
    const lines = raw.split(/\n+/).map(l => pick(l)).filter(l => l.length >= 5 && l.length < shown.length).map(l => l.join(' '));

    const best = index.cards.map(() => ({ score: 0 }));
    const run = (name, t, cap) => scoreField(index, name, t).forEach((p, i) => {
      const score = Math.min(cap, p.score);
      if (score > best[i].score + 1e-9) best[i] = { ...p, score, field: name };
    });
    // Too few telling words left once "the", "and", "you" are gone: skip English.
    const english = t => new Set(enWords(t)).size >= 3;
    if (input === 'arabic') {
      run('ar', whole, 1);
      lines.forEach(l => run('ar', l, BELOW_STRONG));
    } else {
      run('la', whole, 1);
      if (english(whole)) run('en', whole, BELOW_STRONG);
      lines.forEach(l => { run('la', l, BELOW_STRONG); if (english(l)) run('en', l, BELOW_STRONG); });
    }
    const scores = best.map((b, i) => ({ ...b, card: index.cards[i], i }))
      .sort((a, b) => b.score - a.score || index.size[a.i] - index.size[b.i]);
    return { input, shown, scores, short: false };
  }

  // Which of the reader's words are in the passage that matched?
  function markWords(index, hit, shown) {
    const passage = index.fields[hit.field].seqs[hit.i][hit.form].slice(hit.from, hit.to);
    const have = new Set(passage);
    const norm = hit.field === 'ar' ? normAr : normLa;
    // Overlapping groups of 3 back to running text, for words shorter than 3 letters.
    const run = hit.field === 'en' ? '' : passage.map((t, i) => (i ? t[2] : t)).join('');
    return shown.map(text => {
      if (hit.field === 'en') {
        const w = enWords(text);
        return { text, hit: w.length ? w.some(x => have.has(x)) : null };   // null: too common to tell
      }
      const w = squash(norm(text));
      if (w.length < 4) return { text, hit: run.includes(w) };
      const t = trigrams(w);
      return { text, hit: t.filter(x => have.has(x)).length / t.length >= 0.6 };
    });
  }

  // → { state: 'short' | 'strong' | 'possible' | 'none', input, common, results }
  function check(index, text) {
    const { input, shown, scores, short } = scoreAll(index, text);
    if (short) return { state: 'short', input, common: false, results: [] };
    const strong = scores.filter(s => s.score >= STRONG).length;
    const common = strong > COMMON_CARDS;
    const state = strong && !common ? 'strong' : scores[0] && scores[0].score >= POSSIBLE ? 'possible' : 'none';
    const results = scores.filter(s => s.score >= POSSIBLE).slice(0, MAX_RESULTS)
      .map(s => ({ card: s.card, score: s.score, words: markWords(index, s, shown) }));
    return { state, input, common, results };
  }

  return { prepare, check, scoreAll, normAr, normLa, enWords, STRONG, POSSIBLE, MAX_CHARS };
});
