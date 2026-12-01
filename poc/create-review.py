#!/usr/bin/env python3
"""Post a Yelp review over the network API (one GraphQL request).

Requires a logged-in consumer session (confirmed email). Without --confirm the
script only prints the request body. With --delete it removes the review again
using DeleteReview, which is useful for tests that should not leave content.

Usage:
  uv run --with curl_cffi python poc/create-review.py \
      --state consumer.json --biz <business_encid> \
      --rating 5 --text "The service was prompt and the staff were helpful." \
      [--origin review-feed] [--proxy http://...] [--confirm] [--delete]

state.json is a storage-state-like JSON:
  {"ua": "<chrome ua>", "cookies": [{"name":..., "value":..., "domain":...}, ...]}
"""
import argparse
import json
import sys

from curl_cffi import requests

CREATE_DOC = "e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63"
DELETE_DOC = "2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9"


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


def gql(s, ua, op, doc, variables):
    body = [{
        "operationName": op,
        "variables": variables,
        "extensions": {"operationType": "mutation", "documentId": doc},
    }]
    headers = {
        "accept": "*/*",
        "accept-language": "en-US,en;q=0.9",
        "content-type": "application/json",
        "origin": "https://www.yelp.com",
        "referer": "https://www.yelp.com/",
        "user-agent": ua,
        "x-apollo-operation-name": op,
    }
    r = s.post("https://www.yelp.com/gql/batch", headers=headers, data=json.dumps(body))
    return r.status_code, body, r.text


def result_node(text):
    try:
        return json.loads(text)[0]["data"]
    except Exception:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state", required=True, help="storage-state JSON with consumer session cookies")
    ap.add_argument("--biz", required=True, help="business encid (22 chars)")
    ap.add_argument("--rating", type=int, required=True, choices=[1, 2, 3, 4, 5])
    ap.add_argument("--text", required=True, help="full review body")
    ap.add_argument("--origin", default="biz-details-war-button")
    ap.add_argument("--session-id", default=None, help="optional reviewSessionId UUID")
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--confirm", action="store_true", help="actually send the mutation")
    ap.add_argument("--delete", action="store_true", help="delete the review after creating it")
    args = ap.parse_args()

    inp = {
        "businessEncid": args.biz,
        "rating": args.rating,
        "comment": args.text,
        "reviewOrigin": args.origin,
    }
    if args.session_id:
        inp["reviewSessionId"] = args.session_id

    if not args.confirm:
        print("[dry-run] would POST CreateReview:")
        print(json.dumps([{
            "operationName": "CreateReview",
            "variables": {"input": inp},
            "extensions": {"operationType": "mutation", "documentId": CREATE_DOC},
        }], indent=1))
        print("\nre-run with --confirm to send")
        return 0

    s, ua = build_session(args.state, args.proxy)

    status, _, text = gql(s, ua, "CreateReview", CREATE_DOC, {"input": inp})
    print("[*] CreateReview -> HTTP %s" % status)
    print(text[:1200])

    data = result_node(text)
    node = (data or {}).get("createReview") or {}
    if node.get("__typename") != "CreateReviewSuccess":
        print("[!] not created: %s" % node.get("code", "unknown"))
        return 1

    encid = node["review"]["encid"]
    print("[*] review encid: %s" % encid)
    print("[*] verify: https://www.yelp.com/biz/<slug>?hrid=%s" % encid)

    if args.delete:
        status, _, text = gql(s, ua, "DeleteReview", DELETE_DOC,
                              {"input": {"reviewEncid": encid, "reason": "OTHER"}})
        print("[*] DeleteReview -> HTTP %s" % status)
        print(text[:600])

    return 0


if __name__ == "__main__":
    sys.exit(main())
