# Network-only playbook (no browser after session bootstrap)

This file documents how to drive Yelp's consumer GraphQL from plain HTTP,
including the DataDome bypass, session bootstrap, persisted-query calls and
the account traps that affect authorization tests.

All identifiers below are persisted-query document IDs baked into the public
web bundles. They change when Yelp deploys; re-extract before reuse.

---

## 1. What works at the network layer

| Surface | Network-only? | Notes |
|---|---|---|
| `POST /gql/batch` (consumer) | **Yes** | No DataDome challenge on the JSON endpoint when the session cookies and TLS/UA match. |
| `POST /gql/batch` (`biz.yelp.com`) | **Yes** | Business dashboard GraphQL; direct IP is often enough for GETs, but mutations need a valid session. |
| `GET /biz/*`, `/search`, `/review_share/*` | Sometimes | DataDome may challenge HTML pages; use `curl_cffi` impersonation + the datadome cookie from a real browser. |
| `POST /login/magic_link` | **Yes** | AJAX endpoint: requires `X-Requested-With: XMLHttpRequest` and JSON `Accept`. |
| `POST /flag_content/submit` | **Yes** | Form POST with `csrftok`; no captcha observed for reporting. |
| `GET /claim/*`, `/mtb_composer/*` | Usually | SSR pages load; the submit mutations are captcha/survey gated. |

The mutation `POST /gql/batch` is the core of the edit/removal primitive and
is not behind DataDome. The only bootstrap problem is obtaining a valid
`zss`/`ds` consumer session.

---

## 2. Session bootstrap (magic link)

Yelp's email-login form is an AJAX endpoint, not a normal form POST:

```
GET  /login/                      # trailing slash works when /login is challenged
     -> parse csrftok from <form action="/login/magic_link">
POST /login/magic_link
     content-type: application/x-www-form-urlencoded
     x-requested-with: XMLHttpRequest
     accept: application/json
     csrftok=...&email=<email>
```

The response is JSON (`{"success":[...]}`) when the request is AJAX; a plain
form POST returns a Yelp 404 page. The email contains a link like:

```
https://www.yelp.com/passwordless/login?token=...&user_id=...
```

Open the link with the **same HTTP session** (same cookie jar). It redirects to
`/` and sets the consumer cookies. `GET /profile` should now return 200
instead of redirecting to `/login`.

Cookies that matter:

- `zss` — consumer session (session-only; see traps)
- `ds` — session companion set by the login endpoints
- `bse`, `bsi`, `yuc`, `xcj` — device/user hints
- `datadome` — DataDome cookie, bound to IP + UA + TLS fingerprint

A persistent Chrome profile restores session cookies after a restart; a
cookie jar exported while the browser is open is the safest way to move the
session to `curl_cffi`.

---

## 3. DataDome bypass at the HTTP layer

The recipe that worked:

1. Open Yelp once in a real Chrome through a **sticky US residential proxy**;
   let `/gql/batch` and the datadome script run.
2. Export the cookies (including `datadome`) and the exact `navigator.userAgent`.
3. Replay requests with `curl_cffi`:

```python
from curl_cffi import requests

s = requests.Session(
    impersonate="chrome",
    proxies={"http": PROXY, "https": PROXY},
    timeout=50,
)
for c in state["cookies"]:
    if "yelp.com" in c["domain"]:
        s.cookies.set(c["name"], c["value"],
                      domain=c["domain"], path=c.get("path", "/"))

headers = {
    "content-type": "application/json",
    "origin": "https://www.yelp.com",
    "referer": "https://www.yelp.com/",
    "user-agent": state["ua"],
    "x-apollo-operation-name": "EditReview",
}
```

Why it works:

- `curl_cffi` impersonates Chrome's TLS/JA3 and HTTP/2 fingerprint.
- The same UA string and same sticky proxy IP as the browser session match
  the datadome cookie.
- `/gql/batch` is not challenged even when HTML pages are.

Traps:

- Rotating the proxy IP invalidates the datadome cookie. Keep the sticky
  session; if the node dies (502/522), rotate to a new session and accept
  that HTML may challenge, while `/gql/batch` often still works.
- A different UA breaks the cookie/IP/UA binding.
- Do not mix a browser session from one IP with an HTTP client on another IP
  when testing authorization; inconsistent sessions can produce 500s or
  forced logouts.

---

## 4. GraphQL batch format

Every call is an **array**, even for one operation:

```json
[{
  "operationName": "EditReview",
  "variables": { "input": { "...": "..." } },
  "extensions": {
    "operationType": "mutation",
    "documentId": "455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609"
  }
}]
```

- Raw queries are rejected (403). Only persisted `documentId`s work.
- `x-apollo-operation-name` should match the operation(s); multiple names are
  comma-separated.
- The array can contain several operations; the response is per-operation.
- Batching many `EditReview` operations is accepted by the endpoint; this is
  what makes mass removal/editing practical.

Document IDs used in this research (consumer `www.yelp.com`):

| Operation | documentId |
|---|---|
| `CreateReview` | `e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63` |
| `EditReview` | `455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609` |
| `DeleteReview` | `2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9` |
| `NotRecommendedReviewsPageData` | `b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e` |
| `GetBusinessReviewFeed` | `dc826b1825d439ff8c6e55d1362cb1dd1222b829cc07e1cf866797fda9324723` |
| `SaveReviewDraft` | `9790fada77eff846e5a82fe64cc128d280ad2443b6a1430471734fe8a19bf7c0` |
| `createReviewAppreciation` | `20683348577217ad25244897d07622ba7eaa59aec5a553c979e3ec8fab120d13` |
| `UpdateReviewFeedback` | `4f4daec59e20f775df0875f7344e87009ddcb335b47016794a8cace5ee20e2ce` |

Business dashboard (`biz.yelp.com/gql/batch`) examples:

| Operation | documentId |
|---|---|
| `CreateReviewPublicComment` | `82501ec0f462d0791c859356fde402578298828f3170064cf8519b11ae9bc3f6` |
| `DeleteReviewPublicComment` | `4dde6ae32860a8716881f33d6ffbe58eddbce7ce6c688d2d0fc8216d300e57e8` |
| `EditBusinessSpecialties` | `cd7759ff39c9ca88884ac79a90335075c2e87cf2cb4b805981d79254cc34ee4d` |
| `SyncClaimFlowSession` | `1e42c0a5690f5a1925d9d7a7616b7b461e0dfec87e6d3403d12177d9e88bc60e` |
| `GetIncompleteClaimFlowSession` | `2a56a2dcd5ca96b287f233d30a5940fed562af7028b19f3bbf9a3635da3f0539` |

The public business feed query `GetBusinessReviewFeed` needs `encBizId`,
`reviewsPerPage`, `sortBy` and `minConfidenceLevel: HIGH_CONFIDENCE`; it
returns recommended reviews with `createdAt`, `rating`, `author` and `text`.

---

## 5. Account traps

These matter more than the request code:

| Condition | Effect |
|---|---|
| Email not confirmed | `CreateReview` → `CreateReviewError UNCONFIRMED_AND_REVIEWED`; `EditReview` on foreign reviews → `FORBIDDEN`. |
| Confirmed email | Foreign `EditReview` reaches the resolver: no-op → `EditReviewSuccess`; content change → 500. |
| Password login from a new IP | Yelp may require an email login link (`We need to confirm it's really you`) instead of accepting the password. |
| Business account signup | hCaptcha (`SHOW_CAPTCHA`) even after a token is present; the invite/claim flows are gated. |
| Fresh account | Reviews may land recommended, then get filtered as the account/listing is warmed or flagged. |
| Heavy post/delete activity | Reviews start landing in `adminRemovedReviews` immediately; edits return 500. |

Magic-link login is the most reliable bootstrap; a confirmed account is
required for the cross-account edit tests.

---

## 6. Review state oracles

1. `GET /biz/<alias>?hrid=<encid>`:
   - 200 and `hrid` preserved → recommended.
   - redirects to `/biz/<alias>`, review absent → filtered or removed.
2. `NotRecommendedReviewsPageData`:
   - `notRecommendedReviews` — filtered but live.
   - `adminRemovedReviews` — removed; `text` is null.
3. `GetBusinessReviewFeed` with `HIGH_CONFIDENCE` — currently recommended
   reviews only.
4. Business dashboard `getBizSiteReviewsSharedData` — counts
   (`reviewCount`, `notRecommendedReviewCount`) and the review entity with
   `adminReviewStatus` (`NOT_FLAGGED`/`FLAGGED`).

Always capture the state **before** the mutation and poll after 30s/60s. A
single response code is not enough; the moderation pipeline is asynchronous.

---

## 7. Operational notes

- Sticky residential proxy sessions die. A 502/522 on CONNECT means rotate the
  `sessid`; re-check the exit IP.
- Keep request rate low during state tests. Rapid create/edit/delete cycles
  get both the account and the listing flagged; the same request then returns
  500 or the review lands in `adminRemovedReviews`.
- The `/gql/batch` response can be 200 with an `errors` array; parse the body,
  not just the HTTP status.
- Do not store cookies, passwords or mailbox tokens in the repository.
