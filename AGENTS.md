# AGENTS.md — @jia-tools/dsh-remote-web-ui

给本机 DSH 加一个带独立密码的 Web 入口：插件监听一个可配置的本地端口（默认回环，默认值归代码常量），自建登录，再反向代理到 DSH 随机回环端口。无中转服务器、无账号体系；隧道、域名、TLS 与访问控制由部署方自备。

- **权限与作用边界**：开一个本地监听端口、读写 `$DSH_HOME/remote-web-ui.json`、在 Host `webServer` 注册 `/remote-web-ui/api` 与 `/remote-web-ui/file`（公开监听器在插件会话校验后提供同一套面）；文件流经 `workspaceFiles` / `fs` 读取（可读范围 = 宿主 fs 权限面，详见 [`docs/file-streaming.md`](docs/file-streaming.md)）。另在**本包 patch 层**给 `connection` 行追加 `trustedHosts`（详见 [`docs/workspace-picking.md`](docs/workspace-picking.md)），不改 profile 官方行、不读会话记录。

## 关键文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Host 入口：`ctx.inject(['webServer','connection'])` 后起监听、注册双前缀路由（文件服务惰性获取）、写诊断日志 |
| `src/host/server.ts` | 监听器本体：登录/登出、会话 cookie、限速、代理调度 |
| `src/host/auth.ts` / `login-page.ts` | scrypt 密码哈希、HMAC 会话签名、IP 失败限速与自包含登录页 |
| `src/host/proxy.ts` | HTTP 与 WebSocket upgrade 反向代理及头改写 |
| `src/host/state.ts` / `api.ts` | `$DSH_HOME/remote-web-ui.json` 读写归一化、双挂载共用设置 API（仅 `nativePick` 挂载面不同） |
| `src/host/file-route.ts` | 远程文件流：作用域准入、单段 Range、内联/下载头（HTML/SVG 沙箱 CSP）、分窗口回写 |
| `src/host/native-pick.ts` | PowerShell + `FolderBrowserDialog` 的 Windows 系统目录框 |
| `src/shared.ts` | Host/Client 共享纯常量与纯函数（前缀、媒体/MIME 表、`inlineViewableOf`、`INLINE_SANDBOX_CSP`、`parseFileAddress` 复刻） |
| `src/client/index.ts` / `SectionIcon.tsx` / `SettingsTab.tsx` | 注册 `settings.section` 与导航图标、设置页、视频/音频预览，公开入口再加下载与新窗口打开 |
| `src/client/MediaPreview.tsx` / `DownloadAction.tsx` / `OpenInWindowAction.tsx` | 音视频预览体（全端）、预览工具栏下载与新窗口打开（仅 `'remote'` 入口） |
| `src/client/CreateWorkspace.tsx` / `CreateWorkspace.module.css` | 桌面端专用「选择文件夹…」入口，同时作为 hero 行 `.heroOptions` 摊平 owner |
| `build/preset.mjs` / `cordis.patch.yml` | 产物契约（前缀 `dsrw-`）与插件行 + `connection.trustedHosts` 覆盖 |

## 共享基础设施（vendored 副本）

五份**生成文件**由规范源同步生成并随包提交，**勿手改**：`build/preset-kernel.mjs`（稳定内核；`CSS_SHEET_ORDER`、`dsrw-` 前缀在本包 `build/preset.mjs`）、`src/host/connection-fence.ts`（`admissionStatus`；`connection` 在 inject 名单里）、`src/client/tokens.module.css`（`dsrw-` 字号变量块）、`tests/host-schema.mjs`（随全仓清单同步）、`scripts/test-reporter-quiet.mjs`（安静 reporter）。

配套门禁 `tests/shared-vendored.test.mjs` 校验哈希、CSS 前缀与 `lib/client.js` 前缀。门禁读 `lib/`，`pnpm test` 前先 `pnpm build`。

## 构建与验证

```bash
pnpm install && pnpm build
pnpm test             # 默认层（门禁 + 核心快测）：apply / patch / shared-vendored + 核心快测（auth / state / shared / login-page）
pnpm run test:auth / test:server / test:files / test:pick / test:state
                      # 模块层：直测 src/（Node 类型擦除，不读 lib/、无需先 build）
pnpm run test:all     # 全量：tests/**
```

- **输出收敛**：`pnpm build`（`--logLevel warn`）与 `pnpm test`（安静 reporter）默认安静；完整日志用 `build:verbose` / `test:verbose` / `test:all:verbose`。
- **测试分层**：默认 `pnpm test` 跑门禁三道（`apply.test.mjs` 读 `lib/index.js`、`patch.test.mjs` 守 `!!js` 求值与行 id 冲突、`shared-vendored.test.mjs`）与核心快测（`auth`、`state`、`shared`、`login-page`）；改 `src/` 后必须先 `pnpm build` 再跑 `pnpm test`。
- **产物检查**：`lib/client.js` 无 `require("@deepseek-ai/...")`；`__ModuleLoader__.load` 的 id 为包名。

## 装载、热重载与诊断

- **安装**：`plugin_manager` 的 `install_bundle` 指向本目录，返回 `application: applied` 即生效（Host 启动后跑完 `apply`）。
- **判据用 `apply` 副作用，不用 `fiberPhase`**：查 `$DSH_HOME/remote-web-ui.log`（正常见 `apply entered` → `services resolved` → `start requested` → `listening on http://...` 或 `disabled: not listening`）、`/remote-web-ui/api` 状态码（401/200 在，404 未注册）与设置页分区。只看到 `apply entered` / `services resolved` 说明 `webServer` / `connection` 没就绪；有 `binding` 无 `listening` 说明端口绑定失败。
- **路由栅栏**：本机 `/remote-web-ui/api` 先过 `admissionStatus`（`ctx.connection.admit`，401/403/503 直接回，POST 才读 JSON）；`admit` 自 0.3.0-rc.1 起存在，0.4.0 起关联服务键改用 `connection:authentication`，且 0.4.0-alpha.2 起 `workspaceFiles.stat` 签名变更（`scope.roots` + `location.path`），故 `engines.dsh` 锚定 `>=0.4.0-rc.1 <0.5.0`，宿主 `webServer` 默认认证不替代这条语义判断。公开监听器另走插件会话 cookie，两条认证面勿混。
- **热重载**：client bundle 由桌面 HMR 自动重挂（**禁止刷新页面**）；Host 侧（`src/host/*` / `src/shared.ts`）须 `set_plugin` 关→开 `include:remote-web-ui` 或重启桌面。

## 高危红线与全局坑速查

- ⚠️ **loader 行 id 不能叫 `remote-access`**：官方 base bundle 同名行提供 `ctx.remoteAccess`，同名 insert 会顶掉它导致冷启动失败；必须用 `remote-web-ui`。
- ⚠️ **不要禁用官方 `directory-picker` 行**：会让三个 `directoryFlow` 洞无人占；通过 `connection.trustedHosts` 让官方判定成 browse（详见 [`docs/workspace-picking.md`](docs/workspace-picking.md)）。
- ⚠️ **代理层 `Origin` 必须删而不改写**，同时删 `sec-fetch-*`（详见 [`docs/proxy-and-auth.md`](docs/proxy-and-auth.md)）。
- ⚠️ **文件流未登录必须回 401（非 302）**；HTML/SVG 内联必须带 `INLINE_SANDBOX_CSP`（详见 [`docs/file-streaming.md`](docs/file-streaming.md)）。
- ⚠️ **测试直读 `src/` 不能用构造函数参数属性**（Node strip-only 模式不支持，`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`），类字段须显式声明（`src/host/server.ts`）。
- ⚠️ **页面存活期间不卸载旧 client entry**：换包后可能并存两个设置分区，重启桌面后消失（按 `dsrw-` 前缀/是否 404 区分）。
- ⚠️ **挪动 hero 行位置勿改 `.heroOptions` 或父层**：本包为摊平 owner，跨界区号各条目自声明（详见 [`docs/workspace-picking.md`](docs/workspace-picking.md)）。
- ⚠️ **`list_plugins` 的 `fiberPhase` 不等于 `apply` 已执行**（该字段来自静态清单，判据用 `apply` 副作用）；`workspaceFiles`/`fs` 须惰性获取。

## 约定与标准流程

- 全文中文；代码标识符英文；不导出 `Config`（Host 保持零宿主依赖，配置走自有数据文件 + 设置 API）。
- **代码注释规范**：写「职责与设计为什么」、单点约束与被否决方案；不写逐行翻译与过程记录；过时注释当场修/删。
- **添加新功能**：① 判定落点（Host → `src/host/*`、Client → `src/client/*`、共用 → `src/shared.ts`）；② 新设置项改 `state.ts` → `ApiMount` → 设置页 + `locale/*.json` → `tests/state.test.mjs`；③ 新路由复用 `admissionStatus`（公开面单独鉴权），新媒体/内联类型改 `src/shared.ts`；④ 改宿主契约先复核 checkout；⑤ `pnpm build && pnpm test` + 对应模块脚本（发版前 `test:all`），真机验收步骤写进 `README.md`。
- **已知待优化**：侧栏工作区标题行无插件槽位（本机入口仅能放 hero 行）；文件流仅认单段 `Range`。

## 文档目录

| 文档 | 记什么 | 何时读 |
|---|---|---|
| `AGENTS.md` | 代理入口：权限边界、关键文件、构建/装载/诊断、高危红线 | 每次任务先读 |
| `docs/file-streaming.md` | 远程文件流、预览/下载/新窗口打开、沙箱 CSP、契约依据与文件流坑 | 改视频/音频预览、下载、新窗口打开或 `file-route.ts` 时 |
| `docs/workspace-picking.md` | `connection.trustedHosts` 策略、Windows 系统目录框、hero 行 order 契约与坑 | 改 `cordis.patch.yml`、`CreateWorkspace` 或 `native-pick.ts` 时 |
| `docs/proxy-and-auth.md` | 外部域名代理原理、scrypt/HMAC 会话、WebSocket 升级与代理坑 | 改 `server.ts`、`auth.ts`、`proxy.ts` 或 `login-page.ts` 时 |
| `docs/ui-and-client-bundle.md` | `dsrw-` 字号变量块、样式约定与 client bundle 三层模块表 | 改 `*.module.css`、externals 或排查 `missed the module table` 时 |
| `README.md` | 面向用户：部署、配置与真机验证步骤 | 改用户可见行为后同步 |

## 本文档维护规则

- **核心判据与硬红线**：只记代码、git log、README 读不出的东西（设计为什么、坑、硬约束、装载判据）。过时比缺失更糟，读到矛盾当场以代码为准修；删留只看判据，长度不是标尺。
- **编辑前预处理**：改哪一节先读现状，同义并入不新开；删条目前确认在别处有权威副本，证伪靠代码不靠印象。
- **记 / 不记**：✅ 设计为什么（含被否决方案）、回归坑、宿主 patch/loader 契约、不可复现资源；❌ 方法名/行号、数值与超时（归代码常量）、流水账与 git log 可查元数据。
- **坑条目格式**：高发项用 `⚠️`，写「一句话断言根因 → 症状 → 根因 → 正解（+验证指针）」。**锚点三性**：可 grep、唯一、稳定。
- **模块拆分与文档体系**：专题细节进 `docs/*.md`，「文档目录」与文件双向一致且写清动作触发词；所有任务都需要的限制与警告留本文档。载体变更 grep 全仓清死指针。
- **维护决策**：加/删功能或行为变化 → 关键文件表 + 对应 `docs/*.md` + 必要时 README；修 bug/新坑 → 对应 `docs/*.md`（高危一句话同步本文），消化即删；改构建/装载 → 本文对应节；DSH 升级 → 复核 `docs/file-streaming.md` 与 `docs/workspace-picking.md` 契约锚点；改设计语言 → 先改规范源再同步 `docs/ui-and-client-bundle.md`；纯重构不更新；拿不准先核实。
- **用户要求记录时**：先查重并入既有条目；❌ 类拒记并给替代落点；落位后回告改了哪份文件哪一条。
- **注释规范**是「约定」节的组成部分，维护文档时不得削弱。
- **质量自检**：新会话 5 分钟测试（构建安装 / 定位文档 / 说出三大危险区：`remote-access` 撞名 / 禁禁用 `directory-picker` / `Origin` 删而不改 / 知道用日志与状态码验证）；抽查 3 个反引号锚点与 3 个文档指针；合规与事实分开逐条判定。
