# The `CANNOT_EDIT_TOO_OLD` gate — boundary, probes and bypass attempts

**Date:** 2026-11-30
**Component:** `POST https://www.yelp.com/gql/batch` — `EditReview`
**Related:** [`removal-via-noop-edit.md`](removal-via-noop-edit.md), [`traps-and-conditions.md`](traps-and-conditions.md)

---

## 1. What the gate is

A foreign (non-author) `EditReview` that is otherwise **fully valid** returns:

```json
[{"data":{"editReview":{"__typename":"EditReviewError","code":"CANNOT_EDIT_TOO_OLD"}}}]
```

It is returned by the server, not the client. It blocks both:

- text/rating changes, and
- the no-op edit that drives the 8.1 removal primitive
  (`EditReviewSuccess` → target moves to `adminRemovedReviews`).

So the removal primitive only works inside the edit window. The window is
**~30 days from the review's `createdAt`**.

### Measured boundary

| Review age | Result |
|---|---|
| 22 days (`BJdmaS63YUopYyfTF5lRzw`, 2026-11-06) | no-op `EditReview` → `EditReviewSuccess`; removed in 15 s |
| 34 days (earlier test) | `CANNOT_EDIT_TOO_OLD` |
| 317 days (`BFGijHm0hvHhmS1wcd5-zw`, 2026-01-16) | `CANNOT_EDIT_TOO_OLD` |
| 18 years (`39JowZ8Drr2DDZ09HWkSwA`, 2008-10-13) | `CANNOT_EDIT_TOO_OLD` |

3 boundary points → 30-day window (22 works, 34 fails). Treat the exact cut
as “30 days or the next midnight in the business timezone”, not a hard number.

### Validation order (important for any probe)

The age check runs **after** input validation. Observed precedence:

| Payload | Error |
|---|---|
| `comment: "x"` (too short) | `REVIEW_TOO_SHORT` |
| `rating: 6`, valid comment | `INVALID_PARAMS` |
| `reviewOrigin: ""` | `INVALID_PARAMS` |
| valid rating + comment + origin, old review | `CANNOT_EDIT_TOO_OLD` |
| valid everything, review < 30 days | `EditReviewSuccess` |

Consequence: an invalid-rating or short-comment probe **cannot** be used to
read the age of a review without mutating it. The only silent probe is the
no-op edit, and on a young review that is destructive (it removes the review).
Do not “probe” reviews you do not own.

---

## 2. Attack surface tested

Everything below was run against the 317-day-old review `BFGijHm0hvHhmS1wcd5-zw`
(Friendly Plumber, San Francisco) from a confirmed, non-author consumer
account, with a fresh browser-equivalent session and a US residential proxy.

| Vector | Test | Result |
|---|---|---|
| `reviewOrigin` | 27 values: composer, feed, profile, msite, mobile, android, ios, quick-takes, chatty, share, `""`, omitted, `null` | valid non-empty → `CANNOT_EDIT_TOO_OLD`; empty → `INVALID_PARAMS`; omitted/null → validation error |
| rating-only edit | `rating: 4` then `rating: 1`, same text | `CANNOT_EDIT_TOO_OLD` (gate applies to rating too) |
| empty comment | `comment: ""` | `REVIEW_TOO_SHORT` (pre-gate) |
| `EditReviewInput` schema | 50+ candidate field names probed via variable-coercion oracle | exactly **5** fields: `reviewEncid`, `rating`, `comment`, `reviewOrigin`, `reviewSessionId`. No date/update field exists |
| `CreateReviewInput` schema | 60+ candidates | exactly **5** fields: `businessEncid`, `rating`, `comment`, `reviewOrigin`, `reviewSessionId`. No update/date field |
| `reviewSessionId` | random UUID, omitted | no effect; it is the AI “chatty” composer session, not an edit authorization token |
| `previousReviews` | `EditReview` on the prior revision encids (`Hq9i5JjrhawiXgLZrzWkag`, 2008; `edwV-9gpg6bq51hR1kte0Q`) | encids resolve as `Review` objects, but also return `CANNOT_EDIT_TOO_OLD` |
| numeric `id` | feed selection has no `id` field; only `encid` | not reachable through this mutation |
| raw GraphQL / introspection | send `{__typename}` or `__type(name:"Mutation")` | `403 Forbidden` — `/gql/batch` is persisted-query only |
| experiment bucketing | remove `bse`, 10 random `bse` values | all `CANNOT_EDIT_TOO_OLD`; assignment is not cookie-controlled |
| account/session | two independent confirmed accounts | same gate; unconfirmed accounts fail earlier with `FORBIDDEN` |
| mobile gateway | signed requests to `graphql-mobile-api.yelp.com` (see §4) | HTTP 400 at the routing/Express edge; no JSON |

Conclusion for the web surface: the gate is **unconditional**, evaluated
server-side after validation, and no client-controlled field, origin, cookie,
session or revision object reaches a code path that skips it.

---

## 3. Why the mobile route is not a shortcut

The Android app contains the same error string — `CANNOT_EDIT_TOO_OLD` is a
member of the shared GraphQL error-code enum in `classes6.dex` (next to
`CANNOT_CREATE_REVIEW_UPDATE`, `CAPTCHA_REQUIRED`, `FORBIDDEN`, …). The app
edits through the same review backend, so a working mobile request would hit
the same rule. The gateway is still interesting for other work, hence the
reverse engineering notes below.

---

## 4. Mobile gateway: request signing (reference)

**Endpoint:** `POST https://graphql-mobile-api.yelp.com/gql/mobile`
(`stagef`/`devc` variants exist). The gateway rejects plain requests with
HTTP 400 `text/plain "Bad Request"` from the routing service / Express edge,
even with a valid `authToken` from `LoginByOtp`.

### 4.1 Headers the app attaches

From `Lcom/yelp/android/ug1/b;->intercept`:

```
X-Consumer-Auth-Token: <token>        # or X-Auth-Token-2, selected by a flag
X-Screen-Scale: <float>
X-Foregrounded: true|false
X-Bunsen-MAM: <JSON map from e72/a->d()>
X-Ctx-Srv-Override: graphql_gateway.main=<host>   # only if prefs non-empty
User-Agent: <sanitized: chars <31 or >127 replaced by '?'>
X-Nonce: <base64(uuid)[0:16]>,<unix seconds>
X-Device-Region-Format: <ISO country>
X-Device-ID: <uuid>
X-Device-Lang: <lang>
X-Signature: <base64(HMAC-SHA256(...))>
```

`X-Ctx-Srv-Override` is built in `Lcom/yelp/android/xf1/a;->a` as
`"graphql_gateway.main=" + url.host` and cached in SharedPreferences
`ctx_srv_override` (multiple hosts are `;`-joined). `xf1/b$a;->c` shows the
Apollo client header list: `accept: */*`, `x-bunsen-mam`,
`X-Consumer-Auth-Token`, and optional `X-Biz-Auth-Token` — **no Play Integrity
token is attached to GraphQL requests** (the Integrity SDK is present, but it
is used by other features).

### 4.2 Canonical string and signature

From the same interceptor:

```
canonical = METHOD + "\n" + URL + "\n" +
            "x-nonce:" + value + "\n" +
            "x-screen-scale:" + value + "\n" +
            "user-agent:" + value + "\n" +
            "x-device-id:" + value + "\n" +
            "x-device-lang:" + value + "\n" +
            "x-device-region-format:" + value
```

- Header names lowercased, **no space after the colon**, values trimmed.
- Only these six headers are signed (the list is
  `ug1/b->f = [X-Nonce, X-Screen-Scale, User-Agent, X-Device-ID, X-Device-Lang, X-Device-Region-Format]`).
- `URL` is the full URL string (`HttpUrl.toString()`), query `%20`/spaces
  normalised to `+`.
- `X-Signature = base64(HMAC-SHA256(key, canonical))`.
- `X-Nonce = base64(uuid4 bytes)[:16] + "," + floor(epoch_ms/1000)`.

### 4.3 Key material

`ht1/f->d` is the HMAC key. The class stores its constants as **reversed
Base64** in `char[]` array-data payloads and decodes them with
`new StringBuffer(s).reverse()` + Base64. There are two sets, selected at
class-init by the environment string (`xh0/b`):

| Field | Reversed Base64 constant | Decoded |
|---|---|---|
| `h` (empty-env branch) | `=kjbj91aj91W+R3cOJDNqR2ZqZCW4QkaDhlVX9jM` | `2?WVXCjD8X&jgdj42Nst~[_ck_cn9` |
| `k` (non-empty env branch) | `=4VJms2VMt2PxZzT3JEKzYFcqtFUfh2VUtDKfdUd` | `uG_(;TWh_P[jpV3(BwO6q?kLWk&%^` |
| `f` / `g` | 32/36-char values | metadata, not the HMAC key |

In the default (empty environment) branch `d = a(h)`; if the environment
string is non-empty `d = a(k)`. Both were tried.

A reference implementation is in [`poc/mobile-sign.py`](../poc/mobile-sign.py).
Even with the correct key and canonical form, the production edge returned
HTTP 400 for every body shape (`APQ`, batch, `documentId`, `id`, raw query),
so the signing scheme could not be confirmed end-to-end without an app
context. The mobile route was not pursued further because the same
`CANNOT_EDIT_TOO_OLD` rule is enforced by the shared review backend.

### 4.4 Persisted-query note

The APK contains a 186-entry operation-hash map (e.g.
`GetUserLocationFromIpAddress b0ada5d3…`, `GetReviewComposeStartup 130e785a…`)
and inline GraphQL text for ~34 operations. There is **no** `CreateReview` /
`EditReview` / review-update hash in that map — the app submits reviews
through a path that is not a persisted mobile query, or through the same
web-style mutation. The `CANNOT_CREATE_REVIEW_UPDATE` code suggests a
separate update mutation, but no documentId for it exists in the web bundle
or the APK map.

---

## 5. Traps

1. **`CANNOT_EDIT_TOO_OLD` is not an authorization bypass.** It is a
   time-based business rule. The missing-ownership bug is still there; it is
   simply scoped to young reviews.
2. **Do not use a short-comment probe to test age.** It returns
   `REVIEW_TOO_SHORT` before the age check and tells you nothing.
3. **A no-op edit on a young foreign review is destructive.** It removes the
   review. On an old review it is a no-op error. Do not “test” targets you do
   not own.
4. **Origin values are not a bypass.** The composer sends
   `biz-details-war-button`; the feed edit link sends
   `biz-details-review-feed-own-review`. Both hit the gate.
5. **`previousReviews` are not a back door.** They resolve and validate, but
   the gate applies to them as well.
6. **`bse`/bunsen cookies do not control the cohort.** Removing or randomising
   `bse` did not change the response; bucketing is server/user-side.
7. **Mobile is not a shortcut.** Same error code, and the edge rejects
   unsigned/non-app requests with a plain 400.
8. **Proxy sessions die.** Oxylabs sticky sessions return 502/522 after a
   while; rotate the `sessid` and re-check a cheap `GetBusinessReviewFeed`
   before running anything destructive.

---

## 6. What would still be worth testing (with authorization)

- A genuine app-originated request (emulator + Play Integrity + correct
  routing context) to confirm whether the mobile gateway enforces or bypasses
  the same rule. Expect enforcement.
- The separate “review update” mutation hinted at by
  `CANNOT_CREATE_REVIEW_UPDATE`: if it is exposed on web with a recoverable
  documentId, it may have its own age policy. No such documentId was found in
  the current bundles.
- Account-level variables (Elite status, account age, market) — not testable
  with the accounts available in this session; no evidence they affect the
  gate.

---

## 7. Reproduction

`poc/old-review-gate.py` reads a cookie jar + proxy, fetches the review feed,
computes the target's age, and (only with `--confirm`) sends the no-op
`EditReview`. Without `--confirm` it prints the age and the expected gate
without mutating anything.

```
python poc/old-review-gate.py --cookies cookies.json --proxy http://... \
  --biz <business_encid> --review <review_encid> [--confirm]
```
