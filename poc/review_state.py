#!/usr/bin/env python3
"""State oracle for a Yelp review.

Reads the two moderation buckets and the public ?hrid= view. Does not modify
anything.

Usage:
  uv run --with curl_cffi python poc/review_state.py \
      --state session.json --biz <business_encid_or_alias> \
      --alias <business_alias> --review <review_encid>

session.json is a storage-state-like JSON:
  {"ua": "<chrome ua>", "cookies": [{"name":..., "value":..., "domain":..., "path":...}, ...]}
The `datadome` cookie and UA must match the proxy IP/TLS that produced them.
"""
import argparse
import json
import os

from curl_cffi import requests

NRR_DOC = "b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"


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
            s.cookies.set(
                c["name"], c["value"], domain=c["domain"], path=c.get("path", "/")
            )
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


def query_buckets(s, ua, biz):
    body = [{
        "operationName": "NotRecommendedReviewsPageData",
        "variables": {
            "businessEncidOrAlias": biz,
            "nrrFirst": 100,
            "nrrAfter": None,
            "removedFirst": 100,
            "removedAfter": None,
        },
        "extensions": {"operationType": "query", "documentId": NRR_DOC},
    }]
    r = s.post("https://www.yelp.com/gql/batch", headers=headers(ua, "NotRecommendedReviewsPageData"),
               data=json.dumps(body))
    try:
        j = r.json()
        b = (j[0].get("data") or {}).get("businessByEncidOrAlias") or {}
        return {
            "nrr": b.get("notRecommendedReviews") or {},
            "removed": b.get("adminRemovedReviews") or {},
            "raw_status": r.status_code,
        }
    except Exception:
        return {"error": r.text[:300], "raw_status": r.status_code}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", required=True)
    ap.add_argument("--biz", required=True, help="business encid or alias")
    ap.add_argument("--alias", help="business alias for the ?hrid= check")
    ap.add_argument("--review", required=True)
    ap.add_argument("--proxy", default=os.environ.get("YELP_PROXY", ""))
    args = ap.parse_args()

    s, ua = build_session(args.state, args.proxy or None)
    out = {"review": args.review, "biz": args.biz}
    buckets = query_buckets(s, ua, args.biz)
    out["nrr_total"] = (buckets.get("nrr") or {}).get("totalCount")
    out["removed_total"] = (buckets.get("removed") or {}).get("totalCount")
    out["in_nrr"] = args.review in json.dumps(buckets.get("nrr") or {})
    out["in_removed"] = args.review in json.dumps(buckets.get("removed") or {})
    if args.alias:
        pv = s.get(
            f"https://www.yelp.com/biz/{args.alias}?hrid={args.review}",
            headers={"accept": "text/html", "user-agent": ua},
            timeout=50,
        )
        out["hrid_kept"] = f"hrid={args.review}" in pv.url
        out["final_url"] = pv.url
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
