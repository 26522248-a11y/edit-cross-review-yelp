# Posting a review over the network API (fast path)

The review composer is a single persisted GraphQL mutation. No page load, no
DataDome challenge, no form hydration — one `POST` to `/gql/batch` with a
logged-in consumer session creates the review and returns its `encid`.

Measured on 2026-11-27/29 with confirmed consumer accounts: success in one
request, review visible on the business page within seconds.

---

## 1. Request

```
POST https://www.yelp.com/gql/batch
content-type: application/json
origin: https://www.yelp.com
referer: https://www.yelp.com/
x-apollo-operation-name: CreateReview
cookie: <consumer session>

[{"operationName":"CreateReview",
  "variables":{"input":{
    "businessEncid":"<22-char business encid>",
    "rating":5,
    "comment":"<full review text>",
    "reviewOrigin":"biz-details-war-button",
    "reviewSessionId":"<optional uuid>"}},
  "extensions":{"operationType":"mutation",
    "documentId":"e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63"}}]
```

Success:

```json
[{"data":{"createReview":{
  "__typename":"CreateReviewSuccess",
  "review":{"encid":"ae_brp3d5phI2ngq9EvCmw","__typename":"Review"}}}}]
```

`review.encid` is the new review's public id — use it for `?hrid=` checks,
edits and cleanup. Nothing else is needed; the response is the whole result.

---

## 2. Input

`CreateReviewInput` has exactly five fields. Probes for `reviewEncid`,
`photos`, `dateOfExperience`, `isUpdate` and ~50 others return
`is not defined by type`.

| Field | Required | Notes |
|---|---|---|
| `businessEncid` | yes | 22-char business id, not the slug |
| `rating` | yes | integer 1–5; `"5"` (string) and `6` fail |
| `comment` | yes | full body, plain text; a 1-char body → `REVIEW_TOO_SHORT` |
| `reviewOrigin` | yes | what the composer sends: `biz-details-war-button`; the feed path uses `review-feed`, the profile path `user-profile`. Any of these works. |
| `reviewSessionId` | no | UUID; accepted on create and edit, no observable moderation effect |

The composer also uploads photos/videos first and attaches them by encid; that
is a separate flow (`AttachVideosToReview`, media upload) and is not needed
for a text review.

---

## 3. Constraints and error codes

Server-side `CreateReviewErrorCode` values:

| Code | Meaning |
|---|---|
| `CANNOT_CREATE_REVIEW_UPDATE` | this user already has a review on this business — the UI turns this into "write an update" |
| `UNCONFIRMED_AND_REVIEWED` | account email not confirmed and already has a review |
| `FORBIDDEN` | session/account gate (unconfirmed or blocked) |
| `INVALID_PARAMS` | bad encid, rating out of range, malformed input |
| `REVIEW_TOO_SHORT` / `REVIEW_TOO_LONG` | comment length |
| `NOT_FOUND` | business encid does not resolve |
| `EMPLOYEE_BLOCKED` | Yelp employee account |

Practical rules:

- **One review per user per business.** A second create returns
  `CANNOT_CREATE_REVIEW_UPDATE`; delete the first one before re-testing.
- **Confirmed email.** Unconfirmed accounts get `FORBIDDEN` /
  `UNCONFIRMED_AND_REVIEWED`, not a silent success.
- **Concurrency does not duplicate.** 5 simultaneous creates → 1 success,
  3 × `CANNOT_CREATE_REVIEW_UPDATE`, 1 × `UPSTREAM_SERVICE_ERROR`.
- **Recommendation is not writable.** `isRecommended`/`status` are not input
  fields. The review lands recommended or filtered by the server-side score;
  there is no flag to set. Fresh low-history accounts were recommended 5/5 in
  testing, but that is a measurement, not a guarantee.
- **Rate-limit yourself.** ~6 reviews plus edits in an hour got a test account
  edge-blocked across fresh IPs. Space writes out.

---

## 4. Verify and clean up

Verify with the public oracle, no login needed:

```
https://www.yelp.com/biz/<slug>?hrid=<review_encid>
```

Renders → recommended. Redirects to `/biz/<slug>` with the card absent →
filtered/removed. The `NotRecommendedReviewsPageData` batch query (see
`docs/oracle.md`) shows both buckets with encids.

Delete your own review with the `DeleteReview` mutation
(`documentId 2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9`):

```json
[{"operationName":"DeleteReview",
  "variables":{"input":{"reviewEncid":"<encid>","reason":"OTHER"}},
  "extensions":{"operationType":"mutation",
    "documentId":"2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9"}}]
```

`reason` is a `ReviewRemovalReasonCode`: `CHANGED_VIEW`, `COMPENSATION`,
`CONTRACT`, `LEGAL_ACTION`, `OTHER`. Author delete succeeds; a foreign delete
returns `FORBIDDEN` (see `docs/idor.md`).

---

## 5. Why this is the fast path

| Step | Web UI | Network API |
|---|---|---|
| Load business page | DataDome-dependent | not needed |
| Open composer | JS bundle + hydration | not needed |
| Submit | form handler → same mutation | one POST |
| Anti-bot | page-level challenges | `/gql/batch` is not challenged |
| Result | redirect + render | `encid` in the JSON response |

The only prerequisite is a valid consumer session cookie. Login itself still
needs a browser (see `docs/network-playbook.md`), but once the cookie jar
exists, posting is a single request.

`poc/create-review.py` prints the body without `--confirm`, then creates the
review and optionally deletes it with `--delete`.
