#!/usr/bin/env node
// yelp.js — toàn bộ pipeline trong 1 file, không PowerShell.
//   resolve  : alias -> businessEncid  (HTTP thuần, không Chrome)
//   run      : gate -> login -> CreateReview -> verify (1 Chrome / IP, pre-mint token)
//   verify   : encid -> recommended/filtered/removed (HTTP thuần)
//
// node runner/yelp.js run --url "https://www.yelp.com/biz/<alias>" --text "..." \
//   --accounts .\hits.txt --proxies .\proxies.txt --per-ip 6 --workers 1
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const net = require('net'), tls = require('tls'), http = require('http');
const { spawn } = require('child_process');

const K = {
  createDoc: 'e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63',
  queryDoc: 'b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e',
  sitekey: '6660d4df-1884-4ac6-a933-e5f3bd460946',
  loginPath: '/login/%6E%65%77%61%6A%61%78',
  gql: '/gql/batch',
  chrome: process.env.CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = Date.now;
const POLL = 120;                       // thay cho 1000ms cũ

// ---------- args ----------
function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2), nx = argv[i + 1];
      if (nx && !nx.startsWith('--')) { o[k] = nx; i++; } else o[k] = '1';
    } else o._.push(a);
  }
  return o;
}
function lines(file) {
  return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}
function pairs(file) { // "user:pass" -> {u,p}; dùng dấu : đầu tiên
  return lines(file).map(l => { const i = l.indexOf(':'); return { u: l.slice(0, i), p: l.slice(i + 1) }; }).filter(x => x.u && x.p);
}

// ---------- HTTP qua Oxylabs, không cần undici ----------
function dechunk(buf) {
  const out = []; let p = 0;
  while (p < buf.length) {
    const e = buf.indexOf('\r\n', p); if (e < 0) break;
    const n = parseInt(buf.slice(p, e).toString(), 16); if (!n) break;
    out.push(buf.slice(e + 2, e + 2 + n)); p = e + 2 + n + 2;
  }
  return Buffer.concat(out);
}
function parseResp(buf) {
  const i = buf.indexOf('\r\n\r\n'); if (i < 0) throw new Error('bad response');
  const head = buf.slice(0, i).toString('latin1').split('\r\n');
  const status = parseInt(head[0].split(' ')[1], 10) || 0;
  const h = {};
  for (const l of head.slice(1)) { const k = l.indexOf(':'); if (k > 0) h[l.slice(0, k).toLowerCase()] = l.slice(k + 1).trim(); }
  let body = buf.slice(i + 4);
  if (/chunked/i.test(h['transfer-encoding'] || '')) body = dechunk(body);
  return { status, headers: h, body: body.toString('utf8') };
}
function httpViaProxy(px, opt) {
  const { host = 'www.yelp.com', path: p = '/', method = 'GET', headers = {}, body = null, timeout = 45000 } = opt || {};
  return new Promise((resolve, reject) => {
    const auth = 'Basic ' + Buffer.from(px.u + ':' + px.p).toString('base64');
    let done = false;
    const fin = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const preq = http.request({ host: 'pr.oxylabs.io', port: 7777, method: 'CONNECT', path: host + ':443', agent: false, headers: { host: host + ':443', 'proxy-authorization': auth } });
    const timer = setTimeout(() => { preq.destroy(); fin(reject, new Error('proxy timeout')); }, timeout);
    preq.on('error', e => fin(reject, e));
    preq.end();
    preq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); return fin(reject, new Error('proxy ' + res.statusCode)); }
      const t = tls.connect({ socket, servername: host, ALPNProtocols: ['http/1.1'] });
      t.on('error', e => fin(reject, e));
      t.on('secureConnect', () => {
        const h = Object.assign({ host, connection: 'close', 'accept-encoding': 'identity' }, headers);
        if (body != null) h['content-length'] = Buffer.byteLength(body);
        t.write(`${method} ${p} HTTP/1.1\r\n` + Object.keys(h).map(k => `${k}: ${h[k]}`).join('\r\n') + '\r\n\r\n');
        if (body != null) t.write(body);
      });
      const chunks = [];
      t.on('data', d => chunks.push(d));
      t.on('end', () => { try { fin(resolve, parseResp(Buffer.concat(chunks))); } catch (e) { fin(reject, e); } });
    });
  });
}
const gqlHeaders = name => ({ 'content-type': 'application/json', 'x-apollo-operation-name': name, origin: 'https://www.yelp.com', referer: 'https://www.yelp.com/' });
// px = null -> đi thẳng, không proxy (chỉ dùng cho query public)
async function httpGet(px, opt) {
  if (px) return httpViaProxy(px, opt);
  const { host = 'www.yelp.com', path: p = '/', method = 'GET', headers = {}, body = null } = opt || {};
  const r = await fetch('https://' + host + p, { method, headers, body: body == null ? undefined : body });
  return { status: r.status, body: await r.text() };
}

// ---------- GraphQL thuần ----------
async function ipOf(px) {
  const r = await httpViaProxy(px, { host: 'ip.oxylabs.io', path: '/location' });
  try { return JSON.parse(r.body).ip; } catch (e) { return null; }
}
async function gate(px) {
  try {
    const r = await httpViaProxy(px, { path: '/login/' });
    const code = r ? String(r.status) : '000';
    const len = r && r.body ? r.body.length : 0;
    return { code, len, ok: code === '200' && len > 100000 };
  } catch (e) { return { code: '000', len: 0, ok: false, err: e.message }; }
}
async function resolveAlias(px, alias) {
  const body = JSON.stringify([{ operationName: 'NotRecommendedReviewsPageData', variables: { businessEncidOrAlias: alias, nrrFirst: 1, nrrAfter: null, removedFirst: 1, removedAfter: null }, extensions: { operationType: 'query', documentId: K.queryDoc } }]);
  let r;
  try { r = await httpGet(px, { method: 'POST', path: K.gql, body, headers: gqlHeaders('NotRecommendedReviewsPageData') }); }
  catch (e) { throw e; }
  const j = JSON.parse(r.body), b = j[0] && j[0].data && j[0].data.businessByEncidOrAlias;
  if (!b || !b.encid) throw new Error('resolve fail: ' + alias + ' :: ' + (r.body || '').slice(0, 200));
  return { encid: b.encid, alias: b.alias || alias, name: b.name || '' };
}
async function verifyAlias(px, alias, encids, delay) {
  if (delay) await sleep(delay * 1000);
  const body = JSON.stringify([{ operationName: 'NotRecommendedReviewsPageData', variables: { businessEncidOrAlias: alias, nrrFirst: 100, nrrAfter: null, removedFirst: 100, removedAfter: null }, extensions: { operationType: 'query', documentId: K.queryDoc } }]);
  const r = await httpGet(px, { method: 'POST', path: K.gql, body, headers: gqlHeaders('NotRecommendedReviewsPageData') });
  const j = JSON.parse(r.body), b = j[0] && j[0].data && j[0].data.businessByEncidOrAlias;
  if (!b) throw new Error('verify fail: ' + alias);
  const nr = new Set((b.notRecommendedReviews.edges || []).map(e => e.node.encid));
  const rm = new Set((b.adminRemovedReviews.edges || []).map(e => e.node.encid));
  return encids.map(e => ({ encid: e, state: rm.has(e) ? 'removed' : nr.has(e) ? 'filtered' : 'recommended' }));
}

// cache alias -> encid, dùng lại giữa các run
const CACHE = path.join(__dirname, '..', 'targets.json');
function cacheRead() { try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch (e) { return {}; } }
function cachePut(t) { try { const o = cacheRead(); o[t.alias] = t; if (t.encid) o[t.encid] = t; fs.writeFileSync(CACHE, JSON.stringify(o, null, 1)); } catch (e) {} }
async function resolveCached(px, alias) {
  const c = cacheRead()[alias];
  if (c && c.encid) return c;
  const t = await resolveAlias(null, alias).catch(() => resolveAlias(px, alias));
  cachePut(t); return t;
}
async function verifyCached(px, alias, encids, delay) {
  try { return await verifyAlias(null, alias, encids, delay); }
  catch (e) { return verifyAlias(px, alias, encids, delay); }
}

// ---------- Chrome/CDP ----------
function makeRelay(px) {
  const auth = 'Basic ' + Buffer.from(px.u + ':' + px.p).toString('base64');
  const s = http.createServer((q, rs) => {
    rs.on('error', () => {}); q.on('error', () => {});
    try {
      const u = new URL(q.url);
      const pr = http.request({ host: u.hostname, port: u.port || 80, method: q.method, path: u.pathname + u.search, headers: Object.assign({}, q.headers, { host: u.host }) }, r => { rs.writeHead(r.statusCode, r.headers); r.pipe(rs); });
      pr.on('error', () => rs.destroy()); q.pipe(pr);
    } catch (e) { rs.destroy(); }
  });
  s.on('connect', (req, cs) => {
    const sock = net.connect(7777, 'pr.oxylabs.io', () => sock.write('CONNECT ' + req.url + ' HTTP/1.1\r\nHost: ' + req.url + '\r\nProxy-Authorization: ' + auth + '\r\n\r\n'));
    let buf = Buffer.alloc(0);
    const on = d => {
      buf = Buffer.concat([buf, d]); const i = buf.indexOf('\r\n\r\n'); if (i < 0) return;
      sock.removeListener('data', on); const rest = buf.slice(i + 4);
      const m = buf.slice(0, i).toString().match(/^HTTP\/1\.[01]\s+(\d+)/);
      if (!m || parseInt(m[1], 10) !== 200) { try { cs.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (e) {} sock.destroy(); return; }
      cs.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (rest.length) cs.write(rest);
      sock.pipe(cs); cs.pipe(sock);
    };
    sock.on('data', on); sock.on('error', () => cs.destroy()); cs.on('error', () => sock.destroy());
  });
  return s;
}
const listen = (s, port) => new Promise(r => { const on = e => { s.removeListener('error', on); r(false); }; s.once('error', on); s.listen(port, '127.0.0.1', () => { s.removeListener('error', on); r(true); }); });

async function openBrowser(px, bid, rec, opts) {
  let relay = null, LP = 0;
  for (let k = 0; k < 15 && !relay; k++) { LP = 20000 + Math.floor(Math.random() * 18000); const s = makeRelay(px); if (await listen(s, LP)) relay = s; else try { s.close(); } catch (e) {} }
  if (!relay) return null;
  const CP = LP + 1, udd = path.join(os.tmpdir(), 'cy' + bid + '-' + now());
  const chrome = spawn(K.chrome, [
    '--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled',
    '--window-size=900,700', '--lang=en-US', '--user-data-dir=' + udd,
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
    '--blink-settings=imagesEnabled=false', '--disable-remote-fonts',
    '--proxy-server=http://127.0.0.1:' + LP, '--remote-debugging-port=' + CP, 'about:blank',
  ], { stdio: 'ignore' });
  let ws = null;
  for (let k = 0; k < 100 && !ws; k++) {
    await sleep(100);
    try { const v = await (await fetch('http://127.0.0.1:' + CP + '/json/version')).json(); ws = new WebSocket(v.webSocketDebuggerUrl); } catch (e) {}
  }
  if (!ws) { chrome.kill(); relay.close(); return null; }
  await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
  let id = 0; const pend = new Map();
  ws.addEventListener('message', e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const raw = (mth, p, sid) => new Promise(r => { const mid = ++id; pend.set(mid, r); ws.send(JSON.stringify({ id: mid, method: mth, params: p || {}, ...(sid ? { sessionId: sid } : {}) })); });
  let sid = null;
  for (let k = 0; k < 100 && !sid; k++) {
    await sleep(100);
    const t = await raw('Target.getTargets');
    const pg = t && t.result && t.result.targetInfos.find(x => x.type === 'page');
    if (pg) { const a = await raw('Target.attachToTarget', { targetId: pg.targetId, flatten: true }); sid = a && a.result && a.result.sessionId; }
  }
  if (!sid) { chrome.kill(); relay.close(); return null; }
  const S = (mth, p) => raw(mth, p, sid);
  const timers = new Set();
  const ev = exp => new Promise(res => {
    const mid = Math.floor(Math.random() * 1e9);
    const tm = setTimeout(() => { timers.delete(tm); ws.removeEventListener('message', h); res(null); }, 30000);
    timers.add(tm);
    const h = x => { try { const m = JSON.parse(x.data); if (m.id === mid) { clearTimeout(tm); timers.delete(tm); ws.removeEventListener('message', h); res(m.result && m.result.result ? m.result.result.value : null); } } catch (e) {} };
    ws.addEventListener('message', h);
    ws.send(JSON.stringify({ id: mid, method: 'Runtime.evaluate', params: { expression: exp, returnByValue: true, awaitPromise: true }, sessionId: sid }));
  });
  const wait = async (expr, pred, ms) => { const t0 = now(); while (now() - t0 < ms) { const s = await ev(expr); if (s) { let o; try { o = JSON.parse(s); } catch (e) {} if (o && pred(o)) return o; } await sleep(POLL); } return null; };
  const close = () => {
    for (const t of timers) clearTimeout(t); timers.clear();
    try { ws.close(); } catch (e) {}
    try { spawn('taskkill', ['/PID', String(chrome.pid), '/T', '/F'], { stdio: 'ignore' }); } catch (e) { try { chrome.kill(); } catch (e2) {} }
    try { relay.close(); } catch (e) {}
    setTimeout(() => { try { fs.rmSync(udd, { recursive: true, force: true }); } catch (e) {} }, 300);
  };
  await S('Page.enable'); await S('Network.enable'); await S('Emulation.setFocusEmulationEnabled', { enabled: true });
  if (opts && opts.block === true) {
    await S('Network.setBlockedURLs', { urls: ['*googletagmanager.com/*', '*google-analytics.com/*', '*doubleclick.net/*', '*hotjar.com/*', '*facebook.net/*', '*bat.bing.com/*', '*sentry.io/*', '*newrelic.com/*', '*nr-data.net/*', '*segment.io/*', '*segment.com/*', '*amplitude.com/*', '*optimizely.com/*', '*tiktok.com/*', '*adsrvr.org/*', '*googleadservices.com/*', '*googlesyndication.com/*'] }).catch(() => {});
  }
  return { ev, S, wait, close, udd };
}

const WIDGET = `(function(){if(!window.hcaptcha)return 0;var c=document.querySelector('[data-hcaptcha-widget-id]');if(c){window.__wid=c.getAttribute('data-hcaptcha-widget-id');return 1;}var n=document.getElementById('__f');if(n)n.remove();var d=document.createElement('div');d.id='__f';document.body.appendChild(d);window.__tok='';window.__wid=hcaptcha.render(d,{sitekey:'${K.sitekey}',size:'invisible',callback:function(t){window.__tok=t;}});return 1;})()`;
const RESET = `(function(){try{if(window.__wid)hcaptcha.reset(window.__wid);}catch(e){}var n=document.getElementById('__f');if(n)n.remove();var d=document.createElement('div');d.id='__f';document.body.appendChild(d);window.__tok='';window.__wid=hcaptcha.render(d,{sitekey:'${K.sitekey}',size:'invisible',callback:function(t){window.__tok=t;}});return 1;})()`;
const EXEC = `new Promise(function(res){window.__tok='';try{hcaptcha.execute(window.__wid);}catch(e){res('');return;}var n=0;var iv=setInterval(function(){n++;if(window.__tok){clearInterval(iv);res(window.__tok);}else if(n>120){clearInterval(iv);res('');}},100);})`;
const INJECT_HC = `(function(){if(window.hcaptcha)return 1;var s=document.createElement('script');s.src='https://js.hcaptcha.com/1/api.js?render=explicit&recaptchacompat=on';s.async=true;s.defer=true;document.head.appendChild(s);return 1;})()`;
const CSRF_EXPR = `(function(){var x=document.querySelector('#ajax-login input[name=csrftok]');return x?x.value:'';})()`;

async function ensureHcaptcha(sess) {
  if (await sess.ev('!!window.hcaptcha')) return true;
  await sess.ev(INJECT_HC);
  return !!(await sess.wait(`JSON.stringify({h:!!window.hcaptcha})`, o => o.h, 12000));
}

async function mint(sess) {
  for (let a = 0; a < 2; a++) {
    if (a) { await sess.ev(RESET); await sleep(600); }
    const t = await sess.ev(EXEC);
    if (t) return t;
  }
  return '';
}

// ---------- run ----------
function chunk(arr, n) { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; }

async function processChunk(ctx, jobs, px, bid) {
  const rec = ctx.rec, out = [];
  const g0 = now();
  const ipP = ipOf(px).catch(() => null);
  const gP = gate(px).catch(() => null);
  const b0 = now();
  const sP = openBrowser(px, bid, rec, ctx);        // chạy song song với gate
  const [g, sess] = await Promise.all([gP, sP]);
  rec({ ev: 'gate', bid, code: g && g.code, len: g && g.len, err: g && g.err, ms: now() - g0 });
  rec({ ev: 'browser', bid, ms: now() - b0 });
  if (!g || !g.ok || !sess) { if (sess) sess.close(); return { ok: false, out, why: !sess ? 'cdp' : 'gate' }; }
  ipP.then(ip => { ctx.ipByBid[bid] = { ip, cred: px.u }; rec({ ev: 'ip', bid, ip }); });

  const t0 = now();
  try {
    await sess.S('Page.navigate', { url: 'https://www.yelp.com/login/' });
    const dd = await sess.wait(`JSON.stringify({l:document.documentElement.outerHTML.length,t:document.title})`, o => o.l > 200000 && /Log In/i.test(o.t || ''), 25000);
    rec({ ev: 'ddok', bid, ms: now() - t0, ok: !!dd });
    if (!dd) return { ok: false, out, why: 'dd' };
    const hy0 = now();
    const form = await sess.wait(`JSON.stringify({c:!!document.querySelector('#ajax-login input[name=csrftok]')})`, o => o.c, 30000);
    rec({ ev: 'form', bid, ms: now() - hy0, ok: !!form });
    const hc = await sess.wait(`JSON.stringify({h:!!window.hcaptcha})`, o => o.h, 15000);
    rec({ ev: 'hcaptcha', bid, ms: now() - hy0, ok: !!hc });
    if (!form || !hc) return { ok: false, out, why: 'hydrate' };
    await sess.ev(WIDGET);

    let tokP = mint(sess), empty = 0;
    for (const j of jobs) {
      if (!(await ensureHcaptcha(sess))) { rec({ ev: 'abort', bid, why: 'hcaptcha' }); break; }
      const tok = tokP ? await tokP : await mint(sess); tokP = null;
      rec({ ev: 'mint', bid, job: j.key, len: String(tok || '').length });
      if (!tok) { if (++empty >= 2) { rec({ ev: 'abort', bid, why: 'token' }); break; } continue; } empty = 0;

      const csrf = await sess.ev(`(function(){var x=document.querySelector('#ajax-login input[name=csrftok]');return x?x.value:'';})()`);
      const lt = now();
      const raw = await sess.ev(`(async function(){var b=new URLSearchParams();b.set('csrftok',${JSON.stringify(csrf)});b.set('email',${JSON.stringify(j.email)});b.set('password',${JSON.stringify(j.pass)});b.set('hcaptcha_response',${JSON.stringify(tok)});var r=await fetch('${K.loginPath}',{method:'POST',credentials:'include',headers:{'content-type':'application/x-www-form-urlencoded','x-requested-with':'XMLHttpRequest'},body:b.toString()});return JSON.stringify({s:r.status,b:(await r.text()).slice(0,400)});})()`);
      let lg = {}; try { lg = JSON.parse(raw || '{}'); } catch (e) {}
      let js = null; try { js = JSON.parse(lg.b); } catch (e) {}
      const okLogin = !!(js && js.success === true);
      const txt = (js && (js.errors || []).join(' ')) || lg.b || '';
      rec({ ev: 'login', bid, job: j.key, email: j.email, ms: now() - lt, status: lg.s, success: okLogin, body: (lg.b || '').slice(0, 140) });
      if (lg.s === 403 || lg.s === 429) { rec({ ev: 'ip_block', bid, status: lg.s }); return { ok: false, out, why: 'block' }; }
      if (!okLogin) {
        const state = /confirm it's really you|login link|magic link/i.test(txt) ? 'needs_email' : 'login_fail';
        out.push({ ...j, ev: state, status: lg.s, body: (lg.b || '').slice(0, 200), attempts: j.attempts || 0 });
        continue;
      }
      // session cookie phải có trước khi create
      const ck = await sess.S('Network.getCookies', { urls: ['https://www.yelp.com/'] });
      const hasZss = ((ck && ck.result && ck.result.cookies) || []).some(c => c.name === 'zss' && c.value);
      if (!hasZss) { out.push({ ...j, ev: 'no_zss', attempts: j.attempts || 0 }); continue; }

      tokP = mint(sess);                       // pre-mint cho account kế tiếp
      const ct = now();
      const cr = await sess.ev(`(async function(){var body=[{operationName:'CreateReview',variables:{input:{businessEncid:${JSON.stringify(j.biz)},rating:${j.rating || 5},comment:${JSON.stringify(j.text)},reviewOrigin:'biz-details-war-button'}},extensions:{operationType:'mutation',documentId:'${K.createDoc}'}}];var r=await fetch('${K.gql}',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-apollo-operation-name':'CreateReview'},body:JSON.stringify(body)});return JSON.stringify({s:r.status,b:(await r.text()).slice(0,700)});})()`);
      let o = {}, node = null;
      try { o = JSON.parse(cr); node = JSON.parse(o.b)[0].data.createReview; } catch (e) {}
      if (o.s === 403 || o.s === 429) { rec({ ev: 'ip_block', bid, status: o.s }); return { ok: false, out, why: 'block' }; }
      const code = node && node.code, encid = node && node.review && node.review.encid;
      const evName = encid ? 'created' : (/UNCONFIRMED|FORBIDDEN/.test(code || '') ? 'needs_email' : 'create_error');
      const row = { ...j, ev: evName, ms: now() - ct, status: o.s || 0, code: code || null, encid: encid || null, raw: encid ? null : (cr || '').slice(0, 240) };
      rec({ ev: evName, bid, job: j.key, alias: j.alias, email: j.email, ms: row.ms, status: row.status, code: row.code, encid: row.encid, raw: row.raw });
      out.push(row);
    }
  } finally { const c0 = now(); sess.close(); rec({ ev: 'closed', bid, ms: now() - c0 }); }
  return { ok: true, out };
}

async function runPass(ctx, jobs, proxies, startBid, tag) {
  const rec = ctx.rec, rows = [];
  const chunks = chunk(jobs, ctx.perIp);
  let next = 0, pi = 0;
  const worker = async () => {
    while (true) {
      const ci = next++; if (ci >= chunks.length) return;
      let pending = chunks[ci].slice(), got = [];
      for (let attempt = 0; attempt < 3 && pending.length; attempt++) {
        const base = proxies[pi++ % proxies.length];
        // sessid bắt buộc: token mint ở IP nào thì POST/create phải ở đúng IP đó
        const sid = Math.random().toString(16).slice(2, 10);
        const px = { u: base.u + '-sessid-' + sid + '-sesstime-' + (ctx.sessTime || 1800), p: base.p };
        const bid = startBid + ci;
        rec({ ev: 'chunk', tag, bid, n: pending.length, try: attempt + 1, proxy: px.u });
        const r = await processChunk(ctx, pending, px, bid).catch(e => ({ ok: false, out: [], why: 'crash:' + e.message }));
        got.push(...r.out);
        const done = new Set(got.map(x => x.key));
        pending = pending.filter(j => !done.has(j.key));
        if (!r.ok) rec({ ev: 'chunk_fail', tag, bid, why: r.why, left: pending.length });
      }
      rows.push(...got);
    }
  };
  await Promise.all(Array.from({ length: Math.min(ctx.workers, chunks.length || 1) }, worker));
  return rows;
}

async function main() {
  const A = parseArgs(process.argv.slice(2));
  const cmd = A._[0] || 'run';
  const root = A.root ? path.resolve(A.root) : path.join(__dirname, '..', 'runs', 'y' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14));
  fs.mkdirSync(root, { recursive: true });
  const results = path.join(root, 'results.jsonl');
  fs.writeFileSync(results, '');
  const T0 = now();
  const rec = o => { const s = JSON.stringify({ t: now() - T0, ...o }); fs.appendFileSync(results, s + '\n'); console.log(s); };

  const proxies = pairs(A.proxies ? path.resolve(A.proxies) : path.join(__dirname, '..', 'proxies.txt'));
  if (!proxies.length) throw new Error('thiếu --proxies (mỗi dòng user:pass)');

  if (cmd === 'resolve') {
    const alias = A.alias || (A.url || '').match(/\/biz\/([A-Za-z0-9_-]+)/)?.[1];
    if (!alias) throw new Error('cần --alias hoặc --url');
    const t = await resolveCached(proxies[0], alias);
    console.log(JSON.stringify(t)); return;
  }
  if (cmd === 'verify') {
    const alias = A.alias || (A.url || '').match(/\/biz\/([A-Za-z0-9_-]+)/)?.[1];
    const encids = String(A.encids || A.encid || '').split(',').filter(Boolean);
    const v = await verifyCached(proxies[0], alias, encids, parseInt(A.delay || '0', 10));
    for (const x of v) rec({ ev: 'verify', alias, ...x });
    return;
  }
  if (cmd === 'probe') {
    const base = proxies[0], sid = Math.random().toString(16).slice(2, 10);
    const px = { u: base.u + '-sessid-' + sid + '-sesstime-600', p: base.p };
    const g = await gate(px); rec({ ev: 'gate', ...g });
    const sess = await openBrowser(px, 1, rec, { block: !A['no-block'] });
    if (!sess) throw new Error('không mở được Chrome');
    try {
      const t0 = now();
      await sess.S('Page.navigate', { url: 'https://www.yelp.com/login/' });
      const marks = {}; let last = 0;
      for (let i = 0; i < 400; i++) {
        const s = await sess.ev(`JSON.stringify({l:document.documentElement.outerHTML.length,t:document.title,f:!!document.getElementById('ajax-login'),h:!!window.hcaptcha,c:!!document.querySelector('#ajax-login input[name=csrftok]')})`);
        let o = {}; try { o = JSON.parse(s); } catch (e) {}
        for (const [k, v] of Object.entries({ login: /Log In/i.test(o.t || ''), len200: o.l > 200000, len250: o.l > 250000, hcaptcha: !!o.h, form: !!o.f, csrf: !!o.c })) if (v && !marks[k]) { marks[k] = now() - t0; rec({ ev: 'mark', k, ms: marks[k] }); }
        last = now() - t0;
        if (marks.csrf && marks.hcaptcha && marks.len250) break;
        await sleep(100);
      }
      rec({ ev: 'probe_done', ms: last, marks }); const rd = await sess.wait(`JSON.stringify({r:document.readyState})`, o => o.r === 'complete', 20000); rec({ ev: 'ready', ms: now() - t0, ok: !!rd });
      await sess.ev(WIDGET);
      const tk = await sess.ev(EXEC);
      rec({ ev: 'mint', ms: now() - t0, len: String(tk || '').length });
    } finally { sess.close(); }
    return;
  }

  // ---- run ----
  try { for (const d of fs.readdirSync(os.tmpdir())) { if (/^(cy\d+-|cdp-)/.test(d)) { const p = path.join(os.tmpdir(), d); if (now() - fs.statSync(p).mtimeMs > 600000) fs.rmSync(p, { recursive: true, force: true }); } } } catch (e) {}
  const t0 = now();
  const url = A.url || '';
  const alias = A.alias || (url.match(/\/biz\/([A-Za-z0-9_-]+)/) || [])[1];
  if (!alias) throw new Error('cần --url /biz/<alias> hoặc --alias');
  const accounts = pairs(A.accounts ? path.resolve(A.accounts) : path.join(__dirname, '..', 'hits.txt'));
  if (!accounts.length) throw new Error('thiếu --accounts');

  const target = await resolveCached(proxies[0], alias);
  rec({ ev: 'target', alias: target.alias, encid: target.encid, name: target.name });

  let texts = [];
  if (A.text) { const n = parseInt(A.need || '1', 10); for (let i = 0; i < n; i++) texts.push({ alias: target.alias, rating: parseInt(A.rating || '5', 10), text: A.text }); }
  else {
    const f = path.resolve(A.texts || path.join(__dirname, '..', 'reviews.jsonl'));
    texts = lines(f).map(l => JSON.parse(l)).filter(x => (x.alias || x.target) === target.alias);
  }
  if (!texts.length) throw new Error('không có nội dung review cho ' + target.alias);

  const jobs = texts.map((t, i) => {
    const a = accounts[i % accounts.length];
    return { key: `${target.alias}#${i}#${a.u}`, alias: target.alias, biz: target.encid, rating: t.rating || 5, text: t.text, email: a.u, pass: a.p, attempts: 0 };
  });
  rec({ ev: 'jobs', n: jobs.length, accounts: new Set(jobs.map(j => j.email)).size });

  const ctx = {
    rec, perIp: parseInt(A['per-ip'] || '6', 10), workers: parseInt(A.workers || '1', 10), ip: null, ipByBid: {},
  };
  let rows = await runPass(ctx, jobs, proxies, 0, 'p1');

  // retry magic-link 1 lần trên IP khác
  const retries = parseInt(A.retries == null ? '1' : A.retries, 10);
  for (let r = 0; r < retries; r++) {
    const need = rows.filter(x => x.ev === 'needs_email' && (x.attempts || 0) <= r);
    if (!need.length) break;
    rec({ ev: 'retry_pass', n: need.length });
    const again = need.map(x => ({ ...x, attempts: (x.attempts || 0) + 1 }));
    const got = await runPass(ctx, again, proxies, 100 * (r + 1), 'r' + (r + 1));
    for (const g of got) { const i = rows.findIndex(x => x.key === g.key); if (i >= 0) rows[i] = g; else rows.push(g); }
  }

  // verify bằng HTTP thuần
  const created = rows.filter(x => x.ev === 'created' && x.encid);
  const vrows = [];
  if (created.length) {
    const delay = parseInt(A['verify-delay'] || '0', 10);
    for (const [al, list] of Object.entries(created.reduce((m, x) => ((m[x.alias] = m[x.alias] || []).push(x.encid), m), {}))) {
      try {
        const v = await verifyCached(proxies[0], al, list, delay);
        for (const x of v) { const row = created.find(c => c.encid === x.encid); vrows.push({ ...x, alias: al, email: row && row.email }); rec({ ev: 'verify', alias: al, ...x, email: row && row.email }); }
      } catch (e) { rec({ ev: 'verify_error', alias: al, err: e.message }); }
    }
    fs.writeFileSync(path.join(root, 'verify.jsonl'), vrows.map(x => JSON.stringify(x)).join('\n') + (vrows.length ? '\n' : ''));
  }

  const count = (f) => rows.filter(f).length;
  const report = {
    alias: target.alias, encid: target.encid, name: target.name,
    total: jobs.length, created: count(x => x.ev === 'created'),
    already: count(x => x.code === 'CANNOT_CREATE_REVIEW_UPDATE'),
    needs_email: count(x => x.ev === 'needs_email'), failed: count(x => (x.ev === 'login_fail' || x.ev === 'create_error' || x.ev === 'no_zss') && x.code !== 'CANNOT_CREATE_REVIEW_UPDATE'),
    verified: vrows.length, recommended: vrows.filter(x => x.state === 'recommended').length,
    filtered: vrows.filter(x => x.state === 'filtered').length, removed: vrows.filter(x => x.state === 'removed').length,
    wall_s: Math.round((now() - t0) / 1000), results, ips: ctx.ipByBid,
  };
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
  console.log('REPORT ' + JSON.stringify(report));
  const missing = jobs.length - rows.length;
  if (missing > 0) process.exitCode = 2;
}
main().catch(e => { console.error('FATAL ' + e.message); process.exit(1); });
