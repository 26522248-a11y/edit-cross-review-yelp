# Skill: Yelp — xoá review bằng link public (không cần session tác giả)

Mục đích: nhận một link review Yelp (`yelp.to/...` hoặc URL có `?hrid=`), xác định
review, rồi đưa nó ra khỏi trang public bằng `EditReview` no-op từ một account
consumer bất kỳ. Dùng khi user gửi link và nói "xoá review này", "remove giúp",
hoặc cần chứng minh lại lỗi cross-account edit → admin-removed.

Chỉ cần 1 account consumer còn sống (không cần là tác giả) + proxy US khớp cookie.

---

## 0. Điều kiện / môi trường

- Working dir: `C:\Users\Administrator\tryhackyelp`
- Python chạy qua `.\tools\uv\uv.exe run --with curl_cffi --python 3.12 <file.py>`
  (không có `python` global; `uv run ... -c` không hỗ trợ, phải ghi ra file).
- Session hợp lệ nằm trong các state file local, mỗi file gắn cứng một proxy
  Oxylabs sticky session. Không đổi proxy giữa chừng — DataDome bind cookie với
  IP/UA/TLS.
  - `cookies_klus_live.json` ↔ `...sessid_oneip-klus01...` (Stefano C.)
  - `cookies_consumer.json` ↔ `...sessid_oneip-james03...` (James M.)
- Proxy: `http://customer-resi_4af10c03-cc-us-sessid_oneip-<sess>-sesstime-60:Qm9Suhb4~AG6@pr.oxylabs.io:7777`
- Luôn dùng `impersonate="chrome"`; gửi `origin`, `referer`, `user-agent`,
  `x-apollo-operation-name`. Thiếu mấy header này dễ bị chặn.
- Nếu proxy trả 407 → hết quota, đổi credential/proxy mới rồi lấy lại cookie
  (cookie cũ sẽ chết theo IP).

## 1. Phân giải link → target

```powershell
curl.exe -sS -I --max-time 30 "https://yelp.to/XXXX"
```

Đọc `location:`:

- `https://www.yelp.com/biz/<business-alias>?hrid=<review-encid>&...`
- `hrid` = review encid (dùng cho mọi mutation).
- `uid` = user encid tác giả (chỉ để đối chiếu).
- alias lấy từ path.

Nếu link không phải dạng trên, tìm `<link rel="canonical">` và `?hrid=` trong HTML.

## 2. Chọn session + xác nhận danh tính

Không cần đúng tác giả. Chọn session còn sống, gọi `GET /profile`, đọc
`"userId":"..."`. Nếu bị redirect `/login` hoặc 403 → session chết, đổi account.

Đối chiếu `userId` với `uid` của link:

- trùng → author-delete được (mục 4A);
- khác → chỉ no-op edit được (mục 4B).

## 3. Lấy dữ liệu review (text + rating) và trạng thái

Nguồn theo thứ tự:

1. `GET https://www.yelp.com/biz/<alias>?hrid=<encid>` — HTML SSR có object
   `{"__typename":"Review","encid":"<encid>",...,"text":{"full":"..."}}`.
   Lấy nguyên văn `full`.
2. `GetBusinessReviewFeed` (doc `dc826b18...4723`) — nếu review còn recommended,
   node có `rating` int và `text.full`.
3. `NotRecommendedReviewsPageData` (doc `b63898b6...f34e`) — nếu review nằm
   trong NRR hoặc removed, node có `rating`, text có thể `null`.

Oracle trạng thái (chạy trước khi sửa):

```python
# NRR_DOC = b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e
variables = {"businessEncidOrAlias": ALIAS, "nrrFirst": 100, "nrrAfter": None,
             "removedFirst": 100, "removedAfter": None}
# đọc: notRecommendedReviews.totalCount / edges, adminRemovedReviews.totalCount / edges
# rồi GET /biz/<alias>?hrid=<encid>, kiểm tra encid còn trong URL cuối hay không
```

Kết luận trước khi làm:

- `in_removed = True` → đã bị remove, báo user, dừng (no-op lại cũng không đổi).
- `in_nrr = True` → vẫn làm được; thường bị đẩy sang removed.
- `hrid_kept = True`, không thuộc 2 bucket → recommended/live, làm bình thường.
- Review phải còn trong cửa sổ edit (~30 ngày; 22 ngày đã verify OK). Quá cũ có
  thể `FORBIDDEN`/lỗi.

## 4A. Nếu session là tác giả — `DeleteReview` (xoá thật)

```json
[{"operationName":"DeleteReview",
  "variables":{"input":{"reviewEncid":"<encid>","reason":"OTHER"}},
  "extensions":{"operationType":"mutation",
  "documentId":"2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9"}}]
```

- `DeleteReviewSuccess` → xoá thật, biến mất khỏi profile + public. Verify lại URL.
- `DeleteReviewError: FORBIDDEN` → không phải tác giả, sang 4B.

Lưu ý: cross-account `DeleteReview` **luôn** `FORBIDDEN` (đã test 3 account);
đừng mất thời gian retry nhiều account.

## 4B. No-op `EditReview` (đường removal)

Gửi đúng **nguyên văn text + đúng rating hiện tại** (no-op thật, không thêm dấu):

```json
[{"operationName":"EditReview",
  "variables":{"input":{"reviewEncid":"<encid>","rating":<1-5>,"comment":"<text y nguyên>","reviewOrigin":"biz-details-war-button"}},
  "extensions":{"operationType":"mutation",
  "documentId":"455125ba4964e2cf3041036d2b973924ab3fe4ce4ff25bbbc8ee94ef977d9609"}}]
```

Headers bắt buộc:

```text
content-type: application/json
origin: https://www.yelp.com
referer: https://www.yelp.com/biz/<alias>?hrid=<encid>
x-apollo-operation-name: EditReview
user-agent: <ua trong state file>
```

- `EditReviewSuccess` → chờ side effect.
- 500 `UPSTREAM_SERVICE_ERROR` khi đổi content vẫn có thể đã queue moderation →
  kiểm tra oracle sau 60s; gửi lại đúng 1 lần với text gốc.
- `FORBIDDEN` → session không hợp lệ hoặc review quá cũ; thử account thứ hai.

## 5. Verify (bắt buộc)

Chạy oracle ở `+15s`, `+60s`, `+120s`. Thành công khi:

- `adminRemovedReviews.totalCount` tăng và chứa `<encid>` (text thường `null`);
- URL `?hrid=<encid>` redirect về `/biz/<alias>` (mất `hrid`), review không render;
- review **không** nằm trong `notRecommendedReviews`.

Sau ~120s vẫn còn live → coi như fail, đổi account/proxy, không spam quá 2 lần.

## 6. Báo cáo

Ghi lại: encid, alias, tác giả, rating, ngày tạo, trạng thái trước, response
mutation, các lần oracle, URL cuối. Nêu rõ đây là **admin removal** (mất khỏi
public, text null trong removed bucket), không phải author-delete — muốn xoá
khỏi lịch sử account phải có session tác giả.

Nếu là finding: impact = account bất kỳ ép review recommended của người khác
sang removed, một request, encid public, batch được nhiều review; CVSS
`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:H` (8.1) khi tính availability, 6.5 nếu chỉ
tính nội dung không kiểm soát được.

---

## Bẫy

- Thiếu `reviewOrigin` → `BAD_USER_INPUT` (field bắt buộc).
- `rating` phải int 1–5; text phải khớp 100% nếu muốn no-op.
- `reviewSessionId` không bắt buộc, thêm vào cũng không giúp promote.
- Không có field nào set được `isRecommended`/status; đừng fuzz lại.
- Đừng nhầm `notRecommendedReviews` với `adminRemovedReviews`.
- Review đã removed có text `null` — lấy text từ SSR trước khi remove.
- Business đang bị "temporarily disabled the ability to post" (influx) vẫn remove
  được bình thường.
- HTTP 200 không đồng nghĩa thành công; phải đọc `__typename`.
- Mutation phải nằm trong array `[...]` của `/gql/batch`, kèm `documentId` đúng.
- Đừng đổi proxy/UA sau khi đã lấy cookie; DataDome sẽ trả challenge.
- Account bị flag sau chuỗi create/delete nhanh — review mới có thể vào removed
  ngay; với target có sẵn thì không ảnh hưởng.
- Review không restore được sau khi bị remove (trừ khi chủ động tạo lại).

## Khung harness tối thiểu

```python
import json
from curl_cffi import requests as creq

UA = "<ua trong state>"
PROXY = "<proxy khớp state>"
st = json.load(open(STATE))
s = creq.Session(impersonate="chrome", proxies={"http": PROXY, "https": PROXY}, timeout=60)
for c in st["cookies"]:
    if "yelp.com" in c["domain"]:
        s.cookies.set(c["name"], c["value"], domain=c["domain"], path=c.get("path", "/"))

def gql(op, doc, variables, referer):
    h = {"content-type": "application/json", "origin": "https://www.yelp.com",
         "referer": referer, "user-agent": UA, "x-apollo-operation-name": op}
    body = [{"operationName": op, "variables": variables,
             "extensions": {"operationType": "mutation", "documentId": doc}}]
    return s.post("https://www.yelp.com/gql/batch", headers=h, data=json.dumps(body))
```

Chạy oracle trước/sau, không bỏ bước verify.

---

## File tham chiếu trong repo này

- `docs/removal-via-noop-edit.md` — root cause, 3 target xác nhận, CVSS.
- `docs/network-playbook.md` — login, cookie, DataDome, format batch.
- `docs/traps-and-conditions.md` — ma trận trạng thái × hành động.
- `poc/noop-removal.py`, `poc/review_state.py` — PoC/oracle network-only.
