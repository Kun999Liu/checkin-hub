# 站点协议调查

调查时间为 2026-12-14 至 2026-12-16。依据为站点公开页面、公开设置和部署中的前端 JavaScript。OmniAI 金额类型另经管理员自己的账户状态响应核实。

| 站点 | 查询 | 执行 | 成功确认 |
| --- | --- | --- | --- |
| 星驰 API | GET /api/v1/user/checkin | POST 同一路径，无请求体 | code 为 0，data.status.claimed_today 为 true |
| OmniAI | GET /api/checkin/status | POST /api/checkin，无请求体 | code 为 0，data.amount 为有效非负金额，提交后再次查询 checked_in 为 true |
| 大肥鱼 | GET /api/v1/redeem/checkin | POST 同一路径，无请求体 | code 为 0，data.checked_in 为 true |
| AgentRouter | 登录结果 | POST /api/user/login?turnstile= | success 为 true，data.checked_in 为 true |
| 贾维斯公益站 | GET /perks/api/status | POST /perks/api/checkin | 再次查询状态，checkin.done 为 true |

前三站认证为 Bearer，主站令牌轮换调用 POST /api/v1/auth/refresh，JSON 字段为 refresh_token。响应 data 中 access_token 供下一次请求使用，refresh_token 在返回时一同保存。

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

Sub2API 账户余额使用 GET `/api/v1/auth/me`，要求 `code` 为 0，且 `data.balance` 为有限数字，单位为美元。New API 使用 GET `/api/user/self`，要求 `success` 为 true，且 `data.quota` 为有限数字，按原始额度显示。缺少余额字段的响应视为查询失败。
