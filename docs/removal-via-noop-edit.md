# Removal primitive: a no-op `EditReview` on a foreign review moves it to `adminRemovedReviews`

**Date:** 2026-11-29
**Component:** `POST https://www.yelp.com/gql/batch` — `EditReview`
**Class:** CWE-639 / CWE-285 (missing object-level authorization) + forced re-moderation
**CVSS 3.1:** 8.1 `AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:H`
(conservative alternative: 6.5 if availability is scored `N`; see §8)

---

## 1. Summary

`EditReview` accepts a `reviewEncid` that belongs to another user. Sending the
review's **current** text and rating (a no-op) returns `EditReviewSuccess` and
re-enters the review moderation/recommendation pipeline. Within 30–60 seconds
the target review is moved from the recommended feed into
`adminRemovedReviews` and stops rendering on
`/biz/<alias>?hrid=<review_encid>`.

The reliable primitive is the no-op edit:

1. Target is a **recommended** review, inside the edit window (~30 days).
2. A different, confirmed consumer account sends `EditReview` with the exact
   current text/rating.
3. Server returns `EditReviewSuccess` — no ownership error.
4. The review is demoted to `adminRemovedReviews`; the public `?hrid=` page
   stops rendering it.

A content-changing edit on a foreign review returns
`UPSTREAM_SERVICE_ERROR` (500) and does not change the text, but the
re-moderation side effect still fires (confirmed on a second target).

No ownership check, no consent, no notification. The review is labelled as
admin-removed, which normally means Yelp removed it for a policy violation.

---

## 2. Severity

```
CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:H = 8.1 High
```

- `PR:L` — any free, email-confirmed consumer account.
- `AC:L` — one persisted GraphQL request; review encIDs are public.
- `I:H` — the moderation status of a foreign object is changed and the public
  rating/review set is altered without authorization.
- `A:H` — the review content is removed from public view (`adminRemoved`).
- `S:U` — the same review/moderation component is impacted.

If availability is treated as `N` (the text is hidden, not deleted, and the
author can appeal), the score is 6.5. This report scores `A:H` because the
review disappears from the public page and the action is repeatable at will.

---

## 3. Preconditions

- Attacker: any confirmed consumer account (no business/employee access).
- Target: review `encid`, public. Sources:
  - `/biz/<alias>?hrid=<encid>` (recommended reviews)
  - `GetBusinessReviewFeed` persisted query
    `dc826b1825d439ff8c6e55d1362cb1dd1222b829cc07e1cf866797fda9324723`
  - `/review_share/<alias>/review/<encid>`
  - `/search` Apollo state
- Target review must be inside the edit window. Reviews older than ~30 days
  return `CANNOT_EDIT_TOO_OLD` (a 34-day-old review failed in earlier tests).
- The review should currently be recommended. NR/removed reviews behave
  differently (see `traps-and-conditions.md`).

---

## 4. Request

Two accounts are used. Account B (editor) is not the author of the review and
has no business relationship with the listing.

```
POST /gql/batch HTTP/1.1
Host: www.yelp.com
content-type: application/json
x-apollo-operation-name: EditReview

[{"operationName":"EditReview",
  "variables":{"input":{
    "reviewEncid":"<target_review_encid>",
    "rating":<current_rating>,
    "comment":"<current_review_text>",
    "reviewOrigin":"biz-details-war-button"}},
  "extensions":{"operationType":"mutation",
    "documentId":"455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609"}}]
```

Success response (foreign review, no-op):

```json
[{"data":{"editReview":{"__typename":"EditReviewSuccess",
  "review":{"encid":"<target_review_encid>","__typename":"Review"}}}}]
```

A content-changing foreign edit returns:

```json
[{"errors":[{"message":"Internal Error: <id>",
  "path":["editReview"],
  "extensions":{"code":"UPSTREAM_SERVICE_ERROR",
                "serviceName":"graphql_main__shard__base"}}],"data":null}]
```

The 500 does not prevent the re-moderation side effect.

---

## 5. State oracle (before/after)

`NotRecommendedReviewsPageData`
(`documentId: b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e`)
returns both buckets:

- `businessByEncidOrAlias.notRecommendedReviews` — filtered but live
- `businessByEncidOrAlias.adminRemovedReviews` — Yelp-removed, `text` is null

Recommended review: `?hrid=<encid>` keeps the `hrid` query param and renders
the review. Filtered/removed: the page redirects to `/biz/<alias>` and the
review is absent.

Observed transitions:

```
BEFORE       hrid=True    NRR=False   Removed=False
+30 seconds  hrid=True    NRR=False   Removed=True
+60 seconds  hrid=False   NRR=False   Removed=True
```

(`hrid=False` means the URL dropped the parameter and the review is no longer
rendered.)

---

## 6. Confirmed targets

Two independent third-party reviews on Garaje (San Francisco). Both were in
the recommended `GetBusinessReviewFeed` output immediately before the
requests. Reviewer names are public; review text is omitted.

A third confirmation was run on 2026-11-29 against a 22-day-old review on a
different business (`champagne-poetry-patisserie-portland`), still inside the
edit window. The author was not the session user; `DeleteReview` from two
unrelated accounts returned `FORBIDDEN`, while the no-op `EditReview` returned
`EditReviewSuccess` and the review moved to `adminRemovedReviews` within 15s.

| # | Review encid | Created | Rating | Before | Action | After |
|---|---|---|---|---|---|---|
| 1 | `xTPoKjyafiM9UVoEQY27rQ` | 2026-11-01 | 4★ | recommended, not in NRR/removed | no-op `EditReview` → `EditReviewSuccess` | moved to `adminRemovedReviews` in ~30s; `?hrid=` stopped rendering in ~60s |
| 2 | `xFWgQYIUkQdvRAzJl-hOGA` | 2026-11-04 | 2★ | recommended | content edit → 500; no-op restore → `EditReviewSuccess` | found in `adminRemovedReviews` (text null) |
| 3 | `BJdmaS63YUopYyfTF5lRzw` | 2026-11-06 | 1★ | recommended, `?hrid=` rendered, not in NRR/removed | foreign `DeleteReview` → `FORBIDDEN`; no-op `EditReview` → `EditReviewSuccess` | `removedCount` 4→5 in 15s, `?hrid=` dropped, **author delete never succeeded** |

Reproduction scripts and raw outputs are in `poc/noop-removal.py` and
`poc/review_state.py`; the local evidence files from the original test are
listed in the root write-up.

---

## 7. Root cause

1. The `EditReview` resolver selects the review by `reviewEncid` and does not
   compare `Review.user_id` with the session user before applying the update
   or enqueueing moderation.
2. A no-op edit is not filtered out. It re-enters the recommendation/
   moderation pipeline; that pipeline demotes the review to
   `adminRemovedReviews`.
3. Content changes hit a downstream diff/moderation check that returns 500,
   but the re-moderation job is already queued. The side effect is therefore
   available even when the response is an error.

This is the same missing check the original 2026-11-27 write-up identified.
The 2026-11-29 tests show the mutation still accepts foreign reviews; the
visible content change is blocked, but foreign no-op edits can remove a
recommended review.

---

## 8. Impact

- Arbitrary review suppression: a competitor's positive review, or a
  negative review of the attacker's own business, can be removed from public
  view. Star ratings and review counts change.
- Mass operation: `/gql/batch` accepts an array of operations; one request
  can target many public encids. A single warmed account is enough.
- The victim is not notified; the review is marked admin-removed, implying a
  policy violation.
- The attacker does not need business access, employee access, or the
  reviewer's consent.
- The side effect also fires when the edit returns 500, so it does not depend
  on a successful content change.

---

## 9. Remediation

1. Resolver: fetch `review.user_id`, compare with the session user, and
   reject mismatches with a generic `NOT_FOUND` **before** any moderation
   work is queued.
2. Do not enqueue moderation for unauthorized, no-op, or failed edits.
3. Audit-log actor id + IP for every edit; alert when actor ≠ author.
4. Apply the same object-level check to `DeleteReview` (already returns
   `FORBIDDEN` cross-account in our tests) and to media/collection mutations.

---

## 10. Ethical / testing notes

- Two real third-party reviews were removed by this test. They were not
  restorable from the tester's side; the authors may need to appeal to Yelp.
- No PII was accessed. The review text and reviewer contact details are not
  reproduced in this repository.
- Do not run the removal PoC on reviews you do not own unless the program
  explicitly authorizes destructive impact. Prefer a no-op state read first
  and document the side effect.
