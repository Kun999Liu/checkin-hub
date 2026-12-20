# 站点协议调查

调查时间为 2026-12-14 至 2026-12-16。依据为站点公开页面、公开设置和部署中的前端 JavaScript。OmniAI 金额类型另经管理员自己的账户状态响应核实。

| 站点 | 查询 | 执行 | 成功确认 |
| --- | --- | --- | --- |
| 星驰 API | GET /api/v1/user/checkin | POST 同一路径，无请求体 | code 为 0，data.status.claimed_today 为 true |
| OmniAI | GET /api/checkin/status | POST /api/checkin，无请求体 | code 为 0，data.amount 为有效非负金额，提交后再次查询 checked_in 为 true |
| 大肥鱼 | GET /api/v1/redeem/checkin | POST 同一路径，无请求体 | code 为 0，data.checked_in 为 true |
| AgentRouter | 登录结果 | POST /api/user/login?turnstile= | success 为 true，data.checked_in 为 true |
| 贾维斯公益站 | GET /perks/api/status | POST /perks/api/checkin | 再次查询状态，checkin.done 为 true |

Sub2API 系站点（前三站与贾维斯）既支持 Bearer 令牌，也支持账号密码登录（见下节）。Bearer 令牌轮换调用 POST /api/v1/auth/refresh，JSON 字段为 refresh_token。响应 data 中 access_token 供下一次请求使用，refresh_token 在返回时一同保存。

AgentRouter 使用账号密码重新登录。Cookie 访问用户资料无法证明奖励已到账，适配器对此返回需要手动处理。公开 FAQ 明确要求退出后重新登录。

- [星驰 AppLayout 请求实现](https://xingchiapi.com/assets/AppLayout.vue_vue_type_script_setup_true_lang-DxvWb2o6.js)
- [星驰 Dashboard 状态界面](https://xingchiapi.com/assets/DashboardView-COR9jHtG.js)
- [OmniAI calendar.js](https://sub.omniai.cc/checkin/calendar.js?v=calendar-20261203)
- [大肥鱼 RedeemView](https://apikey.casa/assets/RedeemView-BnsB1fCw.js)
- [AgentRouter 部署客户端](https://agentrouter.org/assets/index-CSgceqDE.js)
- [AgentRouter 公开状态与 FAQ](https://agentrouter.org/api/status)

2026-12-16 核实 OmniAI 金额字段可使用十进制字符串，例如 `"418.00000000"`。适配器接受数字及严格十进制字符串，并在提交签到后重新读取 `checked_in` 确认完成。公开日历页面同样在领取后重新查询状态。[OmniAI 日历](https://sub.omniai.cc/checkin/)

部署文件哈希随站点发布而变化。测试依据以上已观察字段构造响应，真实账号返回需要首次配置后确认。

## 用户新增站点

站点可明确选择上述协议，也可选择 New API 或自定义接口。New API 预设调用 POST `/api/user/checkin`，仅在 JSON `success` 为 true 或明确返回当日已签到时确认完成。自定义接口仅调用所填网站的同源路径，按配置的 JSON 字段和值严格确认成功。

KeyRuo 的公开 Dashboard 使用 `claimed_today`、领取后返回 `status`，布局模块调用 GET 和 POST `/user/checkin`，全局请求基址为 `/api/v1`，可选择 Sub2API 协议。[Dashboard](https://keyruo.com/assets/DashboardView-COR9jHtG.js) 和 [请求实现](https://keyruo.com/assets/AppLayout.vue_vue_type_script_setup_true_lang-DxvWb2o6.js)。

贾维斯公益站使用独立福利页面。签到接口直接返回 JSON，查询状态的 `checkin.done` 为今日完成标记。提交签到后再次查询该状态确认完成，金额为零且 `capped` 为 true 时表示额度封顶，仍可记录签到成功。已有贾维斯 Sub2API 配置兼容此福利接口。[贾维斯福利页面](https://jarvisai.to/perks/)。

sub.kunsubapi.com 的公开客户端使用 `auth_token`、`refresh_token` 和 Bearer 认证，用户 Dashboard 与兑换页未观察到签到调用，尚不能确认网站提供签到功能。[KunSubAPI 客户端](https://sub.kunsubapi.com/assets/index-lIhntN2u.js)。

Sub2API 账户余额使用 GET `/api/v1/auth/me`，要求 `code` 为 0，且 `data.balance` 为有限数字，单位为美元。New API 使用 GET `/api/user/self`，要求 `success` 为 true，且 `data.quota` 为有限数字，并查询同源公开 `/api/status`。其配置明确以美元显示、且 `quota_per_unit` 为有限正数时，按 `quota / quota_per_unit` 换算美元。其他显示模式或公开配置不可用时保留原始额度。AgentRouter 的公开配置为 `quota_per_unit=500000`、`display_in_currency=true`。缺少余额字段的响应视为查询失败，界面显示最近一次成功余额和当前查询错误，原始历史快照仅在更换凭据或网站配置时清除。

## 账号密码登录（2026-12-17 复核）

Sub2API 系的公开登录接口为 `POST /api/v1/auth/login`，JSON 字段为 `email` 和 `password`，请求头带 `X-User-UI-Request: 1`。成功响应为 `{ code: 0, data: { access_token, refresh_token, expires_in, user } }`（兼容直接返回上述字段对象）。需要双重验证的账户返回 `requires_2fa: true` 与 `temp_token`，后续验证码提交到 `/api/v1/auth/login/2fa`，无法后台自动完成。会话失效时可使用 `POST /api/v1/auth/refresh` 刷新一次，请求体为 `{ refresh_token }`。

| 站点 | Turnstile | TOTP | 2026-12-17 复核结果 |
| --- | --- | --- | --- |
| OpenMinds（openminds.one） | 开启 | 关闭 | 无 Turnstile token 调用 `/api/v1/auth/login` 返回 HTTP 400 `TURNSTILE_VERIFICATION_FAILED` |
| 贾维斯公益站（jarvisai.to） | 开启 | 关闭 | 同上，登录接口返回 HTTP 400 `TURNSTILE_VERIFICATION_FAILED` |
| KeyRuo（keyruo.com） | 关闭 | 开启 | 无效凭据返回 HTTP 401 `INVALID_CREDENTIALS`，可直接接收账号密码登录请求；账号启用 TOTP 时返回 2FA 挑战 |
| 星驰 API（xingchiapi.com） | 开启 | 关闭 | 无 Turnstile token 返回 HTTP 400 `TURNSTILE_VERIFICATION_FAILED` |
| OmniAI（sub.omniai.cc） | 关闭 | 关闭 | 无效凭据返回 HTTP 401 `INVALID_CREDENTIALS` |
| 大肥鱼（apikey.casa） | 关闭 | 关闭 | 无效凭据返回 HTTP 401 `INVALID_CREDENTIALS` |

`/api/v1/settings/public` 的 `turnstile_enabled` 与 `totp_enabled` 字段与上述结果一致。OpenMinds、贾维斯公益站和星驰 API 的登录页强制 Turnstile，Worker 无法生成有效 token，因此这三站的账号密码自动登录会返回“需要手动处理”；用户可在原站完成验证，或继续使用 Bearer 令牌。

AgentRouter 为 New API 衍生站（2026-12-17 `/api/status` 显示 `turnstile_check=false`）。登录接口为 `POST /api/user/login?turnstile=`，JSON 字段为 `username` 和 `password`；失败时 HTTP 200 返回 `{ success: false, message: "用户名或密码错误，或用户已被封禁" }`。部署前端在登录后将返回的 `data` 用户对象写入 localStorage，以 `data.id` 作为每次请求的 `New-API-User` 请求头，并依赖登录响应设置的 `session` Cookie 调用 `GET /api/user/self`。适配器优先使用 `Set-Cookie` 中的 `session` Cookie 与 `New-Api-User`；未返回会话 Cookie 时使用响应中的 `access_token` 作为 Bearer 令牌。标准 New API 的 `/api/user/login` 返回 `data.access_token` 与 `data.user.id`，适配器同样支持。
