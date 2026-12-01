# createreviewsyelp — đăng review Yelp, 1 file, 1 lệnh

Mục tiêu: nhận URL business + nội dung, đăng review bằng account đã check sống, lưu `review_encid`,
verify trạng thái, xuất report. Không mở trang business, không composer, không captcha ở bước gửi.

Toàn bộ pipeline nằm trong `runner/yelp.js`. Không dùng PowerShell, không relay rời, không profile cố định.

## Đã đo trên production (2026-12-01)

| Việc | Số đo |
|---|---|
| 2 account / 1 IP / 2 review | 32 s, 2 created, 2 recommended |
| 1 account / 1 IP | 27–30 s khi IP tốt |
| Gate + Chrome launch (song song) | 2,5–3,5 s |
| DataDome pass | 1,8–2,7 s |
| Form login sẵn sàng | +2,3–3,1 s |
| Mint hCaptcha lần đầu | 2–12 s (IP quyết định) |
| Login | 0,9–1,9 s |
| CreateReview | 2,1–2,7 s |
| Verify (HTTP thuần, sau run) | 0,7–2 s |
| Account thứ 2 trở đi | 3,5–4,5 s (mint đã pre-mint trong lúc create) |
| Code | 445 dòng, 1 file |

Sàn thời gian là hCaptcha: 2–12 s/lần mint, không nén bằng code. Muốn nhanh hơn nữa phải tăng
số IP + số account + worker, không phải sửa vòng lặp.

## Lệnh

```powershell
# đăng 1 bài
node runner/yelp.js run --url "https://www.yelp.com/biz/<alias>" --text "nội dung"

# nhiều bài, nội dung trong file
node runner/yelp.js run --url "https://www.yelp.com/biz/<alias>" --texts .\runs\x\texts.jsonl --accounts .\hits.txt --per-ip 6 --workers 1

# tiện ích
node runner/yelp.js resolve --alias <alias>          # alias -> businessEncid
node runner/yelp.js verify  --alias <alias> --encids e1,e2
node runner/yelp.js probe                            # đo tốc độ load/mint của 1 IP, không đăng gì
```

Mặc định: `--accounts .\hits.txt`, `--proxies .\proxies.txt`, `--per-ip 6`, `--workers 1`, `--retries 1`.
`--root` mặc định `runs/y<timestamp>`.

## Input

`hits.txt` / `--accounts`: mỗi dòng `email:password`.
`proxies.txt`: mỗi dòng `user:pass` (user Oxylabs dạng `customer-resi_xxx-cc-us`; tool tự thêm
`-sessid-<rand>-sesstime-1800` cho từng chunk).

`texts.jsonl`:

```json
{"alias":"saved-by-the-bagel-plano","rating":5,"text":"..."}
```

Tool lấy các dòng khớp `alias` (hoặc `target`) theo đúng thứ tự, ghép account theo vòng.
`--text "..." --need N` để dùng một nội dung cho N bài (coi chừng trùng nội dung).

## Luồng trong `run`

1. **Resolve alias → businessEncid** bằng GraphQL public, đi thẳng không proxy. Cache ở `targets.json`
   nên lần sau gần như 0 ms. Không đoán encid từ slug.
2. Chia job thành chunk `--per-ip` (mặc định 6), mỗi chunk một session proxy mới.
3. **Gate + mở Chrome song song**: gate = GET `/login/` qua đúng session proxy, cần 200 và >100 KB;
   Chrome headed (không headless) nối qua relay nội bộ thêm `Proxy-Authorization`.
4. `Page.navigate /login/` → chờ DataDome (title `Log In`) → chờ form `#ajax-login` + `window.hcaptcha`.
5. **Mint hCaptcha invisible** bằng widget của chính trang (nếu trang đã render
   `[data-hcaptcha-widget-id]` thì dùng lại, không tạo widget mới). Token phải dùng đúng IP đã mint.
6. **Login** `POST /login/%6E%65%77%61%6A%61%78` bằng `fetch` trong page, kèm `csrftok` +
   `hcaptcha_response`. `success:true` + cookie `zss` (kiểm bằng `Network.getCookies`) mới được create.
   Không logout, không `/profile`; account sau login ghi đè session account trước.
7. **CreateReview** `POST /gql/batch` bằng `fetch` trong page, `documentId`
   `e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63`.
   Trong lúc chờ create, **pre-mint token cho account kế tiếp**.
8. Hết chunk thì đóng Chrome (kill cả cây process), xoá profile, sang IP khác.
9. Sau khi tất cả chunk xong: **verify bằng HTTP thuần** (1 query NRR/business, so 2 bucket
   `notRecommendedReviews` + `adminRemovedReviews`), ghi `verify.jsonl`, rồi `report.json`.

## Output

- `results.jsonl` — mọi event: `target`, `gate`, `browser`, `ddok`, `form`, `hcaptcha`, `mint`,
  `login`, `created`, `needs_email`, `create_error`, `already`, `verify`, `ip`, `closed`.
- `report.json` — `total, created, already, needs_email, failed, verified, recommended, filtered, removed, wall_s, ips`.
- `verify.jsonl` — `encid, alias, email, state`.
- `targets.json` (repo root) — cache alias ↔ encid.

## Xử lý lỗi

| Dấu hiệu | Nghĩa | Hành động |
|---|---|---|
| gate 000 / 407 | proxy hết quota hoặc session chết | tool tự thử proxy kế (3 lần/chunk) |
| `chunk_fail why=gate/dd/hydrate` | IP hỏng | tự retry chunk trên IP khác |
| mint rỗng 2 lần | lane captcha chết | bỏ IP, retry chunk |
| login 403/429 | IP bị chặn | bỏ IP ngay |
| login `require_link` / "confirm it's really you" | account bị Yelp gate | `needs_email`, retry 1 lần trên IP khác |
| `UNCONFIRMED_AND_REVIEWED` / `FORBIDDEN` | email chưa confirm | `needs_email`, không retry mù |
| `CANNOT_CREATE_REVIEW_UPDATE` | account đã review business này | `already`, không retry |
| `REVIEW_TOO_SHORT` / `REVIEW_TOO_LONG` | nội dung sai độ dài | sửa text |
| `no_zss` | login success nhưng thiếu cookie | không create, ghi lỗi |

HTTP có thể 200 kèm `errors` — luôn parse body.

## Tuning

- `--workers N`: mỗi worker 1 Chrome thật (~300 MB). 4 GB RAM → 1–2 worker. Nhiều RAM hơn thì tăng worker,
  đó là cách tăng throughput thật.
- `--per-ip 6`: giữ 6 vì đã đo; tăng chỉ sau khi kiểm tra chưa chạm limit.
- `--retries 1`: một lần retry magic-link. Không tăng, account sẽ bị gate nặng hơn.
- `verify-delay 0`: verify ngay sau create đã đúng; chỉ đặt 300 nếu nghi review đang chờ duyệt.

## Pitfall (đã dính, đừng lặp)

1. Không dùng headless: hCaptcha invisible trong headless hay trả token rỗng; DataDome chấm khác.
2. Token phải mint và submit **cùng IP**. Vì vậy mỗi chunk bắt buộc `-sessid-...-sesstime-1800`.
3. Không bao giờ POST token rỗng. Mint rỗng 2 lần → đổi IP, không cố thêm.
4. Không render widget mới nếu trang đã có `[data-hcaptcha-widget-id]`; tạo widget trùng làm token
   treo tới hết timeout.
5. Mint lần đầu trên IP mới thường 3–12 s; đừng đặt timeout 3 s rồi kết luận IP chết.
6. `businessEncid` là 22 ký tự, không phải alias. Alias sai → `BAD_USER_INPUT`.
7. 1 account = 1 review/business. Lần 2 trả `CANNOT_CREATE_REVIEW_UPDATE`, không phải lỗi tool.
8. Account bị magic-link sau ~4 lần login trong 20 phút. Đừng xoay vòng một account nhiều IP.
9. Comment là **replace toàn bộ**, không phải patch. Rating phải là số nguyên.
10. Đừng dùng số review trên trang làm oracle; dùng bucket NRR hoặc `GetBusinessReviewFeed`.
11. Chrome phải kill cả cây (`taskkill /T /F`), nếu chỉ `chrome.kill()` sẽ sót renderer, đầy RAM.
12. `targets.json` phải xoá khi alias đổi business (rename/merge), nếu không sẽ tạo review sai encid.

## Acceptance

- Mọi job có đúng 1 verdict: `created`, `already`, `needs_email`, `login_fail`, `create_error`, `no_zss`.
- 100% `created` có `encid` 22 ký tự.
- 100% `encid` có mặt trong `verify.jsonl` với `state` ∈ `recommended|filtered|removed`.
- `report.json` có `wall_s`, `ips`; không còn process Chrome sống sau khi lệnh kết thúc.
- Chạy lại cùng account/business phải trả `already`, không tạo bài trùng.
