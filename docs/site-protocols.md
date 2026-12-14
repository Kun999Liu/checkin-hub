# 站点协议调查

调查时间为 2026-12-14。依据为站点公开页面、公开设置和部署中的前端 JavaScript，无需用户凭证。

| 站点 | 查询 | 执行 | 成功确认 |
| --- | --- | --- | --- |
| 星驰 API | GET /api/v1/user/checkin | POST 同一路径，无请求体 | code 为 0，data.status.claimed_today 为 true |
| OmniAI | GET /api/checkin/status | POST /api/checkin，无请求体 | code 为 0，data.amount 为有限数字，checked_in 不为 false |
| 大肥鱼 | GET /api/v1/redeem/checkin | POST 同一路径，无请求体 | code 为 0，data.checked_in 为 true |
| AgentRouter | 登录结果 | POST /api/user/login?turnstile= | success 为 true，data.checked_in 为 true |

前三站认证为 Bearer，主站令牌轮换调用 POST /api/v1/auth/refresh，JSON 字段为 refresh_token。响应 data 中 access_token 供下一次请求使用，refresh_token 在返回时一同保存。

AgentRouter 使用账号密码重新登录。Cookie 访问用户资料无法证明奖励已到账，适配器对此返回需要手动处理。公开 FAQ 明确要求退出后重新登录。

- [星驰 AppLayout 请求实现](https://xingchiapi.com/assets/AppLayout.vue_vue_type_script_setup_true_lang-DxvWb2o6.js)
- [星驰 Dashboard 状态界面](https://xingchiapi.com/assets/DashboardView-COR9jHtG.js)
- [OmniAI calendar.js](https://sub.omniai.cc/checkin/calendar.js?v=calendar-20261203)
- [大肥鱼 RedeemView](https://apikey.casa/assets/RedeemView-BnsB1fCw.js)
- [AgentRouter 部署客户端](https://agentrouter.org/assets/index-CSgceqDE.js)
- [AgentRouter 公开状态与 FAQ](https://agentrouter.org/api/status)

部署文件哈希随站点发布而变化。测试依据以上已观察字段构造响应，真实账号返回需要首次配置后确认。
