// =========================================================
// PLAN MODEL 〜 the editable loadout behind Action view.
//   Loaded by index.html (Action view + Library "＋") and by
//   web/render.html (to read a slot as a sequence of cards).
//   Needs nav-data.js and default-plan.js loaded first.
//
//   A slot is  <prayer>.<role>  (see default-plan.js).
//   A slot holds an ordered list of entries:
//     { type:'card', path, reps? }   one duʿā card
//     { type:'set',  set }           a whole PRESET_COLLECTIONS set
//     { type:'note', note, reps? }   free text 〜 dhikr or an act
//
//   What a reader sees = their own list for that slot if they
//   have edited it, otherwise the curated default. Edits are
//   copy-on-write per slot: touching a slot saves the whole list,
//   "Reset" deletes it and the slot follows the default again.
// =========================================================
(function (global) {
  'use strict';

  const STORE_KEY = 'som-plan-v1';
  const CARD_MARKER = 'web/render.html?file=';

  // ── The slot grid ──────────────────────────────────────
  // `windows` are the clock-window ids (sun-clock.js) a card's `time`
  // tag is matched against to offer it as a "Suggested" pick.
  const FARD = [
    { key: 'fajr',    name: 'Fajr',    windows: ['day-fajr-adhan', 'day-fajr-post'], until: 'Until Shurūq',   untilHint: 'The morning adhkār window, after the sunnah until the sun rises.' },
    { key: 'dhuhr',   name: 'Ẓuhr',    windows: ['day-dhuhr'],                       until: 'Until ʿAṣr',     untilHint: 'The long afternoon.' },
    { key: 'asr',     name: 'ʿAṣr',    windows: ['day-asr-post'],                    until: 'Until Maghrib',  untilHint: 'The evening adhkār window.' },
    { key: 'maghrib', name: 'Maghrib', windows: ['night-maghrib'],                   until: 'Until ʿIshāʾ',   untilHint: 'The day handed over.' },
    { key: 'isha',    name: 'ʿIshāʾ',  windows: ['night-isha-post'],                 until: 'Until you sleep', untilHint: 'Settling, before the last words of the night.' }
  ];

  const ROLE_LABEL = {
    before: ['Before Ṣalāh', 'Adhān to iqāmah, and what is said before the takbīr.'],
    during: ['During Ṣalāh', 'Inside the prayer itself.'],
    after:  ['After Ṣalāh',  'Straight after the taslīm.']
  };

  const PRAYER_ORDER = ['fajr', 'shuruq', 'dhuhr', 'asr', 'maghrib', 'isha', 'tahajjud', 'presleep'];
  const SLOT_DEFS = {};   // slotId -> { id, prayer, role, label, hint, windows, family }
  const BY_PRAYER = {};   // prayerKey -> [slotDef]
  const PRAYER_NAME = {};

  // Header glyph (non-living symbols only, like the Library's) and the
  // Arabic title shown beside the Latin one.
  const ROLE_ICON = { before: '🔔', during: '🕋', after: '📿' };
  const PRAYER_ICON = { fajr: '🌅', shuruq: '🌤️', dhuhr: '☀️', asr: '🌇', maghrib: '🌆', isha: '🌃', tahajjud: '✨', presleep: '🛏️' };
  const ROLE_AR = { before: 'قبل الصلاة', during: 'في الصلاة', after: 'بعد الصلاة' };
  const PRAYER_AR = { shuruq: 'الضحى', tahajjud: 'التهجد', presleep: 'قبل النوم' };

  function defineSlot(prayer, role, label, hint, windows, family) {
    const def = {
      id: prayer + '.' + role, prayer, role, label, hint, windows: windows || [], family: family || null,
      icon: ROLE_ICON[role] || PRAYER_ICON[prayer] || '✦',
      ar: ROLE_AR[role] || (role === 'between' || role === 'main' ? PRAYER_AR[prayer] : '') || ''
    };
    SLOT_DEFS[def.id] = def;
    (BY_PRAYER[prayer] = BY_PRAYER[prayer] || []).push(def);
  }

  FARD.forEach(p => {
    PRAYER_NAME[p.key] = p.name;
    ['before', 'during', 'after'].forEach(role =>
      defineSlot(p.key, role, ROLE_LABEL[role][0], ROLE_LABEL[role][1],
        role === 'before' && p.key === 'fajr' ? ['day-fajr-adhan'] : [], ROLE_LABEL[role][0]));
    defineSlot(p.key, 'between', p.until, p.untilHint, p.key === 'fajr' ? ['day-fajr-post'] : p.windows);
  });
  PRAYER_NAME.shuruq = 'Shurūq';
  defineSlot('shuruq', 'between', 'Shurūq → Ẓuhr', 'Ḍuḥā, and the working day being earned.', ['day-duha']);
  PRAYER_NAME.tahajjud = 'Tahajjud';
  defineSlot('tahajjud', 'main', 'Night prayer', 'The last two-thirds of the night.', ['night-2nd-third', 'night-last-third']);
  PRAYER_NAME.presleep = 'Before sleep';
  defineSlot('presleep', 'main', 'Before sleep', 'In bed, the last words before your eyes close.', ['night-presleep']);

  // ── Storage ────────────────────────────────────────────
  let userPlan = load();
  let version = 0;
  const listeners = [];

  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (raw && raw.slots && typeof raw.slots === 'object') return raw;
    } catch (e) { /* private mode / corrupt */ }
    return { slots: {} };
  }
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(userPlan)); } catch (e) { /* private mode */ }
    version++;
    listeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
  }

  // ── Entries ────────────────────────────────────────────
  function normalise(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') return { type: 'card', path: raw };
    if (raw.type) return Object.assign({}, raw);
    if (raw.set) return { type: 'set', set: raw.set };
    if (raw.note) { const n = { type: 'note', note: raw.note }; if (raw.reps) n.reps = raw.reps; return n; }
    if (raw.path) { const c = { type: 'card', path: raw.path }; if (raw.reps) c.reps = raw.reps; return c; }
    return null;
  }

  function entryKey(e) {
    return e.type === 'card' ? 'c:' + e.path : e.type === 'set' ? 's:' + e.set : 'n:' + e.note;
  }

  function defaultEntries(slotId) {
    const def = SLOT_DEFS[slotId];
    if (!def || typeof SOM_DEFAULT_PLAN === 'undefined') return [];
    const out = [];
    const seen = new Set();
    const push = raw => {
      const e = normalise(raw);
      if (!e || seen.has(entryKey(e))) return;
      seen.add(entryKey(e));
      out.push(e);
    };
    const own = SOM_DEFAULT_PLAN[slotId] || [];
    if (def.role === 'before' || def.role === 'during' || def.role === 'after') {
      // Wildcard entries go first 〜 except any the slot lists itself,
      // which take the position the slot gives them. So a slot can
      // re-order the shared entries simply by listing them.
      const ownKeys = new Set(own.map(normalise).filter(Boolean).map(entryKey));
      (SOM_DEFAULT_PLAN['*.' + def.role] || []).forEach(raw => {
        const e = normalise(raw);
        if (e && !ownKeys.has(entryKey(e))) push(raw);
      });
    }
    own.forEach(push);
    return out;
  }

  // A slot the reader has edited is saved as a full copy of its card paths, so
  // when a card file is later moved to another folder the saved copy still points
  // at the old place and the card fails to open. Repair it by file name: if the
  // old path is unknown and exactly one known card has the same file name, that
  // is where it went.
  let knownPaths = null;
  function known() {
    if (knownPaths) return knownPaths;
    knownPaths = new Set(library().map(r => r.path));
    if (typeof SOM_DEFAULT_PLAN !== 'undefined') {
      Object.values(SOM_DEFAULT_PLAN).forEach(list => (list || []).forEach(raw => {
        const e = normalise(raw);
        if (e && e.type === 'card') knownPaths.add(e.path);
      }));
    }
    return knownPaths;
  }
  function repairPath(p) {
    const all = known();
    if (!p || all.has(p)) return p;
    const name = p.split('/').pop();
    const hits = [...all].filter(k => k.split('/').pop() === name);
    return hits.length === 1 ? hits[0] : p;
  }

  function entries(slotId) {
    const mine = userPlan.slots[slotId];
    if (!Array.isArray(mine)) return defaultEntries(slotId);
    let moved = false;
    const list = mine.map(normalise).filter(Boolean).map(e => {
      if (e.type !== 'card') return e;
      const p = repairPath(e.path);
      if (p !== e.path) { moved = true; return Object.assign({}, e, { path: p }); }
      return e;
    });
    if (moved) {  // save the fix quietly, so it is done once
      userPlan.slots[slotId] = list;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(userPlan)); } catch (e) { /* private mode */ }
    }
    return list;
  }
  function isCustom(slotId) { return Array.isArray(userPlan.slots[slotId]); }

  function write(slotId, list) {
    if (!SLOT_DEFS[slotId]) return;
    userPlan.slots[slotId] = list;
    persist();
  }
  function reset(slotId) { delete userPlan.slots[slotId]; persist(); }
  // Every slot the reader has edited, and a way to send them all back to the default.
  function customSlots() { return Object.keys(userPlan.slots).filter(id => Array.isArray(userPlan.slots[id])); }
  function resetAll() { userPlan.slots = {}; persist(); }

  function has(slotId, entry) {
    const k = entryKey(normalise(entry));
    return entries(slotId).some(e => entryKey(e) === k);
  }
  function add(slotId, entry) {
    const e = normalise(entry);
    if (!e || has(slotId, e)) return false;
    write(slotId, entries(slotId).concat([e]));
    return true;
  }
  function removeAt(slotId, index) {
    const list = entries(slotId);
    if (index < 0 || index >= list.length) return;
    list.splice(index, 1);
    write(slotId, list);
  }
  function move(slotId, index, dir) {
    const list = entries(slotId);
    const to = dir === 'up' ? index - 1 : index + 1;
    if (index < 0 || to < 0 || to >= list.length) return;
    [list[index], list[to]] = [list[to], list[index]];
    write(slotId, list);
  }

  // ── The library, flattened ─────────────────────────────
  let libCache = null;
  function cardPath(itemPath) {
    if (!itemPath || !itemPath.startsWith(CARD_MARKER)) return null;
    return decodeURIComponent(itemPath.slice(CARD_MARKER.length));
  }
  // [{ item, path, node, family }] for every atomic card in the menu tree.
  function library() {
    if (libCache) return libCache;
    libCache = [];
    if (typeof VAULT_NAVIGATION_TREE === 'undefined') return libCache;
    VAULT_NAVIGATION_TREE.forEach(node => {
      if (node.category === 'Documentation') return;
      let family = null;
      node.items.forEach(item => {
        if (item.type === 'family') { family = item; return; }
        const path = cardPath(item.path);
        if (path) libCache.push({ item, path, node, family });
      });
    });
    return libCache;
  }
  function libraryItem(path) {
    return library().find(r => r.path === path) || null;
  }
  function sets() {
    return (typeof PRESET_COLLECTIONS !== 'undefined') ? PRESET_COLLECTIONS : [];
  }
  function setById(id) { return sets().find(s => s.id === id) || null; }

  function prettyFromPath(path) {
    const base = String(path).split('/').pop().replace(/\.md$/, '').replace(/^[0-9a-z]{1,2}[_-](?=[a-z])/i, '');
    return base.replace(/[-_]+/g, ' ').replace(/^\w/, c => c.toUpperCase());
  }

  // Everything the UI needs to draw one entry.
  function resolve(entry) {
    const e = normalise(entry);
    if (!e) return null;
    if (e.type === 'set') {
      const s = setById(e.set);
      const count = s ? (s.items || []).filter(i => i.type !== 'family').length : 0;
      return { type: 'set', key: entryKey(e), label: s ? s.name : e.set, gloss: s ? (s.summary || '') : 'Set not found',
               count, href: 'web/render.html?collection=' + encodeURIComponent(e.set), missing: !s };
    }
    if (e.type === 'note') {
      return { type: 'note', key: entryKey(e), label: e.note, reps: e.reps || '' };
    }
    const hit = libraryItem(e.path);
    const item = hit ? hit.item : null;
    return {
      type: 'card', key: entryKey(e), path: e.path, item,
      family: hit ? hit.family : null, node: hit ? hit.node : null,
      label: e.label || (item && item.label) || prettyFromPath(e.path),
      gloss: item ? item.gloss : '', ref: item ? item.ref : '', grade: item ? item.grade : '',
      reps: e.reps || (item && item.reps) || '',
      href: 'web/render.html?file=' + encodeURI(e.path)
    };
  }

  // ── Suggestions for the picker ─────────────────────────
  // Cards whose narration already points at this slot: same family
  // (Before/During/After Ṣalāh), a window the slot covers, or a
  // *salah tag for the three prayer-anchored roles.
  function suggestionsFor(slotId) {
    const def = SLOT_DEFS[slotId];
    if (!def) return [];
    const wanted = new Set(def.windows);
    const salahRole = def.role === 'before' || def.role === 'during' || def.role === 'after';
    const scored = [];
    library().forEach(row => {
      // Only windows the item names itself 〜 the *salah / *adhan wildcards
      // would otherwise make every such card a suggestion for every slot.
      const explicit = (row.item.time || []).filter(t => t.charAt(0) !== '*');
      let score = 0;
      if (salahRole && row.family && row.family.label === def.family) score = 3;
      else if (explicit.some(w => wanted.has(w))) score = 2;
      else if (salahRole && (row.item.time || []).some(t => t === '*salah' || (def.role === 'before' && t === '*adhan'))) score = 1;
      if (score) scored.push({ row, score });
    });
    return scored.sort((a, b) => b.score - a.score).map(s => s.row);
  }

  // A set's rows without the cards locked by the Grades filter, and how many
  // were left out. A heading whose cards are all locked goes too.
  function openItems(list) {
    const locked = somLockTest();
    const kept = (list || []).filter(i => {
      if (!i || i.type === 'family') return !!i;
      const path = cardPath(String(i.path || '').replace(/^\.\.\//, '')) || i.path;
      const hit = libraryItem(path);
      return !locked(hit && hit.item, path);
    });
    const cards = rows => rows.filter(i => i && i.type !== 'family').length;
    return {
      items: kept.filter((i, n) => i.type !== 'family' || (kept[n + 1] && kept[n + 1].type !== 'family')),
      skipped: cards(list || []) - cards(kept)
    };
  }

  // ── Reading a slot as a sequence of cards ──────────────
  // Same shape render.html builds collection pages from. Cards locked by the
  // Grades filter are left out and counted in `skipped`.
  function asCollection(slotId) {
    const def = SLOT_DEFS[slotId];
    if (!def) return null;
    const items = [];
    let skipped = 0;
    const addOpen = (list) => {
      const o = openItems(list);
      items.push(...o.items);
      skipped += o.skipped;
    };
    entries(slotId).forEach(raw => {
      const r = resolve(raw);
      if (!r) return;
      if (r.type === 'card') addOpen([{ label: r.label, path: r.path }]);
      else if (r.type === 'set') {
        const s = setById(raw.set);
        if (s) addOpen(s.items);
      } else items.push({ type: 'family', label: r.label + (r.reps ? ' ' + r.reps : ''), icon: '✦' });
    });
    return { id: 'slot:' + slotId, name: PRAYER_NAME[def.prayer] + ' · ' + def.label, summary: def.hint, items, skipped };
  }

  // Prev / next for a card opened from Action view (render.html?file=…&from=<slot>).
  // The sequence is what the reader saw on that prayer's tab: every slot in
  // order, cards only, passing over locked ones. Hrefs are relative to web/render.html.
  function cardHref(path, slotId) {
    return '../web/render.html?file=' + encodeURI(path) + '&from=' + encodeURIComponent(slotId);
  }
  function contextFor(slotId, file) {
    // Opened from a heart state on the Qalb wheel (web/qalb-data.js).
    if (/^qalb:/.test(slotId)) return global.SomQalb ? global.SomQalb.contextFor(slotId.slice(5), file) : null;
    const def = SLOT_DEFS[slotId];
    if (!def) return null;
    let seq = [];
    (BY_PRAYER[def.prayer] || []).forEach(d => {
      entries(d.id).forEach(e => {
        if (e.type !== 'card') return;
        const r = resolve(e);
        seq.push({ item: r.item, slot: d.id, slotLabel: d.label, path: e.path, label: r.label, gloss: r.gloss, href: cardHref(e.path, d.id) });
      });
    });
    let i = seq.findIndex(x => x.slot === slotId && x.path === file);
    if (i === -1) i = seq.findIndex(x => x.path === file);
    if (i === -1) return null;
    const current = seq[i];
    const locked = somLockTest();
    seq = seq.filter(x => x === current || !locked(x.item, x.path));
    i = seq.indexOf(current);
    return {
      prev: i > 0 ? seq[i - 1] : null,
      next: i < seq.length - 1 ? seq[i + 1] : null,
      label: PRAYER_NAME[def.prayer] + ' · ' + seq[i].slotLabel + ' · ' + (i + 1) + ' of ' + seq.length,
      homeHref: '../index.html#action/' + def.prayer
    };
  }

  function shareText(slotId, baseUrl) {
    const def = SLOT_DEFS[slotId];
    const lines = ['*' + PRAYER_NAME[def.prayer] + ' · ' + def.label + '* ⚖️', ''];
    let n = 0;
    entries(slotId).forEach(raw => {
      const r = resolve(raw);
      if (!r) return;
      n++;
      const reps = r.reps ? ' ' + r.reps : '';
      if (r.type === 'note') lines.push(n + '. ' + r.label + reps);
      else lines.push(n + '. ' + r.label + reps + '\n' + new URL(r.href, baseUrl).href);
    });
    lines.push('', 'Shared from Follow the Steps ✦ steps of Muḥammad ﷺ');
    return lines.join('\n');
  }

  global.SomPlan = {
    PRAYER_ORDER, PRAYER_NAME, SLOT_DEFS,
    slotsFor: prayer => BY_PRAYER[prayer] || [],
    allSlots: () => PRAYER_ORDER.map(p => ({ prayer: p, name: PRAYER_NAME[p], slots: BY_PRAYER[p] || [] })),
    entries, defaultEntries, isCustom, reset, customSlots, resetAll, has, add, removeAt, move, write,
    resolve, library, sets, setById, suggestionsFor, openItems, asCollection, shareText, contextFor,
    onChange: fn => listeners.push(fn),
    get version() { return version; }
  };
})(window);
