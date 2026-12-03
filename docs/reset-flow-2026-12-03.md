# Password Reset Flow — 2026-12-03

> Account-takeover hypothesis testing on an owned consumer account.
> No secrets, reset links, or tokens in this file. Do not publish the actual reset URL.

## 1. Why this was tested

The reset flow was previously blocked by DataDome on `/forgot`, `/forgot/ajax`, and `/forgot/request-reset`.
A manually solved DataDome session finally allowed the SPA reset flow to run end to end on an owned account.

The hypotheses were:

1. **Host-header injection** — make the reset email link point to an attacker-controlled host.
2. **Duplicate email** — add an already-registered victim email and use reset/account confusion for ATO.
3. **Token binding** — use a reset token issued for account A to reset account B.
4. **Token lifecycle** — replay a used token, reuse after a new request, or use after password change.
5. **Email parameter pollution** — change the target account via a client-supplied email/user id.

All were closed in the tested setup.

---

## 2. Working reset request (owned account)

1. Open `https://www.yelp.com/forgot` in a visible browser.
2. Solve the DataDome slider manually.
3. Enter the owned email and submit.
4. The reset email has:
   - Subject: **“Reset your password”**
   - Link: `https://www.yelp.com/forgot/reset/redirect/<token>`
   - Token: 22-char URL-safe value (approx. 128 bits).
5. Opening the link redirects to `/forgot/reset`, shows the token-bound email, and requires:
   - new password + confirm password
   - hidden `csrftok` and hidden `code` (the token)
   - hCaptcha (visible challenge in the tested session)
6. On success, the browser lands on the account page and the password is changed.

The reset form has **no email input**; the displayed email comes from the token.

---

## 3. Test results

### 3.1 Host-header injection — CLOSED

Request the reset with `X-Forwarded-Host: evil.example` and/or `X-Forwarded-Server: evil.example`.

Observed email link:

```text
https://www.yelp.com/forgot/reset/redirect/<token>
```

- The host stayed `www.yelp.com`; the header was ignored.
- The normal reset link was also `www.yelp.com`.
- No attacker-controlled host, path, or query was injected into the email.

Conclusion: no host-header reset poisoning. Do not report.

### 3.2 Duplicate email — CLOSED

Using an owned account with a valid current password, attempt to add an email already registered to another owned account.

Observed:

```text
The email address you entered has already been registered.
```

- The current password was accepted (the duplicate check fired, not a password error).
- No duplicate primary email was created.
- No account merge/confusion.

Conclusion: duplicate email is rejected server-side. Do not report as ATO.

### 3.3 Token binding — CLOSED

- The reset page displays the email bound to the token.
- Adding `?email=<other-owned-email>` to the redirect URL or the `/forgot/reset` page does **not** change the displayed email.
- The form has no email/user-id input; the hidden `code` is the token.
- A token issued for account A cannot be swapped to account B via URL/query/body fields.

Conclusion: token is bound server-side to the account; no cross-account token use.

### 3.4 Token lifecycle — partially tested, no ATO

- An older token was rejected after a new reset request was made; the page returned
  “Your password reset link has expired.”
- Exact separation between **time expiry** and **new-request invalidation** was not completed.
- A used token was not successfully replayed in the tested flow (the page/form required a new hCaptcha and the old token was no longer accepted).
- No password-reset token appeared in a response body, Referer, or URL of any third-party resource.

Conclusion: no replay/leak ATO found. Remaining nuance: exact expiry vs invalidation, and token use after password change, could be tested in a future run with two owned accounts and a clean browser.

### 3.5 Email parameter pollution — CLOSED

- `?email=` is ignored by the reset page.
- The form does not include an email field.
- The hidden `code` and `csrftok` are the only identifiers.
- Adding extra `email`/`user_id` fields to the POST was not shown to change the target; the page stayed bound to the token account.

Conclusion: no client-controlled target account. Do not report.

### 3.6 hCaptcha

- The reset submission requires hCaptcha in the tested browser.
- DataDome can be solved manually; the hCaptcha challenge is separate.
- Automated Playwright attempts failed at hCaptcha/DataDome; a manual solve in a visible browser was required.
- The hCaptcha token is single-use and page-bound; no replay was observed.

---

## 4. Evidence / artifacts (local only)

| Artifact | Content |
|---|---|
| `reset_new.png` | DataDome challenge on `/forgot` |
| `reset_after_slider.png` | “You have been blocked” after automated slider |
| `reset_new2.png` / `reset_new3.png` | challenge attempts with different proxy sessions |
| `reset_xfh.png` / `reset_xfh2.png` | reset form and “Message Sent” with XFH headers |
| `reset_email_param.png` | reset page with `?email=` ignored |
| `reset_link_page.png` / `reset_password_done.png` | reset form fields and hCaptcha error |
| `human_reset_ready.txt` / `human_password_done.txt` | manual-solve state notes |
| `human_reset_cookies.json` / `state_human_reset.json` | local session state (secret; not published) |

Do not publish the actual reset link or token. The screenshots may contain the owned email; redact before sharing publicly.

---

## 5. What would be needed for a future reset test

1. A clean browser/proxy that passes DataDome without a block.
2. Two owned accounts (A and B) and two owned inboxes.
3. A human to solve hCaptcha once per reset submission.
4. A precise test matrix:
   - request reset for A; use token with B email in URL/body/header;
   - request reset for A twice; check old vs new token;
   - change password with token; replay same token;
   - open reset link from a different browser/IP;
   - check Referer to third-party resources on the reset page.
5. Restore passwords and document exact timestamps.

Until then, the reset flow is considered **closed for ATO** in this research.
