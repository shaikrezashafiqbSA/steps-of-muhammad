// =========================================================
// CHECK A DUA 〜 the dialog. The reader pastes a dua they saw somewhere
//   and gets the cards whose words are closest (web/dua-match.js), to read
//   word by word and compare. Styles: index.html, CHECK A DUA.
//
//   Everything runs on this device: the text is never sent anywhere and
//   never reaches analytics. "Ask MuslimGPT" only copies a question; the
//   reader pastes it there themselves.
//
//   index.html#check=<text> opens the dialog filled in. A small script in
//   the page head takes the text out of the address before analytics loads.
//
//   Each result is a plain card link, so web/card-sheet.js opens it in the
//   pop-up sheet above this dialog; closing the card returns here.
// =========================================================
(function (global) {
  'use strict';

  const ASK_URL = 'https://themuslimgpt.com/chat';
  const GRADES = {
    quran: 'Qurʾān', sahih: 'Ṣaḥīḥ', hasan: 'Ḥasan', daif: 'Ḍaʿīf (weak)', amalan: 'A scholar’s work',
  };
  const STATES = {
    strong: ['Strong match', 'This looks like the same dua. Compare the words before relying on it.'],
    possible: ['Possible match', 'These cards share some wording. They may be different duas.'],
    common: ['Shared wording', 'Many duas contain these words. Paste more of the text to narrow it down.'],
    none: ['Not found', 'We do not have this dua yet. That does not mean it is wrong.'],
  };

  let root, input, out, opener = null, index = null, loading = null, lastText = '', run = 0;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const track = (name, data) => {
    try { if (global.umami && umami.track) umami.track(name, data); } catch (e) { /* analytics is optional */ }
  };

  function loadIndex() {
    if (index) return Promise.resolve(index);
    if (!loading) {
      loading = fetch('web/dua-index.json')
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(d => (index = SomDuaMatch.prepare(d.cards)))
        .catch(err => { loading = null; throw err; });
    }
    return loading;
  }

  // ── The dialog ─────────────────────────────────────────
  function build() {
    root = document.createElement('div');
    root.id = 'check-sheet';
    root.className = 'plan-sheet';
    root.inert = true;
    root.innerHTML = `
      <div class="plan-sheet-backdrop" data-check-close></div>
      <div class="plan-sheet-panel" role="dialog" aria-modal="true" aria-labelledby="check-title">
        <div class="plan-sheet-handle"></div>
        <div class="plan-sheet-head">
          <h2 class="plan-sheet-title" id="check-title">Check a duʿā</h2>
          <button type="button" class="plan-sheet-close" data-check-close>Done</button>
        </div>
        <div class="plan-sheet-list">
          <form class="check-form">
            <label class="plan-sheet-sub" for="check-text">Paste a duʿā you saw, in Arabic, transliteration or English. It stays on this device.</label>
            <textarea id="check-text" dir="auto" rows="4" maxlength="${SomDuaMatch.MAX_CHARS}" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
            <div class="check-actions">
              <button type="button" class="check-btn" data-check-paste>Paste</button>
              <button type="submit" class="check-btn check-btn-main">Check</button>
            </div>
          </form>
          <div class="check-out" aria-live="polite"></div>
        </div>
      </div>`;
    document.body.appendChild(root);
    input = root.querySelector('#check-text');
    out = root.querySelector('.check-out');

    root.querySelector('form').addEventListener('submit', e => { e.preventDefault(); check(); });
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); check(); }
    });
    root.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
  }

  const isOpen = () => !!root && root.classList.contains('open');
  const cardOpen = () => document.body.classList.contains('card-sheet-open');

  function onKey(e) {
    if (!isOpen() || cardOpen()) return;
    if (e.key === 'Escape') { close(); return; }
    if (e.key !== 'Tab') return;
    // Keep Tab inside the dialog.
    const stops = [...root.querySelectorAll('button, a[href], textarea')].filter(el => el.offsetParent);
    const first = stops[0], last = stops[stops.length - 1], at = document.activeElement;
    if (!root.contains(at)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  function onClick(e) {
    const t = e.target;
    if (t.closest('[data-check-close]')) { close(); return; }
    if (t.closest('[data-check-paste]')) { paste(); return; }
    if (t.closest('[data-check-none]')) {
      track('check-none-of-these');
      out.innerHTML = notFoundHTML();
      out.querySelector('button, a').focus();
      return;
    }
    if (t.closest('[data-check-ask]')) { ask(); return; }
    const card = t.closest('[data-check-pos]');
    if (card) track('check-card-opened', { position: Number(card.dataset.checkPos) });
  }

  function open(text) {
    if (!root) build();
    if (!isOpen()) {
      opener = document.activeElement;
      root.inert = false;
      root.classList.add('open');
      document.body.classList.add('plan-sheet-open');
      if (typeof global.updateNurFromDrawers === 'function') global.updateNurFromDrawers();
      track('check-opened', { view: document.body.classList.contains('mode-action') ? 'action' : 'library' });
      loadIndex().catch(() => { /* check() reports it */ });
    }
    if (text) { input.value = text.slice(0, SomDuaMatch.MAX_CHARS); check(); }
    else input.focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    root.classList.remove('open');
    root.inert = true;
    document.body.classList.remove('plan-sheet-open');
    if (typeof global.updateNurFromDrawers === 'function') global.updateNurFromDrawers();
    if (opener && opener.isConnected) opener.focus({ preventScroll: true });
  }

  async function paste() {
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch (e) { /* not allowed, or not supported */ }
    if (text.trim()) { input.value = text.slice(0, SomDuaMatch.MAX_CHARS); check(); return; }
    input.focus();
    out.innerHTML = note('Press and hold in the box, then choose Paste.');
  }

  // ── Results ────────────────────────────────────────────
  const note = msg => `<p class="check-note">${esc(msg)}</p>`;
  const stateHTML = key => `
    <div class="check-state check-state-${key}">
      <strong>${STATES[key][0]}</strong>
      <span>${STATES[key][1]}</span>
    </div>`;

  async function check() {
    const mine = ++run;
    lastText = input.value.trim();
    try { await loadIndex(); }
    catch (e) { if (mine === run) out.innerHTML = note('The card list could not load. Check your connection and try again.'); return; }
    if (mine !== run) return;   // a newer check has started
    const r = SomDuaMatch.check(index, lastText);
    if (r.state === 'short') { out.innerHTML = note('Paste a little more: at least 3 words.'); return; }
    track('check-result', { state: r.state, input: r.input });
    out.innerHTML = r.state === 'none' ? notFoundHTML()
      : stateHTML(r.common ? 'common' : r.state)
        + r.results.map((x, i) => resultHTML(x, i, r.input)).join('')
        + '<button type="button" class="check-btn check-none" data-check-none>None of these</button>';
    out.scrollIntoView({ block: 'nearest' });
  }

  function resultHTML(x, i, kind) {
    const c = x.card;
    const words = x.words.map(w => (w.hit === null ? `<span>${esc(w.text)}</span>`
      : w.hit ? `<mark>${esc(w.text)}</mark>`
      : `<s>${esc(w.text)}</s>`)).join(' ');
    const grade = GRADES[c.grade];
    const found = x.words.filter(w => w.hit).length, judged = x.words.filter(w => w.hit !== null).length;
    return `
      <article class="check-card">
        <a class="check-card-link" data-check-pos="${i + 1}" href="web/render.html?file=${esc(encodeURI(c.file))}">
          <span class="check-card-title">${esc(c.title)}</span>
          ${c.gloss ? `<span class="check-card-gloss">${esc(c.gloss)}</span>` : ''}
          <span class="check-card-src">${c.ref ? `Card’s source: ${esc(c.ref)} · ` : ''}Card’s grading: ${grade ? esc(grade) : 'none given'}</span>
          <span class="check-card-go">Read it word by word ›</span>
        </a>
        <p class="check-words-head">Your words: ${found} of ${judged} are in this card’s closest passage</p>
        <p class="check-words${kind === 'arabic' ? ' is-ar' : ''}" ${kind === 'arabic' ? 'lang="ar" dir="rtl"' : 'dir="ltr"'}>${words}</p>
      </article>`;
  }

  function notFoundHTML() {
    return `${stateHTML('none')}
      <div class="check-ask">
        <p>You can ask MuslimGPT, a separate free AI service. This copies your text with a question; you paste it there. AI can be wrong, so check any source or grading it gives, and ask a teacher.</p>
        <button type="button" class="check-btn check-btn-main" data-check-ask>Copy and open MuslimGPT ↗</button>
        <p class="check-ask-done" role="status"></p>
      </div>`;
  }

  async function ask() {
    const question = 'What is the source of this dua? Give the Quran verse, or the hadith collection, number and grading. '
      + 'If you cannot find it, say so clearly.\n\n' + lastText;
    const done = out.querySelector('.check-ask-done');
    let copied = true;
    try { await navigator.clipboard.writeText(question); } catch (e) { copied = false; }
    done.innerHTML = (copied ? 'Question copied. Paste it into the chat. ' : 'Copying did not work. Copy your text from the box above. ')
      + `<a href="${ASK_URL}" target="_blank" rel="noopener noreferrer">Open MuslimGPT ↗</a>`;
    if (copied) global.open(ASK_URL, '_blank', 'noopener,noreferrer');
  }

  // ── Ways in ────────────────────────────────────────────
  function fromHash() {
    const m = /^#check=([\s\S]*)$/.exec(location.hash);
    if (!m) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    let text = m[1];
    try { text = decodeURIComponent(text); } catch (e) { /* a stray % in the text */ }
    open(text);
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-check-open]').forEach(b => b.addEventListener('click', () => open()));
    if (typeof global.SOM_CHECK_TEXT === 'string') { open(global.SOM_CHECK_TEXT); delete global.SOM_CHECK_TEXT; }
  });
  window.addEventListener('hashchange', fromHash);

  global.SomDuaCheck = { open, close };
})(window);
