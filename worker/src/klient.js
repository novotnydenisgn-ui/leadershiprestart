// Klientská sekce (/klientska-sekce): volitelné přihlášení přes Google → program, počítadlo konzultací a vlastní hovory z Velínu.
// Stránka funguje i bez přihlášení (ruční výběr programu v localStorage); tohle je jen nadstavba.
//
//   GET  /api/klient/ja        → { prihlasen:false, client_id } | { prihlasen:true, email, jmeno_google, foto, found, jmeno, programy, konzultace, s_kym }
//   POST /api/klient/google    {credential} (ID token z Google Identity Services) → ověření → HttpOnly cookie relace
//   POST /api/klient/odhlasit  → smaže cookie
//
// Ověření ID tokenu: podpis RS256 proti veřejným klíčům Googlu (JWKS), iss, aud = GOOGLE_CLIENT_ID, exp, email_verified.
// Scope jen openid/email/profile – OAuth klient nepotřebuje ověření aplikace u Googlu.
// Relace: cookie lr_klient = base64url(JSON {e, n, p, x}; p = profilová fotka z Googlu) + "." + HMAC-SHA256(KLIENT_SESSION_SECRET) – nic dalšího se neukládá.
// Velín: POST <FORMS_ORIGIN>/api/public/klient/<VELIN_SITE> {email}, Authorization: Bearer VELIN_KLIENT_KEY
// (tajemství vázané na projekt; e-mail jde v těle, ne v adrese).
//
// Nastavení (wrangler): vars GOOGLE_CLIENT_ID (veřejné), secrets KLIENT_SESSION_SECRET, VELIN_KLIENT_KEY.
// Lokální test bez Googlu: .dev.vars KLIENT_DEV_LOGIN=1 → GET /api/klient/dev-login?email=… (jen lokálně: localhost / loopback IP).

const COOKIE = 'lr_klient';
const SESSION_DAYS = 60;
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const FOTO_RE = /^https:\/\/lh\d\.googleusercontent\.com\/[\w\-./=~%]{1,400}$/; // jen profilové fotky Googlu
const LOCAL_RE = /^(localhost|127\.0\.0\.1|\[::1\])$/;
// wrangler dev přepisuje adresu na routu (leadershiprestart.cz) → lokální požadavek poznáme i podle IP (v produkci nikdy loopback)
const isLocal = (request, url) => LOCAL_RE.test(url.hostname) || /^(127\.0\.0\.1|::1)$/.test(request.headers.get('CF-Connecting-IP') || '');

const enc = new TextEncoder();
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s) => {
  const t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '==='.slice((t.length + 3) % 4)), (c) => c.charCodeAt(0));
};
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra } });

// ---------- ID token Googlu ----------
let jwks = { keys: null, until: 0 };
async function googleKeys(force = false) {
  if (!force && jwks.keys && Date.now() < jwks.until) return jwks.keys;
  const r = await fetch(JWKS_URL, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error('JWKS HTTP ' + r.status);
  const d = await r.json();
  const maxAge = Number((/max-age=(\d+)/.exec(r.headers.get('Cache-Control') || '') || [])[1]) || 3600;
  jwks = { keys: d.keys || [], until: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
  return jwks.keys;
}

/** Ověří ID token z Google Identity Services. → { email, name } nebo { error }. */
export async function verifyIdToken(token, clientId, { keys: fixedKeys, nowMs = Date.now() } = {}) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3 || !clientId) return { error: 'token' };
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(unb64url(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(unb64url(parts[1])));
  } catch { return { error: 'token' }; }
  if (header.alg !== 'RS256' || !header.kid) return { error: 'token' };
  let keys = fixedKeys || (await googleKeys());
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk && !fixedKeys) { keys = await googleKeys(true); jwk = keys.find((k) => k.kid === header.kid); } // rotace klíčů
  if (!jwk) return { error: 'token' };
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64url(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) return { error: 'token' };
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId) || !ISSUERS.includes(payload.iss)) return { error: 'token' };
  const sec = nowMs / 1000;
  if (!(Number(payload.exp) > sec - 60) || Number(payload.iat) > sec + 300) return { error: 'expirace' };
  const email = String(payload.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || !(payload.email_verified === true || payload.email_verified === 'true')) return { error: 'email' };
  const picture = FOTO_RE.test(String(payload.picture || '')) ? String(payload.picture) : '';
  return { email, name: String(payload.given_name || payload.name || '').slice(0, 80), picture };
}

// ---------- relace ----------
async function hmac(secret, data) {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, enc.encode(data));
}
export async function makeSession(secret, { email, name, picture }, nowMs = Date.now()) {
  const body = b64url(enc.encode(JSON.stringify({ e: email, n: name || '', p: picture || '', x: nowMs + SESSION_DAYS * 864e5 })));
  return body + '.' + b64url(await hmac(secret, body));
}
export async function readSession(secret, value, nowMs = Date.now()) {
  const [body, sig] = String(value || '').split('.');
  if (!secret || !body || !sig) return null;
  let got;
  try { got = unb64url(sig); } catch { return null; }
  // ověření podpisu v konstantním čase (crypto.subtle.verify)
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  if (!(await crypto.subtle.verify('HMAC', k, got, enc.encode(body)))) return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(unb64url(body)));
    return s && EMAIL_RE.test(s.e) && Number(s.x) > nowMs ? { email: s.e, name: s.n || '', foto: FOTO_RE.test(s.p || '') ? s.p : '' } : null;
  } catch { return null; }
}
const readCookie = (request) => {
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)').exec(request.headers.get('Cookie') || '');
  return m ? m[1] : '';
};
const secureFlag = (url) => (url.protocol === 'https:' ? '; Secure' : '');
const setCookie = (url, value, maxAge) => `${COOKIE}=${value}; Path=/api/klient; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureFlag(url)}`;

// ---------- Velín ----------
async function velinInfo(env, email, ip) {
  if (!env.FORMS_ORIGIN || !env.VELIN_SITE || !env.VELIN_KLIENT_KEY) return { chyba: 'nenastaveno' };
  try {
    const r = await fetch(`${env.FORMS_ORIGIN}/api/public/klient/${encodeURIComponent(env.VELIN_SITE)}`, {
      method: 'POST',
      // X-Forwarded-For = IP návštěvníka → rate limit Velínu se počítá na člověka, ne na celý web
      headers: { Authorization: 'Bearer ' + env.VELIN_KLIENT_KEY, 'Content-Type': 'application/json', Accept: 'application/json', 'X-Forwarded-Host': env.SITE_HOST || '', ...(ip ? { 'X-Forwarded-For': ip } : {}) },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error('klient velin', r.status); return { chyba: 'velin' }; }
    const d = await r.json();
    if (!d.found) return { found: false };
    // ven jen pole, která stránka potřebuje
    return { found: true, jmeno: d.jmeno || '', dnes: d.dnes || null, programy: d.programy || [], konzultace: d.konzultace || [], s_kym: d.s_kym || [] };
  } catch (e) {
    console.error('klient velin', String(e && e.message || e));
    return { chyba: 'velin' };
  }
}

// ---------- routy ----------
export async function handleKlient(request, env, url) {
  const path = url.pathname;
  if (!path.startsWith('/api/klient/')) return null;

  if (path === '/api/klient/ja' && request.method === 'GET') {
    const s = await readSession(env.KLIENT_SESSION_SECRET, readCookie(request));
    if (!s) return json({ prihlasen: false, client_id: env.GOOGLE_CLIENT_ID || null });
    return json({ prihlasen: true, email: s.email, jmeno_google: s.name, foto: s.foto, ...(await velinInfo(env, s.email, request.headers.get('CF-Connecting-IP'))) });
  }

  if (path === '/api/klient/google' && request.method === 'POST') {
    // jen z vlastní stránky (fetch s JSON → prohlížeč z cizího webu pošle preflight, který neprojde)
    const origin = request.headers.get('Origin');
    if (origin !== url.origin || !(request.headers.get('Content-Type') || '').includes('application/json')) return json({ error: 'origin' }, 403);
    if (!env.GOOGLE_CLIENT_ID || !env.KLIENT_SESSION_SECRET) return json({ error: 'nenastaveno' }, 503);
    let body = {};
    try { body = await request.json(); } catch {}
    const v = await verifyIdToken(body.credential, env.GOOGLE_CLIENT_ID).catch((e) => { console.error('klient google', e); return { error: 'google' }; });
    if (v.error) return json({ error: v.error }, 401);
    return json({ ok: true }, 200, { 'Set-Cookie': setCookie(url, await makeSession(env.KLIENT_SESSION_SECRET, v), SESSION_DAYS * 86400) });
  }

  if (path === '/api/klient/odhlasit' && request.method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': setCookie(url, '', 0) });
  }

  // lokální test bez Google účtu: jen localhost a jen s KLIENT_DEV_LOGIN=1 v .dev.vars
  if (path === '/api/klient/dev-login' && request.method === 'GET' && env.KLIENT_DEV_LOGIN === '1' && isLocal(request, url) && env.KLIENT_SESSION_SECRET) {
    const email = String(url.searchParams.get('email') || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: 'email' }, 400);
    return new Response(null, { status: 302, headers: { Location: '/klientska-sekce', 'Cache-Control': 'no-store', 'Set-Cookie': setCookie(url, await makeSession(env.KLIENT_SESSION_SECRET, { email, name: '' }), 86400) } });
  }

  return json({ error: 'Nenalezeno' }, 404);
}
