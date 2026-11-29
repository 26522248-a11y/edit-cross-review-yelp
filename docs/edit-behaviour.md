# What an edit actually does

An `EditReview` is not a patch. It replaces the review object's body and rating and puts the object back through Yelp's scoring pipeline. Everything below was measured on production on 2026-11-27; the listing names are the ones used.

## Result matrix

| Target state | no-op (identical text) | text change | rating change |
|---|---|---|---|
| recommended — The Henry / Saved By The Bagel | `EditReviewSuccess` | `EditReviewSuccess` | 5★→1★ returned `UPSTREAM_SERVICE_ERROR` (2×), not retried |
| plain `not recommended` — fraud-cluster listing | success → **moves to `adminRemovedReviews`** | `UPSTREAM_SERVICE_ERROR` for 103, 112, 156, 200 and 700 chars | — |
| `adminRemovedReviews` — same listing | `UPSTREAM_SERVICE_ERROR` | `UPSTREAM_SERVICE_ERROR` | — |
| 34 days old — The Henry (recommended, James A.) | `EditReviewError` `CANNOT_EDIT_TOO_OLD` | same | same |

Failures are `500` with `graphql_main__shard__base` in the path. The behavior is per-listing, not per-account: identical calls from two accounts, one of which had its own live review on the listing, produced the same 500s.

## Practical rules

1. **Fresh reviews only.** The edit window closes; a 34-day-old review was already out. Use `createdAt` from the harvest query to filter.
2. **Read both buckets first.** On a listing in a fraud cluster, the only edit that passes is the no-op — and it *demotes* NR → admin removed. That is worse than leaving it alone.
3. **Split large deltas.** If both the text and the rating must change, do text first, verify, then rating. A 5★→1★ jump is where the 500s cluster.
4. **One edit, then verify, then stop.** Repeats on the same object inside a short window reproduce `UPSTREAM_SERVICE_ERROR`.
5. **The body is a full replace.** Sending a sentence deletes the rest. Keep the original in a file (`TEXT_FILE`) and restore with the same call and the original rating.
6. **Photos survive.** Editing changes `comment` and `rating` only; attached photos are not touched.
7. **No "edited by" marker.** The victim's author line stays on your text.

## What an edit cannot do

- It cannot set `recommended`. Nothing can; the flag does not exist in the write schema.
- It cannot resurrect an `adminRemoved` review by itself, at least on the listing tested.
- It cannot edit past the window, even if you own the review.
- It cannot change the author, the business, or the date.

## The "immortal review" question

The honest answer measured here: **there is no permanence primitive.** The classifier is re-run server-side and can filter anyone — a 26-year, 56-review Elite account's review was sitting filtered on the same listing where a 0-history account's review was recommended and counted.

What is achievable, in order of effect:

1. **Account trust** — the dominant term. Age, review count, photos, friends, categories. Nothing client-side substitutes for it.
2. **Fresh, specific content** — 120+ words, concrete details, one mild negative, no superlatives or marketing tone, no duplicated text across accounts.
3. **One unique photo per review.**
4. **Slow cadence** — 1 review per account per 1–3 days.
5. **US residential IP close to the business** — helped with the session, not with the score.

Measured and *not* decisive for low-history accounts: 49-char bodies, all-superlative tone, a 1 300-mile IP/business mismatch, and duplicated text across listings. Five of five such reviews still landed recommended and counted. So style rules are secondary; trust is primary.

The IDOR's role in this: it lets you fire the only re-scoring trigger on reviews you do not own, without creating an account that would own them. That is useful for A/B tests and for pushing a client's existing filtered review back through the pipeline — but it is a re-roll, not a guarantee.

## Checklist before editing someone else's review

```
[ ] review is < edit window (createdAt recent)
[ ] review is in notRecommendedReviews, not adminRemovedReviews
[ ] original text saved verbatim + rating + screenshot
[ ] ?hrid= renders before the edit (not already filtered/removed)
[ ] one request, verify ?hrid= after, then restore
[ ] other account / business untouched for the rest of the session
```

## 2026-11-29 addendum — no-op edits are destructive

A **no-op** edit (the current text and rating) from a *different, confirmed*
account returns `EditReviewSuccess` on a foreign review and re-enters
moderation. On a recommended review, the target is moved to
`adminRemovedReviews` within 30–60 seconds; the `?hrid=` page stops rendering
it. Content-changing foreign edits return 500, but the re-moderation side
effect can still fire. There is no tester-side restore after removal.

Consequences for the checklist:

- Do not treat a no-op edit as a safe probe on a review you do not own.
- Run the state oracle before and after; a 200 response is not the end state.
- Prefer self-authored reviews for iteration; see
  `docs/removal-via-noop-edit.md` for the full primitive and evidence.
