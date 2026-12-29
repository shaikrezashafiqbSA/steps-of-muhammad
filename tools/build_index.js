#!/usr/bin/env node
// Build web/dua-index.json, the search index behind "Check a dua".
//
//   node tools/build_index.js           write the index
//   node tools/build_index.js --check   exit 1 if the saved index is out of date
//
// Run it after changing any card in content/ or any row in web/nav-data.js.
// tools/tally.js and the tests run the same check. It compares the text, not
// file dates, because Git does not keep file dates.

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'web/dua-index.json');
const SKIP = /^content\/(kalima\/|_unlisted\/|adab-dua\.md$)/;

const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

function walk(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
    const p = `${dir}/${e.name}`;
    return e.isDirectory() ? walk(p) : e.name.endsWith('.md') ? [p] : [];
  });
}

// ── Word stacks ──────────────────────────────────────────
// Same syntax as parseWordStacks / parseReadings in web/render.html:
//   [[ arabic | english | translit | glossary slug ]]
//   [[ he ~ she ~ them ]]           subject forms
//   [[ default ~ M: other ]]        a word one narration says differently
//   (( D N : [[…]] ))               words only some narrations have
const STACK_RE = /(?<!\\)\[\[([^\[\]|]+)(?:\|([^\[\]|]*))?(?:\|([^\[\]|]*))?(?:\|[^\[\]|]*)?\]\]/g;
const GROUP_RE = /\(\(\s*([A-Za-z]+(?:[\s,]+[A-Za-z]+)*)\s*:([\s\S]*?)\)\)/g;
const KEYED_RE = /^\s*([A-Za-z]+(?:[\s,]+[A-Za-z]+)*)\s*:\s*([\s\S]*)$/;
const keysOf = s => s.trim().split(/[\s,]+/);

// One field as one reader sees it. key: a narration, or null; subject: 0 he, 1 she, 2 them.
function pick(field, key, subject) {
  const parts = field.split('~').map(s => s.trim());
  if (parts.length === 1) return parts[0];
  const keyed = parts.slice(1).map(p => p.match(KEYED_RE));
  if (keyed.some(Boolean)) {
    const m = key && keyed.find(k => k && keysOf(k[1]).includes(key));
    return m ? m[2].trim() : parts[0];
  }
  return parts[subject] === undefined ? parts[0] : parts[subject];
}

// Every wording of a card: { ar: [default, …others], la: […], en: […] }.
function cardForms(md) {
  const src = md.replace(/<!--[\s\S]*?-->/g, '');
  const stacks = [];
  const add = (text, only) => {
    for (const m of text.matchAll(STACK_RE)) stacks.push({ f: [m[1], m[3] || '', m[2] || ''], only });
  };
  let at = 0;
  for (const g of src.matchAll(GROUP_RE)) {
    add(src.slice(at, g.index), null);
    add(g[2], keysOf(g[1]));
    at = g.index + g[0].length;
  }
  add(src.slice(at), null);

  const keys = [...src.matchAll(/^::readings\s+(.*)$/gm)]
    .flatMap(m => m[1].split('|').map(p => (p.match(/^\s*([A-Za-z]+)\s*:/) || [])[1]).filter(Boolean));
  const views = [[null, 0], [null, 1], [null, 2], ...[...new Set(keys)].map(k => [k, 0])];
  const text = i => [...new Set(views.map(([key, subject]) => stacks
    .filter(s => !key || !s.only || s.only.includes(key))
    .map(s => pick(s.f[i], key, subject)).join(' ').replace(/\s+/g, ' ').trim()))].filter(Boolean);
  return { ar: text(0), la: text(1), en: text(2) };
}

// ── Names, sources, grades ───────────────────────────────
function metaOf(md) {
  const m = md.match(/^::meta\s*\n([\s\S]*?)\n::\s*$/m);
  const meta = {};
  if (m) for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) meta[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return meta;
}

// "Ṣaḥīḥ", "Quranic Scripture" … → the grade ids nav-data.js uses, or '' when not one of them.
function gradeId(s) {
  const g = (s || '').normalize('NFD').toLowerCase().replace(/[^a-z]/g, '');
  return (g.match(/^(quran|sahih|hasan|daif|amalan)/) || [''])[0];
}

const embedsOf = md => [...md.matchAll(/\]\(\?file=([^#"]+?\.md)\s+"embed"\)/g)].map(m => {
  try { return decodeURI(m[1]); } catch (e) { return m[1]; }
});

function navRows() {
  const stub = { addEventListener() {} };
  const tree = vm.runInNewContext(read('web/nav-data.js') + '\n;VAULT_NAVIGATION_TREE',
    { document: stub, window: stub, console });
  const rows = new Map();
  for (const node of tree) for (const item of node.items || []) {
    const m = /[?&]file=([^&#]+)/.exec(item.path || '');
    if (!m) continue;
    let file = m[1];
    try { file = decodeURI(file); } catch (e) { /* raw path with a % in it */ }
    if (!rows.has(file)) rows.set(file, item);
  }
  return rows;
}

function build() {
  const nav = navRows();
  const files = walk('content').filter(f => !SKIP.test(f)).sort();
  const cards = [], warnings = [];
  const docs = files.map(file => {
    const md = read(file);
    return { file, md, forms: cardForms(md) };
  });
  const hasText = new Set(docs.filter(d => d.forms.ar.length).map(d => d.file));

  // A card made only of embeds is found through the cards it embeds.
  for (const d of docs) {
    if (hasText.has(d.file)) continue;
    if (!embedsOf(d.md).some(k => hasText.has(k))) warnings.push(`no searchable text: ${d.file}`);
  }

  for (const { file, md, forms } of docs) {
    if (!hasText.has(file)) continue;
    const meta = metaOf(md);
    const row = nav.get(file) || {};
    const h1 = (md.match(/^#\s+(.+)$/m) || [])[1] || path.basename(file, '.md');
    const metaRef = (meta['left-orb'] || [meta.collection, meta.hadith].filter(Boolean).join(' '))
      .replace(/^[^\p{L}\p{N}]+/u, '');
    cards.push({
      file,
      title: (row.label || h1).replace(/\{\{\s*([^|}]+?)\s*(?:\|[^}]*)?\}\}/g, '$1').trim(),
      gloss: row.gloss || '',
      ref: row.ref || metaRef,
      // A Library row with no grade means "none traced": keep it that way.
      grade: nav.has(file) ? row.grade || '' : gradeId(meta.grade),
      ar: forms.ar, la: forms.la, en: forms.en,
    });
  }
  return { index: { cards }, warnings, unlisted: cards.filter(c => !nav.has(c.file)).map(c => c.file) };
}

const serialise = index => '{"cards":[\n' + index.cards.map(c => JSON.stringify(c)).join(',\n') + '\n]}\n';
function isCurrent() {
  if (!fs.existsSync(OUT)) return false;
  return fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') === serialise(build().index);
}

module.exports = { build, cardForms, isCurrent };

if (require.main === module) {
  if (process.argv.includes('--check')) {
    if (!isCurrent()) { console.error('web/dua-index.json is out of date. Run: node tools/build_index.js'); process.exit(1); }
    console.log('web/dua-index.json is up to date');
  } else {
    const { index, warnings, unlisted } = build();
    const text = serialise(index);
    fs.writeFileSync(OUT, text);
    console.log(`wrote web/dua-index.json: ${index.cards.length} cards, ${Math.round(Buffer.byteLength(text) / 1024)} KB`);
    for (const w of warnings) console.warn('  warning: ' + w);
    if (unlisted.length) console.log(`  searchable but not in the Library menu:\n    ${unlisted.join('\n    ')}`);
  }
}
