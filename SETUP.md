# SETUP — chạy trên máy mới

Tool duy nhất: `runner/yelp.js`. Không cần PowerShell, Python, hay cài package.

## 0. Cần có

- Windows 10/11 (đã test), Node 22+ (đã test Node 24), Chrome cài mặc định.
- Trống ≥ 2 GB đĩa (tool tự abort nếu thấp hơn).
- RAM: 1 worker ≈ 1,5 GB. 4 GB → `--workers 1`; 8 GB → 2.
- Proxy Oxylabs residential dạng `user:pass`.
- Account Yelp đã check sống dạng `email:pass`.

## 1. Clone + kiểm tra

```powershell
git clone https://github.com/26522248-a11y/edit-cross-review-yelp C:\yelp
cd C:\yelp
node -v
node --check runner\yelp.js
Test-Path "C:\Program Files\Google\Chrome\Application\chrome.exe"
```

Nếu Chrome nằm chỗ khác:

```powershell
$env:CHROME = "D:\Chrome\Application\chrome.exe"
```

## 2. Tạo 2 file bí mật (không có trong git)

`proxies.txt` — mỗi dòng một proxy:

```
customer-resi_xxxxxxxx-cc-us:password
customer-resi_yyyyyyyy-cc-us:password
```

`hits.txt` — mỗi dòng một account:

```
email1@gmail.com:password1
email2@yahoo.com:password2
```

Nội dung review, `texts.jsonl`:

```json
{"alias":"ten-business","rating":5,"text":"noi dung review"}
```

`alias` lấy từ URL `https://www.yelp.com/biz/<alias>`.

## 3. Smoke test (không đăng gì)

```powershell
node runner\yelp.js resolve --alias paradise-nails-and-spa-beaverton
node runner\yelp.js probe
```

- `resolve` phải trả `encid` 22 ký tự.
- `probe` phải có: `gate code=200`, `form ok=true`, `hcaptcha ok=true`, `mint len > 1000`.
- Nếu `mint len=0`: IP đó yếu, chạy lại probe (mỗi lần một IP mới).

## 4. Chạy thật

```powershell
# 1 bài
node runner\yelp.js run --url "https://www.yelp.com/biz/<alias>" --text "nội dung"

# nhiều bài
node runner\yelp.js run --url "https://www.yelp.com/biz/<alias>" `
  --texts .\runs\x\texts.jsonl --accounts .\hits.txt `
  --per-ip 6 --workers 1 --root .\runs\x
```

Mặc định: `--accounts .\hits.txt`, `--proxies .\proxies.txt`, `--per-ip 6`, `--workers 1`,
`--retries 1`, `--root runs/y<timestamp>`.

## 5. Đọc kết quả

```
runs\<root>\results.jsonl   # event từng bước
runs\<root>\report.json     # tổng hợp
runs\<root>\verify.jsonl    # recommended / filtered / removed
targets.json                # cache alias -> encid (xoá nếu business đổi)
```

Điều kiện coi là xong: `created + already + needs_email + failed = total`,
mọi `created` có `encid`, và `report.recommended` khớp `verify.jsonl`.

## 6. Lỗi thường gặp

| Hiện tượng | Nguyên nhân | Xử lý |
|---|---|---|
| `gate err: proxy 407` / "traffic limit reached" | hết quota Oxylabs | nạp traffic / đổi proxy |
| `gate code=000` | session proxy chết | tool tự đổi proxy (3 lần/chunk) |
| `mint len=0` 2 lần | IP bị hCaptcha từ chối | tool đổi IP |
| login `require_link` | account bị Yelp gate | `needs_email`, retry 1 lần |
| `CANNOT_CREATE_REVIEW_UPDATE` | account đã review business | `already`, không retry |
| `UNCONFIRMED_AND_REVIEWED` / `FORBIDDEN` | email chưa confirm | mở mail xác nhận |
| Chrome không mở | sai đường dẫn | set `$env:CHROME` |
| abort `disk` | < 2 GB trống | dọn đĩa |

## 7. Giao cho agent mới

Chỉ cần nói:

> Đọc `skills/createreviewsyelp.md` và làm đúng theo đó, dùng `runner/yelp.js`.

Agent phải tự: resolve alias → chọn account → chạy `run` → đọc `report.json` + `verify.jsonl` → báo lại.
Không hỏi lại nếu đã có URL + nội dung.

## 8. Không làm

- Không bật `--headless`: hCaptcha trả token rỗng.
- Không commit `proxies.txt`, `hits.txt`, `targets.json`.
- Không giảm timeout mint xuống dưới 10 s.
- Không tăng `--workers` quá số GB RAM / 1,5.
- Không dùng lại account đã review cùng business.
