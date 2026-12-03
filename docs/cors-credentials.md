# CORS with Credentials — `business.yelp.com` (7.4)

> Confirmed finding. Read-only without a WordPress-authenticated victim; do not overclaim.

## Asset

`https://business.yelp.com/wp-json/*` (WordPress / WP Engine).

## Issue

The WordPress REST API reflects an arbitrary `Origin` and returns
`Access-Control-Allow-Credentials: true`. Preflight also allows
`Authorization` and `X-WP-Nonce`. A malicious origin can therefore issue
credentialed cross-origin reads when a victim has a WordPress session.

## Vector

`AV:N/AC:L/PR:N/UI:R/S:C/C:H/I:N/A:N` = **7.4**.

## Headers-only proof

```http
GET /wp-json/ HTTP/1.1
Host: business.yelp.com
Origin: https://evil.example
User-Agent: Mozilla/5.0
```

Look for:

```text
Access-Control-Allow-Origin: https://evil.example
Access-Control-Allow-Credentials: true
```

Also test:

- `GET /wp-json/wp/v2/settings`
- `GET /wp-json/wp/v2/users/me?context=edit`

## Browser proof

`poc/cors-check.js`:

1. Launches Chrome.
2. Serves a local `https://evil.example` page via Playwright routing.
3. Runs `fetch('https://business.yelp.com/wp-json/...', {credentials:'include'})`.
4. Records status/body and the `Access-Control-*` headers.

Run:

```powershell
node poc/cors-check.js
```

## Limitations / why not 8+

- WordPress login is Okta/employee-only; a normal Yelp business account does not authenticate WordPress.
- No `wp_rest` nonce was found in REST responses; Yoast/OptinMonster nonces are only in HTML, which CORS cannot read.
- No write/RCE demonstrated.
- Headers alone are not 7.4: a WordPress-authenticated victim is required for real impact.

## Evidence

Local research artifacts: `cors_evidence.json`, `wp_cors_test.js`, `cors_headers.js`.
Do not publish cookies or session data.
