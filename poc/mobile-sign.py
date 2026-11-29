#!/usr/bin/env python3
"""Reference implementation of Yelp Android's GraphQL request signing.

Recovered from com.yelp.android 26.48.0 (classes.dex):
  - Lcom/yelp/android/ug1/b;->intercept   (header set + canonical string)
  - Lcom/yelp/android/ht1/f;-><clinit>    (HMAC key constants, reversed Base64)
  - Lcom/yelp/android/xf1/a;->a           (X-Ctx-Srv-Override builder)

The production edge answered HTTP 400 to every body shape tried, so this is a
research artifact, not a working client. See docs/cannot-edit-too-old.md §4.

Usage:
  uv run --with curl_cffi python poc/mobile-sign.py --token <authToken> [--send]
  uv run --with curl_cffi python poc/mobile-sign.py --dump
"""
import argparse
import base64
import hashlib
import hmac
import json
import time
import uuid

# Decoded from the reversed-Base64 char[] payloads in ht1/f <clinit>.
# Default (empty environment) branch uses h; a non-empty environment uses k.
KEYS = {
    "h": "2?WVXCjD8X&jgdj42Nst~[_ck_cn9",   # reverse("=kjbj91aj91W+R3cOJDNqR2ZqZCW4QkaDhlVX9jM")
    "k": "uG_(;TWh_P[jpV3(BwO6q?kLWk&%^",   # reverse("=4VJms2VMt2PxZzT3JEKzYFcqtFUfh2VUtDKfdUd")
}

URL = "https://graphql-mobile-api.yelp.com/gql/mobile"
UA = "Yelp/26.48.0 (Linux; Android 14; Pixel 7)"
SIGNED = [  # ug1/b->f, in order
    "X-Nonce",
    "X-Screen-Scale",
    "User-Agent",
    "X-Device-ID",
    "X-Device-Lang",
    "X-Device-Region-Format",
]
APQ = {
    "operationName": "GetUserLocationFromIpAddress",
    "variables": {},
    "extensions": {"persistedQuery": {
        "version": 1,
        "sha256Hash": "b0ada5d39de56594aa10c3db1b6e19bf4d0973d1d8b6f5d0f048cce646af5df0",
    }},
}


def build_headers(token, key_name="h", host="graphql-mobile-api.yelp.com"):
    nonce = base64.b64encode(uuid.uuid4().bytes).decode()[:16] + "," + str(int(time.time()))
    h = {
        "accept": "*/*",
        "content-type": "application/json",
        "user-agent": UA,
        "x-device-id": str(uuid.uuid4()),
        "x-device-lang": "en",
        "x-device-region-format": "US",
        "x-screen-scale": "2.625",
        "x-foregrounded": "true",
        "x-bunsen-mam": json.dumps({}),
        "x-consumer-auth-token": token,
        "x-request-id": str(uuid.uuid4()),
        "x-ctx-srv-override": "graphql_gateway.main=" + host,
        "apollographql-client-name": "yelp-android",
        "apollographql-client-version": "26.48.0",
        "x-nonce": nonce,
    }
    canonical = "POST\n" + URL + "\n" + "\n".join(
        name.lower() + ":" + h[name.lower()].strip() for name in SIGNED
    )
    digest = hmac.new(KEYS[key_name].encode(), canonical.encode(), hashlib.sha256).digest()
    h["x-signature"] = base64.b64encode(digest).decode()
    return h, canonical


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--token", help="authToken from LoginByOtp")
    ap.add_argument("--key", choices=sorted(KEYS), default="h")
    ap.add_argument("--host", default="graphql-mobile-api.yelp.com")
    ap.add_argument("--send", action="store_true", help="POST the signed request")
    ap.add_argument("--dump", action="store_true", help="print the recovered keys and exit")
    args = ap.parse_args()

    if args.dump:
        print(json.dumps({k: {"key": v} for k, v in KEYS.items()}, indent=2))
        return
    if not args.token:
        ap.error("--token is required unless --dump is used")

    headers, canonical = build_headers(args.token, args.key, args.host)
    print(json.dumps({"headers": headers, "canonical": canonical}, indent=2))

    if args.send:
        from curl_cffi import requests
        r = requests.post(URL, headers=headers, data=json.dumps(APQ),
                          impersonate="chrome", timeout=40)
        print(json.dumps({"status": r.status_code,
                          "content_type": r.headers.get("content-type"),
                          "body": r.text[:500]}, indent=2))


if __name__ == "__main__":
    main()
