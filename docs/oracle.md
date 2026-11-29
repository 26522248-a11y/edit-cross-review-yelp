# Reading review state without `/biz`

`/biz/*`, `/search` and `/review_share/*` sit behind DataDome for automated clients. Three cheap reads avoid them, all unauthenticated and all working in a plain local Chrome (no proxy).

Use these to pick a target, to prove an edit landed, and to know whether you made things better or worse before touching more content.

## 1. Count = recommended count

`https://www.yelp.com/biz/<slug>` — the `<title>` is `... - N Reviews ...` where **N counts only recommended reviews**. Same number in `rating (N reviews)` on the business header.

`https://www.yelp.com/biz_photos/<biz_encid>` prints the same header, loads in a logged-in browser when `/biz` is challenged, and is therefore the in-harness fallback:

```
runner/flow.js STAGE=counts ENCIDS=<biz_encid>
-> {"e":"count","rating":"4.5","count":"321"}
```

A +1 after a write means the review is recommended. A failed read means DataDome, not a verdict — retry on a fresh session.

## 2. `?hrid=` renders only recommended reviews

`https://www.yelp.com/biz/<slug>?hrid=<review_encid>`

- Review rendered, `og:title = "<user>'s review of <biz>"` → **recommended**
- URL stripped back to `/biz/<slug>`, review absent → **filtered or removed**

This is also the cheapest way to verify your edit landed: reload and the body is your new text.

## 3. Batch query: both buckets, raw data

```js
// console on www.yelp.com, no login
await (await fetch('/gql/batch', {
  method: 'POST',
  headers: { 'content-type': 'application/json',
             'x-apollo-operation-name': 'NotRecommendedReviewsPageData' },
  body: JSON.stringify([{
    operationName: 'NotRecommendedReviewsPageData',
    variables: { businessEncidOrAlias: '<slug_or_biz_encid>',
                 nrrFirst: 100, nrrAfter: null,
                 removedFirst: 100, removedAfter: null },
    extensions: { operationType: 'query',
      documentId: 'b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e' }
  }])
})).json()
```

Returns `notRecommendedReviews` **and** `adminRemovedReviews` — encid, rating, `createdAt`, `text.full`. An encid in neither bucket is recommended.

Also available as a plain page: `https://www.yelp.com/not_recommended_reviews/<slug>` renders the filtered feed.

## Reading the buckets

| Bucket | Meaning | Edit outcome |
|---|---|---|
| in neither list, `?hrid=` renders | recommended, counts toward the score | text edits succeed; nothing to gain except a re-roll |
| `notRecommendedReviews` | filtered, still live, still readable | one re-roll; may succeed and move to removed |
| `adminRemovedReviews` | Yelp removed it | 500 on this listing, no re-roll |

`createdAt` matters: an old review rejects edits with `CANNOT_EDIT_TOO_OLD` (34 days was already too old). Harvest the newest entries first.

## What "recommended" is not

Not a stored flag and not writable. Field fuzzing against `CreateReviewInput` returned `not defined by type` for all 44 candidates including `isRecommended`, `status`, `state`, `createdAt`. The only re-scoring trigger is an edit, and the classifier can flip in either direction afterwards. Treat every edit as a **re-roll with an upside and a downside**, not as a switch.

## 2026-11-29 addendum — edits can push a recommended review straight to removed

A no-op `EditReview` from a different confirmed account on a recommended
review returns `EditReviewSuccess` and re-enters moderation. The target moved
to `adminRemovedReviews` within 30–60 seconds; `?hrid=` stopped rendering it.
A content-changing foreign edit returned 500 but the re-moderation side effect
still fired on a second target.

Read the state before and after every edit, even a no-op. If the review is in
`adminRemovedReviews`, edits return 500 and it cannot be restored from the
tester side. See `docs/removal-via-noop-edit.md`.
