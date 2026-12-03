# Session Pipelines â€” 2026-12-03

> Reproducible session acquisition for Yelp research. No cookies, tokens, passwords, or proxy credentials in this file.
> Use owned accounts/assets only. Restore state after tests.

This document complements `docs/runbook-2026-12-03.md`; it expands the exact session flows and pitfalls.

---

## 1. Consumer web session: `zss` via OTP

### 1.1 Why this path

- `www.yelp.com/gql/batch` is not DataDome-gated for JSON GraphQL in the tested setup.
- Yelp's passwordless email OTP returns a `ConsumerSession.authToken` that is accepted as the `zss` cookie on `.yelp.com`.
- No browser, no Captcha needed for this flow in the tested runs.

### 1.2 Exact steps

1. **Prepare an owned mail.tm inbox.**
   - Existing local files: `mailtm_addr.txt` + `mailtm_yelp098_token.txt` (inbox A), `mailtm2_addr.txt` + `mailtm2_token.txt` (inbox B), `mailtm_b_*` (spare).
   - If expired, create a new account: `GET https://api.mail.tm/domains`, `POST /accounts`, `POST /token`.

2. **Send OTP** on `https://www.yelp.com/gql/batch`:
   - operation `SendOtpByEmail`
   - documentId `4b5a60fb9e86c4ada8fbfa47d0c7bbd43328733b03cc67ac90574ba19e505208`
   - variables `{"email":"<owned inbox>","flow":"login"}`

3. **Poll the inbox** (direct; not through the target proxy):
   - `GET https://api.mail.tm/messages?page=1` with `Authorization: Bearer <mailtm token>`.
   - Subject: â€œLog in to Yelpâ€; body contains a 6-digit code.
   - Code is valid ~15 minutes; wrong attempts kill it after ~3â€“4 tries.

4. **Login** on the same endpoint:
   - operation `LoginByOtp`
   - documentId `23bb4741f61d30c8a4717d80dd2d914562e63e5ccd179699e1d61b1185fd9acc`
   - variables `{"email":"<same inbox>","code":"<6 digits>","flow":"login"}`
   - response: `data.loginByOTP.authToken` (30 chars).

5. **Save and verify:**
   - write the token to `tmp_zss.txt` (local secret).
   - `zss=<token>` cookie on `.yelp.com`.
   - verify with `GetProfileOverviewAlertData`
     documentId `0dfbabd1953ca07062ffd57a11b75318967207cb0d2ecbf45a52ce2b878bfefa`;
     expect `loggedInUser.encid` and `primaryEmail`.

### 1.3 Critical pitfall: same cookie jar

`SendOtpByEmail` and `LoginByOtp` must share the same curl cookie jar:

```powershell
curl.exe -s -c tmp_jar.txt -b tmp_jar.txt ...  # send
curl.exe -s -c tmp_jar.txt -b tmp_jar.txt ...  # login
```

Without the jar, a correct code can return `ConsumerSessionError / INVALID_TOKEN`.
This was the main cause of earlier failed OTP attempts.

### 1.4 Request template

Write the body to a file; do not inline JSON through PowerShell:

```js
// make_otp_body.js
const fs = require('fs');
const [email, code] = [process.env.YELP_EMAIL, process.env.YELP_CODE];
fs.writeFileSync('tmp_body.json', JSON.stringify([{
  operationName: 'LoginByOtp',
  variables: { email, code, flow: 'login' },
  extensions: {
    operationType: 'mutation',
    documentId: '23bb4741f61d30c8a4717d80dd2d914562e63e5ccd179699e1d61b1185fd9acc'
  }
}]));
```

```powershell
node make_otp_body.js
curl.exe -s -c tmp_jar.txt -b tmp_jar.txt --proxy $PROXY `
  "https://www.yelp.com/gql/batch" `
  -H "content-type: application/json" `
  -H "origin: https://www.yelp.com" `
  -H "referer: https://www.yelp.com/login" `
  -H "user-agent: Mozilla/5.0 ..." `
  -H "x-apollo-operation-name: LoginByOtp" `
  --data-binary "@tmp_body.json"
```

### 1.5 What does not work

- Auth headers alone (`x-consumer-auth-token`, `Authorization: Bearer`) do not authenticate `www` without the cookie.
- Mobile/magic `authToken` is **not** a web `zss`; do not retry it as `zss`.
- OTP pair on the biz endpoint returns `VALIDATION_ERROR`; it does not create a biz session.

---

## 2. Magic link

- `CreateMagicLinkLoginEmail` documentId `0f4a8fb292a7eff0974d13b46daf2dba470dfd010997fba8fad39c23d8871f41`
  variables `{email, visibleHcaptchaResponse:null, redirectUrl:null}`.
- On `www` `LoginByMagicLink` -> `ConsumerSessionError / NON_MOBILE_CLIENT`.
- On `graphql-mobile-api.yelp.com/gql/mobile` with exact mobile headers it returns a 30-char `ConsumerSession.authToken`.
- That token does **not** work as `zss` and mobile GraphQL remains 403 (`SESSION_TOKEN_2` is a different token).
- `redirectUrl` is normalized to `https://www.yelp.com/<path>`; external hosts are stripped. `X-Forwarded-Host` is ignored for magic/reset emails. Closed as an ATO vector.

---

## 3. Fresh biz session via invite (owned business)

### 3.1 Preconditions

- An **owned** business and a pending invite sent to an owned inbox.
- GPM Login Global with Firefox, or a visible browser that can solve DataDome/hCaptcha manually.
- The invite token is single-use and expires; a used/expired token renders
  `{"code":"BAD_REQUEST","field":"general_error","message":"Oops, something went wrong..."}` as raw JSON.

### 3.2 Steps that worked

1. **Open the invite URL** in GPM Firefox:
   `https://biz.yelp.com/signup/from_invite/<token>`
   The email is prefilled and locked to the invitee address.
2. **Fill** first name, last name, password.
3. **Solve DataDome slider / hCaptcha manually** and click Continue.
4. On the biz dashboard, click **Resend email** in the â€œVerify your emailâ€ banner.
5. Poll the owned inbox for subject **â€œConfirm your email address on Yelpâ€**.
6. Extract the confirmation link:
   `https://biz.yelp.com/login/passwordless/redirect/<MLA...>?return_url=...`
   Open it in the **same** GPM Firefox. The banner disappears.
7. Extract cookies from the GPM Firefox profile (see Â§4).
8. Verify:
   - `GetLoggedInBizAccountInfo` documentId `28d1ebdc0773adbe302a31994a92a782a1a49aea790a72b9696b8e5ac607f5f5`
   - `GetFreshLoginSessionStatus` documentId `8cfccbf23509c6d02157dbef7d8413bd48fa36c12496b73476a5dc8c4f0099dd`
   - expect `loggedInBizUser.encid`, role `OWNER`, `hasFreshLoginSession:true`.

### 3.3 What the fresh account can and cannot do

- Can: read/act on the **owned** business dashboard, update own account info, read own org/users, own business settings.
- Cannot (tested): invite users, edit managed roles, edit another biz user, add a foreign business.
  Errors: `NOT_ALLOWED` â€œBiz user is not a pseudo adminâ€, `NOT_A_MEMBER`, `managedBizUser:null`.
- `isPseudoAdmin:false` for the invited OWNER; only the original/pseudo-admin owner can manage users.

### 3.4 Cookie extraction

GPM Firefox process command line gives the profile path:

```powershell
Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'firefox' } |
  Select-Object ProcessId,CommandLine | Format-List
# -profile <gpm-profile-root>\<profile-id>
```

Copy the DB while Firefox may be running:

```powershell
$src = "<gpm-profile-root>\<profile-id>"
$dst = "<workspace>\gpm_cookies_copy"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "$src\cookies.sqlite*" $dst -Force
```

Query with Node 24:

```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('gpm_cookies_copy/cookies.sqlite');
for (const r of db.prepare(
  "SELECT name,value,host,path,expiry,isHttpOnly,isSecure FROM moz_cookies WHERE host LIKE '%yelp%'"
).all()) {
  console.log(r.host, r.name, String(r.value).slice(0, 60), String(r.value).length);
}
db.close();
```

Needed cookies:

| Cookie | Domain | Purpose |
|---|---|---|
| `biz_session` | `.biz.yelp.com` | biz authentication |
| `biz_owner` | `.yelp.com` | biz owner context |
| `bse` | `.yelp.com` | session metadata |
| `bui` | `.yelp.com` | biz user info |

Save a local state file (secret; do not commit).

---

## 4. GPM / DataDome operation

### 4.1 GPM MCP commands

```powershell
$env:GPM_ARGS='{"page":1,"page_size":50}'; node gpm.js list_profiles
$env:GPM_ARGS='{"id":"<profile-id>","remote_debugging_port":9223,"skip_proxy_check":true}'; node gpm.js start_profile
$env:GPM_ARGS='{"id":"<profile-id>"}'; node gpm.js stop_profile
```

Create profile notes:

- `startup_urls` must be a **string**, not an array.
- `browser_version` must match an installed core; Chrome 155 core may be installed as `155.0.8059.85` but the API rejected it (`NoMatch`). The existing Firefox 154.0.2 profile works.
- `skip_proxy_check:true` can launch the browser **without** applying the proxy (observed direct VN IP). `skip_proxy_check:false` returned `ProxyCheckFailed` for the supplied HTTP proxy. Always verify egress with `ipinfo.io` before trusting a session.
- Firefox has no CDP websocket (`websocket_debugging_url` empty); use `agent-desktop` or read the cookie DB.

### 4.2 Driving GPM Firefox with agent-desktop

```powershell
agent-desktop list-windows
agent-desktop find --app firefox.exe --name "Search with Google or enter address"
agent-desktop set-value '@<ref>' 'https://biz.yelp.com/signup/from_invite/<token>'
agent-desktop find --app firefox.exe --name "Go to the address in the Location Bar"
agent-desktop click '@<ref>'
```

- Quote refs in PowerShell: `'@s1abc:e3'`.
- Refs expire after UI changes; re-run `find`/`snapshot`.
- `press --app` fails if Firefox is not foreground; use semantic clicks instead of trying to force focus.
- For form fields: `find --name "First name"`, then `set-value @ref 'Test'`.

### 4.3 DataDome/hCaptcha

- DataDome slider: manual solve in a visible GPM Firefox window. Automated Playwright dragging can pass the slider but often ends in â€œYou have been blockedâ€; stop after 1â€“2 attempts.
- hCaptcha: keep the browser open for the user; the form/reset state stays in the page.
- If blocked: change profile/IP; do not loop requests. DataDome is risk-based and IP/browser-fingerprint sensitive.
- The supplied HTTP proxy works for curl but GPM may ignore/refuse it; do not assume the browser is proxied.

---

## 5. Verification commands

```powershell
# consumer
GetProfileOverviewAlertData 0dfbabd...
# biz identity
GetLoggedInBizAccountInfo 28d1ebd...
# freshness
GetFreshLoginSessionStatus 8cfccbf...
# own associated businesses
GetAssociatedBusinesses 941e613...
```

Expected fresh biz result:

```json
{"loggedInBizUser":{"encid":"n9JWjKU6_kIR2sJH68c8Mg","consumerFacingRole":"OWNER","private":{"hasFreshLoginSession":true}}}
```

---

## 6. Session troubleshooting

| Symptom | Fix |
|---|---|
| `INVALID_TOKEN` on `LoginByOtp` | Same cookie jar, correct `flow`, fresh code, no repeated wrong tries |
| `loggedInUser:null` with token | Token is not a web `zss` (mobile/magic) or expired |
| Biz GraphQL null user | Expired `biz_session`, wrong domain, or session/IP mismatch |
| `NOT_ALLOWED` â€œnot a pseudo adminâ€ | Invited OWNER lacks pseudo-admin; cannot invite/role-edit without a pseudo-admin |
| GPM `BrowserNotFound` / `NoMatch` | Browser core/version not installed; use Firefox 154.0.2 or matching core |
| GPM proxy not applied | Verify egress; `skip_proxy_check` may launch direct; `false` can fail |
| `agent-desktop press` not foreground | Use semantic `click` on â€œGo to the address in the Location Barâ€ after `set-value` |
| Firefox cookies locked | Copy `cookies.sqlite`, `-shm`, `-wal` to a writable folder and query with `node:sqlite` |

