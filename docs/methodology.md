# Methodology: how to think about this bug class

This is the reasoning trail that led from the reported `EditReview` IDOR to
the live removal primitive, plus the checks that keep the results honest.

---

## 1. Model the object state machine first

Before sending mutations, write down the states and the public oracles:

```
recommended  --(moderation)-->  not recommended  --(moderation)-->  admin removed
```

For each state, know:

- where it appears (business page, feed query, NRR bucket),
- what `?hrid=` does,
- whether `text` is present or null,
- which mutation can move it.

The bug is often not "the server returns 200" but "the state moved". A
response code alone is not evidence.

---

## 2. Separate the layers

A GraphQL mutation can fail at several layers:

1. **Session/auth** — no user, or a session that needs step-up. Typical:
   `FORBIDDEN`, `DOWNSTREAM_SERVICE_ERROR`, login redirects.
2. **Resolver authorization** — does the session own the object? Typical:
   `FORBIDDEN` / `NOT_FOUND`.
3. **Input validation** — schema/field values. Typical:
   `BAD_USER_INPUT`, `BAD_ENCID`, `CANNOT_EDIT_TOO_OLD`.
4. **Downstream moderation/business logic** — async pipeline. Typical:
   `UPSTREAM_SERVICE_ERROR` (500) that still has side effects.

The interesting bugs live between layers 2 and 4: the resolver accepts a
foreign object, and the async pipeline does something destructive.

When you see a 500, do not stop. Re-read the public state. A failed content
edit can still enqueue a re-moderation job.

---

## 3. Two-account protocol

Use two independent, **confirmed** accounts:

- Account A authors a review (or picks a public recommended review).
- Account B, with no relationship to the review, sends the mutation.

Controls to isolate:

| Variable | Why it matters |
|---|---|
| Email confirmed? | Unconfirmed accounts get `FORBIDDEN` and hide the real authz behavior. |
| IP/session | Different IPs/UA can trigger step-up or 500s. Keep each account on a stable session. |
| Account age/trust | Fresh accounts may be recommended; flagged accounts get 500/removed on creation. |
| Review age | Older than ~30 days → `CANNOT_EDIT_TOO_OLD`. |
| Review state | Recommended vs NR vs removed changes the behavior. |
| Edit type | No-op vs text change vs rating change are three different paths. |

Run a **self-edit control** (A edits its own review) before concluding a
cross-account failure is authorization. If self-edit also 500s, the listing/
review/account is flagged, not the authz check.

---

## 4. Detection workflow

1. **Find the public object IDs.** Review encids are in the business page
   Apollo state, `?hrid=` permalinks, `GetBusinessReviewFeed`, and the
   `/review_share/` URLs. No guessing is needed.
2. **Capture the before state** with both buckets and `?hrid=`.
3. **Send the smallest mutation** that should require ownership:
   - First a no-op (same text/rating). It isolates authorization from
     content moderation.
   - Then a content change with a benign, reversible delta.
   - Then a rating change.
4. **Read the response at the body level**, not just HTTP 200.
5. **Poll the state** at 30s and 60s. Moderation is asynchronous.
6. **Repeat on a second target** (different review, ideally different
   business) to rule out a listing-specific fraud cluster.
7. **Check blast radius**: does the same mutation accept a batch of IDs?
   Does the side effect fire even when the response is 500?

The discovery sequence for this repo:

```
repo says EditReview is a cross-account IDOR (2026-11-27)
  -> self-edit works (mutation/doc/input confirmed)
  -> unconfirmed account -> FORBIDDEN (account gate, not ownership)
  -> confirmed account -> no-op foreign edit -> EditReviewSuccess
  -> content change -> 500 (no text change)
  -> state check after 30s -> target in adminRemovedReviews
  -> second target, same pattern -> confirmed primitive
```

---

## 5. Traps that produce false conclusions

- **"FORBIDDEN means the IDOR is fixed."** Not necessarily: an unconfirmed
  account or a non-fresh session can produce it. Re-test with a confirmed,
  stable account.
- **"The 500 means nothing happened."** Re-read the state; re-moderation can
  have already been queued.
- **"The no-op is harmless."** A no-op edit re-enters the moderation
  pipeline and can remove a recommended review.
- **"A restore undoes it."** The restore is another edit and another
  moderation event; it can remove the review or fail after removal.
- **"Fresh account = trusted."** The first review may be recommended, then
  the filter re-rolls; heavy activity flips the same account to immediate
  removal.
- **"Same IP is fine."** Two accounts sharing an IP can get inconsistent
  mutations; separate sticky sessions reduce noise, but a shared IP is not
  the root cause of a real authz gap.

---

## 6. Evidence discipline

For every claim, keep:

- the exact request body (operationName, variables, documentId),
- the raw response (including `errors` arrays),
- the state before and after (both buckets + `?hrid=` URL),
- timestamps for the async transition,
- the account encids (not emails/passwords) and whether the email was
  confirmed,
- a second target for reproducibility.

Redact cookies, passwords, mailbox tokens and third-party PII. Public review
encids and reviewer display names are already public, but do not reproduce
review text unnecessarily.

---

## 7. Ethics and side effects

- `EditReview`, `DeleteReview` and the removal primitive act on real user
  content. Prefer self-authored reviews for iteration.
- The removal primitive cannot be undone from the tester side; only the
  author/Yelp can restore. Do not run it on a real review unless the program
  authorizes destructive testing and you have documented the side effect.
- Rate-limit yourself. Rapid create/edit/delete cycles flag accounts and
  listings and make the results unreproducible.
- If a test removes a real review, report it to the program with the encid and
  timestamps so the author can be restored.

---

## 8. Lateral pivot: when the object is locked, find the surface that acts on it

The >30-day removal goal stalled because every review-side mutation hit the
same server-side gate. Continuing to fuzz the same input is low yield. The
useful reframe was:

> Do not ask "which field bypasses the `EditReview` gate". Ask "which
> user-controlled field causes the backend to perform an action?"

Two questions generate candidates quickly:

1. **What does the backend dereference?** URL fields, webhook fields,
   import-from-URL, image/avatar fetchers, "verify your site" flows.
2. **Which object does the caller already legitimately control?** A business
   page is attacker-owned; its link fields are writable with no special
   privilege.

In this case the business profile bundle exposed `websiteUrl`, `menuUrl` and
similar free-form link fields. Setting only `websiteUrl` to a unique webhook
path produced a `GET` from Yelp production AWS within seconds. That is a real
server-side fetch, not a browser prefetch, because the token was unique and
the source IP/UA were the backend's.

General form of the pivot:

```
goal blocked on object X
  -> list mutations on adjacent objects you own
  -> rank fields the server must dereference (URLs, imports, previews)
  -> unique-token test (webhook) before any exploit attempt
  -> classify: browser / CDN / backend (source IP + UA + timing)
  -> test redirect handling (public redirector -> second token)
  -> test validation boundaries (direct private IP vs redirect to it)
  -> restore state, keep the raw request/response and hit log
```

Controls that stop the classic false positives:

| False positive | Control |
|---|---|
| The page itself fetched the URL | Unique token; compare source IP with your own |
| CDN/crawler prefetch | UA + ASN + hit timing; repeat with a fresh token |
| The response proves the fetch | It does not — only the out-of-band hit does |
| Redirect test hit a cache | Second, unrelated redirector and a fresh unique path |
| Validation looks solid | Test the same blocked address through a redirect |

Scope note: URL-fetch fields are still real user data paths. Use your own
business page, a webhook you control, and restore the field. Do not point the
fetcher at third-party infrastructure or internal ranges beyond a single
reachability check.
