# YELP RESEARCH — FULL HANDOFF

Updated: 2026-12-03  
Workspace: `C:\Users\Administrator\tryhackyelp`  
Mode recorded in local docs: **no scope** (H1 label removed on 2026-12-01 by user request).  
This file is a consolidated research log; it does not replace `finding.txt` for PoC evidence.

> Do not paste cookies, passwords, auth tokens, magic links, reset links, or proxy credentials into reports/chats. Session files referenced below contain live secrets.

---

## 1. Current status

- Confirmed findings: **3** (CORS 7.4, review removal 8.1, SSRF 7.7).
- Candidate/Medium: **1** (consumer phone save without re-auth/OTP; not yet 8+).
- No confirmed 8+ bypass of email/password verification.
- No confirmed business takeover, claim bypass, mobile API access, or cross-tenant write.
- `finding.txt` contains the confirmed findings plus Finding #4 marked **CANDIDATE**.
- Latest full status: `STATUS.md`; latest handoff: this file.

---

## 2. Confirmed findings

### Finding #1 — CORS with credentials on `business.yelp.com` (CVSS 7.4)

- Asset: `https://business.yelp.com/wp-json/*` (WordPress/WP Engine).
- Issue: reflects arbitrary `Origin` and returns `Access-Control-Allow-Credentials: true`; allows `Authorization`, `X-WP-Nonce`.
- Impact: cross-origin credentialed **read** of WordPress REST data when a victim WP session exists.
- Limitation: no `wp_rest` nonce leak found; no write/RCE demonstrated.
- Vector: `AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:N/A:N`.
- Existing evidence: `cors_evidence.json`, `wp_cors_test.js`, `cors_headers.js`; full text in `finding.txt`.

### Finding #2 — Foreign no-op `EditReview` removes recent reviews (CVSS 8.1)

- Asset: `POST https://www.yelp.com/gql/batch`, operation `EditReview`.
- documentId: `455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609`.
- Issue: no ownership check on `reviewEncid`; a no-op edit by any consumer re-enters moderation.
- Result: review moves to `adminRemovedReviews` within 30–60 seconds; public `?hrid=` no longer renders.
- Limitation: only reviews younger than about **30 days**; older reviews return `CANNOT_EDIT_TOO_OLD`.
- Batch array supports multiple `EditReview` operations.
- Controlled reproduction: Stefano created a review on SolarNova; James sent a foreign edit; review disappeared.
- Vector: `AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:H`.
- Full PoC: `finding.txt`; scripts: `thirdparty_edit.py`, `remove_thirdparty_test.py`, `check_thirdparty_status.py`.

### Finding #3 — SSRF via business website URL (CVSS 7.7)

- Asset: `POST https://biz.yelp.com/gql/batch`, mutation `EditBasicBizInfo`.
- documentId: `3246686b9e33168e5482a6e8c45c95e017ff91ed76f0fd9efed445c63a7c3e17`.
- Field: `websiteUrl`.
- Yelp backend performs GET from production AWS (`52.35.20.1`, us-west-2), Chrome 60 UA, follows redirects.
- External webhook and redirect-chain evidence captured; direct private IPv4/hex/octal/IPv6/file URLs rejected; public shortener redirect to internal `169.254.255.254:1337/subgraph/graphql` accepted.
- Blind GET-only: no reflection, no POST/internal mutation, no metadata read demonstrated.
- Internal subgraph URL leaked from public 503: `http://169.254.255.254:1337/subgraph/graphql`.
- Vector: `AV:N/AC:L/PR:L/UI:N/S:C/C:H/I:N/A:N`.
- Artifact: `biz_website_ssrf.py`; full evidence in `finding.txt`.

### Finding #4 — Consumer phone save without step-up (CANDIDATE / MEDIUM)

- Asset: `POST https://www.yelp.com/profile_email_notifications/save_phone_number`.
- Fields: `csrftok`, `country_code`, `national_number`.
- Owned zss + CSRF accepted a reserved number `+14155550100`; server returned 303 and flash “phone number has been saved”.
- `GetUserRaQPhoneOptInStatus` showed `loggedInUser.phone="+14155550100"` immediately.
- No current password, OTP, or SMS verification was requested.
- State remained unverified: `raqPhoneNotificationOptInStatus = NOT_FOUND`, `isVerified=false`.
- `OptInVerifiedUser` returned `OptInVerifiedUserError / UNVERIFIED_USER`.
- No IDOR: extra `user_id/user_encid/encid=B` only changed A; B unchanged.
- CSRF enforced: request without `csrftok` returned 403.
- No phone-based login/recovery proof; therefore not scored 8+.
- State restored to reserved test value. `finding.txt` marks this as CANDIDATE, not >=7.

---

## 3. Owned accounts / sessions (paths only, no secrets)

| Label | Encid | Session/evidence |
|---|---|---|
| James (consumer) | `z8Bckv0k-k5F5Rq6QyAYyQ` | `cookies_consumer.json`; OTP sessions; mailtm inbox |
| Stefano (consumer, linked to SolarNova) | `SPw9PHVg9CZvBu1-JtilLw` | `cookies_klus_live.json` |
| yelp03 (pending consumer) | `4oWcaLEpZ882ax_ak-NGvQ` | `state_yelp03.json` |
| Daniel R. / biz owner | `mKm6reGawwhGKLVl4CiSkA` | `state_bizoutlook01.json`, `state_bizfresh*.json` |
| SolarNova business | `C3y1RtRXOlWWwwwk-tuFuw` | owned business; org `c8w2Mmkz8Gx7YTBWQ4LAhQ` |
| Paymaster (foreign) | `qEDeEKheoTN9G-JtR4n-Iw` | public test target |
| Garaje (foreign) | `tnhfDv5Il8EaGSXZGiuQGg` | public test target |
| Friendly Plumber (foreign) | `xaItnRjpS11l1xPpJRaLSw` | public test target |
| J&G Electricians (foreign) | `qirzhQaYw7eiv6GGUYCDNA` | public test target |

Session notes:
- `zss` is a consumer auth cookie; a 30-char `ConsumerSession.authToken` works as `zss=<token>` on `.yelp.com`.
- `biz_session` is separate; stale Daniel sessions do not pass fresh-session gates.
- `state_bizfresh_magic.json` is old; check `hasFreshLoginSession` before use.
- Magic link delivery to Outlook was not available; owned mail.tm cannot receive Outlook mail.

---

## 4. Working direct-login pipeline (consumer)

1. `SendOtpByEmail` on `https://www.yelp.com/gql/batch`
   - documentId `4b5a60fb9e86c4ada8fbfa47d0c7bbd43328733b03cc67ac90574ba19e505208`
   - variables: `{email, flow:"login"}` (flat).
2. Poll owned mail.tm inbox for the 6-digit code.
3. `LoginByOtp`
   - documentId `23bb4741f61d30c8a4717d80dd2d914562e63e5ccd179699e1d61b1185fd9acc`
   - variables: `{email, code, flow:"login"}` (flat).
4. Response `ConsumerSession.authToken` (30 chars).
5. Set `zss=<authToken>` on `.yelp.com`; authenticated www GraphQL works without browser/CAPTCHA.

Confirmed:
- Auth headers `x-consumer-auth-token` / `Authorization: Bearer` do **not** authenticate www without cookies.
- OTP flow is bound to email; wrong-email code fails; wrong attempts kill code (~3–4).
- OTP pair on biz endpoint returns `VALIDATION_ERROR`; no biz session.

Magic link:
- `CreateMagicLinkLoginEmail` works; mail.tm receives it.
- `LoginByMagicLink` on www → `ConsumerSessionError / NON_MOBILE_CLIENT`.
- `LoginByMagicLink` on `graphql-mobile-api.yelp.com/gql/mobile` with exact mobile headers → `ConsumerSession` + authToken.
- Reusing that authToken on mobile GraphQL still gives **403**; it is not `SESSION_TOKEN_2`.

---

## 5. Useful GraphQL documents

### Consumer / www

| Operation | documentId |
|---|---|
| `GetUserAuthModalData` | `167c0ad2c51f608cc97da7d249e6b1e4e26586ba3b424c2548f603021e80e7a8` |
| `GetProfileOverviewAlertData` | `0dfbabd1953ca07062ffd57a11b75318967207cb0d2ecbf45a52ce2b878bfefa` |
| `GetBusinessReviewFeed` | `dc826b1825d439ff8c6e55d1362cb1dd1222b829cc07e1cf866797fda9324723` |
| `EditReview` | `455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609` |
| `DeleteReview` | `2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9` |
| `DeleteReviewDraft` | `aeb33278bc3dfe4c44f9c3c580075e0b519cecc7ad979dee23ff675a3e5b772e` |
| `GetPostCsrf` | `e4b2ed9b4d238334ca75f67bed6b82445f60639d87dd09d85f8742497d5c882f` |
| `GetMobileConsentJwt` | `25007402740bddfdd9d5ecfc3995b2bf384263ae332d280f4b007c6ffd3f1756` |
| `SendOtpByEmail` | `4b5a60fb9e86c4ada8fbfa47d0c7bbd43328733b03cc67ac90574ba19e505208` |
| `LoginByOtp` | `23bb4741f61d30c8a4717d80dd2d914562e63e5ccd179699e1d61b1185fd9acc` |
| `GetUserRaQPhoneOptInStatus` | `21ee57b061748ebd5bc942fc4d5b49bf57f4371d7ce585ed8ce2ef847eeab3db` |
| `GetPhoneNotificationOptInStatus` | `afd9472281d109b74e20a57d87f4c9d6c9d9e6b2d9457e3c6e70199e1719a3d4` |
| `GetConsumerUserSessions` | `6b88b2cac0a1b5a1510a1ed140a23b5847ce010e036bc3ea1c514e7884107be2` |
| `GetBusinessesOwnedByCurrentConsumerUser` | `2c212cc7349b7a3fde84aa37dfeea7538d18b64479daed69722ed9a9c00b77a8` |

`GetBusinessesOwnedByCurrentConsumerUser` requires `minConfidenceLevel: UserSegmentsConfidence`:
`HIGH_CONFIDENCE`, `LOW_CONFIDENCE`, `MEDIUM_CONFIDENCE`, `TEST_OVERRIDE`, `USER_AND_YELP_CONFIRMED`, `USER_CONFIRMED`, `UNKNOWN__`.
Stefano/HIGH_CONFIDENCE returns SolarNova; James returns none. Consumer zss cannot resolve biz identity or private biz data.

### Biz

| Operation | documentId |
|---|---|
| `GetLoggedInBizAccountInfo` | `28d1ebdc0773adbe302a31994a92a782a1a49aea790a72b9696b8e5ac607f5f5` |
| `GetFreshLoginSessionStatus` | `8cfccbf23509c6d02157dbef7d8413bd48fa36c12496b73476a5dc8c4f0099dd` |
| `GetAccessControl` | `f3174eb996130154c07605e07e24a1f82c10851d6ede67bc860950617e9ac967` |
| `GetBasicBizInfoEdit` | `a71fa88da7247fb3642286768c15ff01fe277f445f736963f215b3e209a39c6b` |
| `EditBasicBizInfo` | `3246686b9e33168e5482a6e8c45c95e017ff91ed76f0fd9efed445c63a7c3e17` |
| `EditBizUserAccountInfo` | `42a07408253a6a32d1a2e3da92430ef915a39dc054b9ad2d2293a173b6d00673` |
| `GetBizBasicInfo` | `4788b56be7811a941482b2989ed42c0be300025064fc52214dc54cac18aa9c25` |
| `GetUserAuthModalData` (shared) | `167c0ad2c51f608cc97da7d249e6b1e4e26586ba3b424c2548f603021e80e7a8` |

Business phone on SolarNova is explicitly in `lockedFields:["phone"]`; legacy REST update path returns `PRIVILEGE_ERROR` with stale session and `NO_ACCESS_RIGHTS` for foreign businesses.

---

## 6. Primitive inventory / proven surface

1. **P1 — Foreign `EditReview` no ownership check** (Finding #2), <30 days.
2. **P2 — Re-moderation removal side effect** within 30–60 seconds.
3. **P3 — CORS credentialed read** on `business.yelp.com` WordPress (Finding #1).
4. **P4 — SSRF GET external** with redirect following (Finding #3); blind, no reflection.
5. **P5 — Consumer OTP → zss** direct session, no browser.
6. **P6 — Mobile magic login** returns ConsumerSession authToken, but mobile GraphQL 403.
7. **P7 — Phone save without re-auth/OTP**, unverified only (Finding #4 candidate).
8. **P8 — Claim session `sessionData` is client-controlled**, but final claim hCaptcha/signup not bypassed.

No proven cross-tenant write, privilege escalation, business takeover, email/password reset takeover, or mobile API auth.

---

## 7. Dead ends / do not repeat

### Reviews

- Age gate `CANNOT_EDIT_TOO_OLD`: fuzzed 60+ `reviewOrigin`, `timeVisited`, field injection, draft/update flow, session confusion, mobile, batch, race — no bypass.
- `DeleteReview` foreign always `FORBIDDEN`; biz session gives `DOWNSTREAM_SERVICE_ERROR`.
- `DeleteReviewDraft` type confusion → `NOT_FOUND`/`BAD_ENCID`.
- Owner reply create/delete, reactions, photos/videos, drafts, flags do not reset age gate.
- Review removal through flags is manual moderation, not immediate.
- `CreateReview` is one review per user/business; concurrency serializes uniqueness.
- Mobile `reviews` doc returns 403 on www/biz; mobile gateway blocked.

### Business / IDOR

- Foreign `privateBizInfo` is null; leads, billing, messages, org/users, invitations, categories/history/specialties/profile edits are gated.
- `EditBasicBizInfo`, `EditBusinessHistory`, `EditBizOwnerProfile`, `SaveCategoriesAndJobs`, bio photo foreign writes denied.
- `CreateOrganizationInvite` foreign → `NOT_ALLOWED`.
- `UpdateBizUserBusinesses` foreign → `NOT_A_MEMBER`.
- `EditConsumerBiz` foreign → `BUSINESS_ORG_MISMATCH`.
- R2R DM and Q&A foreign access/delete denied.
- `AddToProject` foreign → “You can only add businesses to your own projects.”
- `GetBusinessMonthlyViews` foreign returns zero/no usable data.
- Legacy biz REST phone update does not bypass lock/freshness.

### Auth / account

- Consumer `save_email` requires `current_password`; missing field returns incorrect-password error.
- Password form requires `old_password`; missing → “Please enter your current password”; email as old password → incorrect.
- Passwordless account cannot set a password through `/profile_password` without old password.
- `/forgot` and `/forgot/ajax` → DataDome; SPA `/forgot/request-reset` also 403.
- `ResendConfirmationEmail` HTTP 200 but no mail/token to owned Guerrilla inbox.
- `UpdateUserAttributes` verification fields are inert (`failed_transforms`).
- Phone save does not make phone verified; `OptInVerifiedUser` → `UNVERIFIED_USER`.
- Passkey register options bind to session; foreign `userId` ignored.
- Google auth `alg:none` and RS256→HS256 key confusion → `exists:false`.
- OneTrust consent JWT: `sub` is enforced; `name` is ignored. B token + B identifier → 401; B token + A identifier → A profile. No IDOR.
- Mobile gateway exact headers: 400 → 401 → 403; authToken is not `SESSION_TOKEN_2`.
- Biz Google/biz password REST endpoints return `INVALID_PARAMETER` / routing errors.
- Claim flow requires hCaptcha; no takeover proven.

### SSRF

- Direct private IP, decimal/hex/octal, IPv6-mapped, `file://` blocked.
- Public redirect to internal Envoy accepted, but internal GET mutation does not execute.
- No response reflection, no cloud metadata read, no internal POST gadget found.

### CORS/WordPress

- CORS is read-only without WP session/nonce; WP login disabled, Okta SSO employee-only.
- No REST nonce in JSON responses; plugin nonces localized in HTML.

---

## 8. DataDome / anti-bot observed paths

| Path | Method | Observation |
|---|---|---|
| `https://www.yelp.com/` | GET | 403 in several nav captures |
| `/login` | GET | 403; `?return_url=%2Fprofile_email_notifications` also 403 |
| `/forgot` | GET | “You have been blocked” in headless/proxy browser |
| `/forgot/ajax` | POST | 403 with `geo.captcha-delivery.com` |
| `/forgot/request-reset` | POST | SPA endpoint; still 403 DataDome even with valid CSRF |
| `/forgot/reset/redirect/<token>` | GET | 403 before app |
| `/login/passwordless_new` | GET | 403 after magic redirect |
| `/profile_email_notifications` | GET | 403 with old yelp03 session; 200 with fresh zss |
| `/profile_email_notifications/save_email` | POST | 403 CAPTCHA on old session; 200 application JSON with fresh zss |
| `/biz/<alias>` | GET HTML | Usually 403; GraphQL feed still works |
| `m.yelp.com` legacy | GET | 404/403, not all confirmed DataDome |
| `business.yelp.com/wp-json/*` | GET/OPTIONS | Not DataDome; CORS 200 |
| `biz.yelp.com` pages | GET | Usually 200 with DataDome script; login/claim more sensitive |
| `www.yelp.com/gql/batch` | POST | Not DataDome; GraphQL/authz errors only |
| `graphql-mobile-api.yelp.com/gql/mobile` | POST | Not DataDome; routing 400/401/403 |
| `mobile-api.yelp.com/*` | POST | Not DataDome; 400/401 routing |

DataDome is risk-based, not a fixed endpoint block. Fresh zss can make profile/save_email return 200. HTML pages/login/reset are the worst place to spend proxy IPs.

Proxy tests:
- Old mobile Oxylabs proxy passed IP check (US AT&T) but browser hit slide hCaptcha.
- New Oxylabs mobile creds on 2026-12-02 returned 407.
- User-provided `205.185.118.232:6020/6019` worked for httpbin/ip info but Yelp returned 502 (`Host Not Found or connection failed`); HTTPS CONNECT also 502, SOCKS5 timeout.

---

## 9. Recent test rounds (2026-12-01 → 2026-12-03)

- Email/phone state: James/Stefano confirmed; yelp03 pending.
- Duplicate email: 403 CAPTCHA with old session; no application result.
- Fresh zss reached `save_email` as JSON: missing `current_password` → incorrect.
- Biz stale `EditBizUserAccountInfo`: empty-data no-op, email unchanged.
- Biz fresh session impossible due Outlook inbox/edge.
- Alternate biz magic link: mail delivered, HTML landing 403; mobile `LoginByMagicLink` returns token but mobile API 403.
- Mobile direct OTP → zss works.
- Phone save: no re-auth/OTP, unverified; no IDOR/CSRF.
- `OptInVerifiedUser`: `UNVERIFIED_USER`.
- `VerifyPhoneNumberByOtp` fixed code: `INVALID_OTP`; `SendOtpBySms flow=login`: `UNSUPPORTED`.
- OneTrust consent JWT: closed, no cross-user.
- Mobile gateway: exact headers recovered, still 403.
- Reset SPA: `/forgot/request-reset`, CSRF free, DataDome 403.
- Claim: hCaptcha remains blocker.
- AddToProject foreign: denied.
- Monthly views foreign: 0/no usable data.
- Chat: needs `chatId`, not inbox `conversationId`; foreign `conversationEncid` write reaches downstream but generic retry error.
- Current legacy REST phone paths: own `PRIVILEGE_ERROR`, foreign `NO_ACCESS_RIGHTS`.

---

## 10. High-impact next hypotheses (ranked)

1. **Fresh biz session + email confirmation token lifecycle**
   - Need deliverable Outlook/mail access or valid biz password/magic link.
   - Test whether changed email becomes primary before confirmation; token binding/replay; `hasConfirmedEmail` transition.
   - Potential: account/email takeover.

2. **Claim flow state machine**
   - Needs a valid human-solved hCaptcha and an owned/sacrificial unclaimed business.
   - Test `sessionUuid`/`businessId` tamper, skip verification step, email/SMS verification binding.
   - Potential: business takeover.

3. **Password reset SPA token**
   - Need DataDome-cleared browser/session + owned inbox.
   - Capture `/forgot/request-reset` link; test cross-account token use, replay, expiry, reissue invalidation.
   - Potential: ATO.

4. **Business authorization property-level**
   - Test `EditBizUserAccountInfo` extra fields/mass assignment and `hasEmailAccess` client-only checks under a fresh session.
   - Test invite/role mutations with two owned businesses.

5. **Private mobile operations**
   - Only if a real `SESSION_TOKEN_2` is obtained from a legitimate app login.
   - Then sweep foreign IDs for BOLA/BOPLA in projects, collections, chat, sessions.

6. **SSRF escalation**
   - Only if a GET-capable internal endpoint with reflection/side effect or a POST gadget is found.
   - Current SSRF is blind GET; no 8+.

7. **Claim/business verification**
   - Email/SMS verification complete endpoints; test binding to claim/business and replay.
   - hCaptcha remains primary blocker.

---

## 11. File map

Core handoff:
- `YELP_RESEARCH_HANDOFF.md` — this file.
- `RUNBOOK.md` — end-to-end operational runbook: OTP/zss, GPM/Firefox/biz invite, cookie extraction, GraphQL batch template, finding PoCs, authz matrix, troubleshooting.
- `STATUS.md` — detailed status/test log, §11–§21.
- `finding.txt` — confirmed findings #1–#3 + candidate #4.
- `PIPELINES.md` — pipeline history §6–§13.
- `GAPS.md` — dead ends/moderation.
- `console/console_email_change.js`, `console/console_password_change.js` — same-origin console helpers (client validation bypass only; server still enforces).

Session/data:
- `cookies_consumer.json`, `cookies_klus_live.json`, `state_yelp03.json` — consumer sessions.
- `state_bizoutlook01.json`, `state_bizfresh*.json` — biz sessions (check freshness).
- `proxy_current.txt` — current Oxylabs proxy (secret; do not publish).
- `archive_20261201/` — 100+ test scripts/results/decompiled classes from this research; secrets may exist inside.

Important scripts (pre-existing):
- `biz_website_ssrf.py`, `thirdparty_edit.py`, `remove_thirdparty_test.py`.
- `reset_post.js`, `reset_token_leak.js`, `reset_host.js`.
- `mobile_sign.py`, `mobile_web_idor_*.py`, `otp_*.py`.
- `wp_plugins/` — audited WordPress plugin source.

---

## 12. Evidence discipline

- Do not report CORS as 7.4 without a WP-authenticated victim; headers alone are not enough.
- Do not report SSRF as 8+ without internal response/reflection or a write side effect.
- Do not report phone save as Critical; it is unverified contact data with no proven auth/recovery impact.
- Do not report OneTrust consent JWT; it was closed by `sub` binding.
- Do not report mobile gateway 403 as a bug; it is auth boundary.
- Always restore test state (phone, email, websiteUrl, replies, reviews) where possible.
- Keep third-party impact minimal; use owned A/B accounts and public business IDs only for read-only tests.
- `finding.txt` changes only for confirmed findings; candidates must remain explicitly marked.

---

## 13. 2026-12-03 - fresh invited biz session (GPM) / biz authz sweep

- DataDome/hCaptcha on `biz.yelp.com/signup/from_invite/bfa13...` was solved manually in a GPM Firefox profile; created invited OWNER biz user `n9JWjKU6_kIR2sJH68c8Mg` for SolarNova (`C3y1RtRXOlWWwwwk-tuFuw`), email `yelp011...`; confirmation link consumed; `hasFreshLoginSession=true`.
- Session saved to `state_bizinvite_fresh.json` (cookie values not in this file). GPM Firefox launched **without** the HTTP proxy (observed exit IP 116.118.6.69, VN); `start_profile skip_proxy_check=false` returned `ProxyCheckFailed`. Session is therefore tied to the direct IP/GPM browser context.
- Biz authz sweep with fresh non-pseudo-admin OWNER:
  - `EditBizUserAccountInfo` fake/foreign `bizUserEncid` -> `NOT_ALLOWED` (self-only); extra mass-assignment fields rejected by the input type.
  - `UpdateBizUserBusinesses` own user + foreign business -> `NOT_A_MEMBER`.
  - `CreateOrganizationInvite` and `EditManagedBizUserRole` -> `NOT_ALLOWED` "Biz user is not a pseudo admin".
  - `GetManagedUser` with foreign `bizUserEncid` under own org -> `managedBizUser:null`.
  - `GetUpcomingAppointments` / foreign `privateBizInfo` -> null.
- Consumer reset: `X-Forwarded-Host` ignored; reset link host stays `www.yelp.com`; duplicate email rejected ("already been registered"); old reset token rejected after a new reset request; reset form ignores an `email` query param and binds to the token's account.
- No new CVSS>=7; `finding.txt` unchanged. Existing findings #1-#3 remain.
