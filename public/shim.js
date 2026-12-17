// Meu espaço web app: replaces what the Claude artifact platform gave the page
// (db, sample, downloads) with this app's own server, adds the password screen,
// offline cache, the service worker and timer push notifications.
(function () {
  const TK = 'ms:token';
  let token = null;
  try { token = localStorage.getItem(TK); } catch (e) {}
  let ready, resolveReady;
  ready = new Promise((r) => (resolveReady = r));

  async function api(path, opts = {}) {
    const r = await fetch(path, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (r.status === 401) { try { localStorage.removeItem(TK); } catch (e) {} token = null; showGate(); throw Object.assign(new Error('unauthorized'), { code: 'unauthorized' }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.message || j.error || 'error'), { code: j.code || j.error || 'error' });
    return j;
  }

  // ---------- password screen ----------
  function showGate() {
    if (document.getElementById('ms-gate')) return;
    const make = async () => {
      let first = false;
      try { first = !(await (await fetch('/api/auth/status')).json()).set; } catch (e) {}
      const g = document.createElement('div');
      g.id = 'ms-gate';
      g.innerHTML = `<style>#ms-gate{position:fixed;inset:0;z-index:100;display:grid;place-items:center;background:#720002;color:#fff;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:24px}
#ms-gate form{width:min(360px,100%);text-align:center}#ms-gate h1{font-size:30px;margin:0 0 6px}#ms-gate p{opacity:.85;margin:0 0 18px}
#ms-gate input{width:100%;font-size:20px;padding:14px;border-radius:14px;border:0;text-align:center;letter-spacing:.2em;margin-bottom:10px;color:#2a0a0e}
#ms-gate button{width:100%;min-height:50px;border:0;border-radius:999px;background:#F4D6DC;color:#720002;font-weight:700;font-size:17px}
#ms-gate .err{color:#F4D6DC;min-height:1.5em;margin-top:10px}</style>
<form><div style="width:56px;height:56px;border-radius:50%;margin:0 auto 16px;background:radial-gradient(circle at 35% 30%,#F4D6DC 0 18%,#DB8291 19% 52%,#fff 53%)"></div>
<h1>Meu espaço</h1><p>${first ? 'Cria uma senha para o teu app. Vais usá-la para entrar no iPad, no iPhone e no computador.' : 'Escreve a tua senha.'}</p>
<input type="password" inputmode="numeric" autocomplete="${first ? 'new-password' : 'current-password'}" minlength="4" required aria-label="Senha" placeholder="senha">
${first ? '<input type="password" inputmode="numeric" autocomplete="new-password" minlength="4" required aria-label="Repete a senha" placeholder="repete a senha">' : ''}
<button>${first ? 'criar senha e entrar' : 'entrar'}</button><div class="err" role="alert"></div></form>`;
      document.body.appendChild(g);
      const f = g.querySelector('form'), ins = g.querySelectorAll('input'), err = g.querySelector('.err');
      ins[0].focus();
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (first && ins[0].value !== ins[1].value) { err.textContent = 'As senhas não são iguais.'; return; }
        try {
          const r = await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: ins[0].value }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) { err.textContent = j.error === 'wait' ? 'Muitas tentativas. Espera 5 minutos.' : j.error === 'short' ? 'Usa pelo menos 4 caracteres.' : 'Senha errada.'; return; }
          token = j.token; try { localStorage.setItem(TK, token); } catch (e2) {}
          g.remove(); resolveReady(); refreshAll();
        } catch (e2) { err.textContent = 'Sem ligação. Tenta de novo.'; }
      });
    };
    if (document.body) make(); else addEventListener('DOMContentLoaded', make);
  }
  if (token) resolveReady(); else showGate();

  // ---------- db (a small Firestore-like API, as the artifact platform had) ----------
  const CK = 'ms:dbcache:';
  const listeners = {}; // parent -> Set(cb)
  const docListeners = {}; // path -> Set(cb)
  const cacheGet = (k) => { try { return JSON.parse(localStorage.getItem(CK + k) || 'null'); } catch (e) { return null; } };
  const cacheSet = (k, v) => { try { localStorage.setItem(CK + k, JSON.stringify(v)); } catch (e) {} };
  const snapDoc = (id, data) => ({ id, exists: data != null, data: () => (data == null ? undefined : Object.freeze(Object.assign({}, data))) });
  const collSnap = (docs, fromCache) => ({ docs: docs.map((d) => snapDoc(d.id, d.data)), empty: !docs.length, size: docs.length, metadata: { fromCache } });

  async function fetchParent(parent) {
    const j = await api('/api/db/list?parent=' + encodeURIComponent(parent));
    const docs = j.docs.map((d) => ({ id: d.id, data: d.data }));
    const prev = JSON.stringify(cacheGet('c:' + parent));
    cacheSet('c:' + parent, docs);
    return { docs, changed: prev !== JSON.stringify(docs) };
  }
  async function fetchDoc(path) {
    const j = await api('/api/db/doc?path=' + encodeURIComponent(path));
    cacheSet('d:' + path, j.exists ? j.data : null);
    return j.exists ? j.data : null;
  }
  async function refresh(parent, force) {
    const set = listeners[parent];
    if (!set || !set.size) return;
    try { const { docs, changed } = await fetchParent(parent); if (changed || force) set.forEach((cb) => cb.next(collSnap(docs, false))); }
    catch (e) { set.forEach((cb) => cb.error && cb.error(e)); }
  }
  async function refreshDoc(path) {
    const set = docListeners[path];
    if (!set || !set.size) return;
    try { const d = await fetchDoc(path); set.forEach((cb) => cb.next(snapDoc(path.split('/').pop(), d))); } catch (e) {}
  }
  function refreshAll() { Object.keys(listeners).forEach((p) => refresh(p, true)); Object.keys(docListeners).forEach(refreshDoc); }
  setInterval(() => { if (document.visibilityState === 'visible' && token) { Object.keys(listeners).forEach((p) => refresh(p)); Object.keys(docListeners).forEach(refreshDoc); } }, 20000);
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && token) refreshAll(); });

  async function write(op, path, data) {
    await ready;
    const parent = path.split('/').slice(0, -1).join('/');
    const id = path.split('/').pop();
    // optimistic cache
    const c = cacheGet('c:' + parent) || [];
    const i = c.findIndex((d) => d.id === id);
    if (op === 'delete') { if (i >= 0) c.splice(i, 1); }
    else { const nd = op === 'set' ? data : Object.assign({}, i >= 0 ? c[i].data : {}, data); if (i >= 0) c[i] = { id, data: nd }; else c.push({ id, data: nd }); }
    cacheSet('c:' + parent, c);
    const r = await api('/api/db/write', { method: 'POST', body: { op, path, data } });
    setTimeout(() => { refresh(parent); refreshDoc(path); }, 50);
    return r;
  }

  function collection(parent) {
    parent = parent.replace(/^\/+|\/+$/g, '');
    return {
      onSnapshot(next, error) {
        const cb = { next, error };
        (listeners[parent] = listeners[parent] || new Set()).add(cb);
        const cached = cacheGet('c:' + parent);
        if (cached) setTimeout(() => next(collSnap(cached, true)), 0);
        ready.then(() => fetchParent(parent).then(({ docs }) => next(collSnap(docs, false))).catch((e) => error && error(e)));
        return () => listeners[parent].delete(cb);
      },
      async get() { await ready; const { docs } = await fetchParent(parent); return collSnap(docs, false); },
      doc(id) { return doc(parent + '/' + id); },
    };
  }
  function doc(path) {
    path = path.replace(/^\/+|\/+$/g, '');
    const id = path.split('/').pop();
    return {
      id,
      async get() { await ready; return snapDoc(id, await fetchDoc(path)); },
      set(data) { return write('set', path, data); },
      update(data) { return write('update', path, data); },
      delete() { return write('delete', path); },
      onSnapshot(next, error) {
        const cb = { next, error };
        (docListeners[path] = docListeners[path] || new Set()).add(cb);
        const cached = cacheGet('d:' + path);
        if (cached !== null) setTimeout(() => next(snapDoc(id, cached)), 0);
        ready.then(() => fetchDoc(path).then((d) => next(snapDoc(id, d))).catch((e) => error && error(e)));
        return () => docListeners[path].delete(cb);
      },
    };
  }
  const db = Object.freeze({ collection, doc });

  // ---------- Claude (sample) ----------
  let claudeOn = null;
  async function hasClaude() {
    if (claudeOn !== null) return claudeOn;
    await ready;
    try { claudeOn = !!(await api('/api/config')).claude; } catch (e) { claudeOn = false; }
    return claudeOn;
  }
  const parseJSON = (t) => {
    t = String(t || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(t); } catch (e) {}
    const a = t.search(/[\[{]/), b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw Object.assign(new Error('bad json'), { code: 'bad_json' });
  };
  function makeSample() {
    const sample = async (input, opts = {}) => {
      const r = await api('/api/claude', { method: 'POST', body: { input, opts: { modelTier: opts.modelTier, webSearch: !!opts.webSearch } } });
      if (opts.onText) try { opts.onText({ text: r.text, delta: r.text }); } catch (e) {}
      return r;
    };
    sample.json = async (input, opts = {}) => {
      const r = await api('/api/claude', { method: 'POST', body: { input, opts: { modelTier: opts.modelTier, webSearch: !!opts.webSearch, json: true } } });
      return parseJSON(r.text);
    };
    sample.limits = async () => ({ webSearch: true, images: false });
    return Object.freeze(sample);
  }

  // ---------- downloads ----------
  const downloads = Object.freeze({
    async save({ filename, data, mimeType }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: mimeType || 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = filename || 'arquivo';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    },
  });

  // ---------- the claude.use() the page expects ----------
  window.claude = Object.freeze({
    async use(name) {
      if (name === 'db') { await ready; return db; }
      if (name === 'sample') return (await hasClaude()) ? makeSample() : null;
      if (name === 'downloads') return downloads;
      return null; // mcp, dictation, assets, desktop: not in this version
    },
  });

  // ---------- service worker, push, timer ----------
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  const u8 = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); const b = atob(s + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };

  async function pushState() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return standalone ? 'unsupported' : 'install';
    if (Notification.permission === 'denied') return 'denied';
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    return sub ? 'on' : 'off';
  }
  async function enablePush() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return 'denied';
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(key) });
    await api('/api/push/sub', { method: 'POST', body: { subscription: sub.toJSON() } });
    return 'on';
  }
  async function drawPush() {
    const box = document.getElementById('aj-push');
    if (!box) return;
    const st = await pushState().catch(() => 'unsupported');
    const msg = {
      install: 'No iPad e no iPhone, os avisos só funcionam com o app no ecrã principal: no Safari, toca em Partilhar e depois em "Adicionar ao ecrã principal". Depois abre o app pelo ícone e volta aqui.',
      unsupported: 'Este navegador não aceita avisos. Abre o app pelo ícone no ecrã principal.',
      denied: 'Os avisos estão bloqueados. Liga-os nos Ajustes do aparelho, em Notificações, no Meu espaço.',
      off: 'Liga os avisos para o timer te chamar mesmo com o app fechado ou o ecrã bloqueado.',
      on: 'Avisos ligados neste aparelho. O timer avisa mesmo com o app fechado.',
    }[st];
    box.innerHTML = `<p class="sub" style="margin:0 0 8px">${msg}</p>` +
      (st === 'off' ? '<button class="btn pri" id="aj-push-on" type="button">ligar avisos</button>' : '') +
      (st === 'on' ? '<button class="btn out sm" id="aj-push-test" type="button">testar aviso</button>' : '');
    const on = document.getElementById('aj-push-on');
    if (on) on.onclick = async () => { on.disabled = true; on.textContent = 'a ligar...'; try { await enablePush(); } catch (e) { alertText('Não deu para ligar os avisos: ' + (e.message || e)); } drawPush(); };
    const tb = document.getElementById('aj-push-test');
    if (tb) tb.onclick = async () => { tb.disabled = true; tb.textContent = 'aviso enviado, fecha o app e espera'; try { await api('/api/push/test', { method: 'POST' }); } catch (e) {} setTimeout(drawPush, 6000); };
  }
  const alertText = (t) => { const b = document.getElementById('aj-push'); if (b) { const p = document.createElement('p'); p.className = 'sub'; p.textContent = t; b.appendChild(p); } };
  addEventListener('DOMContentLoaded', () => { drawPush(); addEventListener('hashchange', () => { if (location.hash === '#ajustes') drawPush(); }); });

  // the page calls this whenever the timer changes
  let tTm = null, lastSent = '';
  window.msTimer = (T) => {
    clearTimeout(tTm);
    tTm = setTimeout(async () => {
      const key = T.running ? 'on:' + Math.round(T.endAt / 1000) : 'off';
      if (key === lastSent) return;
      lastSent = key;
      try {
        await ready;
        if (T.running && T.endAt > Date.now()) await api('/api/timer', { method: 'POST', body: { endAt: T.endAt, mode: T.mode } });
        else await api('/api/timer', { method: 'DELETE' });
      } catch (e) { lastSent = ''; }
    }, 400);
  };
})();
