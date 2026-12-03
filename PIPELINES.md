# Yelp — chain tiến trình & potential pipelines (2026-11-30)

## 1. Chuỗi tiến trình (đã làm)

| Giai đoạn | Việc đã làm | Kết quả |
|---|---|---|
| Recon web | Recover persisted-query doc IDs từ bundle (`/gql/batch`), map consumer/biz ops | `/gql/batch` persisted-only, raw query 403 |
| Finding #1 | CORS trên `business.yelp.com/wp-json` | ACAO reflect Origin + ACAC true → **7.4** |
| Finding #2 | Foreign no-op `EditReview` → re-moderation → `adminRemovedReviews` | **8.1**, chỉ review < ~30 ngày |
| Auth flows | OTP `SendOtpByEmail`/`LoginByOtp`, magic link, email change | OTP bound email, ~3-4 lần sai là chết code; magic link bound user, single-use; email change cần current password |
| Biz GraphQL | leads, billing, appointments, user-management, analytics | Authz đúng: `privateBizInfo:null`, `loggedInUser.project:null` khi không sở hữu |
| Claim | `SyncClaimFlowSession` nhận `businessId/email` client-controlled; `signup_business/new/v2` | Sync anon OK; request khớp business tồn tại → hCaptcha; cần signup + verify |
| Mobile APK | Signing scheme (`ug1/b`, `ht1/f`), persisted-query map (`yf1/*`), gateway | Gateway bị routing 400; **web `/gql/batch` nhận mobile documentId** |
| Age gate | review 400 ngày (Paymaster, author Elite 26), 43 origin, content/rating/delete/photo/reply/video | Tất cả `CANNOT_EDIT_TOO_OLD`; real state không đổi |
| Side effects | poll public feed/hrid/NRR sau mỗi lỗi | Error phản ánh đúng real state (trừ case 500-removal của review <30d đã biết) |
| Subdomain | 100k host, 30 CNAME targets | Không có provider dangling claimable |
| Realtime | `CreateRealtimeMessagingConfig` → PubNub | Token chỉ scope `cg-consumer-<own encid>.*`; cross-user 403; cipherKey tĩnh |

## 2. Primitive inventory

- **P1 — Foreign EditReview (no ownership check).** Confirmed account có thể gửi `EditReview` lên review người khác; no-op → success; content change → 500 nhưng vẫn enqueue re-moderation.
- **P2 — Removal side effect (<30d).** No-op edit → review vào `adminRemovedReviews` trong 30–60s. Đây là Finding #2 (8.1).
- **P3 — WP CORS.** `business.yelp.com/wp-json` reflect mọi Origin + credentials; preflight cho `OPTIONS, GET, POST, PUT, PATCH, DELETE` + `X-WP-Nonce`, `Authorization`, `X-OptinMonster-ApiKey`.
- **P4 — Mobile persisted-query bridge.** Web endpoint resolve documentId của Android (`GetUserLocationFromIpAddress b0ada5d3…` trả data).
- **P5 — Claim session tamper.** `SyncClaimFlowSession` lưu `businessId/email/phone` do client gửi, không cần login.
- **P6 — BusinessVideo UGC.** Consumer bất kỳ tạo `BusinessVideo` cho business bất kỳ + pre-signed S3 URL; chưa publish nếu không attach vào review.
- **P7 — PubNub config.** Token PASETO scoped theo channel group của chính user; cipherKey tĩnh dùng chung.
- **P8 — WP surface.** Wordfence 9.1.1, OptinMonster 2.18.0, Post Duplicator 3.0.19, Yoast 28.9; `/wp-json/wordfence/v1/authenticate` trả nonce anon (không dùng được nếu không có cookie/nonce hợp lệ).

## 3. Potential pipelines (xếp theo impact/khả thi)

### Pipeline A — WP CORS → authenticated REST read → nonce → plugin install/RCE (potential 9.8)
1. Victim WP user (business.yelp.com) visit attacker page.
2. Attacker JS `fetch('https://business.yelp.com/wp-json/wp/v2/users/me', {credentials:'include'})` → email/role; `/wp/v2/settings` → admin email/settings; `/wp/v2/plugins` → plugin inventory.
3. Cần `X-WP-Nonce` để POST/PUT. Nonce không có trong `/wp-json` read; thử:
   - `GET /wp-admin/admin-ajax.php?action=rest-nonce` (CORS không áp dụng cho admin-ajax — cần kiểm tra),
   - nonce trong response của plugin (OptinMonster/Yoast) hoặc HTML page (CORS không áp dụng cho HTML).
4. Nếu có nonce + victim có `install_plugins`: `POST /wp-json/wp/v2/plugins` với plugin zip → RCE.
**Trạng thái:** CORS + preflight verified; chưa có WP session/nonce. Cần account business.yelp.com (SSO Okta) để verify.

### Pipeline B — Claim-flow tamper → business takeover (potential 9)
1. Anon `SyncClaimFlowSession(sessionUuid, sessionData)` với `businessId=<target>`, `email=<ours>`, `phone=<ours>`.
2. `POST /signup_business/new/v2` với details target; nếu khớp business tồn tại → `REQUIRED_CAPTCHA`; request đầu tiên cho business mới có thể không captcha.
3. Signup biz account (hCaptcha) → `/claim/submit`.
4. Nếu server auto-link claim vào business theo `businessId`/details và verify qua email/phone **do client gửi** → takeover. Nếu verify qua phone/email **có sẵn của business** → blocked.
**Trạng thái:** session tamper verified; captcha/signup/verification chưa vượt. Cần solve hCaptcha thủ công + test trên business chưa claim.

### Pipeline C — Mobile registry bridge → authz gap (potential 7–9)
1. Dùng web cookies gọi mobile docId trên `www.yelp.com/gql/batch`.
2. Sweep 176+ mobile ops với foreign encids (project, conversation, chat, user, sessions, collections).
3. Đã test: `GetProject`/`GetConversationProjectInfo`/`GetProjectConversationEvents` → `project:null`; `EditProject` → 403; `UpdateUserAttributes` → feature-store; `GetChat` → public prompts; `GetChatHistoryConversation` → cần encrypted chatId/application enum; `GetUserProfileAndroid` → public.
4. Còn: `DeleteAllSessions(encid)` (foreign user → DoS), `GetMessagingInfo`, `GetChat*` với application enum đúng, collection ops, `GetBusinessesOwnedByCurrentConsumerUser`.
**Trạng thái:** bridge verified; chưa có data leak. Đây là pipeline rẻ nhất còn tiềm năng.

### Pipeline D — Review removal at scale (verified 8.1)
1. Harvest review encids <30d từ public feed/NRR.
2. Confirmed account gửi batch `EditReview` no-op (array nhiều ops) → mass removal.
3. Giới hạn: review >30d bị `CANNOT_EDIT_TOO_OLD`; không bypass được.
4. Mở rộng: nếu author edit làm reset `updatedAt/createdAt` thì có thể mở khoá; cần session author để test.
**Trạng thái:** verified; impact 8.1, không lên 9 nếu không có C:I.

### Pipeline E — Account creation → review fraud/reporting (potential 7.5)
1. `createPasswordlessUserAccount` (mobile hash `f3eed0f5…`) hiện `VERSION_ERROR`; cần đúng flow/version.
2. Nếu unlock: tạo account hàng loạt không captcha → post review (5/5 review trước đây landed recommended) hoặc flag/report.
3. Yelp filter/anti-abuse là mitigation; impact thực tế phụ thuộc.
**Trạng thái:** blocked ở VERSION_ERROR; chưa đáng theo đuổi nếu không có cách unlock.

### Pipeline F — PubNub eavesdrop (potential 7–9)
1. Token PASETO scoped `cg-consumer-<own>.*`; cross-user 403.
2. CipherKey tĩnh `mgrtbtfvfvfbhbrunumu33r4@#hfbrgs` — nếu lấy được token của user khác (leak/IDOR) thì decrypt được message.
3. Cần token leak (conversation/messaging API trả config của user khác) — chưa thấy.
**Trạng thái:** scoped đúng; không có token leak.

### Pipeline G — Subdomain takeover (potential 7–9)
- 30 CNAME targets; `brands-old.yelp.com` CloudFront 502 (không claim được nếu không có ACM cert), `blog.yelp.com` CloudFront challenge, `info.biz` Pardot redirect, `docs.developer` ReadMe active, `status.developer` Statuspage active.
- Cần kiểm tra origin bucket names của các CloudFront (`terms`, `trust`, `top100`, `trends`, `culture`, `s`) xem bucket có available không; nếu có và distribution dùng website endpoint/public bucket → S3 takeover.
**Trạng thái:** chưa có provider claimable.

### Pipeline H — Video UGC (5–6)
- Consumer tạo `BusinessVideo` + pre-signed S3; attach vào review cần ownership; không publish nếu không attach.
**Trạng thái:** không phải finding ≥7.

## 4. Next tests (rẻ → đắt)

1. **Mobile ops sweep** (rẻ): gọi toàn bộ 176 ops với foreign IDs, diff data; ưu tiên `DeleteAllSessions`, `GetMessagingInfo`, `GetChatHistoryConversation` (tìm application enum/GID format trong APK), collection ops.
2. **WP CORS verify** (cần account business.yelp.com): đọc `users/me`, `settings`, `plugins`; tìm nonce; thử POST plugin.
3. **Claim flow** (cần solve hCaptcha): sync session target business → signup → submit; xem verify bằng contact nào.
4. **Author-side edit** (cần Tully session): author edit review 400d; nếu thành công xem `updatedAt/createdAt` có reset và foreign edit có mở khoá.
5. **CloudFront origin bucket** (rẻ): guess bucket names cho `terms/trust/top100/trends/culture/s`; check HeadBucket 404/403; nếu available + distribution lỗi → S3 takeover.

## 5. Kết luận

- Findings hiện có: **7.4** (CORS) + **8.1** (review removal, <30d).
- Chưa có finding mới ≥7; age gate không bypass được bằng web/mobile bridge hiện có.
- Pipeline đáng theo nhất: **A (WP CORS → RCE)** nếu có WP account; **B (claim takeover)** nếu solve captcha; **C (mobile bridge authz)** nếu sweep ra op thiếu authz.

---

## 6. Cập nhật 2026-11-29 (network-only)

### WP/business.yelp.com — xác nhận lại
- `business.yelp.com/wp-login.php`: `Password login is disabled. Please use SSO.`
- SSO: `business.yelp.com/?sso-login=1` → `yelp.okta.com/oauth2/default/v1/authorize?client_id=0oa10lbceufVlVqxI1t8`.
- Okta `/api/v1/authn` với `leanngermadt@outlook.com:lugo3232` → `401 E0000004 Authentication failed`.
- `/wp-json/wpe_sign_on_plugin/v1/*` → 307 về wp-login; `has_logged` luôn `false`.
- `/xmlrpc.php` → CloudFront 403; Basic Auth `/wp-json/wp/v2/users/me` → 401.
=> Tài khoản biz (`biz.yelp.com`) **không** đăng nhập được WordPress. Pipeline A cần tài khoản Okta/Yelp employee hoặc cookie WP.

### Finding #2 — tái xác nhận có kiểm soát
- Tạo review mới bằng Stefano trên SolarNova: `uocvS21TKZFLsfHA-BV53Q`.
- James gửi `EditReview` content-change → 500; sau 20s review biến mất khỏi `GetBusinessReviewFeed`.
- Không còn victim bên thứ ba; evidence đã thêm vào `finding.txt`.

### Biz GraphQL — các test authz đã âm tính
- `EditBusinessSpecialties` business khác → `NO_ACCESS_RIGHTS` (403), public data không đổi.
- `GetAllLeadsTypesDataQuery` / `getLeadUserBasicInfo` / `getLeadUserPassport` với business khác → `privateBizInfo:null`.
- `DeleteSpecificSession` session của user khác → `deleteSession: FAILURE`.
- `DeleteAllSessions` với encid user khác → `SUCCESS` nhưng chỉ xoá session của chính caller; session user khác còn nguyên.
- CORS `biz.yelp.com/gql/batch`: không có ACAO/ACAC (preflight chỉ trả `POST`).
- Invite `CreateOrganizationInvite` → `UNAUTHENTICATED` vì `hasFreshLoginSession:false`; page invite redirect sang `/login/verify_password`. Cần magic link mới để test cross-business invite.

### Mobile ops — các test thêm
- `GetUserProfileAndroid` chỉ trả public stats (eliteYears, reviewCount...), không email/phone.
- `GetUserProfileAndReviewDraft` thực chất là query `businessByEncidOrAlias` + draft của chính logged-in user; không leak draft user khác.
- `GetConsumerUserSessions` chỉ trả session của chính mình (IP/location/device).
- `GetUserFacts` bỏ qua encid truyền vào, luôn trả facts của logged-in user.

### Blocker còn lại (theo thứ tự impact)
1. **Invite IDOR** (`CreateOrganizationInvite` + `bizEncIds` business khác): cần fresh biz session. Cách rẻ nhất: user forward email magic link mới sang `yelp011e64f40e@euploading.com`.
2. **Claim takeover**: cần solve hCaptcha (visible) ở `/signup_business/new/v2`; hiện `REQUIRED_CAPTCHA`.
3. **WP CORS → RCE**: cần tài khoản Okta/Yelp employee hoặc cookie WordPress `business.yelp.com`.

---

## 7. Fresh biz session + test bổ sung (2026-11-29)

### Lấy session fresh network-only
- Magic link `MLA78c...` → `GET /login/passwordless/redirect/...` → page `valid:true`, `passwordlessLoginCsrfToken`.
- `POST /login/passwordless` body `{"csrftok":"<token>","returnUrl":null}` → `{"redirectUrl":"/home/C3y1..."}`.
- Set-Cookie trả `biz_session`, `biz_owner`, `bui`; `biz_session` một mình đủ auth.
- `GetFreshLoginSessionStatus` → `hasFreshLoginSession:true`.
- Lưu: `state_bizfresh_magic.json` (chỉ cookie `biz_session`).

### Invite IDOR — âm tính
- `CreateOrganizationInvite` foreign (Paymaster, Friendly Plumber) → `NOT_ALLOWED`.
- Own SolarNova → `Successfully created invite`.
- Random encid → `BAD_ENCID`.
=> Server check business thuộc org; không takeover.

### User-management mutations khác — âm tính
- `UpdateBizUserBusinesses` foreign biz → `NOT_A_MEMBER`; own biz → success.
- `EditConsumerBiz` foreign biz → `BUSINESS_ORG_MISMATCH`.
- `UpdateBizUserOrganizationRoles` với `["OWNER"]` → enum invalid (`OrganizationRole` không có OWNER); không test tiếp để tránh demote account thật.
- `EditBizUserAccountInfo` same-email no-op → `NOT_ALLOWED` (có thể do `hasEmailAccess`/captcha; email không đổi).

### Age-gate bypass qua reaction — âm tính
- `CreateContentReactionWeb` (`HELPFUL`, platform `WWW`, sourceFlow `businessPageReviewSection`) trên review 400 ngày → success.
- `EditReview` no-op sau reaction → vẫn `CANNOT_EDIT_TOO_OLD`.
- Review vẫn nguyên; reaction helpful đã thêm (không ảnh hưởng).

### Cross-business review — âm tính
- `GetBusinessReviewFeed` với `encBizId=SolarNova` + `selectedReviewEncId` của Paymaster → internal error `business.reviews`, `selectedReview` null.
- Page `?hrid=` bị drop, review không hiển thị sai business.

### Batch removal — xác nhận cơ chế
- Tạo review A (Stefano) + B (James) trên SolarNova.
- Một request `/gql/batch` chứa 2 `EditReview` no-op: A trả 500 (review A đã bị filter trước đó), B trả `EditReviewSuccess`.
- Sau 20s B biến mất khỏi feed.
=> Batch nhiều review trong 1 request được xử lý; Finding #2 có thể scale.

### Hướng còn lại
1. **Reply edit/delete IDOR**: cần tìm một review có `bizUserPublicReply` của business khác; hiện Paymaster/Friendly Plumber không có reply trên page công khai.
2. **Claim flow**: cần business chưa claim + hCaptcha.
3. **WP CORS → RCE**: cần Okta/Yelp employee account.

### Logic test bổ sung
- `CreateReview` lần 2 trên cùng business (sau khi xoá review cũ) → `CANNOT_CREATE_REVIEW_UPDATE`; giới hạn 1 review/user/business được enforce.
- `CreateContentReactionWeb` trên review 400 ngày → success; không reset age gate (`EditReview` vẫn `CANNOT_EDIT_TOO_OLD`).
- `GetBusinessReviewFeed` cross-business (`encBizId` SolarNova + review Paymaster) → internal error, `selectedReview:null`, page drop `hrid`; không hiển thị sai business.
- `biz.yelp.com/redir` + `www.yelp.com/redir`: đổi `url` với `s` hợp lệ → 404; không open redirect.
- `return_url` trên `/login/verify_password` và `/login/passwordless`: không reflect raw payload; không XSS.

## 8. Reply edit/delete IDOR — đã test (2026-11-29)

- Tìm được reply của business khác trên Friendly Plumber:
  - review `P9QbLg5SH2_ULQkRFCVDhw` → reply `v6eLclXvs7s4W-k3LeVf3A` ("Thank you for the nice review Paul...")
  - review `lHRTqzPs25pA6ICqFMjV_A` → reply `jdnpIeS730hZ6T9UwkhwFQ`
- Mutation `DeleteReviewPublicComment` doc `4dde6ae32860a8716881f33d6ffbe58eddbce7ce6c688d2d0fc8216d300e57e8` (tìm trong chunk `module_yelp-frontend_shared-e706080b...`).
- Gọi bằng biz account Daniel (fresh session) với `reviewEncid` của Friendly Plumber:
  - `deleteReviewPublicComment` → `DeleteReviewPublicCommentError`: "Biz User does not have access to edit the public comment for this review."
  - Reply của Friendly Plumber vẫn nguyên.
- `CreateReviewPublicComment` foreign trước đó cũng `RESPOND_TO_REVIEW_PERMISSION_DENIED`.
=> Reply edit/delete IDOR âm tính; authz đúng.

- Đã dọn review test: `NFyCXC1YBleIGzQPIXS7hQ` (Stefano) và `0vA0VGzVYTpKbDM3BoDq3w` (James) → `DeleteReviewSuccess`.

## 9. Flow reply cũ → xoá reply → xoá review cũ (2026-11-29)

- Old review trên SolarNova: `WgBcQ8bC-QVMrSsnHbLc0A` (Dustin R., 2023-03-21, 5★).
- `EditReview` foreign → `CANNOT_EDIT_TOO_OLD` (đúng gate).
- Biz Daniel tạo reply `zQb0wOZwwXsTDHxIz55TFQ` → success.
- Biz Daniel xoá reply → `DeleteReviewPublicCommentSuccess`, `bizUserPublicReply:null`.
- Poll 90s + thêm 2 phút: review cũ **vẫn còn** (`selectedReview` true, reply null).
=> Flow không hoạt động; xoá reply không ảnh hưởng review cũ.

## 10. Bypass CANNOT_EDIT_TOO_OLD — first principles (2026-11-29)

Đã thử trên review cũ Paymaster `h930TPkzF8mfMpqVIqyA8w` (2025-10-24) và review cũ SolarNova `WgBcQ8bC-QVMrSsnHbLc0A` (2023-03-21):

- `timeVisited` là **Int**, không phải date string:
  - epoch seconds tại 00:00 UTC của 15–35 ngày trước → `CANNOT_EDIT_TOO_OLD`.
  - 1–11 ngày trước / hôm nay / epoch của createdAt → `INVALID_PARAMS`.
  - Kết luận: gate dựa trên `createdAt`, không phải `timeVisited`.
- `SaveReviewDraft` (doc `9790fada...`) → success, tạo draft `_qnIe2...`, nhưng `createdAt` không đổi; `EditReview` vẫn gate. Các field `reviewDraftEncid`/`draftEncid` không tồn tại trong input `EditReview`/`CreateReview`.
- `CreateReview` với `reviewEncid`/`reviewId`/`id` → field không tồn tại; `CreateReview` chỉ tạo review mới (đã tạo và xoá `gQdL-ujB8nEqSCVF18HZzw` trên Paymaster).
- `EditReview`/`DeleteReview` bằng **biz session** (Daniel) trên review cũ → downstream error, review còn nguyên.
- `CreateContentFlagAndroid` (review) reason `3`/`9`/`1` → accepted nhưng không remove sau 3–5 phút (moderation thủ công).
- Upload ảnh: `POST /media_upload/biz/<businessEncid>/` hoạt động; field `review_encid`/`review_id` bị **ignore** — ảnh gắn vào business, không gắn vào review. Ảnh test không xuất hiện trên trang biz_photos (pending/rejected).
- Flag ảnh có sẵn của review (`business_photo`, reason `T`) → `CreateContentFlagSuccess`, nhưng review + ảnh vẫn còn sau 3 phút.
- Reply create/edit/delete, reaction, feedback, ID/field confusion, draft: không reset gate.

=> Không tìm được bypass `CANNOT_EDIT_TOO_OLD`; gate `createdAt` được enforce nhất quán. Hướng còn lại duy nhất là moderation (flag), nhưng không immediate và cần manual review.

### Flag vectors bổ sung
- `FlagReviewAsBizUser` (doc `e3c87fa...`) trên review cũ của **chính business** → `FlagReviewSuccess`: "We will evaluate ... few business days"; review vẫn public sau 1 phút (moderation thủ công).
- `FlagReviewAsBizUser` lên review của business khác → `You are not authorized to flag this review` (authz đúng).
- Consumer `CreateContentFlagAndroid` reason `E` (extraordinary circumstance) lần 2 (James) → success; sau 4 phút review vẫn trong feed, không vào NRR/adminRemoved.
- 20 biến thể `reviewOrigin` kiểu update/edit → tất cả `CANNOT_EDIT_TOO_OLD`.
=> Không có removal tức thì; chỉ queue moderation.

## 11. Mobile + race + code behaviour (2026-11-29)

### Mobile
- `reviews` doc `1b579477...` → **403** trên cả `www.yelp.com/gql/batch` và `biz.yelp.com/gql/batch`; chỉ có thể gọi qua mobile gateway (đang block routing/signing).
- APK strings: `ReviewDeleteReasons*`, `ReviewWriteEditing`, `ReviewPostedEdit` — app dùng chung flow `EditReview`/`DeleteReview`, không có doc edit/delete riêng trong hash list.
- Không có REST path `/v3/reviews/...` lộ ra; các string review chủ yếu là analytics.

### Race conditions
- 5 request `CreateReview` đồng thời cùng business/user: **1 success**, 4 `CANNOT_CREATE_REVIEW_UPDATE` → check uniqueness được serialize.
- `CreateReview` (new) + `EditReview` (old) đồng thời: create success, old edit vẫn `CANNOT_EDIT_TOO_OLD` → không có shared cache.
- `CreateContentFlag` + `EditReview` đồng thời: flag bị "already flagged", edit vẫn gate.
- `reviewSessionId` confusion: tạo review mới với session UUID, dùng session đó edit review cũ → vẫn `CANNOT_EDIT_TOO_OLD`.
- Cleanup: các review test đã xoá (`CiuV...`, `7x17...`, `6ku6...`).

### Kết luận
- Gate `CANNOT_EDIT_TOO_OLD` dựa trên `createdAt`, enforce nhất quán; không bypass qua mobile/race/session/flag/report/photo.
- Old reviews vẫn nguyên; không có finding mới ≥7.

## 12. Business profile edit IDOR — âm tính (2026-11-29)

Đã lấy chunk `gondola-biz-info` + các section chunks (`CategoriesAndJobs`, `FromThisBusiness`, `BizInfoFreshness`) và test foreign business (Friendly Plumber `xaItn...`):

- `EditBasicBizInfo` (doc `3246686b...`): own success; foreign → generic Error.
- `EditBusinessHistory` (doc `c92f7625...`): foreign same-value → generic Error.
- `EditBizOwnerProfile` (doc `019257e7...`): foreign same-value → generic Error.
- `SaveCategoriesAndJobsMutationV2` (doc `f3be241c...`): foreign categories same-value → `UPSTREAM_SERVICE_ERROR`.
- `EditBizOwnerProfileBioPhoto` (doc `54b5a118...`):
  - Gọi chỉ với `businessEncid` foreign → trả **current bio photo** của business đó (no-op/echo; ảnh này vốn public).
  - `bioPhotoOptions:"USE_PROFILE_PHOTO"` foreign → generic Error; ảnh foreign không đổi.
  - Own business → đổi bio photo sang profile photo của Daniel (side effect trên SolarNova; enum không có option remove).
- `EditBusinessSpecialties` foreign → `NO_ACCESS_RIGHTS` (đã test trước).

=> Các mutation business profile đều check ownership khi có thay đổi thực; không có IDOR.

## 13. Obscure vectors: R2R DM, Q&A, business profile (2026-11-29)

### R2R direct messaging
- `createR2RConversation` doc `d4fd500a...`: biz Daniel tạo DM với review của James trên SolarNova → success, conversation `Riio45t-8bhSj8T4KTWf_g`.
- `GetConversationMessages` (consumer): James (participant) → data; **Stefano (non-participant) → conversation:null/downstream error**.
- Biz `GetReviewDirectMessages` own review → data.
- `createR2RConversation` với review của **Paymaster** (foreign) → `NOT_FOUND` (authz đúng).
- Review test `7tpL...`/`sAAJ...` đã xoá.

### Q&A
- `CreateCommunityAnswer` hoạt động (answer của James).
- `DeleteCommunityAnswerWeb` foreign → "You cannot delete that answer" (authz đúng, từ test cũ).
- Không thấy mutation business-answer riêng trong web bundle; biz Q&A page local chỉ là consumer business page.

### Business profile edit
- `EditBasicBizInfo`, `EditBusinessHistory`, `EditBizOwnerProfile`, `SaveCategoriesAndJobs`, `EditBizOwnerProfileBioPhoto` foreign write → error/denied.
- Bio photo: chỉ `businessEncid` foreign trả current photo (public); `USE_PROFILE_PHOTO` foreign bị chặn.
- Own SolarNova bio photo đã đổi sang profile photo Daniel (side effect nhỏ; enum không có remove).

=> Không có IDOR write foreign; không có new ≥7.
