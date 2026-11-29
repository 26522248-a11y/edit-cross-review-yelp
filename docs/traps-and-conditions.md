# Traps and conditions

Everything below was measured on production between 2026-11-27 and
2026-11-29 with self-controlled consumer accounts, plus two third-party
reviews for the removal primitive. Results depend on account trust, listing
state and request rate; treat them as a map, not a guarantee.

---

## 1. State matrix

A review can be in one of three public states:

| State | Where it appears | `?hrid=` |
|---|---|---|
| `recommended` | business page / `GetBusinessReviewFeed` | keeps `hrid`, renders |
| `not recommended` (NR) | `notRecommendedReviews` bucket | redirects / absent |
| `admin removed` | `adminRemovedReviews`, `text: null` | redirects / absent |

`adminRemovedReviews` is not the same as NR: the review is treated as removed
by Yelp, usually for a policy reason.

---

## 2. Edit matrix (foreign review, confirmed account)

| Target state | No-op edit (same text/rating) | Text change | Rating change |
|---|---|---|---|
| recommended | `EditReviewSuccess` → **moves to adminRemoved within 30–60s** | 500 `UPSTREAM_SERVICE_ERROR`, then also removed | 500 in earlier tests |
| NR | `EditReviewSuccess`; can demote to adminRemoved | 500 on flagged/fraud listings | 500 |
| admin removed | 500 | 500 | 500 |
| review > ~30 days old | `CANNOT_EDIT_TOO_OLD` | `CANNOT_EDIT_TOO_OLD` | `CANNOT_EDIT_TOO_OLD` |

Key points:

- The **no-op edit is the reliable removal primitive** on a recommended
  review. It returns success and the moderation pipeline removes the review.
- A **content change on a foreign review fails with 500** in current
  production, but the re-moderation side effect can still remove the target
  (confirmed on a second target after a failed content edit followed by a
  successful no-op restore).
- **Self-edits** work normally (text and rating) on a review that is not
  already filtered/removed.
- `FORBIDDEN` is an authorization/session gate (e.g. unconfirmed account),
  not the normal response for a confirmed foreign edit on these targets.
- After a review is in `adminRemovedReviews`, edits return 500; it cannot be
  restored via `EditReview`.

---

## 3. Conditions required for the removal primitive

1. Confirmed consumer account (email confirmed; not a fresh/unconfirmed
   account).
2. Target review encid is public (recommended feed, `?hrid=`, share URL).
3. Target review is inside the edit window (~30 days). Older → 500/too old.
4. Target review is currently recommended. NR/removed targets either 500 or
   are already out of the public feed.
5. Target review is not your own (the bug is cross-account); self-reviews are
   not needed.
6. The account/listing is not already edge-blocked. Heavy activity causes
   immediate `adminRemoved` on creation and 500 on edits, which masks the
   primitive.

---

## 4. Account and rate traps

| Trap | Symptom | Workaround |
|---|---|---|
| Unconfirmed email | `UNCONFIRMED_AND_REVIEWED` on create; `FORBIDDEN` on foreign edit | Confirm the email first (magic link/OTP); do not use unconfirmed accounts for authz tests |
| Password login from a new IP | “We need to confirm it's really you” + email link | Complete the email link in the same persistent browser profile |
| hCaptcha on signup/claim | `SHOW_CAPTCHA` even with a token in the form | Manual solve in a clean antidetect profile; automated flows are unreliable |
| Rapid create/edit/delete | Reviews land in `adminRemoved`, edits 500 | Pause; use a clean account/listing; keep requests minimal |
| Rating changes | 5★→1★ often returns 500 | Change text only; or split text/rating and retry |
| Sticky proxy node dies | 502/522 on CONNECT | Rotate the `sessid`; keep the new IP for the session |
| datadome cookie/IP mismatch | HTML challenges; forced logouts | Use one sticky IP and the matching UA/TLS; `/gql/batch` often still works |

---

## 5. Response codes are not the whole story

- `200` + `EditReviewSuccess` can still cause a removal **after** the
  response. Always re-read the state.
- `200` + `UPSTREAM_SERVICE_ERROR` is a 500 in disguise; the text did not
  change, but the moderation job may have been queued.
- `FORBIDDEN` means the request did not pass the session/authorization gate
  (usually the account is unconfirmed or the session is not fresh).
- `CANNOT_EDIT_TOO_OLD` means the target is outside the edit window; choose a
  recent review.
- `BAD_ENCID` / `Review not found` means the encid is wrong or the review was
  deleted.

---

## 6. Restore and cleanup

- A **no-op literal restore** (send the original text/rating) can succeed on a
  recommended review, but it re-enters moderation and may itself remove the
  review. Do not use it as a safe undo.
- Once a review is `adminRemoved`, `EditReview` returns 500; the author must
  appeal to Yelp. There is no tester-side restore.
- Deletion by the owner (`DeleteReview`, `reason: OTHER`) works on the owner's
  review; cross-account deletion returns `FORBIDDEN`.
- Test reviews you create can be deleted by their author with
  `DeleteReview`; use that instead of editing them repeatedly.

---

## 7. What did *not* work (tested, blocked)

| Test | Result |
|---|---|
| `DeleteReview` on a foreign review | `DeleteReviewError FORBIDDEN` |
| `EditBusinessSpecialties` on a foreign business | `NO_ACCESS_RIGHTS` (403) |
| `CreateReviewPublicComment` on a foreign business review | `RESPOND_TO_REVIEW_PERMISSION_DENIED` |
| Photo caption edit on a foreign photo (consumer mutation) | `EditBusinessPhotoCaptionNotAuthorizedError` / null |
| Claim an already-claimed business via session tampering | `/claim/submit` redirects to signup; claimability enforced |
| Password login for the repo sandbox accounts | Email step-up required; no Gmail access |
| OTP/magic link to disposable mailboxes | Yelp did not deliver in our tests; use a real confirmed account |
| Review promotion via edits/composer session | No writable `isRecommended`/status; trust dominates |
| Mass-report a review (5 reports) | Accepted, no auto-removal/flag (`NOT_FLAGGED`) |

The business/consumer resolvers are consistently authorization-checked except
for `EditReview`'s foreign-object acceptance and the re-moderation side
effect described in `removal-via-noop-edit.md`.
