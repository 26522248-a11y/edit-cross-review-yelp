#!/usr/bin/env node
/**
 * OTP -> zss helper (sanitized).
 *
 * Required env:
 *   YELP_EMAIL     owned consumer email
 *   MAILTM_TOKEN   mail.tm bearer token for that inbox
 * Optional:
 *   PROXY          HTTP proxy, e.g. http://user:pass@host:port
 *   MAILTM_API     default https://api.mail.tm
 *
 * Writes the 30-char auth token to ./zss.txt (treat as a secret).
 *
 * Notes:
 * - SendOtpByEmail and LoginByOtp MUST share the same cookie jar (otp_jar.txt).
 * - Wrong OTP attempts kill the code; do not retry blindly.
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const EMAIL = process.env.YELP_EMAIL;
const MAILTOKEN = process.env.MAILTM_TOKEN;
const PROXY = process.env.PROXY || '';
const MAILTM_API = process.env.MAILTM_API || 'https://api.mail.tm';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const SEND_DOC = '4b5a60fb9e86c4ada8fbfa47d0c7bbd43328733b03cc67ac90574ba19e505208';
const LOGIN_DOC = '23bb4741f61d30c8a4717d80dd2d914562e63e5ccd179699e1d61b1185fd9acc';

if (!EMAIL || !MAILTOKEN) {
  console.error('Set YELP_EMAIL and MAILTM_TOKEN');
  process.exit(2);
}

function curl(args) {
  const base = ['-s', '--max-time', '45'];
  if (PROXY) base.push('--proxy', PROXY);
  return execFileSync('curl.exe', base.concat(args), { encoding: 'utf8' });
}

function gql(op, doc, variables) {
  const body = [{
    operationName: op,
    variables,
    extensions: { operationType: 'mutation', documentId: doc },
  }];
  fs.writeFileSync('tmp_otp_body.json', JSON.stringify(body));
  const out = curl([
    '-c', 'otp_jar.txt', '-b', 'otp_jar.txt',
    'https://www.yelp.com/gql/batch',
    '-H', 'content-type: application/json',
    '-H', 'origin: https://www.yelp.com',
    '-H', 'referer: https://www.yelp.com/login',
    '-H', 'user-agent: ' + UA,
    '-H', 'x-apollo-operation-name: ' + op,
    '--data-binary', '@tmp_otp_body.json',
  ]);
  try { return JSON.parse(out); } catch { return { raw: out }; }
}

async function mail(path) {
  const r = await fetch(MAILTM_API + path, {
    headers: { authorization: 'Bearer ' + MAILTOKEN, accept: 'application/ld+json' },
  });
  return r.json();
}

function extractCode(text) {
  const m = (text || '').match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

(async () => {
  console.log('SEND', JSON.stringify(gql('SendOtpByEmail', SEND_DOC, { email: EMAIL, flow: 'login' })).slice(0, 300));

  let code = null;
  const started = Date.now();
  while (Date.now() - started < 120000) {
    await new Promise(r => setTimeout(r, 6000));
    const list = await mail('/messages?page=1');
    for (const m of (list['hydra:member'] || [])) {
      const subj = (m.subject || '').toLowerCase();
      if (!subj.includes('yelp') && !subj.includes('log in')) continue;
      const full = await mail('/messages/' + m.id);
      const blob = (full.text || '') + ' ' + ((full.html || []).join(' '));
      code = extractCode(blob);
      if (code) break;
    }
    if (code) break;
  }
  if (!code) throw new Error('No 6-digit code found');

  const login = gql('LoginByOtp', LOGIN_DOC, { email: EMAIL, code, flow: 'login' });
  const item = Array.isArray(login) ? login[0] : login;
  const token = item?.data?.loginByOTP?.authToken;
  if (!token) {
    console.error('LOGIN', JSON.stringify(item).slice(0, 500));
    process.exit(1);
  }
  fs.writeFileSync('zss.txt', token);
  console.log('OK zss length', token.length, '-> ./zss.txt');
})();
