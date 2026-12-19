# 部署说明

本项目同时支持两种部署方式：

- **VPS 常驻 Node 服务**：使用 `vps.js` 启动 Express 服务。
- **Vercel Serverless Functions**：继续使用根目录 `api/*.js` 作为 Vercel Functions，`public/` 作为静态站点。

## 文件清单

| 文件 | 用途 |
| --- | --- |
| `vps.js` | VPS/本地 Node 服务入口 |
| `vercel.json` | Vercel Functions、缓存和响应头配置 |
| `package.json` | 启动脚本、依赖、Node 版本要求 |
| `package-lock.json` | 锁定依赖版本，保证部署可复现 |
| `.env.template` | VPS 环境变量模板 |
| `ecosystem.config.cjs` | PM2 常驻运行配置 |
| `.gitignore` | 排除 `node_modules`、`.env`、日志文件 |

## 环境变量

| 变量 | VPS | Vercel | 说明 |
| --- | --- | --- | --- |
| `HOST` | 可选 | 不需要 | VPS 监听地址，默认 `0.0.0.0` |
| `PORT` | 可选 | 不需要 | VPS 监听端口，默认 `3000` |
| `DATA_DIR` | 可选 | 不需要 | VPS SQLite 数据目录，默认 `./data` |
| `DB_PATH` | 可选 | 不需要 | VPS SQLite 数据库文件，默认 `./data/mail.db` |
| `PASSWORD` | 不使用 | 可选 | Vercel 取信、刷新 Token 密码 |
| `SEND_PASSWORD` | 不使用 | 可选 | Vercel 发信密码 |
| `SESSION_SECRET` | 必填 | 不使用 | 至少 32 字节随机签名密钥 |
| `SETUP_TOKEN` | 可选 | 不使用 | 首次注册初始化码 |

VPS 使用 `.env` 文件；Vercel 在 Project Settings -> Environment Variables 配置。

## 数据存储和页面访问

VPS 部署时，邮箱管理数据默认存储在 SQLite 数据库：

```text
data/mail.db
```

数据库表：

- `emails`：邮箱账号、密码、Client ID、Refresh Token、备注、分组
- `groups`：分组列表

VPS 可以通过环境变量调整数据库位置：

```env
DATA_DIR=./data
DB_PATH=./data/mail.db
```

VPS 使用 SQLite 单管理员账号、服务端会话和配置同步。Vercel 由 `/api/auth/session` 明确声明浏览器模式，继续使用 localStorage 及原访问密码、发信密码规则。网络故障不会触发本地模式回退。

## VPS 部署

要求：

- **Node.js 22+**（锁定的 better-sqlite3 13.0.3 要求 Node 22 以上，18 装不上）
- 公网必须使用 HTTPS 反向代理或 Cloudflare Tunnel；后端端口仅供代理访问

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

```bash
cp .env.template .env
```

按需修改 `.env`：

```env
HOST=127.0.0.1
PORT=3000
SESSION_SECRET=<至少32字节的随机签名密钥>
# SETUP_TOKEN=<可选初始化码>
APP_ORIGIN=https://mail.example.com
TRUST_PROXY=127.0.0.1,::1
```

### 3. 启动

```bash
npm start
```

先完成下面任一 HTTPS 入口配置，再访问 `https://mail.example.com/mail.html` 注册。VPS 根路径 `/` 是旧 VitePress 首页，不是管理界面。公网 HTTP 请求会返回 `403` 和明确错误，不会自动跳转。仅本机可用 `http://localhost:3000/mail.html` 或 `http://127.0.0.1:3000/mail.html` 调试；Cookie 仍始终带 Secure，本地浏览器需支持回环地址的 Secure Cookie，推荐使用 localhost。

本机健康检查：`curl http://127.0.0.1:3000/healthz`，应返回 `{"ok":true}`。

### 4. PM2 常驻运行

```bash
npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
```

查看状态：

```bash
pm2 list
pm2 logs ms-oauth2-api
```

重启：

```bash
pm2 restart ms-oauth2-api
```

### 5. HTTPS 入口（二选一）

两条路径均使用上面的 `HOST=127.0.0.1`、`APP_ORIGIN` 和 `TRUST_PROXY`。仅信任实际代理地址，不对公网开放 Node 端口；代理必须保留外部 Host 并覆盖转发协议头。

**Caddy：** 将域名 DNS 指向 VPS，允许公网访问 80/443。安装 Caddy 后使用以下 Caddyfile 并启动服务，Caddy 自动申请和续期证书：

```caddyfile
mail.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

**Cloudflare Tunnel：** 在 Cloudflare 控制台创建 Tunnel，按控制台命令在 VPS 安装并运行 cloudflared connector；添加 Published application，公网主机名设为 `mail.example.com`，Service 设为 `http://127.0.0.1:3000`。通过 `https://mail.example.com` 访问。保持原始 Host，确保 connector 将外部 HTTPS 协议传给应用；不要将 HTTP Host Header 改成 localhost。不需要开放 VPS 入站业务端口。

HTTPS 响应包含 `Strict-Transport-Security: max-age=31536000`。两条路径的内部回环连接可以使用 HTTP；公网入口必须为 HTTPS。反代不要缓存 `/api/`。

## Vercel 部署

Vercel 会自动识别：

- `api/*.js` -> Serverless Functions
- `public/*` -> 静态页面
- `vercel.json` -> Functions 和缓存配置

### 1. 导入项目

在 Vercel 中导入 GitHub 仓库。

推荐配置：

| 配置项 | 值 |
| --- | --- |
| Framework Preset | Other |
| Build Command | 留空 |
| Output Directory | 留空 |
| Install Command | `npm install` |

### 2. 配置环境变量

在 Vercel Project Settings -> Environment Variables 添加：

```text
PASSWORD
SEND_PASSWORD
```

没有使用发信功能时，`SEND_PASSWORD` 可以不填。

### 3. 部署后检查

访问：

```text
https://你的项目.vercel.app/
https://你的项目.vercel.app/mail.html
https://你的项目.vercel.app/api/refresh-token
```

浏览器直接打开 `/api/refresh-token` 是 GET，返回 `405` 才是正常的：带凭据的接口只收 POST，Refresh Token 不能进 URL。想验 POST 就 `curl -i -X POST https://你的项目.vercel.app/api/refresh-token -H 'Content-Type: application/json' -d '{}'`，配了 `PASSWORD` 时无密码返回 `401`，没配返回 `400`，两种都说明函数已运行。

### 4. 本地模拟 Vercel

需要安装 Vercel CLI：

```bash
npm install -g vercel
vercel dev
```

或：

```bash
npm run vercel:dev
```

## 路由对照

| 路径 | VPS | Vercel |
| --- | --- | --- |
| `/` | `public/index.html` | `public/index.html` |
| `/mail.html` | 静态页面，禁用缓存 | 静态页面，禁用缓存 |
| `/assets/*` | 长缓存静态资源 | 长缓存静态资源 |
| `/api/mail-all` | Express 挂载 API | Vercel Function |
| `/api/mail-new` | Express 挂载 API | Vercel Function |
| `/api/refresh-token` | Express 挂载 API | Vercel Function |
| `/api/send-mail` | Express 挂载 API | Vercel Function |
| `/healthz` | VPS 健康检查 | 不适用 |

## 两分钟自检

### VPS

```bash
npm install
npm start
curl http://127.0.0.1:3000/healthz
curl -I http://127.0.0.1:3000/mail.html
curl -i http://127.0.0.1:3000/api/refresh-token
```

预期：

- `/healthz` 返回 `{"ok":true}`
- `/mail.html` 返回 `200`
- 未登录访问 `/api/refresh-token` 返回 `401`；公网 HTTP 请求返回 `403` 和 HTTPS 要求

### Vercel

```bash
npm install -g vercel
vercel dev
```

然后访问：

```text
http://localhost:3000/mail.html
http://localhost:3000/api/refresh-token
```

部署线上后再检查：

```text
https://你的项目.vercel.app/mail.html
https://你的项目.vercel.app/api/refresh-token
```

## 注意事项

- Vercel Serverless 有运行时长限制；`vercel.json` 没有配 `maxDuration`，用的是平台默认时长。`api/` 现在 10 个函数，在 Hobby 的 12 个上限以内，别再随手加函数文件。
- VPS 更适合长期稳定运行、较大批量邮箱操作。
- 真实收信、发信、刷新 Token 需要有效的 `email`、`client_id`、`refresh_token`。
- 前端账号数据保存在浏览器 `localStorage`，更换浏览器或清理缓存会丢失本地数据。

### VPS 自动刷新 Refresh Token

使用单个常驻的 `node vps.js` 进程。可在 VPS 的环境变量或项目根目录的 `.env` 中设置以下默认值，修改后重启进程。

```dotenv
AUTO_REFRESH_ENABLED=true
AUTO_REFRESH_INTERVAL_DAYS=7
```

设为 `AUTO_REFRESH_ENABLED=false` 可关闭自动刷新。间隔为正数，单位为天，无效值回退到 7。启动时立即扫描，此后每小时检查一次。首次启用时，旧库中有 ClientID 和 RT 且没有刷新记录的邮箱会立即进入队列。任务逐个刷新，间隔约 1 秒。手动和自动刷新均记录最近一次尝试时间，失败后保留原 RT，等待同样的间隔再试，也可手动重试。并发保护仅在同一进程内有效。

已打开的页面请重新加载以查看最新后台状态和导出最新 RT。Vercel 无常驻进程，不运行此任务，仍可在页面手动刷新，结果保存在当前浏览器。

## 域名邮箱部署

一个 Worker 源码，两条独立路线。A：VPS 页面、SQLite、会话或原有只读脚本 Token，Worker 仅 HMAC 转发；B：Vercel 静态页面直连 Worker，Worker PostalMime 解析并写入独立 D1，用管理员 Bearer Token 查询及写备注。域名邮件不经过 Vercel Functions。微软邮箱登录、收发信、刷新及存储沿用上文部署流程。

前端已提供 Worker 连接设置、地址备注和验证码页，详见文末“第二段前端布局”。不要把 Token 写进静态文件、公开环境变量或 URL；本版按界面说明将连接信息保存在 localStorage，存在同源脚本读取风险。

### 公共准备

1. 将域名接入 Cloudflare DNS，开启 Email Routing，按控制台检查 MX、SPF、DKIM；已有收信服务时先确认兼容性，不要直接覆盖 MX。
2. 记录现有精确地址规则、catch-all、旧 Worker 和 webhook，精确规则可能覆盖 catch-all。
3. 使用 Node 24。在项目根目录执行下列命令。Worker 依赖独立，根项目无新增依赖。

```bash
cd workers/cf-email
npm ci
npm install --global wrangler@4
wrangler login
wrangler whoami
```

PostalMime 固定为 4.2.1，许可证 [MIT-0](https://github.com/postalsys/postal-mime)。本次受网络审批限制，未下载此包、未实际运行解析器，也未验证 Wrangler 打包；锁文件固定版本，但尚无 registry integrity。正式部署前必须完成 `npm ci`、两环境 dry-run、固定 MIME 样本及免费 Worker 实测，不能把当前版本视为已通过生产验证。

分别运行以下命令生成各用途独立密钥，保存到密码管理器，勿粘贴到日志或提交仓库。不要复用 `SEND_PASSWORD`。

```bash
openssl rand -hex 32  # SESSION_SECRET，仅 VPS
openssl rand -hex 32  # DOMAIN_MAIL_SECRET，仅 VPS HMAC
openssl rand -hex 32  # DOMAIN_MAIL_API_TOKEN，仅 D1
openssl rand -hex 32  # MOEMAIL_WEBHOOK_TOKEN，仅兼容旧系统
```

先部署和验证 Worker，再绑定生产 Email Routing。以下 `example.invalid`、Vercel Origin、D1 UUID 均须换成实际值；密钥使用交互式输入，不写到 toml。

### 总环境变量与路由

| 变量 | 配置位置 | 用途 |
|---|---|---|
| SESSION_SECRET | VPS `.env` | 保持现有会话密钥，至少 32 随机字节 |
| APP_ORIGIN | VPS `.env` | 页面 HTTPS Origin，无尾斜线 |
| TRUST_PROXY | VPS `.env` | 按真实反代跳数配置，勿盲目信任公网来源 |
| DOMAIN_MAIL_DOMAINS | VPS `.env` / Worker d1 vars | 逗号分隔允许域名，含尚未收信域名 |
| DOMAIN_MAIL_SECRET | VPS `.env` + Worker vps Secret | 相同 64 位十六进制 HMAC 密钥 |
| MOEMAIL_WEBHOOK_TOKEN | VPS `.env` | 独立兼容密钥，不需要旧通道则不设置 |
| MAIL_MODE | Worker 具名环境 vars | vps=`forward`，d1=`d1`；禁止缺省和自动回退 |
| INGEST_URL | Worker vps vars | HTTPS `/api/domain-ingest`，无参数或用户信息 |
| DOMAIN_MAIL_API_TOKEN | Worker d1 Secret | 64 位十六进制管理员 Token；缺少时 API 返回 503 |
| ALLOWED_ORIGINS | Worker d1 vars | 逗号分隔明确 HTTPS Origin，无路径或尾斜线，禁止 `*` |
| MAX_PARSE_BYTES | Worker d1 vars | 默认 65536，保守解析阈值 |
| OVERSIZE_FORWARD_TO | Worker d1 vars | 默认关闭；已验证的独立域名备用地址，禁止 catch-all 回环 |
| DB | Worker d1 binding | 独立 D1，禁止复用旧 MoeMail D1 |
| PASSWORD / SEND_PASSWORD | Vercel | 保持原微软邮箱鉴权配置 |

| 路由 | VPS | Vercel 本站 | D1 Worker |
|---|---|---|---|
| POST `/api/domain-ingest` | HMAC 入库，10 MiB | 501 | 404 |
| POST `/api/moemail-webhook` | 旧 webhook，2 MiB | 501 | 404 |
| POST `/api/domain-mail` | 会话 / 原有只读 Token | 501 | Bearer |
| OPTIONS `/api/domain-mail` | 同源页面无需 CORS | 非 Worker 入口 | 严格 Origin 预检 |

### 路线 A：VPS + SQLite

1. 先停止服务并备份。以下在项目根目录执行，PM2 服务名、DB_PATH 按实际修改；默认数据库是 `data/mail.db`。停服复制整个 data 目录可同时保留 SQLite、WAL、SHM；不要运行中只复制主文件。

```bash
pm2 stop ms-oauth2-api
mkdir -p backups
cp -a data "backups/data-$(date -u +%Y%m%dT%H%M%SZ)"
cp -p .env "backups/env-$(date -u +%Y%m%dT%H%M%SZ)"
npm ci
```

备份含凭据及邮件，应保存在受限目录。自定义数据库路径也必须备份。首次安装无 data/.env 时跳过备份步骤，按上文创建 `.env`。

2. 保留原微软邮箱和会话配置，补齐：

```dotenv
SESSION_SECRET=替换为独立随机密钥
DOMAIN_MAIL_DOMAINS=example.invalid
DOMAIN_MAIL_SECRET=替换为64位十六进制密钥
APP_ORIGIN=https://mail.example.invalid
TRUST_PROXY=1
# MOEMAIL_WEBHOOK_TOKEN=仅旧系统兼容时配置
```

3. 按上文 PM2 流程启动（新安装用 `pm2 start ecosystem.config.cjs`，已有服务用下面命令）。启动自动增量建表、一次性回填附件数量和历史地址统计；备注不被收信覆盖。

```bash
pm2 restart ms-oauth2-api --update-env
curl --fail http://127.0.0.1:3000/healthz
```

端口按现有 PORT 调整。数据库升级失败时先停服保留现场，恢复备份和旧代码后重启；不要覆盖唯一的新邮件副本。

4. 配置 HTTPS 反代，保留 Host、正确 `X-Forwarded-Proto`。后端端口仅向反代开放。Nginx 在现有 server 内可加入：

```nginx
location = /api/domain-ingest {
    client_max_body_size 10m;
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 30s;
    proxy_send_timeout 30s;
    proxy_cache off;
}
location = /api/moemail-webhook {
    client_max_body_size 2m;
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_cache off;
}
location = /api/domain-mail {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_cache off;
}
```

保持已有其他路由。`nginx -t` 通过后再 reload。Worker 同步等待 15 秒，不解析 MIME、不访问 D1、不开放查询。不要改写 MIME 字节或签名头。

5. 编辑 `workers/cf-email/wrangler.toml` 的 `env.vps.vars.INGEST_URL`，填 VPS HTTPS 入库 URL。以下从 Worker 目录执行；首次部署后尚未写入 Secret 时不能收信，暂不绑定邮件规则。

```bash
wrangler deploy --env vps --dry-run
wrangler deploy --env vps
wrangler secret put DOMAIN_MAIL_SECRET --env vps
```

交互输入与 VPS 相同 HMAC 密钥。`vps` 环境无 D1，`workers_dev=false`。原始 MIME 限制、签名格式、时间窗口和有效入库确认沿用一期。登录 VPS 页面测试普通收信、全文、OTP，以及设置页原有脚本 Token 的四个动作。备注及新动作可先用 API 验证，前端待下一段。

旧 MoeMail 保留 `POST /api/moemail-webhook?token=...`，仅兼容使用，避免代理记录查询字符串。SMTP 仍只有内部 `ingestRawMail` 预留接口，无监听器。

### 路线 B：Vercel + Worker + D1

1. 按上文导入 Vercel 项目，保留 `PASSWORD`、`SEND_PASSWORD`。域名邮箱无需新增 Vercel 服务端变量；静态页面不能读取运行时环境变量。
2. 修改 `env.d1.vars` 的 `DOMAIN_MAIL_DOMAINS` 和 `ALLOWED_ORIGINS`。预览 Origin 必须逐个加入，不支持通配。`MAIL_MODE` 必须为 `d1`。
3. 在 Worker 目录创建独立 D1，将返回的名称及 UUID 填进 `env.d1.d1_databases`：

```bash
wrangler d1 create oauth2api-domain-mail
wrangler d1 migrations apply oauth2api-domain-mail --remote --env d1
wrangler d1 migrations list oauth2api-domain-mail --remote --env d1
wrangler d1 execute oauth2api-domain-mail --remote --env d1 --command "SELECT name FROM sqlite_master WHERE type IN ('table','index','trigger') ORDER BY name;"
```

必须使用 `--remote --env d1`，核对账户、UUID 和远程迁移状态。使用 [Wrangler migrations](https://developers.cloudflare.com/d1/reference/migrations/) 管理版本，切勿指向旧 MoeMail 库。

4. 默认 `MAX_PARSE_BYTES=65536`。可选备用地址必须先在 Email Routing 验证，使用独立域名且不回流当前 catch-all，启用后大邮件原件交给该邮箱，不进入 D1。

```bash
wrangler deploy --env d1 --dry-run
wrangler deploy --env d1
wrangler secret put DOMAIN_MAIL_API_TOKEN --env d1
```

5. 复制控制台返回的 Worker HTTPS Origin，在终端验证（缺 Secret 时应为 503，配置好后无 Token 应为 401）：

```bash
WORKER_ORIGIN='https://oauth2api-email-d1.YOUR-SUBDOMAIN.workers.dev'
PAGE_ORIGIN='https://YOUR-PROJECT.vercel.app'
curl -i "$WORKER_ORIGIN/api/domain-mail" -H 'Content-Type: application/json' --data '{"action":"domains"}'
read -r -s -p 'Worker Token: ' DOMAIN_TOKEN; echo
curl -i "$WORKER_ORIGIN/api/domain-mail" -H "Authorization: Bearer $DOMAIN_TOKEN" -H 'Content-Type: application/json' --data '{"action":"domains"}'
curl -i -X OPTIONS "$WORKER_ORIGIN/api/domain-mail" -H "Origin: $PAGE_ORIGIN" -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: authorization,content-type'
curl -i "$WORKER_ORIGIN/api/domain-mail" -H "Authorization: Bearer $DOMAIN_TOKEN" -H 'Content-Type: application/json' --data '{"action":"setNote","address":"test@example.invalid","note":"测试用途"}'
curl -i "$WORKER_ORIGIN/api/domain-mail" -H "Authorization: Bearer $DOMAIN_TOKEN" -H 'Content-Type: application/json' --data '{"action":"addresses","domain":"example.invalid"}'
unset DOMAIN_TOKEN
```

授权查询应返回 200，预检 204 且包含对应 `Access-Control-Allow-Origin` 和 `Vary: Origin`，非法 Origin 403。Token 不通过 URL 传输，不启用跨域 Cookie。前端交付后在域名邮箱设置填写 Origin、Token 并测试连接，不允许失败后自动回退到 Vercel 本站。

### Email Routing 测试、切换和回滚

先添加临时精确地址规则，目标选对应环境 Worker。发送普通中文、验证码、HTML、multipart、CID、无 Message-ID、空信封发件人、大邮件，并重投相同原件。核对一封记录、地址计数、备注不变、OTP 前导零及全文 ID。大邮件验证明确拒收或备用转发，备用失败必须为临时失败。

验证后切换 catch-all，再删除临时精确规则。保留旧 Worker 和数据库至少 7 天。异常时恢复原 catch-all 和旧 webhook，保留新库已收数据。SQLite 与 D1 独立，本期无双写、历史迁移和自动同步，切换后历史仍留在原库。

### 前端联调契约

统一 POST `/api/domain-mail` JSON，响应禁止缓存，错误为 `{ "error": "..." }`。VPS 页面使用已验证会话和原有同源/CSRF 校验；脚本 Token 仍只允许 `list/latest/get/otp`，新动作只给管理员会话。D1 初版管理员 Token 允许全部动作。

| action | 参数 | 响应 |
|---|---|---|
| domains | 无 | `domains`，规范化并排序，包含未收信域名 |
| addresses | domain, limit?, offset? | 分页 `items`：address,domain,note,messageCount,lastReceivedAt,updatedAt |
| setNote | address,note | address,note,updatedAt；最多 256 字符纯文本，可清空及提前创建 |
| list | address 或 domain，from?,to?,limit?,offset? | 分页摘要，无正文和 OTP 上下文 |
| latest | address 或 domain，from?,to? | message 或 null |
| get | id | message；不存在/域名不可访问为 404 |
| otp | address，from?,to? | 最新命中，code 为字符串；无命中 code/messageId/context 均 null |
| otpList | domain，from?,to?,limit?,offset? | 每封命中邮件一条，OTP 对象加最新地址 note |

分页字段 `items,limit,offset,hasMore`，默认 20，最大 100，offset 最大 10000，多取一条判断。地址小写、域名 IDNA，保留点号和 +tag。时间为 Unix 毫秒安全整数，范围 `[from,to)`；排序 `receivedAt DESC,id DESC`。OTP 默认最近 10 分钟，最长 24 小时，不扩大窗口。地址按最近收信降序、同时间地址升序，未收信排最后。所有动作限制允许域名，包括 get 读出后的记录检查。

list 摘要：`id,channel,recipient,from,subject,receivedAt,attachmentCount,hasRaw,bodyTruncated`。全文保留一期字段，增加 `bodyTruncated`。附件仅元数据 `filename,contentType,size,contentDisposition,contentId,checksum`，无法获得字段为 null，无附件下载。D1 固定 `hasRaw=false`，不存原始 MIME、头 BLOB 或附件二进制。OTP 返回 `code,messageId,recipient,channel,from,subject,receivedAt,source,keyword,context`，messageId 为数据库记录 ID，可传给 get。

HTML 为不可信内容：前端默认纯文本，预览必须清理危险内容、隔离、禁用远程资源自动加载，data URI 清理不能替代 HTML 安全处理。备注不创建邮箱账户，也不修改路由。

400 参数错误；401 未认证；403 权限/域名/Origin；404 不存在；405 方法错误；429 沿用 VPS 限速；503 配置/数据库暂不可用。D1 暂无内置 HTTP 限速器，可在 Cloudflare 另配限速规则。

### 资源、监控、备份恢复

[Workers Free](https://developers.cloudflare.com/workers/platform/limits/) 为 10 ms CPU、128 MB 内存；[Email Routing](https://developers.cloudflare.com/email-service/platform/limits/) 入站 25 MiB，处理仍受 CPU 限制。[D1 限制](https://developers.cloudflare.com/d1/platform/limits/) 单行/字符串/BLOB 2,000,000 字节、免费单库 500 MB；[免费额度](https://developers.cloudflare.com/d1/platform/pricing/) 每日读取 500 万行、写入 10 万行，索引维护也耗写入。

项目默认解析前阈值 64 KiB；MIME 深度 12、分段 64、累计头 32 KiB；文本 256 KiB、HTML 512 KiB、附件元数据 32 KiB、整行 1 MiB。正文按 UTF-8 安全截断并标记，OTP 截断前提取。结构非法明确拒收；D1/额度/备用转发失败抛临时错误。CPU 强制终止无法保证补救；按 [Email Worker 错误处理](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/) 依赖发送方重投，Cloudflare 不保证持久排队。

64 KiB 不能保证任意 MIME 在 10 ms 内完成。切换前记录不同大小/复杂度样本的 CPU、失败率及 D1 消耗，遇到 `EXCEEDED_CPU` 降阈值、升级 Paid 或切回 VPS。控制台 Workers Metrics/Logs 查看错误与 CPU，D1 页面查看存储、rows_read/rows_written。日志只记匿名事件和错误类别，禁止 Token、完整正文及验证码。

```bash
wrangler tail --env d1
wrangler tail --env vps
wrangler d1 info oauth2api-domain-mail --env d1
wrangler d1 export oauth2api-domain-mail --remote --env d1 --output domain-mail-backup.sql
wrangler d1 time-travel info oauth2api-domain-mail --env d1
```

tail 可能包含平台元数据，禁止主动输出邮件内容。定期导出并受限保存，恢复前停用收信规则并备份当前库；可用控制台 Time Travel 选时间点恢复，或将导出 SQL 导入新建空库后切换绑定，先本地验证导出含表、索引、触发器和备注。SQLite 恢复须停服，将备份 data 全目录恢复，勿混用不同时间 WAL。

无自动删除。人工清理前导出备份并暂停收信；以下 SQL 只供审核，按实际截止毫秒替换 `0` 后在维护事务内执行，并同步重算统计。保留仅有备注地址。

```sql
BEGIN TRANSACTION;
DELETE FROM domain_messages WHERE received_at < 0;
UPDATE domain_addresses SET
 message_count=(SELECT COUNT(*) FROM domain_messages m WHERE m.recipient=domain_addresses.recipient),
 last_received_at=(SELECT MAX(received_at) FROM domain_messages m WHERE m.recipient=domain_addresses.recipient);
COMMIT;
```

D1 远程清理使用管理台支持的事务/批处理方式（不要将上述 BEGIN/COMMIT 直接粘进不支持事务的 `d1 execute`）；大库分批删除后重算，再验证计数。备注更新时间不因收信或清理改变。

Token 轮换：先生成新值，`wrangler secret put DOMAIN_MAIL_API_TOKEN --env d1`，随后更新浏览器会话，旧 Token 立即失效。HMAC 轮换需暂停路由，同时更新 VPS 与 Worker Secret，再测试恢复。会话密钥变更会令原登录失效。

### 故障排查

| 现象 | 优先检查 |
|---|---|
| 收不到邮件 | MX、Email Routing、精确规则覆盖、catch-all 目标 |
| Vercel 查询 501 | 页面误请求 Vercel 本站，改为 Worker Origin |
| Worker 查询 401 | Bearer、Secret、部署环境；缺配置为 503 |
| 浏览器失败但 curl 正常 | Origin 精确匹配、OPTIONS、Authorization 预检 |
| VPS 入库 401 | HMAC 密钥、系统时钟、原始请求体 |
| VPS 入库 413 | Nginx 与应用 10 MiB 限制 |
| EXCEEDED_CPU | MIME 复杂度、解析阈值、免费 CPU |
| D1 找不到表 | 绑定 UUID、远程迁移、--env d1 |
| D1 写入失败 | 单行体积、容量、每日读写额度 |
| 有邮件无验证码 | 提取规则、时间窗口、正文、多个候选 |
| 重复投递 | 信封、稳定原始头、正文摘要、唯一索引 |
| 备注丢失 | Worker 地址、实际数据库、地址规范化 |

### 本地自检与尚未验证项

无根依赖时可运行 Node 24 无依赖测试（集成测试会明确跳过）：

```bash
node --test --test-isolation=none tests/domain-*.test.cjs tests/vps-*.test.cjs tests/email-import*.test.cjs
```

装好原有根依赖后另跑 `node --test tests/*.test.cjs`。Worker 安装依赖后运行两环境 dry-run；真实 PostalMime 与 mailparser 的中文、HTML、multipart、CID、无 Message-ID 和空信封样本需要交叉核对去重键及 OTP。不得把注入测试解析器视为真实解析器验证。

本次未执行 Cloudflare/Vercel/VPS 真部署、远程 D1、免费 CPU、真实投递、catch-all 切换或回滚。未使用真实凭据。上线须完成这些验收后再切换生产路由。


## VPS 注册、会话与配置同步

首次启动仅要求 `SESSION_SECRET`（至少 32 字节），可用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 生成并保存到 `.env`。不要将密钥提交到 Git。启动后直接在前端注册用户名、密码及确认密码；密码至少 12 个字符，最多 1024 字节。默认无需初始化码，也不生成 setup-token 文件。仅设置了 `SETUP_TOKEN` 时才要求输入对应初始化码。

**公网部署后立刻注册，想更稳就设 `SETUP_TOKEN`。** 账号只允许注册一次；升级已有邮箱数据库时也需首次注册管理员，原邮箱、分组与域名邮件保留。升级前备份数据库（含 WAL，或停服务后备份）和环境配置。

登录固定有效 30 天，访问和轮询不续期；正常重启保留会话，退出仅撤销当前设备。修改 `SESSION_SECRET` 会让所有旧 Cookie 失效。登录后点击“修改密码”，验证旧密码后设置新密码，所有设备立即退出。忘记密码时 SSH 执行 `node scripts/reset-password.js`，终端隐藏输入两次新密码，无需重启；保留业务数据、设置和 API Token，不重新开放注册。

“设置 → 对外 API”默认关闭，可启用、生成、重新生成、撤销和复制 Token。完整 Token 仅在生成窗口显示一次，关闭后不可恢复；服务端只保存摘要和末四位。关闭开关保留摘要，重新开启恢复使用；轮换及撤销立即使旧 Token 失效。脚本通过 `Authorization: Bearer <Token>` 仅可 POST `/api/domain-mail`，action 仅限 list、latest、get、otp。旧脚本须删除 password 并改用此请求头。微软邮箱及所有管理功能不向脚本开放。

VPS 的 `PASSWORD` 和 `SEND_PASSWORD` 不再授权业务接口；Vercel 保留原规则，不需要新增 VPS 鉴权变量。VPS 邮箱和配置读取失败会提示重试，不读取、迁移或上传旧浏览器快照。界面配置单独保存于 settings 表，按字段最后提交生效；不包含账号、密码、Token 或邮箱凭据。

公网必须使用 HTTPS 反代或 Cloudflare Tunnel，最短配置见上文。非 HTTPS 的业务、鉴权及入库请求直接返回 `403` 和明确错误，仅主机名及客户端地址均为本机回环时允许 HTTP 开发访问。设置实际可信代理 IP/网段（例如 `TRUST_PROXY=127.0.0.1,::1`），代理覆盖转发头并保留 Host 和端口；未设置 `TRUST_PROXY` 时不信任转发头，HTTPS 反代请求也会因后端 HTTP 被拒绝。限制后端端口只允许代理访问。`APP_ORIGIN` 可用逗号分隔多个完整 HTTPS 源（例如 `https://mail.example.com,https://admin.example.com`）；HTTP 仅允许 localhost、127.0.0.1 或 IPv6 回环地址。每项须包含非默认端口且无路径或末尾斜杠；不设置时按可信协议和 Host 校验同源。会话仅使用 `__Host-vps_session`，始终带 Secure、HttpOnly、SameSite=Strict、Path=/ 且无 Domain；旧 HTTP Cookie 不再接受，升级后需要重新登录。

反代不要缓存 `/api/` 响应。环境文件和数据库应仅服务用户可读写，备份放在 public 之外。日志应隐藏 Cookie、Authorization、初始化码、密码和邮件凭据；不要记录登录、注册及 Token 生成响应体。

配置保存按字段 revision 检测冲突；旧标签页冲突时提示并刷新，不覆盖其他标签页的新值。退出会等待保存。页面隐藏/离开时尝试同步保存，但浏览器强制关闭或禁用卸载请求时无法保证送达；退出按钮是可靠保存入口。认证失败按 IP 持久限速，全局并发另设上限保护密码计算资源。

## 第二段前端布局

`/mail.html` 提供微软邮箱、域名邮箱、验证码、设置四个入口。健康条“长期未刷”指从未刷新或最近刷新超过 7 天；失败优先显示。标记为独立 `status` 字段，旧 SQLite 自动补列默认“未用”，全字段覆盖导入重置为“未用”，原四段/六段/CSV 导出列不变。导出弹窗可选择下载后标记已用；浏览器无法确认文件最终是否落盘。

Vercel 在设置中填写 Worker HTTPS Origin（不带路径和末尾斜线）及管理员 Token，明确保存于 localStorage。同源脚本、浏览器扩展和使用该浏览器的人可能读取 Token，仅使用可信设备。查询失败不回退到 Vercel 本站。VPS 自动使用现有会话和 CSRF 请求，无需配置 Worker Token。

验证码页每 10 秒查询一次；切页、切地址、页面隐藏会停止，返回后需手动开始。微软从最新邮件提取带验证码关键词的 4–8 位数字，域名使用后端 OTP 契约。邮件正文默认文本，微软 HTML 阅读在 sandbox iframe 中附加 CSP，阻止脚本和远程资源。

左下加密备份使用浏览器 WebCrypto：PBKDF2-SHA256（600000 次）、随机 16 字节盐、AES-256-GCM、随机 12 字节 IV。需要安全上下文。口令至少 12 字符，不存储口令；遗失无法恢复。包含微软邮箱凭据、分组、标记、界面设置、浏览器模式接口/发信密码、Worker 连接；不包含 VPS 管理员登录密码、会话、外部 API Token 或域名邮件正文。域名邮件仍按上述 SQLite / D1 流程备份。恢复前会完整校验（邮箱非空且不重复、标记枚举、分组引用、设置结构、Worker 地址与 Token 成对），校验不过一个字节都不写；备份里的凭据原样恢复，不会拿库里刷新失败的旧 RT 顶掉备份。邮箱和分组在同一个带版本校验的事务里写，失败就停、不会继续写设置；请先备份当前数据。上次备份时间仅记录浏览器发起下载的时间。

前端本地检查：`node --check public/mail.js`、`node --test --test-isolation=none tests/layout.test.cjs tests/domain-*.test.cjs tests/vps-*.test.cjs tests/email-import*.test.cjs`。真实浏览器视觉、剪贴板/文件保存、线上会话、Worker CORS、真实收发信和移动设备仍需部署环境验收。
