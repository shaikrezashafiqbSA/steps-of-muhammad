// Tests for the "Check a dua" matcher and its index.
//   node --test tests/dua-match.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const M = require('../web/dua-match.js');
const { build, cardForms } = require('../tools/build_index.js');

const ROOT = path.resolve(__dirname, '..');
const built = build();
const index = M.prepare(built.index.cards);
const check = text => M.check(index, text);
const files = r => r.results.map(x => x.card.file.split('/').pop());

test('the saved index matches the cards', () => {
  const saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'web/dua-index.json'), 'utf8'));
  assert.deepStrictEqual(saved, JSON.parse(JSON.stringify(built.index)), 'run: node tools/build_index.js');
});

test('glossary, unlisted and guide pages stay out of the index', () => {
  assert.ok(built.index.cards.length > 80);
  for (const c of built.index.cards) assert.doesNotMatch(c.file, /content\/(kalima|_unlisted)\/|adab-dua/);
});

test('every card finds itself first, or tied first, from its own Arabic', () => {
  for (const c of built.index.cards) {
    const scores = M.scoreAll(index, c.ar[0]).scores;
    const own = scores.find(s => s.card.file === c.file).score;
    assert.ok(own >= scores[0].score - 1e-9, `${c.file}: ${own} < ${scores[0].score} (${scores[0].card.file})`);
  }
});

test('common transliteration spellings find the right card first', () => {
  for (const q of ['ya muqallibal qulub thabbit qalbi ala deenik',
    'Yaa Muqallibal Quloob, tsabbit qalbii alaa diinik']) {
    const r = check(q);
    assert.strictEqual(files(r)[0], 'ya-muqallibal-qulub.md', q);
    assert.strictEqual(r.state, 'strong', q);
  }
  assert.strictEqual(files(check('hasbiyallahu la ilaha illa huwa alayhi tawakkaltu'))[0], '3_hasbiyallahu_7.md');
});

test('an English translation finds the card, but is never a strong match', () => {
  const r = check('O turner of hearts keep my heart firm upon your religion');
  assert.strictEqual(files(r)[0], 'ya-muqallibal-qulub.md');
  assert.strictEqual(r.state, 'possible');
});

test('text that is not a dua is not found', () => {
  for (const q of ['اشترك في القناة ليصلك كل جديد',
    'follow for more daily islamic reminders and share with your family',
    'please subscribe to our channel and like this video',
    'jangan lupa follow dan share kepada keluarga dan sahabat anda',
    'The quick brown fox jumps over the lazy dog near the river',
    'وصفة سهلة لعمل الكيك بالشوكولاتة في المنزل']) {
    const r = check(q);
    assert.strictEqual(r.state, 'none', `${q} → ${r.state} ${r.results.map(x => x.score.toFixed(2) + ' ' + x.card.file)}`);
  }
});

test('a dua that is not in the library is not a strong match', () => {
  const r = check('اللهم إني أعوذ بك من الجبن وأعوذ بك أن أرد إلى أرذل العمر');
  assert.notStrictEqual(r.state, 'strong');
  assert.ok(r.results[0].words.some(w => w.hit) && r.results[0].words.some(w => !w.hit), 'shows found and missing words');
});

test('an opening shared by many cards is not a strong match', () => {
  for (const q of ['اللهم إني أسألك', 'allahumma inni as aluka']) {
    const r = check(q);
    assert.strictEqual(r.state, 'possible', q);
    assert.ok(r.common, q);
  }
});

test('a caption around the dua does not hide it', () => {
  const r = check('Read this every single day!! 🤲\nيا مقلب القلوب ثبت قلبي على دينك\nFollow @someone for more');
  assert.strictEqual(files(r)[0], 'ya-muqallibal-qulub.md');
  assert.strictEqual(r.state, 'strong');
  const la = check('Read this every single day and never stop\nya muqallibal qulub thabbit qalbi ala deenik\nfollow us for more reminders like this');
  assert.strictEqual(files(la)[0], 'ya-muqallibal-qulub.md');
  assert.strictEqual(la.state, 'possible');
});

test('ﷺ in an English caption is not read as Arabic text', () => {
  assert.strictEqual(check('The Prophet ﷺ said this beautiful thing').input, 'latin');
});

test('fewer than 3 words asks for more', () => {
  for (const q of ['', '   ', 'اللهم اغفر', 'ya Allah', '12345 !!! 🤲']) assert.strictEqual(check(q).state, 'short');
});

test('Urdu / Persian keyboard letters match', () => {
  assert.strictEqual(files(check('یا مقلب القلوب ثبت قلبی علی دینک'))[0], 'ya-muqallibal-qulub.md');
});

test('every narration and subject form is indexed', () => {
  const rd = cardForms('::readings T: A 1 (sahih) | M: B 2 (hasan)\n\n[[ يَا | O | yā ]] (( M : [[ حَيُّ | Living | ḥayyu ]] )) [[ ذَا ~ M: ذُو | x | dhā ~ M: dhū ]]');
  assert.deepStrictEqual(rd.ar, ['يَا حَيُّ ذَا', 'يَا ذَا', 'يَا حَيُّ ذُو']);
  const sub = cardForms('[[ اغْفِرْ | forgive | ighfir ]] [[ لَهُ ~ لَهَا ~ لَهُمْ | him ~ her ~ them | lahu ~ lahā ~ lahum ]]');
  assert.deepStrictEqual(sub.la, ['ighfir lahu', 'ighfir lahā', 'ighfir lahum']);
});

test('at most 3 results, best first, and fast', () => {
  const long = built.index.cards.map(c => c.ar[0]).sort((a, b) => b.length - a.length)[0].slice(0, M.MAX_CHARS);
  const t0 = performance.now();
  const r = check(long);
  const ms = performance.now() - t0;
  assert.ok(r.results.length <= 3);
  for (let i = 1; i < r.results.length; i++) assert.ok(r.results[i - 1].score >= r.results[i].score);
  assert.ok(ms < 200, `${ms} ms`);
});
