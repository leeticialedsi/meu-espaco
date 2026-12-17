// Meu espaço: one private space per deployment.
// The Worker serves the app from /public and sends every /api/* call to one Durable Object,
// which keeps the data (SQLite), the password, the push subscriptions and the timer alarm.

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      const stub = env.SPACE.get(env.SPACE.idFromName('main'));
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const rand = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const enc = new TextEncoder();

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256);
  return b64u(bits);
}

export class Space {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS docs(path TEXT PRIMARY KEY, parent TEXT, data TEXT, version INTEGER, updated INTEGER)');
    this.sql.exec('CREATE INDEX IF NOT EXISTS docs_parent ON docs(parent)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT)');
  }

  get(k) {
    const r = this.sql.exec('SELECT v FROM kv WHERE k=?', k).toArray();
    return r.length ? JSON.parse(r[0].v) : null;
  }
  put(k, v) {
    this.sql.exec('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v));
  }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === '/api/auth/status') return json({ set: !!this.get('pin') });
      if (p === '/api/auth' && req.method === 'POST') return this.auth(await req.json());

      const tok = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const tokens = this.get('tokens') || [];
      if (!tok || !tokens.includes(tok)) return json({ error: 'unauthorized' }, 401);

      if (p === '/api/config') return json({ claude: !!this.env.ANTHROPIC_API_KEY });
      if (p === '/api/db/list') return this.list(url.searchParams.get('parent') || '');
      if (p === '/api/db/doc') return this.doc(url.searchParams.get('path') || '');
      if (p === '/api/db/write' && req.method === 'POST') return this.write(await req.json());
      if (p === '/api/push/key') return json({ key: (await this.vapid()).pub });
      if (p === '/api/push/sub' && req.method === 'POST') return this.subscribe(await req.json());
      if (p === '/api/push/test' && req.method === 'POST') { const n = await this.push(); return json({ sent: n }); }
      if (p === '/api/timer' && req.method === 'POST') return this.setTimer(await req.json());
      if (p === '/api/timer' && req.method === 'DELETE') { await this.state.storage.deleteAlarm(); this.put('timer', null); return json({ ok: true }); }
      if (p === '/api/claude' && req.method === 'POST') return this.claude(await req.json());
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      return json({ error: 'server', message: String(e && e.message || e) }, 500);
    }
  }

  async auth({ pin }) {
    pin = String(pin || '');
    if (pin.length < 4) return json({ error: 'short' }, 400);
    let rec = this.get('pin');
    if (!rec) {
      const salt = rand(16);
      rec = { salt, hash: await hashPin(pin, salt) };
      this.put('pin', rec);
    } else {
      const fails = this.get('fails') || { n: 0, until: 0 };
      if (fails.until > Date.now()) return json({ error: 'wait' }, 429);
      if ((await hashPin(pin, rec.salt)) !== rec.hash) {
        fails.n++;
        if (fails.n >= 5) { fails.until = Date.now() + 5 * 60000; fails.n = 0; }
        this.put('fails', fails);
        return json({ error: 'wrong' }, 403);
      }
      this.put('fails', { n: 0, until: 0 });
    }
    const t = rand();
    const tokens = (this.get('tokens') || []).slice(-19);
    tokens.push(t);
    this.put('tokens', tokens);
    return json({ token: t });
  }

  list(parent) {
    const rows = this.sql.exec('SELECT path,data,version,updated FROM docs WHERE parent=?', parent).toArray();
    return json({ docs: rows.map((r) => ({ id: r.path.slice(parent.length + 1), data: JSON.parse(r.data), version: r.version, updated: r.updated })) });
  }

  doc(path) {
    const r = this.sql.exec('SELECT data,version FROM docs WHERE path=?', path).toArray();
    return json(r.length ? { exists: true, data: JSON.parse(r[0].data), version: r[0].version } : { exists: false });
  }

  write({ op, path, data }) {
    path = String(path || '').replace(/^\/+|\/+$/g, '');
    const parts = path.split('/');
    if (parts.length < 2 || parts.some((x) => !x)) return json({ error: 'bad_path' }, 400);
    const parent = parts.slice(0, -1).join('/');
    const old = this.sql.exec('SELECT data,version FROM docs WHERE path=?', path).toArray()[0];
    if (op === 'delete') {
      this.sql.exec('DELETE FROM docs WHERE path=?', path);
      return json({ ok: true });
    }
    let next = data && typeof data === 'object' ? data : {};
    if (op === 'update' || op === 'merge') {
      if (op === 'update' && !old) return json({ error: 'not_found' }, 404);
      next = Object.assign(old ? JSON.parse(old.data) : {}, next);
    }
    const s = JSON.stringify(next);
    if (s.length > 900000) return json({ error: 'too_large' }, 413);
    const v = (old ? old.version : 0) + 1;
    this.sql.exec(
      'INSERT INTO docs(path,parent,data,version,updated) VALUES(?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET data=excluded.data,version=excluded.version,updated=excluded.updated',
      path, parent, s, v, Date.now(),
    );
    return json({ ok: true, version: v });
  }

  // ---- web push (no payload, so no encryption needed) ----
  async vapid() {
    let v = this.get('vapid');
    if (!v) {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      v = { pub: b64u(await crypto.subtle.exportKey('raw', kp.publicKey)), jwk: await crypto.subtle.exportKey('jwk', kp.privateKey) };
      this.put('vapid', v);
    }
    return v;
  }

  subscribe({ subscription }) {
    if (!subscription || !/^https:\/\//.test(subscription.endpoint || '')) return json({ error: 'bad_sub' }, 400);
    const subs = (this.get('subs') || []).filter((s) => s.endpoint !== subscription.endpoint);
    subs.push({ endpoint: subscription.endpoint, at: Date.now() });
    this.put('subs', subs.slice(-10));
    return json({ ok: true, devices: subs.length });
  }

  async push() {
    const v = await this.vapid();
    const key = await crypto.subtle.importKey('jwk', v.jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const subs = this.get('subs') || [];
    const keep = [];
    let sent = 0;
    for (const s of subs) {
      const aud = new URL(s.endpoint).origin;
      const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
      const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'mailto:avisos@meu-espaco.app' })));
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
      const jwt = head + '.' + body + '.' + b64u(sig);
      try {
        const r = await fetch(s.endpoint, {
          method: 'POST',
          headers: { TTL: '600', Urgency: 'high', Authorization: `vapid t=${jwt}, k=${v.pub}`, 'Content-Length': '0' },
        });
        if (r.status === 404 || r.status === 410) continue;
        if (r.ok) sent++;
      } catch (e) {}
      keep.push(s);
    }
    this.put('subs', keep);
    return sent;
  }

  async setTimer({ endAt, mode }) {
    endAt = Number(endAt);
    if (!(endAt > Date.now() - 5000)) return json({ error: 'bad_time' }, 400);
    this.put('timer', { endAt, mode: String(mode || 'foco') });
    await this.state.storage.setAlarm(Math.max(endAt, Date.now() + 1000));
    return json({ ok: true });
  }

  async alarm() {
    const t = this.get('timer');
    if (!t) return;
    this.put('timer', null);
    await this.push();
  }

  // ---- Claude ----
  async claude({ input, opts }) {
    const key = this.env.ANTHROPIC_API_KEY;
    if (!key) return json({ code: 'not_granted', message: 'No API key' }, 501);
    opts = opts || {};
    const messages = Array.isArray(input) ? input.map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })) : [{ role: 'user', content: String(input || '') }];
    const body = {
      model: opts.modelTier === 'quick' ? 'claude-haiku-5-5' : 'claude-sonnet-5-5',
      max_tokens: opts.json ? 4000 : 1500,
      messages,
    };
    if (opts.json) body.system = 'Reply with one valid JSON value only, no code fences, no text before or after it.';
    if (opts.webSearch) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }];
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) {
      const code = r.status === 429 || r.status === 529 ? 'rate_limited' : r.status === 401 ? 'not_granted' : 'error';
      return json({ code, message: out?.error?.message || 'Claude error ' + r.status }, 502);
    }
    const text = (out.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    const sources = [];
    for (const c of out.content || []) for (const cit of c.citations || []) if (cit.url && !sources.some((s) => s.url === cit.url)) sources.push({ url: cit.url, title: cit.title || '' });
    return json({ text, truncated: out.stop_reason === 'max_tokens', sources });
  }
}
