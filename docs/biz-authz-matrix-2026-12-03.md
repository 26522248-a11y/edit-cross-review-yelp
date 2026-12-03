# Business Authorization Matrix â€” 2026-12-03

> Fresh invited-OWNER biz session for an owned business (non-pseudo-admin).
> All tests used owned assets; no third-party writes. No secrets in this file.

Session facts:

- Biz user: `n9JWjKU6_kIR2sJH68c8Mg`
- Role: `OWNER`
- `isPseudoAdmin: false`
- `hasFreshLoginSession: true`
- Owned business: `C3y1RtRXOlWWwwwk-tuFuw` (SolarNova)
- Owned org: `c8w2Mmkz8Gx7YTBWQ4LAhQ`
- Original biz user (owned): `mKm6reGawwhGKLVl4CiSkA`

---

## 1. Results table

| # | Operation | Input / target | Observed | Conclusion |
|---|---|---|---|---|
| 1 | `EditBizUserAccountInfo` | fake `bizUserEncid` `AAAAAAAAAAAAAAAAAAAAAA` + self fields | `NOT_ALLOWED` | Target is validated; not self-only ignored |
| 2 | `EditBizUserAccountInfo` | foreign `bizUserEncid` `6MuQIrVom1APGyx-jCyb_A` + self fields | `NOT_ALLOWED` | No foreign user edit |
| 3 | `EditBizUserAccountInfo` | other owned owner `mKm6reGawwhGKLVl4CiSkA` + his no-op values | `NOT_ALLOWED` | Cannot edit another owner; self-only |
| 4 | `EditBizUserAccountInfo` | extra mass-assignment fields (`businessEncids`, `bizEncIds`, `orgId`, `organizationEncid`, `hasAllLocationsToolsAccess`, `role`, `isAdmin`) | GraphQL input type rejects each unknown field | No mass assignment |
| 5 | `EditBizUserAccountInfo` | self role `MANAGER` | `NOT_ALLOWED` | Role change not allowed through this mutation |
| 6 | `UpdateBizUserBusinesses` | own user `n9JW...`, foreign business `qEDe...` | `NOT_A_MEMBER` | Foreign business add blocked |
| 7 | `UpdateBizUserBusinesses` | foreign target + own/foreign businesses | `NOT_A_MEMBER` | Target/org membership checked |
| 8 | `CreateOrganizationInvite` | own org + own biz + owned email, role `MANAGER` | `NOT_ALLOWED` â€œBiz user is not a pseudo adminâ€ | Invite requires pseudo-admin |
| 9 | `EditManagedBizUserRole` | foreign biz user `6MuQ...`, role `OWNER`, own org | `NOT_ALLOWED` â€œBiz user is not a pseudo adminâ€ | Role edit requires pseudo-admin |
| 10 | `GetManagedUser` | own org + foreign `bizUserEncid` | `managedBizUser:null` | Foreign target hidden |
| 11 | `GetUserManagementManagedUserData` | own org | own org users only | Org scoping works |
| 12 | `GetAssociatedBusinesses` | â€” | only SolarNova | Own scope |
| 13 | `GetUpcomingAppointments` | foreign `qEDe...` | `privateBizInfo:null` | Foreign private data gated |
| 14 | `GetNotifications` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 15 | `GetUnreadNotificationsCount` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 16 | `GetReviewsBadgeCountData` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 17 | `GetQualifiedQueues` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 18 | `GetRetargetingData` | foreign `qEDe...` | `privateBizInfo:null`; only global thirdPartyConfig | Gated |
| 19 | `GetCaseModalOptions` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 20 | `GetBizCountryAdvertiserStatusAndSupportSettings` | foreign `qEDe...` | `privateBizInfo:null`; only own support phone/global country | Gated |
| 21 | `GetLLMReviewResponseConfig` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 22 | `ReviewResponseEncouragement` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 23 | `GetChannelPartnerAccountsWeb` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 24 | `GetAdvertiserLifecycle` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 25 | `GetAdvertiserStatusAndPaymentAccountLevel` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 26 | `GetLeadsNeedsAttentionTotalCount` | foreign `qEDe...` | `privateBizInfo:null` | Gated |
| 27 | biz cookie on `www.yelp.com/gql/batch` | `GetProfileOverviewAlertData` | `loggedInUser:null` | No session confusion |
| 28 | `UpdateBizUserOrganizationRoles` | own org/user, `PSEUDO_ADMIN` | invalid `OrganizationRole` | Not a valid role value |
| 29 | `UpdateBizUserOrganizationRoles` | own org/user, `CHANNEL_PARTNER` | invalid `OrganizationRole` | Not a valid role value |
| 30 | `EditManagedBizUserRole` on own account | role `MANAGER` | `NOT_ALLOWED` â€œnot a pseudo adminâ€ | Self role change also blocked |

---

## 2. Document IDs used

| Operation | documentId |
|---|---|
| `GetLoggedInBizAccountInfo` | `28d1ebdc0773adbe302a31994a92a782a1a49aea790a72b9696b8e5ac607f5f5` |
| `GetFreshLoginSessionStatus` | `8cfccbf23509c6d02157dbef7d8413bd48fa36c12496b73476a5dc8c4f0099dd` |
| `EditBizUserAccountInfo` | `42a07408253a6a32d1a2e3da92430ef915a39dc054b9ad2d2293a173b6d00673` |
| `UpdateBizUserBusinesses` | `03113ca182fe986fbde160042cf70385e84cf3635efffdc5601f9a43fff44c27` |
| `CreateOrganizationInvite` | `a060c1bd2ddb73f9d0164e807328ef3b6fed111d5c4d826506e704086434e255` |
| `EditManagedBizUserRole` | `adde0d9c512a5ed4e8b1e8fc81806a047bb8b2fd1b7595be06c91a032aa0ffaf` |
| `GetManagedUser` | `6b3b0a252a6c3ff8b3183d7ead727c0812478617babbb8378dd05e9fca8c28a7` |
| `GetUserManagementManagedUserData` | `e0c5f359163e43206faa6de1062eb563f87e6103588094db9bb3ec861614acda` |
| `GetBusinessesInOrg` | `6da333f7fe2500f14e5ee5d7bc148739924cf058b2cf938c801d02647841fa40` |
| `GetAssociatedBusinesses` | `941e6139d3a4013933c72a7dc699bc3db4c97bbbc5ba5e86e668d0df671348dc` |
| `GetUpcomingAppointments` | `d173f31d124c8c40cef91d8af83a653a8ddcb8e6b34cd96c301deb6648a63e7f` |
| `GetNotifications` | `74a5a36f5ac5c7bbc4ab203055b407e8b20d86de35d228f72f7e14f7b54ba4d7` |
| `GetUnreadNotificationsCount` | `d5d2dfa3ef187fd46c298d1aa58eeb0f89afdbdcbfe86033cc4504ad97f24271` |
| `GetReviewsBadgeCountData` | `f465054db8f1fcd60e6d513598eae126fc009e81a77da4831072212a5cc142b2` |
| `GetQualifiedQueues` | `4ad3ce6ad835f1512918900ade50cfd3e82818d8722c2b528153888212b37764` |
| `GetRetargetingData` | `94d707f26f7d05951d147a0981cf2ff43d5bc6aaae65ffaf0a159f04bcc74c3f` |
| `GetCaseModalOptions` | `fa74df2f7ac02b870c9243b481f2ed798a9f12f79a5b31523d416e6a1a2cf463` |
| `GetChannelPartnerAccountsWeb` | `0adf7f331cb5d32b3d6aa727b8e9918fb96481e08673d39b012b8ee4350aa00c` |
| `GetAdvertiserLifecycle` | `a3bfd956cf76fbaa4a78f161e2a5377f706e0c283dc441c36a270c93e7e98b78` |
| `GetAdvertiserStatusAndPaymentAccountLevel` | `2467608dda5d3f873a23a67284a6733605a12612f4d029efe904507623477fe8` |
| `GetLeadsNeedsAttentionTotalCount` | `0e34bf17813f5729e12bc5284a1aa7c61832de24a068b35c54b35f5c96aef88a` |

---

## 3. Why no critical was found here

- Every foreign target check failed closed: `NOT_A_MEMBER`, `NOT_ALLOWED`, `managedBizUser:null`, `privateBizInfo:null`.
- The invited OWNER is deliberately **not** a pseudo admin; Yelp restricts user/role management to the pseudo-admin owner.
- Input-type fuzzing did not reveal hidden write fields; mass-assignment fields were rejected at GraphQL validation.
- This is a well-defended surface. A critical would require either:
  - a pseudo-admin session, or
  - a manager-level user that can be created by a pseudo admin, or
  - a different mutation outside the tested user-management set.

---

## 4. Safe test notes

- `EditBizUserAccountInfo` with another owned owner (`mKm6...`) used **exact no-op values**; it was denied, so no state change.
- `UpdateBizUserBusinesses` used own/foreign IDs and was denied; no membership change.
- `GetManagedUser` was read-only; foreign target returned null.
- No third-party business/user was modified. Foreign reads returned gated responses only.
- If you obtain a pseudo-admin session, test write operations only against an **owned** second business and restore roles/membership afterwards.

