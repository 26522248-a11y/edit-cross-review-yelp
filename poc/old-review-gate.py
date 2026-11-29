#!/usr/bin/env python3
"""Probe the CANNOT_EDIT_TOO_OLD edit window for a review.

Reads the business review feed, finds the review, computes its age and prints
the expected gate. It only sends the no-op EditReview when --confirm is given.

WARNING: on a review younger than ~30 days the no-op edit is NOT harmless: it
re-enters moderation and moves the review to adminRemovedReviews. The script
refuses to mutate a young review unless --allow-young is also passed.

Usage:
  uv run --with curl_cffi python poc/old-review-gate.py \
      --state session.json --biz <business_encid> --review <review_encid> \
      [--confirm] [--allow-young]

session.json is a storage-state-like JSON:
  {"ua": "<chrome ua>", "cookies": [{"name":..., "value":..., "domain":...}, ...]}
"""
import argparse
import datetime as dt
import json
import os
import sys

from curl_cffi import requests

FEED_DOC = "dc826b1825d439ff8c6e55d1362cb1dd1222b829cc07e1cf866797fda9324723"
EDIT_DOC = "455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609"
WINDOW_DAYS = 30


def build_session(state_path, proxy):
    st = json.load(open(state_path))
    ua = st.get("ua") or (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
    )
    s = requests.Session(
        impersonate="chrome",
        proxies={"http": proxy, "https": proxy} if proxy else None,
        timeout=50,
    )
    for c in st["cookies"]:
        if "yelp.com" in c["domain"]:
            s.cookies.set(c["name"], c["value"], domain=c["domain"], path=c.get("path", "/"))
    return s, ua


def headers(ua, op):
    return {
        "accept": "*/*",
        "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json",
        "origin": "https://www.yelp.com",
        "referer": "https://www.yelp.com/",
        "user-agent": ua,
        "x-apollo-operation-name": op,
    }


def feed(s, ua, biz):
    variables = {
        "eliteAllStarSourceFlow": "biz_page_review_feed",
        "fetchMediaReviewContent": False,
        "photoSize": "SQUARE_348",
        "encBizId": biz,
        "reviewsPerPage": 20,
        "selectedReviewEncId": "",
        "hasSelectedReview": False,
        "sortBy": "RELEVANCE_DESC",
        "ratings": [5, 4, 3, 2, 1],
        "queryText": "",
        "isSearching": False,
        "after": None,
        "isTranslating": False,
        "translateLanguageCode": "en",
        "reactionsSourceFlow": "businessPageReviewSection",
        "guv": "B10180CE4D35872D",
        "minConfidenceLevel": "HIGH_CONFIDENCE",
        "highlightType": "",
        "highlightIdentifier": "",
        "isHighlighting": False,
    }
    body = [{
        "operationName": "GetBusinessReviewFeed",
        "variables": variables,
        "extensions": {"operationType": "query", "documentId": FEED_DOC},
    }]
    r = s.post("https://www.yelp.com/gql/batch", headers=headers(ua, "GetBusinessReviewFeed"),
               data=json.dumps(body))
    j = r.json()
    b = (j[0].get("data") or {}).get("business") or {}
    return [e["node"] for e in (b.get("reviews") or {}).get("edges") or []]


def noop_edit(s, ua, review):
    variables = {"input": {
        "reviewEncid": review["encid"],
        "rating": review.get("rating"),
        "comment": (review.get("text") or {}).get("full", ""),
        "reviewOrigin": "biz-details-war-button",
    }}
    body = [{
        "operationName": "EditReview",
        "variables": variables,
        "extensions": {"operationType": "mutation", "documentId": EDIT_DOC},
    }]
    r = s.post("https://www.yelp.com/gql/batch", headers=headers(ua, "EditReview"),
               data=json.dumps(body))
    try:
        j = r.json()
        op = (j[0].get("data") or {}).get("editReview") or {}
        return {"status": r.status_code, "typename": op.get("__typename"), "code": op.get("code")}
    except Exception:
        return {"status": r.status_code, "raw": r.text[:300]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", required=True)
    ap.add_argument("--biz", required=True, help="business encid")
    ap.add_argument("--review", required=True, help="review encid")
    ap.add_argument("--proxy", default=os.environ.get("YELP_PROXY", ""))
    ap.add_argument("--confirm", action="store_true", help="actually send the no-op EditReview")
    ap.add_argument("--allow-young", action="store_true",
                    help="allow mutating a review inside the window (destructive)")
    args = ap.parse_args()

    s, ua = build_session(args.state, args.proxy or None)
    nodes = feed(s, ua, args.biz)
    node = next((n for n in nodes if n.get("encid") == args.review), None)
    if not node:
        print(json.dumps({"error": "review not in the first page of the feed"}, indent=2))
        sys.exit(2)

    created = (node.get("createdAt") or {}).get("localDateTimeForBusiness")
    age = None
    if created:
        age = (dt.datetime.now(dt.timezone.utc) -
               dt.datetime.fromisoformat(created).astimezone(dt.timezone.utc)).days
    out = {
        "review": args.review,
        "created_at": created,
        "age_days": age,
        "window_days": WINDOW_DAYS,
        "expected": "editable" if (age is not None and age <= WINDOW_DAYS) else "CANNOT_EDIT_TOO_OLD",
    }
    if not args.confirm:
        print(json.dumps(out, indent=2))
        return
    if age is not None and age <= WINDOW_DAYS and not args.allow_young:
        out["refused"] = "review is inside the window; a no-op edit would remove it (pass --allow-young)"
        print(json.dumps(out, indent=2))
        sys.exit(3)
    out["result"] = noop_edit(s, ua, node)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
