# 签到台 · Checkin Hub

支持独立用户账号的网站管理与每日自动签到面板。使用 React、TypeScript、Cloudflare Workers Static Assets 和 D1，一个 Worker 同时托管页面、API 和定时任务。

在线面板：[checkin-hub.kun-11c.workers.dev](https://checkin-hub.kun-11c.workers.dev)。

## 功能

- 管理多个网站，按名称、网址搜索，点击卡片打开原站。
- 单站签到、一键签到、北京时间每日自动签到。
- 当前筛选列表可批量签到或重试；网站支持多选后批量启用、停用，操作前明确显示影响范围。
- 新增网站可选择签到协议、保存授权凭据，也可将已有书签切换为签到站点。
- 查看签到记录、过期凭证、验证码和奖励确认状态。
- 可单独刷新、按勾选或筛选范围刷新，也可刷新全部可查询网站。支持仅查询余额的账户。
- 独立用户登录，各自管理网站、授权凭据、签到记录和定时设置。
- 管理员创建用户、重置用户密码及启用或停用账号，用户可修改自己的密码。
- Cookie 保持会话，修改密码或停用账号后撤销旧会话。
- 登录令牌与可选账号密码采用 AES-256-GCM 加密保存。
- 支持账号密码登录的站点会在每次执行前自动登录，遇到验证码或双重验证时提示人工处理。
- 自动刷新支持刷新令牌的站点，避免同日重复请求和并发重复执行。
- 桌面与手机布局。
- 总览展示今日完成进度与最近成功查询的美元余额、原始额度总计，并提示过期余额数量；支持需处理站点筛选和排序，批量签到逐站汇总结果。
- 总览与签到历史可隐藏余额数字；此偏好仅保存在当前浏览器标签页会话中，导出的 CSV 仍包含完整余额快照。
- 运行记录支持按网站、结果、触发方式和北京时间日期筛选，逐页查看完整历史、回看签到前余额快照，并导出当前已加载的筛选结果。

## 首批站点

| 站点 | 管理方式 | 凭证 |
| --- | --- | --- |
| 星驰 API，xingchiapi.com | 每日签到 | 账号密码；或 auth_token（可选 refresh_token） |
| OmniAI，sub.omniai.cc | 每日签到 | 账号密码；或 auth_token（可选 refresh_token） |
| 大肥鱼，apikey.casa | 每日签到 | 账号密码；或 auth_token（可选 refresh_token） |
| AgentRouter，agentrouter.org | 登录奖励 / 余额账户 | 账号名称与密码 |
| OpenMinds，openminds.one | 网站书签，可切换余额/签到 | 账号密码；或登录令牌 |
| NOFX，nofxone.com | 网站书签 | 无 |
| 贾维斯公益站，jarvisai.to | 福利签到 | 账号密码；或 auth_token（可选 refresh_token） |
| KeyRuo，keyruo.com | 网站书签，可切换余额/签到 | 可切换为 Sub2API，支持账号密码 |
| kunsubapi，sub.kunsubapi.com | 网站书签 | 按需切换为签到站点 |

前三站使用各自的真实签到路径。Sub2API 系站点、贾维斯、New API（含 AgentRouter 余额账户）都支持账号密码登录：密码加密保存，每次签到或查询余额前自动登录，临时生成的登录令牌不会覆盖保存的密码。AgentRouter 登录奖励仍只有在登录响应明确返回 `checked_in: true` 时才记为签到成功。使用 OAuth、双重验证或遇到验证码时，面板提示打开原站处理。

2026-12-17 复核：KeyRuo 与 AgentRouter 的登录接口未启用 Turnstile，可直接用账号密码登录；KeyRuo 账号若自行开启 TOTP 双重验证，会提示人工处理。OpenMinds 与贾维斯公益站的登录接口启用了 Turnstile 人机验证，后台密码登录会被站点拒绝并显示“需要手动处理”，此时请改用登录令牌或在原站完成验证。星驰 API 当前同样启用 Turnstile。

新增公网 HTTPS 网站可选择 Sub2API、OmniAI 日历、兑换签到、贾维斯福利、New API 或自定义接口，保存后继续配置凭据。账号密码登录奖励支持 AgentRouter 兼容接口。已有书签可以通过“编辑”切换管理方式。

适配依据来自站点公开客户端。自动化测试使用模拟站点响应及真实本地 Workers/D1 运行时，真实账号需要配置凭证后首次联调。站点升级、访问限制、奖励重置规则或验证方式变化可能需要更新适配器。

## 账号与数据隔离

管理员用户名为 `admin`，初始密码使用部署时的 `ADMIN_PASSWORD`。从个人版升级时，现有网站、加密凭据、历史记录和定时设置全部归入该管理员账号。升级后需要重新登录。

管理员登录后，在“用户管理”中创建用户并设置初始密码，将用户名、初始密码和面板地址交给对应使用者。新用户会获得下方九个默认网站，可以分别编辑、删除或继续添加。默认网站不含授权凭据，各用户自行配置自己的授权，并分别设置北京时间的自动执行小时和自动任务开关。

默认列表包含星驰 API、OmniAI、大肥鱼、AgentRouter、OpenMinds、NOFX、贾维斯公益站、KeyRuo 和 kunsubapi。星驰 API、OmniAI、大肥鱼和贾维斯使用签到协议，AgentRouter 使用登录奖励，其余四个作为书签。新用户的自动任务总开关和各站自动运行默认关闭。已有用户的网站配置按各自设置保留，旧的贾维斯 Sub2API 签到配置自动兼容福利接口。

用户可通过账户入口修改自己的密码。管理员可以重置普通用户密码、停用或重新启用账号。密码修改和账号停用会使旧登录会话失效。用户密码采用随机盐和 PBKDF2-SHA256 派生保存，网站授权凭据继续加密保存。

网站、凭据写入、单站与一键签到、历史查询和定时任务均按用户归属处理。同一个域名可以由不同用户分别添加，使用各自的网站账号签到。

## 添加自己的签到网站

1. 点击“添加网站”，填写网站名称和 HTTPS 地址。已有书签可点击“编辑”。
2. 将管理方式改为“每日签到”，按照网站的真实接口选择协议。
3. 保存后填写登录凭据。Sub2API、OmniAI、兑换签到、贾维斯福利、New API 和 AgentRouter 支持账号密码登录。星驰 API、OpenMinds 和贾维斯等可能要求额外验证的站点优先推荐登录令牌。Sub2API 系站点支持 Bearer 令牌和可选刷新令牌。New API 还支持 Bearer 或 Cookie，以及可选的数字用户 ID（作为 `New-Api-User` 请求头发送）。自定义接口只支持 Bearer 或 Cookie。
4. 点击“立即签到”验证。配置完成的站点会加入“一键签到”，也可在“自动任务”中选中。

| 协议 | 签到接口 | 成功判断 |
| --- | --- | --- |
| Sub2API | GET、POST `/api/v1/user/checkin` | `code` 为 0，领取响应 `data.status.claimed_today` 为 true |
| OmniAI 日历 | GET `/api/checkin/status`，POST `/api/checkin` | 支持数字或十进制字符串奖励，提交后再次查询，`checked_in` 为 true |
| 兑换签到 | GET、POST `/api/v1/redeem/checkin` | `code` 为 0，`data.checked_in` 为 true |
| 贾维斯福利 | GET `/perks/api/status`，POST `/perks/api/checkin` | 签到后重新查询状态，`checkin.done` 为 true |
| New API | POST `/api/user/checkin` | `success` 为 true，或明确返回今日已签到 |
| 自定义接口 | 用户填写同源路径，GET 或 POST | JSON 响应的成功字段与配置值严格匹配 |

选择“自定义签到接口”时填写以 `/` 开头的路径、请求方式、可选 JSON 请求体、成功字段和成功值。例如接口返回 `{"data":{"checked_in":true}}`，成功字段填写 `data.checked_in`，成功值填写 `true`。字符串值需加 JSON 引号，例如 `"ok"`。授权令牌和 Cookie 填写在随后打开的凭据窗口。

网站需要提供可调用的签到接口。协议应与该网站实现一致，遇到验证码、第三方登录或接口不兼容时，可打开原站完成操作。接口请求限制为所填网站的同源 HTTPS 地址，禁止重定向、IP 地址、内网域名与自定义端口。

KeyRuo 的公开客户端支持 Sub2API 签到协议。贾维斯使用独立福利接口，签到成功以福利状态为准，额度封顶且奖励为零时仍可记录签到成功。sub.kunsubapi.com 的公开客户端使用 Sub2API，尚未确认提供签到接口，可选择仅查询余额。

## 账户余额

支持的签到站点会显示可用余额及查询时间，金额固定显示两位小数。成功查询超过 24 小时后标记为“需刷新余额”，并加入“需要关注”筛选。顶部“刷新余额”覆盖全部可查询网站。搜索或筛选后，用“刷新列表余额”只查当前列表。勾选多个网站后，“刷新选中余额”会包含已选但被筛选隐藏的网站。操作前可在按钮上确认实际查询数量。

手动和自动签到会先查询一次余额，成功或原站确认已签到后再次刷新。使用密码时，同一次签到的前后查询和签到共用一次临时登录，会话不会跨任务保存。结果面板、网站卡片和签到记录共用同一份签到前余额。前置查询失败时会标明未能获取，仍会尝试签到。当天已完成时直接返回原记录，可单独刷新余额。余额净变化可能包含消费或其他调整。更换账号或网站时建议另行添加，原卡片的历史和今日完成状态会保留。

在已启用的网站保存凭据后会查询余额。若密码登录明确要求验证码或双重验证，批量刷新和自动任务会暂时跳过该网站。可选择“改用令牌”，或在原站取消额外验证要求后点“重新验证”。重新验证只查询余额，成功后恢复可用状态。若今天的自动任务已因登录问题停止重试，请手动补签。

Sub2API、OmniAI、兑换签到和贾维斯使用 `GET /api/v1/auth/me` 返回的 `balance`，单位为美元。New API 使用 `GET /api/user/self` 返回的 `quota`，并匿名读取同站点 `GET /api/status`。公开配置明确以美元显示且提供有效 `quota_per_unit` 时，将额度除以该比例显示为美元；其他配置显示为原始额度。AgentRouter 的公开比例为 500,000，例如 211,286,331 额度显示为 $422.57。升级后点击“刷新余额”更新此前保存的额度快照。查询失败或响应缺少有效数值时会显示失败状态，同时保留最近一次成功余额和其时间，方便核对账号并避免误以为余额归零。更换凭据时会清除旧账号余额，确认的零余额会正常显示。

只需查看账户余额时，在网站编辑窗口选择“仅查询余额”，再选择对应余额协议并保存凭据。该模式不加入一键签到或定时签到。AgentRouter 账户（New API 协议）同样支持账号密码登录查询余额；自定义签到接口不提供余额查询。

刷新令牌为可选字段。支持自动续期的站点会在登录令牌失效后尝试刷新，未提供刷新令牌时可重新保存登录令牌。面板根据令牌中的过期时间显示提示，实际登录状态以站点响应为准。

## 本地运行

需要 Node.js 24 和 npm。

```powershell
npm ci
npm run setup:local
npm run db:local
npm run dev
```

打开 `http://127.0.0.1:8787`，使用用户名 `admin` 登录。本地初始管理员密码位于自动生成的 `.dev.vars` 中的 `ADMIN_PASSWORD`，初始化脚本会保留已存在的配置。

前端开发时，可以在两个终端分别运行。

```powershell
npm run dev:api
npm run dev:web
```

Vite 将 `/api` 转发到 `127.0.0.1:8787`。

## Cloudflare 部署

项目需要 Cloudflare Workers、D1 和 Cron Triggers。使用 Workers Static Assets 托管前端，登录 Cookie 与 API 保持同源。

Cloudflare Workers 免费计划包括每日 100,000 次调用 Worker 脚本的请求。D1 免费额度包括每日 5,000,000 行读取、每日 100,000 行写入和账户合计 5 GB 存储。直接返回静态资源的请求免费且不限数量。本项目的 `/api/*` 请求会执行 Worker，计入动态请求额度。每日额度于 UTC 00:00（北京时间 08:00）重置。达到每日请求或读写额度后，动态请求或数据库查询会失败，直到额度重置。达到 D1 存储上限后，需要释放空间或手动升级付费计划才能继续写入。免费计划不会因超额自动升级为付费计划。实际用量取决于访问频率和数据库查询扫描的行数。使用 `workers.dev` 地址无需购买域名。当前额度见 [Workers 定价](https://developers.cloudflare.com/workers/platform/pricing/)、[Workers 限额](https://developers.cloudflare.com/workers/platform/limits/)、[D1 定价](https://developers.cloudflare.com/d1/platform/pricing/) 和 [Static Assets 计费规则](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)。

1. 完成 Cloudflare CLI 登录并创建数据库。

```powershell
npx wrangler login
npx wrangler whoami
npx wrangler d1 create checkin-hub
```

2. 修改 `wrangler.jsonc` 中的两项配置。仓库当前保存的是在线演示部署使用的账户与数据库 ID，fork 后部署到自己的账户时需要同时替换。

- 将 `account_id` 改为 `npx wrangler whoami` 显示的目标 Cloudflare 账户 ID。
- 将 `d1_databases[0].database_id` 改为创建数据库命令返回的 `database_id`。如果使用其他数据库名称，同时修改 `d1_databases[0].database_name`。

3. 应用远程数据库迁移。

```powershell
npm run db:remote
```

4. 配置三个 Worker Secrets。可以使用 `npm run setup:local` 生成的随机值，分别在交互提示中输入对应值。

```powershell
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ENCRYPTION_KEY
```

`ADMIN_PASSWORD` 至少 12 字符，`SESSION_SECRET` 至少 32 字符。`ENCRYPTION_KEY` 必须是 Base64 编码的 32 个随机字节，初始化脚本会按此格式生成。首次设置 Secret 时，如果 CLI 提示创建 `checkin-hub` Worker，可按提示创建。

5. 发布。

```powershell
npm run deploy
```

打开命令输出的 `workers.dev` 地址，使用用户名 `admin` 和管理员初始密码登录，然后配置各站点凭证或创建用户。各用户的自动任务默认关闭，需要在自己的面板开启总开关并选择站点。

Cloudflare Cron 每小时整点触发，转换到北京时间后检查指定执行小时。当日到达指定小时后开始执行，实际触发可能有平台调度延迟。失败或执行中断的自动任务会在间隔至少一小时后的调度中重试，每个站点每天最多自动尝试三次。确认成功或已签到后停止当天自动请求，登录失效或需要原站验证时提示用户处理。失败的手动尝试不计入自动次数，仍可在面板手动重试。各站点独立处理，单站异常后继续检查后续站点。Cron 配置变更可能需要几分钟生效。

修改 `ENCRYPTION_KEY` 会导致原有凭证无法解密，需要重新输入各站点凭证。保留该 Secret 用于后续发布。修改 `SESSION_SECRET` 可使现有登录会话失效。

## 获取站点凭证

在自己的浏览器登录星驰 API、OmniAI 或大肥鱼，打开开发者工具的 Application / 应用，选择该站点的 Local Storage / 本地存储。将 `auth_token` 的值粘贴到面板的访问令牌，可选填写 `refresh_token`。

这里需要管理后台的登录令牌。模型调用用的 `sk-...` API Key 无法代替后台登录令牌。

AgentRouter 的自动登录使用该网站账号名称与密码，存入加密字段。OAuth 账号可通过卡片打开网站完成重新登录。验证失败时面板保留明确状态。

## GitHub 开源

本项目采用 MIT 许可。

```powershell
gh auth login
git init
git add .
git commit -m "Build personal check-in dashboard"
gh repo create checkin-hub --public --source=. --remote=origin --push
```

已有仓库时，使用该仓库的地址设置 `origin` 后推送。

`.gitignore` 已排除 `.dev.vars`、`.env`、`.wrangler`、构建产物和依赖目录。站点私有凭证在部署后的 D1 中，密钥保存在 Worker Secrets。发布源码前可以用 `git status --short` 检查待发布文件。

## 验证

```powershell
npm test
npm run build
npx wrangler deploy --dry-run
```

测试覆盖站点协议、自定义请求和严格成功判断、HTTP 200 业务错误、令牌轮换、Origin 和会话校验、加密、同源路径和公网域名校验、并发锁、同日幂等、凭证并发更新、定时时区，以及升级时保留现有站点与凭据。GitHub Actions 在提交和拉取请求中执行测试与构建。

## 源码位置

| 路径 | 用途 |
| --- | --- |
| `src/client` | React 面板 |
| `src/worker/index.ts` | 认证与管理 API |
| `src/worker/adapters.ts` | 各站点协议 |
| `src/worker/runner.ts` | 锁、执行记录与定时任务 |
| `src/worker/security.ts` | 加密与会话签名 |
| `migrations` | D1 数据库迁移 |
| `tests` | 协议与集成测试 |

接口调查记录见 `docs/site-protocols.md`。

## 界面参考

本项目参考以下开源项目的信息组织与交互方式，并结合当前站点管理流程独立实现。

- All API Hub 的账户签到状态与逐账户运行结果。[项目](https://github.com/qixing-jk/all-api-hub)
- 青龙面板的任务状态筛选与今日运行结果。[项目](https://github.com/whyour/qinglong)
- Uptime Kuma 的列表状态层级与异常提示。[项目](https://github.com/louislam/uptime-kuma)
