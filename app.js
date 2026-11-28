/* Locations – private Vergleichs-App. Alle Inhalte liegen verschlüsselt in data.enc und f/*.bin,
   der Schlüssel steht nur im Link (#k=…) und wird nie an einen Server gesendet. */
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const app = $('#app');
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* voll oder gesperrt */ } },
  };
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = n => (n == null ? '–' : new Intl.NumberFormat('de-DE').format(Math.round(n)) + ' €');
  const CATS = [['A', 'A – passt', 'a'], ['B', 'B – prüfen', 'b'], ['C', 'C', 'c'], ['k', 'kein Preis', ''], ['X', 'Absagen', '']];
  const catKey = l => (l.cat === 'Absage' ? 'X' : l.cat.startsWith('A') ? 'A' : l.cat.startsWith('B') ? 'B' : l.cat.startsWith('C') ? 'C' : 'k');
  const endTag = l => (l.ende === 'kein Limit' ? 'kein Zeitlimit' : 'bis ' + l.ende);
  const dshort = iso => (iso ? iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' : '');
  const catCls = l => ({ A: 'a', B: 'b', C: 'c' }[catKey(l)] || '');
  const CATORD = { A: 0, B: 1, C: 2, k: 3, X: 4 };

  const S = { data: null, key: null, me: LS.get('hz_me', null), tab: 'alle', q: '', cat: 'A', sort: 'std', sat: '', bl: '', showOut: false,
    cmp: 'beide', st: LS.get('hz_state', {}), dirty: LS.get('hz_dirty', {}), sync: 'aus', open: null, viewer: null };

  // ------------------------------------------------------------------ Krypto
  const b64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  async function importKey(str) {
    const raw = b64u(str.trim());
    if (raw.length !== 32) throw new Error('Schlüssel hat die falsche Länge');
    return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  }
  async function decrypt(buf) {
    const u = new Uint8Array(buf);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.slice(0, 12) }, S.key, u.slice(12));
  }
  async function gunzip(buf) {
    const ds = new DecompressionStream('gzip');
    return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
  }
  function keyFromInput(v) {
    const m = String(v || '').match(/k=([A-Za-z0-9_-]{40,})/);
    return m ? m[1] : String(v || '').trim();
  }

  // ------------------------------------------------------------------ Start
  async function boot() {
    let k = keyFromInput(location.hash.includes('k=') ? location.hash : '') || LS.get('hz_key', '');
    if (!k) return gate();
    try {
      S.key = await importKey(k);
      const res = await fetch('data.enc', { cache: 'no-cache' });
      if (!res.ok) throw new Error('Daten nicht gefunden (' + res.status + ')');
      const plain = await gunzip(await decrypt(await res.arrayBuffer()));
      S.data = JSON.parse(new TextDecoder().decode(plain));
    } catch (e) {
      return gate('Der Schlüssel passt nicht oder die Daten konnten nicht geladen werden. (' + (e.message || e.name) + ')');
    }
    LS.set('hz_key', k);
    S.keyStr = k;
    S.byId = Object.fromEntries(S.data.locs.map(l => [l.id, l]));
    app.className = '';
    if (!S.me || !S.data.users.includes(S.me)) return who();
    start();
  }
  function gate(msg) {
    app.className = 'boot';
    app.innerHTML = `<form class="gate"><h1>Locations</h1><p>${h(msg || 'Diese Seite ist privat. Öffne sie über den vollständigen Link, den du bekommen hast, oder füge ihn hier ein.')}</p>
      <input name="k" placeholder="Link oder Schlüssel einfügen" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button class="btn primary block">Öffnen</button></form>`;
    $('form', app).onsubmit = ev => { ev.preventDefault(); const k = keyFromInput(ev.target.k.value); if (k) { LS.set('hz_key', k); history.replaceState(null, '', '#k=' + k); boot(); } };
  }
  function who() {
    app.className = 'boot';
    app.innerHTML = `<div class="gate"><h1>Wer bist du?</h1><p>Damit Herzen, Noten und Kommentare der richtigen Person zugeordnet werden.</p>
      <div class="who">${S.data.users.map(u => `<button class="btn primary" data-who="${h(u)}">${h(u)}</button>`).join('')}</div></div>`;
    app.onclick = ev => { const b = ev.target.closest('[data-who]'); if (b) { S.me = b.dataset.who; LS.set('hz_me', S.me); app.onclick = null; app.className = ''; start(); } };
  }
  const partner = () => S.data.users.find(u => u !== S.me) || '';

  // ------------------------------------------------------------------ Zustand (Herzen, Noten, Kommentare)
  const sk = (id, user, f) => id + '|' + user + '|' + f;
  const val = (id, user, f) => { const e = S.st[sk(id, user, f)]; return e ? e.v : undefined; };
  function setVal(id, f, v) {
    const k = sk(id, S.me, f);
    S.st[k] = { v, t: Date.now() };
    S.dirty[k] = 1;
    LS.set('hz_state', S.st); LS.set('hz_dirty', S.dirty);
    push();
  }
  const fav = (id, u) => !!val(id, u, 'fav');
  const isOut = id => S.data.users.some(u => val(id, u, 'out'));

  // ------------------------------------------------------------------ Abgleich
  let pushT = null, pollT = null, busy = false;
  function merge(rows) {
    let changed = false;
    for (const r of rows || []) {
      const [k, raw, t] = r;
      if (typeof k !== 'string') continue;
      let v; try { v = JSON.parse(raw); } catch (e) { continue; }
      const cur = S.st[k];
      if (!cur || Number(t) > cur.t) { S.st[k] = { v, t: Number(t) }; changed = true; }
    }
    if (changed) LS.set('hz_state', S.st);
    return changed;
  }
  async function syncNow(sendAll) {
    const url = S.data.sync;
    if (!url) { S.sync = 'aus'; return; }
    if (busy) return; busy = true;
    try {
      const keys = sendAll ? Object.keys(S.st) : Object.keys(S.dirty);
      let res;
      if (keys.length) {
        const rows = keys.map(k => [k, JSON.stringify(S.st[k].v), S.st[k].t]);
        res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ rows }) });
      } else {
        res = await fetch(url + (url.includes('?') ? '&' : '?') + 'r=' + Date.now());
      }
      const j = await res.json();
      if (keys.length) { keys.forEach(k => delete S.dirty[k]); LS.set('hz_dirty', S.dirty); }
      const changed = merge(j.rows);
      const was = S.sync; S.sync = 'ok'; S.syncAt = Date.now();
      if (changed || was !== 'ok') softRender();
    } catch (e) {
      if (S.sync !== 'fehler') { S.sync = 'fehler'; softRender(); }
    } finally { busy = false; }
  }
  function push() { clearTimeout(pushT); pushT = setTimeout(() => syncNow(), 600); }
  function startSync() {
    if (!S.data.sync) return;
    syncNow();
    clearInterval(pollT);
    pollT = setInterval(() => { if (!document.hidden) syncNow(); }, 7000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) syncNow(); });
    window.addEventListener('online', () => syncNow());
  }

  // ------------------------------------------------------------------ Liste
  function filtered() {
    const q = S.q.trim().toLowerCase();
    let L = S.data.locs.filter(l => {
      const ck = catKey(l);
      if (!q && (S.cat === 'alle' ? ck === 'X' : ck !== S.cat)) return false; // die Suche geht über alle Einstufungen
      if (!S.showOut && isOut(l.id)) return false;
      if (S.sat && !l.dates.includes(S.sat)) return false;
      if (S.bl && l.bl !== S.bl) return false;
      if (q && !(l.name + ' ' + l.ort + ' ' + l.bl + ' ' + l.typ + ' ' + l.haken).toLowerCase().includes(q)) return false;
      return true;
    });
    const p = l => (l.price == null ? 1e12 : l.price);
    const cmp = {
      std: (a, b) => CATORD[catKey(a)] - CATORD[catKey(b)] || p(a) - p(b) || a.name.localeCompare(b.name, 'de'),
      preis: (a, b) => p(a) - p(b) || a.name.localeCompare(b.name, 'de'),
      name: (a, b) => a.name.localeCompare(b.name, 'de'),
      termine: (a, b) => b.dates.length - a.dates.length || p(a) - p(b),
      note: (a, b) => (val(b.id, S.me, 'note') || 0) - (val(a.id, S.me, 'note') || 0) || p(a) - p(b),
      neu: (a, b) => String(b.lastIso || '').localeCompare(String(a.lastIso || '')),
    }[S.sort];
    return L.sort(cmp);
  }
  function card(l) {
    const ck = catKey(l), me = fav(l.id, S.me), pa = partner() && fav(l.id, partner());
    const tags = [`<span class="tag ${catCls(l)}">${h(l.cat)}</span>`];
    if (ck !== 'X') {
      tags.push(`<span class="tag">${l.dates.length ? l.dates.length + (l.dates.length === 1 ? ' Samstag' : ' Samstage') + ' frei' : 'Termine offen'}</span>`);
      if (l.ende && l.ende !== 'unklar') tags.push(`<span class="tag">${h(endTag(l))}</span>`);
      if (l.price != null && (l.essen !== 'ja' || l.getr !== 'ja')) tags.push('<span class="tag warn">teils geschätzt</span>');
      if (l.fristBis) tags.push(`<span class="tag warn">Frist ${dshort(l.fristBis)}</span>`);
      if (l.files && l.files.length) tags.push(`<span class="tag">${l.files.length} ${l.files.length === 1 ? 'Datei' : 'Dateien'}</span>`);
    }
    const n = val(l.id, S.me, 'note');
    if (n) tags.push(`<span class="tag">Note ${n}</span>`);
    return `<article class="card ${isOut(l.id) ? 'out' : ''}">
      <button class="cardtap" data-open="${h(l.id)}" aria-label="${h(l.name)} öffnen"></button>
      <div><h3>${h(l.name)}</h3><div class="ort">${h(l.ort)}</div></div>
      <div>${l.price != null ? `<div class="price">${eur(l.price)}</div><div class="pp">${eur(l.price / 80)} pro Kopf</div>` : ''}</div>
      <div class="meta">${tags.join('')}</div>
      <div class="cardfoot"><div class="hook">${h(ck === 'X' ? l.status : (l.haken || l.typ || ''))}</div>
        <div class="hearts">${pa ? `<span class="pheart">♥ ${h(partner())}</span>` : ''}<button class="heart ${me ? 'on' : ''}" data-fav="${h(l.id)}" aria-label="Favorit" aria-pressed="${me}">${me ? '♥' : '♡'}</button></div></div>
    </article>`;
  }
  function viewAlle() {
    const counts = {}; let act = 0;
    S.data.locs.forEach(l => { if (!S.showOut && isOut(l.id)) return; const k = catKey(l); counts[k] = (counts[k] || 0) + 1; if (k !== 'X') act++; });
    const L = filtered();
    const bls = [...new Set(S.data.locs.map(l => l.bl).filter(b => b && b !== 'unklar'))].sort();
    const outN = S.data.locs.filter(l => isOut(l.id)).length;
    return `<header class="top"><div class="toprow"><h1>Locations</h1><span class="sub">Stand ${h(S.data.stand)}</span></div>
      <div class="search"><input type="search" id="q" placeholder="Suchen: Name, Ort, Haken" value="${h(S.q)}" enterkeyhint="search">
        <select id="sort" aria-label="Sortierung">${[['std', 'Einstufung, Preis'], ['preis', 'Preis'], ['termine', 'Freie Samstage'], ['note', 'Meine Note'], ['neu', 'Neueste Antwort'], ['name', 'Name']].map(o => `<option value="${o[0]}" ${S.sort === o[0] ? 'selected' : ''}>${o[1]}</option>`).join('')}</select></div>
      <div class="chips">${CATS.map(c => `<button class="chip ${S.cat === c[0] ? 'on' : ''}" data-cat="${c[0]}">${c[1]} <span class="n">${counts[c[0]] || 0}</span></button>`).join('')}</div>
      <div class="chips" style="padding-top:4px">
        <select class="chip" id="sat" aria-label="Samstag"><option value="">Jeder Samstag</option>${S.data.samstage.map(d => `<option ${S.sat === d ? 'selected' : ''}>${d}</option>`).join('')}</select>
        <select class="chip" id="bl" aria-label="Bundesland"><option value="">Alle Länder</option>${bls.map(b => `<option ${S.bl === b ? 'selected' : ''}>${h(b)}</option>`).join('')}</select>
        ${outN ? `<button class="chip ${S.showOut ? 'on' : ''}" data-showout>Aussortierte <span class="n">${outN}</span></button>` : ''}
      </div></header>
      <div class="list" id="list">${L.length ? L.map(card).join('') : '<div class="empty">Keine Location passt zu diesen Filtern.</div>'}</div>`;
  }

  // ------------------------------------------------------------------ Auswahl
  function viewAuswahl() {
    const p = partner();
    const act = S.data.locs.filter(l => catKey(l) !== 'X');
    const both = act.filter(l => fav(l.id, S.me) && p && fav(l.id, p));
    const mine = act.filter(l => fav(l.id, S.me) && !(p && fav(l.id, p)));
    const theirs = act.filter(l => p && fav(l.id, p) && !fav(l.id, S.me));
    const by = (a, b) => (a.price == null ? 1e12 : a.price) - (b.price == null ? 1e12 : b.price);
    const sec = (t, sub, L) => `<div class="sect"><h2>${h(t)} <small>${L.length}</small></h2>${L.length ? '' : `<p>${h(sub)}</p>`}</div>${L.length ? `<div class="list">${L.sort(by).map(card).join('')}</div>` : ''}`;
    const total = both.length + mine.length + theirs.length;
    return `<header class="top"><div class="toprow"><h1>Engere Auswahl</h1><span class="sub">${syncLabel()}</span></div></header>
      ${total ? '' : '<div class="empty">Noch nichts ausgewählt. Tippe in der Liste auf das Herz, dann landet die Location hier.</div>'}
      ${total >= 2 ? '<div class="sect"><button class="btn primary block" data-tab="vergleich">Auswahl vergleichen</button></div>' : ''}
      ${sec('Gefällt euch beiden', 'Sobald ihr beide dieselbe Location markiert, steht sie hier.', both)}
      ${sec('Nur ' + S.me, 'Keine weiteren Herzen von dir.', mine)}
      ${p ? sec('Nur ' + p, p + ' hat sonst nichts markiert.', theirs) : ''}`;
  }

  // ------------------------------------------------------------------ Vergleich
  function viewVergleich() {
    const p = partner();
    const act = S.data.locs.filter(l => catKey(l) !== 'X');
    const both = act.filter(l => fav(l.id, S.me) && p && fav(l.id, p));
    const any = act.filter(l => fav(l.id, S.me) || (p && fav(l.id, p)));
    const mode = S.cmp === 'beide' && both.length < 2 ? 'alle' : S.cmp;
    const L = (mode === 'beide' ? both : any).slice().sort((a, b) => (a.price == null ? 1e12 : a.price) - (b.price == null ? 1e12 : b.price));
    const head = `<header class="top"><div class="toprow"><h1>Vergleich</h1><span class="sub">${L.length} Locations</span></div>
      <div class="chips"><button class="chip ${mode === 'beide' ? 'on' : ''}" data-cmp="beide">Gefällt beiden <span class="n">${both.length}</span></button>
      <button class="chip ${mode === 'alle' ? 'on' : ''}" data-cmp="alle">Alle Herzen <span class="n">${any.length}</span></button></div></header>`;
    if (L.length < 2) return head + '<div class="empty">Markiert mindestens zwei Locations mit dem Herz, dann stehen sie hier nebeneinander.</div>';
    const min = Math.min(...L.filter(l => l.price != null).map(l => l.price));
    const maxD = Math.max(...L.map(l => l.dates.length));
    const rows = [
      ['Einstufung', l => `<span class="tag ${catCls(l)}">${h(l.cat)}</span>`],
      ['Preis', l => `<b>${eur(l.price)}</b>`, l => l.price != null && l.price === min],
      ['pro Kopf', l => (l.price == null ? '–' : eur(l.price / 80))],
      ['Sicherheit', l => h(l.sicher || '–')],
      ['Essen im Preis', l => h(l.essen || '–')],
      ['Getränke im Preis', l => h(l.getr || '–')],
      ['Freie Samstage', l => (l.dates.length ? `<b>${l.dates.length}</b>: ${h(l.dates.join(' '))}` : 'nicht genannt'), l => l.dates.length > 0 && l.dates.length === maxD],
      ['Feiern bis', l => h(l.ende || '–')],
      ['Typ', l => h(l.typ || '–')],
      ['Freie Trauung', l => h(l.trauung || '–')],
      ['Betten vor Ort', l => (l.betten == null ? '–' : h(l.betten))],
      ['Ort', l => h(l.ort)],
      ['Haken', l => h(l.haken || '–')],
      ['Nächster Schritt', l => h(l.next || '–')],
      ['Frist', l => h(l.fristen || '–')],
      ['Stil laut Recherche', l => (l.stil == null ? '–' : l.stil + ' von 5')],
      ['Note ' + S.me, l => h(val(l.id, S.me, 'note') || '–')],
    ];
    if (p) rows.push(['Note ' + p, l => h(val(l.id, p, 'note') || '–')]);
    rows.push(['Kommentare', l => S.data.users.map(u => (val(l.id, u, 'txt') ? `<b>${h(u)}:</b> ${h(val(l.id, u, 'txt'))}` : '')).filter(Boolean).join('<br>') || '–']);
    return head + `<div class="cmpwrap"><table class="cmp"><thead><tr><th></th>${L.map(l => `<th><button data-open="${h(l.id)}">${h(l.name)}</button></th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => `<tr><td>${h(r[0])}</td>${L.map(l => `<td class="${r[2] && r[2](l) ? 'best' : ''}">${r[1](l)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      <div class="sect"><p>Grün markiert: günstigster Vergleichspreis und die meisten freien Samstage. Preise mit geschätztem Essen oder Getränken sind nur grob vergleichbar.</p></div>`;
  }

  // ------------------------------------------------------------------ Mehr
  function syncLabel() {
    if (!S.data.sync) return '<span class="syncdot"></span>nur auf diesem Gerät';
    if (S.sync === 'ok') return '<span class="syncdot ok"></span>abgeglichen';
    if (S.sync === 'fehler') return '<span class="syncdot err"></span>kein Abgleich';
    return '<span class="syncdot"></span>verbindet …';
  }
  function viewMehr() {
    const fr = S.data.locs.filter(l => l.fristBis && catKey(l) !== 'X').sort((a, b) => a.fristBis.localeCompare(b.fristBis));
    const nf = S.data.locs.filter(l => l.nachfrage && catKey(l) !== 'X');
    const row = l => `<button class="file" data-open="${h(l.id)}"><span class="fn">${h(l.name)}<span class="fs">${h(fr.includes(l) ? dshort(l.fristBis) + ' · ' + l.fristen : 'Hat am ' + l.nachfrage + ' nachgefragt. ' + (l.next || ''))}</span></span><span>›</span></button>`;
    return `<header class="top"><div class="toprow"><h1>Mehr</h1><span class="sub">${syncLabel()}</span></div></header>
      <div class="dbody">
        <div class="box"><h3>Fristen und Termine <small>${fr.length}</small></h3><div class="files">${fr.map(row).join('') || '<span class="note">Keine offenen Fristen.</span>'}</div></div>
        <div class="box"><h3>Warten auf eure Antwort <small>${nf.length}</small></h3><div class="files">${nf.map(row).join('') || '<span class="note">Niemand hat nachgefragt.</span>'}</div></div>
        <div class="box settings"><h3>Diese App</h3>
          <div class="note">Du bist als <b>${h(S.me)}</b> angemeldet. Herzen, Noten und Kommentare werden ${S.data.sync ? 'zwischen euren Geräten abgeglichen.' : 'nur auf diesem Gerät gespeichert.'}</div>
          <button class="btn" data-act="share">Link an ${h(partner() || 'andere')} schicken</button>
          <button class="btn" data-act="who">Person wechseln</button>
          <div class="note">Auf den Startbildschirm: im Browser „Teilen“ und dann „Zum Home-Bildschirm“ wählen (Android: Menü, „Zum Startbildschirm hinzufügen“).</div>
          <div class="note">Der Link enthält den Schlüssel zu allen Daten. Gebt ihn nur an Personen weiter, die alles sehen dürfen.</div>
        </div>
        <div class="box"><h3>So sind die Zahlen gemeint</h3><div class="md">
          <p><b>Vergleichspreis:</b> ${S.data.params.erw} Erwachsene und ${S.data.params.kinder} Kinder, Samstag ca. 13 bis 4 Uhr. Wo Essen oder Getränke nicht im Angebot stehen, sind sie geschätzt (Essen 70 €, Getränke 25 bis 40 € pro Erwachsenem).</p>
          <p><b>A – passt:</b> bis ${eur(S.data.params.plan)}, freier Samstag genannt, Endzeit bekannt und mindestens ${S.data.params.minEnde} Uhr. <b>B – prüfen:</b> möglich, aber Termin, Endzeit oder Preis ist offen. <b>C:</b> über ${eur(S.data.params.pain)} oder Schluss zu früh.</p>
          <p>Die Zahlen wurden automatisch aus Mails und Anhängen gelesen. Vor einer Entscheidung bitte das Original ansehen.</p></div></div>
      </div>`;
  }

  // ------------------------------------------------------------------ Detail
  function md(src) {
    const out = []; let ul = false;
    for (const line of String(src || '').split('\n')) {
      const t = line.trim();
      const inl = x => h(x).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
      if (/^[-*] /.test(t)) { if (!ul) { out.push('<ul>'); ul = true; } out.push('<li>' + inl(t.slice(2)) + '</li>'); continue; }
      if (ul) { out.push('</ul>'); ul = false; }
      if (/^#{1,4} /.test(t)) out.push('<h4>' + inl(t.replace(/^#+ /, '')) + '</h4>');
      else if (t) out.push('<p>' + inl(t) + '</p>');
    }
    if (ul) out.push('</ul>');
    return out.join('');
  }
  const linkLabel = u => {
    const host = u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
    if (/youtu/.test(host)) return 'Video (YouTube)';
    if (/vimeo/.test(host)) return 'Video (Vimeo)';
    if (/matterport|360|tours\./.test(u)) return '360°-Rundgang';
    if (/dropbox|drive\.google|docs\.google|wetransfer|we\.tl|box\.com|icloud|onedrive|1drv/.test(u)) return 'Geteilte Dateien (' + host + ')';
    if (/\.pdf(\?|$)/i.test(u)) return 'PDF auf ' + host;
    return host;
  };
  const fsize = n => (n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  function phones(l) {
    const src = (l.kontakt || '') + ' ' + (l.next || '');
    const m = src.match(/(?:\+49\s?|0)\d[\d\s/()-]{5,16}\d/g) || [];
    return [...new Set(m.map(x => x.trim()))].slice(0, 2);
  }
  function detail(l) {
    const ck = catKey(l), p = partner();
    const msgs = l.msgs || [];
    const last = msgs[msgs.length - 1];
    const me = fav(l.id, S.me), note = val(l.id, S.me, 'note') || 0;
    const mails = (l.emails || []).filter(e => e.includes('@') && !/noreply|no-reply/.test(e));
    const tel = phones(l);
    const kv = [['Preismodell', l.preismodell], ['Fixkosten', l.fix], ['Pro Erwachsenem', l.proErw], ['Kinder', l.kinder], ['Mindestens', l.mindest],
      ['Essen und Getränke', l.catering], ['Feiern bis', l.feiernBis], ['Trauung', l.trauungTxt], ['Betten', l.bettenTxt], ['Nebenkosten', l.nebenkosten],
      ['Typ', l.typ], ['Bundesland', l.bl]].filter(r => r[1] && r[1] !== '–');
    const hooks = (l.haken || '').split(';').map(x => x.trim()).filter(Boolean);
    const pv = p ? { fav: fav(l.id, p), note: val(l.id, p, 'note'), txt: val(l.id, p, 'txt'), out: val(l.id, p, 'out') } : null;
    return `<div class="sheetin">
      <div class="dhead"><button class="iconbtn" data-close aria-label="Zurück">‹</button><div class="t">${h(l.name)}</div>
        ${l.link ? `<a class="btn small" href="${h(l.link)}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}</div>
      <div class="dbody">
        <div class="dtitle"><h2>${h(l.name)}</h2><div class="sub">${h(l.ort)}</div>
          <div class="meta"><span class="tag ${catCls(l)}">${h(l.cat)}</span>${l.status ? `<span class="tag">${h(l.status)}</span>` : ''}${pv && pv.fav ? `<span class="pheart">♥ ${h(p)}</span>` : ''}</div></div>
        ${ck === 'X' ? '' : `<div class="hero">
          <div class="stat"><div class="k">Vergleichspreis</div><div class="v">${eur(l.price)}</div><div class="s">${l.price == null ? 'kein Preis genannt' : eur(l.price / 80) + ' pro Kopf'}</div></div>
          <div class="stat"><div class="k">Feiern bis</div><div class="v">${h(l.ende || 'unklar')}</div><div class="s">${l.sicher && l.sicher !== '–' ? 'Preis-Sicherheit: ' + h(l.sicher) : '&nbsp;'}</div></div>
          <div class="stat"><div class="k">Essen</div><div class="v" style="font-size:17px">${h(l.essen || 'offen')}</div></div>
          <div class="stat"><div class="k">Getränke</div><div class="v" style="font-size:17px">${h(l.getr || 'offen')}</div></div></div>`}
        ${l.fristen ? `<div class="${l.fristBis ? 'banner' : 'note'}"><b>${l.fristBis ? 'Frist' : 'Fristen'}:</b> ${h(l.fristen)}</div>` : ''}
        ${l.nachfrage ? `<div class="banner">Die Location hat am ${h(l.nachfrage)} nachgefragt und wartet auf eure Antwort.</div>` : ''}
        ${ck === 'X' ? '' : `<div class="box"><h3>Freie Samstage 2027 <small>${l.dates.length || 'keine genannt'}</small></h3>
          ${l.dates.length ? `<div class="dates">${l.dates.map(d => `<span class="date">${d}</span>`).join('')}</div>` : ''}
          ${l.terminhinweis ? `<div class="note" style="margin-top:8px">${h(l.terminhinweis)}</div>` : ''}</div>`}
        <div class="box"><h3>Letzte Nachricht ${last ? `<small>${h(last.date)}</small>` : ''}</h3>
          ${last ? `<div class="note" style="margin-bottom:6px">von ${h(last.name || last.from)}${last.subj ? ' · ' + h(last.subj) : ''}</div><div class="msg clamp" id="lastmsg">${h(last.text)}</div><button class="linkbtn" data-act="more">Ganze Nachricht zeigen</button>`
    : `<div class="note">${l.offen ? h(l.offen) : 'Der Wortlaut liegt nicht vor. Unten steht die Zusammenfassung' + (l.eingang ? ' der Antwort vom ' + h(l.eingang) : '') + '.'}</div>`}
          ${msgs.length > 1 ? `<details style="margin-top:8px"><summary class="note">Frühere Nachrichten (${msgs.length - 1})</summary>${msgs.slice(0, -1).reverse().map(m => `<div class="note" style="margin:10px 0 4px">${h(m.date)} · ${h(m.name || m.from)}</div><div class="msg">${h(m.text)}</div>`).join('')}</details>` : ''}
        </div>
        ${ck === 'X' ? '' : `<div class="box"><h3>Nächster Schritt <small>${h(l.aktion && l.aktion !== '–' ? l.aktion : '')}</small></h3>
          <div>${h(l.next || 'Nichts Bestimmtes erwartet.')}</div>
          ${l.kontakt ? `<div class="note" style="margin-top:8px">${h(l.kontakt)}</div>` : ''}
          <div class="actions">${tel.map(t => `<a class="btn" href="tel:${h(t.replace(/[^\d+]/g, ''))}">Anrufen</a>`).slice(0, 1).join('')}
            ${mails.slice(0, 1).map(m => `<a class="btn" href="mailto:${h(m)}">Mail</a>`).join('')}
            ${l.link ? `<a class="btn" href="${h(l.link)}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}</div></div>`}
        ${hooks.length ? `<div class="box"><h3>Haken</h3><ul class="hooks">${hooks.map(x => `<li>${h(x)}</li>`).join('')}</ul></div>` : ''}
        ${l.files && l.files.length ? `<div class="box"><h3>Dateien <small>${l.files.length}</small></h3><div class="files">${l.files.map((f, i) => `<button class="file" data-file="${i}"><span class="fi">${/pdf/.test(f.m) ? '📄' : /image/.test(f.m) ? '🖼️' : '📎'}</span><span class="fn">${h(f.n)}<span class="fs">${fsize(f.s)}${f.d ? ' · ' + h(f.d) : ''}</span></span><span>›</span></button>`).join('')}</div></div>` : ''}
        ${l.links && l.links.length ? `<div class="box"><h3>Links aus der Mail</h3><div class="files">${l.links.map(x => `<a class="file" href="${h(x[1])}" target="_blank" rel="noopener noreferrer"><span class="fi">🔗</span><span class="fn">${h(x[0] || linkLabel(x[1]))}<span class="fs">${h(x[1].replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))}</span></span></a>`).join('')}</div></div>` : ''}
        ${l.rechnung ? `<div class="box"><h3>So setzt sich der Preis zusammen</h3><table class="calc">${l.rechnung.map(r => `<tr class="${/geschätzt/.test(r[0]) ? 'est' : ''}"><td>${h(r[0])}${r[2] ? `<small>${h(r[2])}</small>` : ''}</td><td>${eur(r[1])}</td></tr>`).join('')}
          <tr class="sum"><td>Vergleichspreis</td><td>${eur(l.price)}</td></tr></table>${l.rechnungNote ? `<div class="note" style="margin-top:8px">${h(l.rechnungNote)}</div>` : ''}</div>` : ''}
        ${kv.length ? `<div class="box"><h3>Eckdaten</h3><dl class="kv">${kv.map(r => `<dt>${h(r[0])}</dt><dd>${h(r[1])}</dd>`).join('')}</dl></div>` : ''}
        ${l.fragen ? `<div class="box"><h3>Offene Fragen</h3><div style="font-size:14px">${h(l.fragen)}</div></div>` : ''}
        ${l.auszug ? `<div class="box"><h3>${h(l.auszugTitel || 'Zusammenfassung der Antwort')}</h3><div class="md">${md(l.auszug)}</div>${l.anhNicht ? `<div class="note" style="margin-top:8px">Nicht gelesen: ${h(l.anhNicht)}</div>` : ''}</div>` : ''}
        <div class="box rate"><h3>Eure Bewertung</h3>
          <div><label>Deine Stil-Note (5 = genau unser Stil)</label><div class="stars">${[1, 2, 3, 4, 5].map(n => `<button class="star ${note === n ? 'on' : ''}" data-note="${n}" aria-pressed="${note === n}">${n}</button>`).join('')}</div></div>
          <div><label for="txt">Dein Kommentar</label><textarea id="txt" placeholder="Was gefällt, was stört?">${h(val(l.id, S.me, 'txt') || '')}</textarea></div>
          ${pv ? `<div class="partner"><b>${h(p)}:</b> ${pv.fav ? '♥ ' : ''}${pv.note ? 'Note ' + h(pv.note) + '. ' : ''}${pv.txt ? h(pv.txt) : (pv.fav || pv.note ? '' : 'noch keine Bewertung')}${pv.out ? ' (aussortiert)' : ''}</div>` : ''}
          <button class="btn" data-act="out">${val(l.id, S.me, 'out') ? 'Wieder in die Liste holen' : 'Aussortieren'}</button>
        </div>
      </div>
      <div class="dbar"><div class="dbarin"><button class="btn fav ${me ? 'on' : ''}" data-fav="${h(l.id)}">${me ? '♥ In eurer Auswahl' : '♡ In die engere Auswahl'}</button><button class="btn" data-close>Schließen</button></div></div>
    </div>`;
  }

  // ------------------------------------------------------------------ Dateien
  let pdfjs = null;
  function loadPdfJs() {
    if (pdfjs) return pdfjs;
    pdfjs = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; res(window.pdfjsLib); };
      s.onerror = () => { pdfjs = null; rej(new Error('PDF-Anzeige konnte nicht geladen werden')); };
      document.head.appendChild(s);
    });
    return pdfjs;
  }
  async function openFile(l, i) {
    const f = l.files[i];
    history.pushState({ v: 1 }, '');
    const el = document.createElement('div');
    el.className = 'viewer';
    el.innerHTML = `<div class="vhead"><button data-vclose aria-label="Schließen">‹ Zurück</button><div class="t">${h(f.n)}</div><span id="vact"></span></div><div class="vbody"><div class="vmsg">Lädt und entschlüsselt (${fsize(f.s)}) …</div></div>`;
    document.body.appendChild(el);
    S.viewer = el;
    const body = $('.vbody', el);
    try {
      const res = await fetch(f.p);
      if (!res.ok) throw new Error('Datei nicht gefunden');
      const plain = await decrypt(await res.arrayBuffer());
      if (S.viewer !== el) return;
      const blob = new Blob([plain], { type: f.m });
      const url = URL.createObjectURL(blob);
      el._url = url;
      const file = new File([blob], f.n, { type: f.m });
      const act = $('#vact', el);
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        act.innerHTML = '<button>Teilen / Sichern</button>';
        act.firstChild.onclick = () => navigator.share({ files: [file] }).catch(() => {});
      } else {
        act.innerHTML = `<a href="${url}" download="${h(f.n)}">Sichern</a>`;
      }
      if (/image/.test(f.m)) { body.innerHTML = ''; const im = new Image(); im.src = url; im.alt = f.n; body.appendChild(im); return; }
      if (!/pdf/.test(f.m)) { body.innerHTML = '<div class="vmsg">Dieser Dateityp lässt sich hier nicht anzeigen. Über „Sichern“ kannst du die Datei öffnen.</div>'; return; }
      const lib = await loadPdfJs();
      const doc = await lib.getDocument({ data: new Uint8Array(plain.slice(0)) }).promise;
      if (S.viewer !== el) return;
      body.innerHTML = '';
      const w = Math.min(body.clientWidth, 900);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const io = new IntersectionObserver(es => es.forEach(async e => {
        if (!e.isIntersecting || e.target._done) return;
        e.target._done = 1;
        try {
          const page = await doc.getPage(Number(e.target.dataset.n));
          const vp0 = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: (w / vp0.width) * dpr });
          const c = document.createElement('canvas');
          c.width = vp.width; c.height = vp.height; c.style.width = w + 'px';
          await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
          e.target.innerHTML = ''; e.target.appendChild(c); e.target.style.minHeight = '';
        } catch (err) { e.target.textContent = 'Seite konnte nicht dargestellt werden.'; }
      }), { root: body, rootMargin: '600px 0px' });
      for (let n = 1; n <= doc.numPages; n++) {
        const d = document.createElement('div');
        d.className = 'pg'; d.dataset.n = n; d.style.minHeight = Math.round(w * 1.3) + 'px';
        body.appendChild(d); io.observe(d);
      }
    } catch (e) {
      body.innerHTML = `<div class="vmsg">${h(e.message || 'Fehler beim Öffnen')}</div>`;
    }
  }
  function closeViewer() { if (S.viewer) { if (S.viewer._url) URL.revokeObjectURL(S.viewer._url); S.viewer.remove(); S.viewer = null; } }

  // ------------------------------------------------------------------ Rendern und Bedienung
  let sheet = null;
  function render() {
    const fav2 = S.data.locs.filter(l => catKey(l) !== 'X' && (fav(l.id, S.me) || (partner() && fav(l.id, partner())))).length;
    const view = { alle: viewAlle, auswahl: viewAuswahl, vergleich: viewVergleich, mehr: viewMehr }[S.tab]();
    const y = window.scrollY, foc = document.activeElement && document.activeElement.id, sel = foc === 'q' ? document.activeElement.selectionStart : null;
    app.innerHTML = `<div class="shell">${view}</div>
      <nav class="nav"><div class="navin">${[['alle', '☰', 'Alle'], ['auswahl', '♥', 'Auswahl'], ['vergleich', '⇄', 'Vergleich'], ['mehr', '⋯', 'Mehr']].map(t => `<button class="${S.tab === t[0] ? 'on' : ''}" data-tab="${t[0]}"><span class="ic">${t[1]}</span><span>${t[2]}${t[0] === 'auswahl' && fav2 ? `<span class="badge">${fav2}</span>` : ''}</span></button>`).join('')}</div></nav>`;
    window.scrollTo(0, y);
    if (foc === 'q') { const q = $('#q'); q.focus(); try { q.setSelectionRange(sel, sel); } catch (e) { /* egal */ } }
  }
  function renderSheet(keep) {
    if (!S.open) { if (sheet) { sheet.remove(); sheet = null; document.body.style.overflow = ''; } return; }
    const l = S.byId[S.open];
    if (!sheet) { sheet = document.createElement('div'); sheet.className = 'sheet'; document.body.appendChild(sheet); document.body.style.overflow = 'hidden'; }
    const y = keep ? sheet.scrollTop : 0, opened = keep && $('#lastmsg', sheet) && !$('#lastmsg', sheet).classList.contains('clamp');
    sheet.innerHTML = detail(l);
    if (opened) showMore();
    sheet.scrollTop = y;
  }
  function showMore() { const m = $('#lastmsg', sheet); if (m) { m.classList.remove('clamp'); const b = $('[data-act="more"]', sheet); if (b) b.remove(); } }
  function softRender() {
    if (S.viewer) return;
    const ta = document.activeElement && document.activeElement.tagName === 'TEXTAREA';
    render();
    if (S.open && !ta) renderSheet(true);
  }
  function openLoc(id) { S.open = id; history.pushState({ d: id }, ''); renderSheet(false); }
  function toast(t) { const e = document.createElement('div'); e.className = 'toast'; e.textContent = t; document.body.appendChild(e); setTimeout(() => e.remove(), 2600); }
  function shareLink() {
    const url = location.origin + location.pathname + '#k=' + S.keyStr;
    if (navigator.share) navigator.share({ title: 'Locations', url }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => toast('Link kopiert'), () => toast('Kopieren nicht möglich'));
  }

  function start() {
    render();
    startSync();
    document.addEventListener('click', ev => {
      const t = ev.target;
      let b;
      if ((b = t.closest('[data-vclose]'))) { history.back(); return; }
      if ((b = t.closest('[data-fav]'))) { const id = b.dataset.fav; const on = !fav(id, S.me); setVal(id, 'fav', on); render(); if (S.open) renderSheet(true); toast(on ? 'In der engeren Auswahl' : 'Aus der Auswahl entfernt'); return; }
      if ((b = t.closest('[data-file]'))) { openFile(S.byId[S.open], Number(b.dataset.file)); return; }
      if ((b = t.closest('[data-close]'))) { history.back(); return; }
      if ((b = t.closest('[data-note]'))) { const n = Number(b.dataset.note); setVal(S.open, 'note', val(S.open, S.me, 'note') === n ? 0 : n); render(); renderSheet(true); return; }
      if ((b = t.closest('[data-act]'))) {
        const a = b.dataset.act;
        if (a === 'more') showMore();
        if (a === 'out') { const on = !val(S.open, S.me, 'out'); setVal(S.open, 'out', on); render(); renderSheet(true); toast(on ? 'Aussortiert' : 'Wieder in der Liste'); }
        if (a === 'share') shareLink();
        if (a === 'who') { S.me = null; LS.set('hz_me', null); who(); }
        return;
      }
      if ((b = t.closest('[data-open]'))) { openLoc(b.dataset.open); return; }
      if ((b = t.closest('[data-tab]'))) { S.tab = b.dataset.tab; render(); window.scrollTo(0, 0); return; }
      if ((b = t.closest('[data-cat]'))) { S.cat = b.dataset.cat; render(); window.scrollTo(0, 0); return; }
      if ((b = t.closest('[data-cmp]'))) { S.cmp = b.dataset.cmp; render(); return; }
      if ((b = t.closest('[data-showout]'))) { S.showOut = !S.showOut; render(); return; }
    });
    document.addEventListener('input', ev => {
      if (ev.target.id === 'q') { S.q = ev.target.value; const list = $('#list'); const L = filtered(); if (list) list.innerHTML = L.length ? L.map(card).join('') : '<div class="empty">Keine Location passt zu diesen Filtern.</div>'; }
    });
    document.addEventListener('change', ev => {
      const id = ev.target.id;
      if (id === 'sort') { S.sort = ev.target.value; render(); }
      if (id === 'sat') { S.sat = ev.target.value; render(); }
      if (id === 'bl') { S.bl = ev.target.value; render(); }
      if (id === 'txt' && S.open) { setVal(S.open, 'txt', ev.target.value.trim().slice(0, 1500)); }
    });
    window.addEventListener('popstate', () => {
      if (S.viewer) { closeViewer(); return; }
      if (S.open) { S.open = null; renderSheet(); render(); }
    });
    window.addEventListener('scroll', () => { const t = $('.top'); if (t) t.classList.toggle('scrolled', window.scrollY > 4); }, { passive: true });
  }

  boot();
})();
