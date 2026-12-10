# AGENTS.md — @jia-tools/dsh-remote-web-ui

给本机 DSH 加一个带独立密码的 Web 入口：插件自己监听一个可配置的本地端口（默认回环，默认值归代码常量），自己登录，再把请求反向代理到 DSH 的随机回环端口。插件不提供公网访问渠道、自身不经过中转服务器，也没有账号体系；隧道、域名、TLS 与访问控制由部署方自备。

**权限与作用边界**：只开一个自己的本地监听端口（地址与端口归设置页，默认回环）、读写 `$DSH_HOME/remote-web-ui.json`、在 Host 的 `webServer` 上注册两条前缀路由（`/remote-web-ui/api` 供本机设置页调用，`/remote-web-ui/file` 供页面播放与下载），并由插件自己的监听器在插件会话校验后提供同一套 API 与文件流（供远程浏览器）；文件内容经宿主的 `workspaceFiles` / `fs` 服务读取，可读范围就是宿主 fs 后端能读的文件（不只会话工作区，见「远程文件流」）。另在**自己的 bundle patch 层**禁用宿主的 `directory-picker` 自动行（冷启动），并在 apply 时通过 Loader 装载 browse 交互两行（见「远端创建工作区」）。不改 profile 官方行，不碰 `trustedHosts`，不读会话记录。

## 为什么不需要 trustedHosts / 启动 token

DSH 的 `/api` 栅栏（`packages/client/connection/src/api-request-trust.ts`）只认回环、监听绑定 IP 或 `trustedHosts`；带 `Origin` 时还要求它与 `Host` 同 authority。外部域名直接访问必然 403。

本插件的做法是**在代理这一跳把视角改回本机**：

1. `Host` 改写成 `127.0.0.1:<DSH 端口>`；
2. `Origin` 直接删掉（栅栏对"没有 Origin"放行；`sec-fetch-site` 也一并删，因为上游 authority 已经和浏览器看到的不一致）；
3. 启动时用 `ctx.connection.authenticatedUrl()` 换到 DSH 自己的浏览器 cookie，逐请求注入。

因此外部浏览器既不需要 `?token=`，也不需要 profile 里声明公网域名。代价是：**到达插件的请求被视为已由插件认证**——插件自己的登录就是唯一防线。

## 关键文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Host 入口：`ctx.inject(['webServer','connection'])` 后起监听、注册 `/remote-web-ui/api` 与 `/remote-web-ui/file`（后者的文件服务惰性获取，见「远程文件流」）、装载 browse 目录选择器、写诊断日志 |
| `src/host/server.ts` | 监听器本体：登录页/登录/登出、会话 cookie、限速、代理调度 |
| `src/host/auth.ts` | scrypt 密码哈希、HMAC 会话签名、按 IP 的失败窗口 |
| `src/host/proxy.ts` | HTTP 与 WebSocket upgrade 的反向代理；头改写规则在这里 |
| `src/host/state.ts` | `$DSH_HOME/remote-web-ui.json` 的读写与归一化 |
| `src/host/api.ts` | 设置 API 的双挂载共用实现（本机 webServer 面 + 插件监听器面，仅 `nativePick` 挂载面不同）与可达地址枚举 |
| `src/host/file-route.ts` | 远程文件流：会话作用域准入、单段 Range、下载头、分窗口回写（宿主整文件读取上限与全量 bytes 契约都不适合视频） |
| `src/host/login-page.ts` | 自包含登录页 HTML（无外部资源、无内联脚本） |
| `src/client/index.ts` | 注册 `settings.section` 页面与 `settings.section.icon` 导航图标，以及文案字典；所有页面加视频/音频预览，远程入口再探测入口身份并加下载按钮 |
| `src/client/SectionIcon.tsx` | 导航行图标（手写地球 SVG）：不注册该槽位时宿主落回设置齿轮，与「设置」本身同字形 |
| `src/client/SettingsTab.tsx` | 配置页；只调当前 origin 的 `/remote-web-ui/api`（本机与远程入口共用同一实现，后者要求插件会话）。可达地址与「外部地址」共用同一行结构（地址 / 类型标签 / 复制按钮） |
| `src/client/MediaPreview.tsx` | 视频/音频预览体：注册进宿主 `documentPreviews`（renderer 模式），媒体元素直接指向文件流；桌面与浏览器都注册，失败时用同一 URL 探一次把 HTTP 状态显示出来 |
| `src/client/DownloadAction.tsx` | 预览工具栏（`sidebar.right.tab.document.actions`）的下载按钮：所有文件可用，只在插件的公开入口注册 |
| `src/client/CreateWorkspace.tsx` | 桌面客户端专用的「选择文件夹…」入口（`conversation.hero.options`，紧贴工作区 chip）：弹 Host 的 Windows 系统目录框 → `workspaces.create({path})` → `uiWorkspace.startSession`；非桌面客户端不注册 |
| `src/host/native-pick.ts` | PowerShell + `FolderBrowserDialog` 的系统目录框（插件 import 不到宿主 native 包，见「本机专用入口」） |
| `src/shared.ts` | Host 与 client 共享的纯常量与纯函数：`API_PREFIX` / `FILE_PREFIX`、媒体后缀分组与 MIME、`dsh-resource://file/` 地址解析（宿主包运行期不可 require，必须本地复刻）；宿主 `parseFileAddress` 的 session 分支也在这里复刻 |
| `build/preset.mjs` | 复刻官方产物契约；CSS 前缀 `dsrw-` |
| `src/host/directory-picker.ts` | 装载 browse 目录选择交互：运行期先停掉已激活的宿主 auto 行（native），再 create browse 后端 + 表面两行；Loader 缺失时静默跳过 |
| `cordis.patch.yml` | 插件行 + 冷启动覆盖：禁用宿主 `directory-picker`（auto）行。**browse 两行不在这里**（运行期启用不重放 disabled 覆盖，静态 insert 会撞服务） |

## 共享基础设施（vendored 副本）

五份**生成文件**（全仓一份规范源，同步渲染后随包提交；勿手改——同步会覆盖，门禁会失败）：

| 文件 | 作用 |
|---|---|
| `build/preset-kernel.mjs` | 构建 preset 的稳定内核；`build/preset.mjs` 只写本包差异（`CSS_SHEET_ORDER` 等） |
| `src/host/connection-fence.ts` | connection 准入判定（`admissionStatus`；connection 在 inject 名单里，不需要回退分支） |
| `src/client/tokens.module.css` | 共享字号变量块，按 `dsrw-` 前缀生成 |
| `tests/host-schema.mjs` | 宿主 `tools.register` 的 **output schema** 方言镜像（测试侧门禁）；本包没有工具注册断言，随包同步只为与全仓清单一致 |
| `scripts/test-reporter-quiet.mjs` | 安静版 test reporter（`pnpm test` 默认挂它，只打失败明细 + 一行汇总） |

`tests/shared-vendored.test.mjs` 是配套门禁：头行 `@<sha256>` = 正文（LF 归一）内容哈希；CSS 里禁止 `--dsh-plugin-*` 与裸 `--fs-*` / `--font-boost`；`lib/client.js` 里只允许带 `dsrw-` 前缀的名字。门禁读 `lib/` 产物，`pnpm test` 前先 `pnpm build`。

## 构建与验证

```bash
pnpm install
pnpm build
pnpm test
```

- 输出收敛：`pnpm build`（tsdown `--logLevel warn`，干净构建零输出、警告与错误照常）与 `pnpm test`（安静 reporter，只打失败明细 + 一行汇总）默认安静；完整日志用 `pnpm run build:verbose` / `pnpm run test:verbose`。
- 测试分两层：`tests/*.test.mjs` 直读 `src/`（Node 类型擦除）；`tests/apply.test.mjs` 加载 `lib/index.js`，用假 ctx 走完整 `apply → listen → health`。**改 `src/` 后必须先 build 再跑 apply 测试**。
- ⚠️ **Node 的类型擦除不支持构造函数参数属性**（`constructor(private readonly x: T)`）。测试直读 `src/` 时会抛 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`；类字段一律显式声明并在构造函数里赋值。
- 产物检查：`lib/client.js` 里不应出现 `require("@deepseek-ai/...")`（模块表外裸 require 会在浏览器抛 `missed the module table`）；`__ModuleLoader__.load` 的 id 必须是包名。

## 装载与热重载

- 安装：`plugin_manager` 的 `install_bundle` 指向本目录；返回 `application: applied` 即 profile 文件更新 + 运行期装载。
- ⚠️ **判据用 `apply` 的副作用，不要用 `fiberPhase`**：`list_plugins` 的 `fiberPhase` 来自静态清单，新行未必已进入 loader 组合、`apply` 未必已执行。判据是诊断日志 + `/remote-web-ui/api` 的状态码（401/200 都算路由在，404 才是没注册）+ 设置页分区是否渲染。
- 安装后即运行期装载，无需重启桌面：`install_bundle` 返回 `application: applied` 后 `apply` 紧接着跑完——`$DSH_HOME/remote-web-ui.log` 依次 `apply entered` → `services resolved` → `start requested` → `disabled: not listening`，`/remote-web-ui/api` 探到 401，设置页导航出现「远程访问」。冷启动仍以 web-boot 门禁为准。
- ⚠️ **页面存活期间不会卸载已装载的 client entry**：换包后页面里会同时存在两个设置分区，已装载但 API 前缀失效的那个显示 `读取配置失败：HTTP 404`；桌面重启后消失，不要据此判断新包没生效（按 CSS 类名前缀 `dsrw-` / 是否报 404 区分两个分区）。
- client bundle 由桌面自带 HMR 在 build 后自动重挂，不要刷新页面。
- **路由栅栏**：Host 侧 `/remote-web-ui/api` 先过 `admissionStatus`（`ctx.connection.admit`，401/403/503 直接回，POST 才读 JSON）。准入统一走 `admit`：rc.1 起就有它，master 删除 `requestRejection` 后只剩它，插件保留兜底分支，因此 `engines.dsh` 最低版本不变；宿主 `webServer` 的路由默认认证不替代这条语义判断。插件自己的公开监听器另有一套登录（cookie），两条认证面不要混。

## 诊断

`apply` 与监听器把诊断写到 `$DSH_HOME/remote-web-ui.log`（Host 的 stdout 归 Electron，看不到）。正常启动应看到：

```
apply entered
services resolved
start requested
binding http://<已配置地址>:<端口>
listening on http://<已配置地址>:<端口>
```

只看到前两行说明 `webServer` / `connection` 没就绪；看到 `binding` 没有 `listening` 说明端口绑定失败（错误原文在下一行）。开关关闭时第四行是 `disabled: not listening`（默认状态，不是故障）。

## 认证与会话

- 密码用 scrypt 派生 + 每密码独立 salt（参数归 `auth.ts` 常量）；改密码会换 `secret` 并把 `auth.version` +1，**所有已签发会话立即失效**。
- Cookie 是带版本前缀的 HMAC 签名串，载荷只含绝对过期时间与密码版本（`pv`）；前缀与字段名归 `auth.ts`，`pv` 不等于当前版本即视为过期。
- Cookie 属性 `HttpOnly; SameSite=Lax; Path=/`，**刻意不加 `Secure`**：监听器是明文 HTTP，加了会让 HTTP 接入登录后掉线；TLS 由前置代理负责。
- 登录失败按 `socket.remoteAddress` 计数、超阈值冷却（阈值是 `LoginThrottle` 的构造默认值；用户可见口径见 README），内存态（重启即清空，避免攻击者用失败填满磁盘）。经前置代理时所有外部客户端看到的都是代理地址，会共享同一份额度。

## 代理行为

- 请求头：删 `host/origin/cookie/referer/forwarded/x-forwarded-*/x-real-ip/sec-fetch-*`，设 `host=127.0.0.1:<port>`、`cookie=<内部 cookie>`。
- 响应头：删 `set-cookie`（内部 cookie 不外泄）与 hop-by-hop 头；状态码、正文流式透传。
- WebSocket：`server.on('upgrade')` 独立认证，用 `http.request` 转发升级，101 握手按上游 `rawHeaders` 原样回写（`Sec-WebSocket-Accept` 必须是上游算的），双向 pipe。
- 内部 cookie 有短暂缓存（时长归常量），端口变化即重取；DSH Host 重启后端口变，第一次请求会自动换新的。
- `/remote-web-ui/api*` 与 `/remote-web-ui/file*` 由插件在公开监听器上就地处理（前者要求插件会话，后者未登录回 401 而不是登录跳转）：**都不转发给上游 DSH**；其余 `/remote-web-ui/*` 按普通路径代理，由上游自行响应。

## 远程文件流（视频预览与下载）

桌面里右侧预览对视频、音频、压缩包只给「用系统应用打开」——那是 `ui-open-in-app` 注册在空状态槽 `sidebar.right.tab.document.unpreviewable`（以及预览工具栏 `sidebar.right.tab.document.actions`）里、把文件交给 Host 屏幕上系统应用的出口。远端浏览器点它既看不到结果也拿不到文件，这正是本插件要补的那一块。两个能力现在**分开放**：视频/音频预览对所有页面开放（含桌面壳），下载按钮只在插件的公开入口出现。

- Host `src/host/file-route.ts`：`GET/HEAD {FILE_PREFIX}?session=<id>&path=<解码后路径>&download=1`。作用域由本插件自己拼：宿主 `workspaceFiles` 在插件上下文里只暴露 `@Remote` 方法面，`scopeOf` 不在（真机日志 `scopeOf:undefined stat:function`），所以走 `sessions.get(sessionId)` + `sandboxPolicy.resolve({session}).workspaceRoot`（live 会话），拿不到 live 会话时退到 `sandboxPolicy.workspaceRoot`；再 `workspaceFiles.stat({sessionId, workspaceRoot}, path)` 准入（绝对路径与工作区相对路径都走它，非普通文件由它拒），随后用 `fs.resolve(absolutePath)` 拿后端句柄、`fs.readByteRange` 分窗口流式回写。只认单段 `Range`（206 + `content-range`，越界 416）；多段与非法 `Range` 忽略、按整文件 200 回；`download=1` 切 `attachment`，文件名同时给 ASCII `filename` 与 RFC 5987 `filename*`（中文名不丢）。窗口大小就是单请求的内存上界，见 `file-route.ts` 的常量与注释。
- **契约依据（DSH 升级后按 checkout 复核）**：媒体体拿的 `resourceAddress` 来自 `DocumentBodyOwner`（`packages/client/ui-sidebar-documentpreview/src/client/document/contract.ts`），下载按钮的 `sessionId` 是 session 作用域槽位的标准 props（`packages/client/ui-slots/src/index.ts` 的 `SessionStandardProps`，由 ui-session 合并声明）；宿主 `parseFileAddress` 的 session 分支由 `src/shared.ts` 本地复刻（`packages/util/workspace-path/src/file-address.ts`，宿主包运行期 require 不到）；`FsInfo.type` 的取值与 `readByteRange(target, range, signal?)` 在 `packages/fs/fs/src`。
- 两个挂载面共用实现：插件监听器在**插件会话校验后**就地处理；DSH `webServer` 的 `prefix` 路由先过 `admissionStatus`。client 一律用根相对 URL，所以「远程入口」与「同机浏览器」不需要判别自己跑在哪个入口。
- **可读范围 = 宿主的 fs 权限面**：`workspaceFiles.stat` 的契约原文是 `files outside it are allowed`（checkout `packages/api/workspace-files/src/index.ts` 的 `stat` / `readBytes`），所以登录后的远程用户能读 Host 上 fs 后端可读的任意文件，不只是会话工作区里的。这是**有意保留**的口径（与宿主自己的预览读取一致，也让技能文件、全局 `AGENTS.md` 这类工作区外的路径能预览）。**否决过**「收窄到会话工作区」：宿主契约不支持这个过滤，自己按 realpath 前缀拦会拒掉上面那类合法预览，还得另造一套与宿主不一致的规则。
- 为什么不用宿主读取、也不去调大它的上限：`workspaceFiles.readBytes` 的无 range 读取受 `maxFileBytes` 上限，且渲染器契约里二进制只有「完整字节」一种形态（`DocumentContent` 的 `bytes`）——两件事都不适合视频。那个上限**可以**用 profile patch 覆盖（`- id: workspace-files` + `config: {...}`；`vendor/include/src/patch.ts` 对 override 是整值赋值，`name` 可选校验），但它的语义就是「整份文件读进内存」，调大只是抬高内存与传输代价。流式通道不经过它，所以视频/下载的任何大小都不需要改这个配置。
- Client `src/client/MediaPreview.tsx`：向 `documentPreviews` 注册视频/音频实现（`priority:'extension'`、`binaryExtensions` 与扩展名同列表、`loading:'renderer'`），**桌面壳与浏览器都注册**。renderer 模式让 body 自选数据源：`<video src={FILE_PREFIX?...}>`——桌面壳的 `dsh-app://` 页面会把根相对路径转发到 Host，实测 `<video>` 能加载元数据，所以本地也能播。它**不调** `loaded()`：没有可报的版本，owner 的 `hasContent` 保持 false 不影响渲染，改由媒体元素自己报告错误；失败时用同一 URL 再 `fetch` 一次 `Range: bytes=0-1`，把 `HTTP <状态> <content-type>` 显示出来（媒体元素自身不带状态码）。
- 下载按钮 `src/client/DownloadAction.tsx`：挂 `sidebar.right.tab.document.actions`（预览工具栏，与宿主的「在应用中打开」同一排），对所有文件可用——包括不可预览的压缩包/可执行文件/超上限文档，那个空状态的工具栏也由同一 owner 渲染。**只在公开入口注册**：client 启动时 `GET /remote-web-ui/api/state` 读 `entry`，只有 `'remote'` 才注册（`ApiMount` 两个挂载面分别写 `host` / `remote`）。不要用端口、协议或 origin 猜入口身份。
- **联动（记住）**：这些后缀本在宿主 `unviewable.ts` 的清单里，而 `TextPreview` 只在 `selected === undefined && unviewable` 时渲染那个空状态——**一旦有实现匹配，宿主的「不可预览」就消失**。因此播放器不能依赖那套空状态里的入口：下载改挂工具栏（工具栏在正常预览、失败态、不可预览空状态三处都渲染）。
- 两个能力的可见面不同，**不要混成一条规则**：视频/音频预览全端注册（桌面壳实测能播）；下载按钮只认插件的公开入口。入口身份一律用 `/state` 的 `entry` 判定（见上），不要用端口、origin 或「路由不可达」之类的理由去推——桌面壳的根相对路径本来就能转发到 Host。
- 依赖必须惰性获取：`workspaceFiles` / `fs` **不写进** `ctx.inject(['webServer','connection'])` 名单；取不到时文件路由 404（日志点名），设置页与监听器照旧——少一个宿主服务不能拖垮整个入口。

验证：`tests/file-route.test.mjs` 覆盖 Range/416/下载头/HEAD/分块、读失败与读途中断连，`tests/shared.test.mjs` 覆盖地址解析与后缀分类，`tests/server.test.mjs` 覆盖「文件路由未登录 401 且不转发上游」。真机验收在 `README.md` 的验证步骤里，需要用户执行。

## 远端创建工作区（目录选择器必须 pin 成 browse）

宿主把「选择工作区目录」固定成一次 boot 期二选一：`directory-picker` 行（`@deepseek-ai/dsh-host-directory-picker-auto`）按 `webServer.host`、`connection.allowsRemoteAuthorities`（`trustedHosts`）、SSH、显示会话解析 `native | browse`（`packages/host/directory-picker-auto/src/resolve.ts`）。桌面部署（Windows/macOS、回环、无 `trustedHosts`）**必然解析成 native**：对话框开在 Host 的屏幕上，client 侧 pick 走 Electron preload 注入的 `__DSH_DIRECTORY_PICKER__` 或经 RPC 落到 Host 的 OS chooser，远端浏览器既看不到也点不到——现象就是「远端没法创建工作区」，而本机窗口正常。

本插件在代理这一跳把 `Host` 改写成回环并注入内部 cookie，远端页面被当作 owner，native 交互照常注册，正好把这个问题完整暴露出来。

正解是把交互换成 browse，分两半实现（**不能把 browse 行静态 insert 进 bundle patch**，原因见下）：

- `cordis.patch.yml` 的 `- id: directory-picker` + `disabled: true`：冷启动（全量组合）时禁掉 auto 行。patch 层按 `dsh.profile.bundles` 顺序叠加（`packages/boot/app-boot/src/profile.ts`），本包排在 `@deepseek-ai/dsh-web-app` 之后；`applyPatches` 对非 insert 条目按 id 覆盖（`vendor/include/src/patch.ts`）。卸载插件即撤销这一层。
- `src/host/directory-picker.ts`：apply 时装载 `@deepseek-ai/dsh-host-directory-picker-browse`（`ctx.directoryPicker` 的 browse capability：`list` / `createDirectory`）与 `@deepseek-ai/dsh-client-ui-directory-picker-browse`（页面里的「选择工作区目录」对话框，占 `conversation.hero.workspace.directoryFlow` 与 `sidebar.workspaces.directoryFlow` 两个 single 槽）。**装载前先看 `loader.store['directory-picker']` 有没有 fiber**：运行期「关→开」不重放 patch 的 `disabled` 覆盖（plugin-manager 的 `bundleRows` 只发布本 bundle 的 insert 行，`packages/boot/plugin-manager/src/index.ts`），auto 行仍激活且已注册 native 后端；先 `fiber.dispose()` 再 create browse，否则撞 `service "directoryPicker" has been registered at <NativeDirectoryPicker>`（真机报错原文：`启用失败：1 entry did not activate remote-web-ui-directory-picker ...`）。

为什么 browse 行不能静态 insert：静态 insert 在运行期启用时会被立即装载，而同一 patch 文件的 `disabled` 覆盖不重放 → native 后端还在 → 服务重名、整个启用失败。把它交给 Host apply 后，两条路径都能按「先停 native 再装 browse」排序。

browse 的浏览与新建都在页面里，读写的仍是 **Host 文件系统**，返回的路径直接就是 Host 路径；本机桌面窗口也用同一对话框（方案取舍：远端可用优先，代价是本机不弹 Windows 原生框）。

验证口径：冷启动后本机与远端都应看到「选择工作区目录」对话框、`POST /api/directoryPicker/list` 能列出 Host 目录。运行期「关→开」只保证 Host 侧切换成功（`$DSH_HOME/remote-web-ui.log` 里没有 `directory picker: ...`）；**页面里已装载的 native client entry 不会卸载**，当前页要重启桌面后才看得到新对话框（不要靠刷新验证，client bundle 由 HMR 重挂）——这是 client bundle 的宿主限制，不是本插件的状态丢失。

验证：loader 的 `applyPatches` 先叠 web-app patch 再叠本包 patch，本包把 `directory-picker` 的 `disabled` 覆盖成 `true`（`tests/patch.test.mjs` 守 patch 形态，`tests/directory-picker.test.mjs` 守装载/卸载顺序与部分失败清理）。**静态 insert browse 行会撞服务**有真机报错截图佐证，不是推断。

## 本机专用入口（Windows 系统目录框）

除宿主自带的「添加工作区」（browse 交互，两端可用）外，插件自己还挂一个「选择文件夹…」入口：`conversation.hero.options`（session 作用域，主会话工作区行，紧贴工作区 chip），点一下弹 Windows 系统目录框 → 选中目录 → `workspaces.create({ path })` → `uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false })` 切过去。

**侧栏不放这个入口**：工作区标题行右侧（搜索/视图/加号那一排）是宿主 `WorkspaceBrowser` 的内部按钮组，`sidebar.workspaces` 的子槽只有 directoryFlow 与 session 行，没有 header action；要进那一排只能替换整个 `sidebar.workspaces` 组件（复刻整套组件，且与 dsh-workspace-mods 的替换冲突），不做。侧栏的「添加工作区」用宿主自带加号即可（browse，两端可用）。

hero 行的位置靠 CSS 配合，**行级排布由本插件独占**（跨插件契约，内容同步自根仓 `_docs/slot-mount-points.md` 的「hero 行 order 契约」）：宿主把插件选项包进 `.heroOptions`（`margin-left:auto` 推到行尾），盒内的 `order` 出不了盒，所以本包把该 div 摊平成 `display: contents`（无边框/内距/底色，gap 与行同为 2px），子项直接参与行内 flex；随后只定三个区号：工作区 chip（宿主默认 0）→ 本入口（10，`.wrap.wrap` 双类名压过默认）→ 模式选择器（20）→ 同槽其它插件选项（默认 30，块内先后由槽位 order 决定）。**不要在这里逐个分类别人的条目**（不写 `:not(...)`）：其它插件要换区，只在自己的根元素上用「双类名 + 预留区号」覆盖（前置 10–19、后置 30–39；负区 −10 是工作区 chip 左侧，目前由工作组 chip 占用）。owner 不在时选项回到宿主默认位置，不要求别人写兜底。

**只在 DSH 桌面客户端里注册**：系统目录框开在 Host 屏幕上，浏览器（含远程入口）里不出现这个入口。

- Host 侧 `src/host/native-pick.ts`：`powershell.exe -NoProfile -NonInteractive -STA -EncodedCommand <UTF-16LE base64>` 跑 `System.Windows.Forms.FolderBrowserDialog`；超时与 AbortSignal 取消（kill 子进程；超时值归常量）、stdout 去行尾换行、空输出=用户取消。
- 为什么不复用宿主 `@deepseek-ai/dsh-host-directory-picker-native`：它在宿主 asar 的依赖树里，本包裸 `import` 从插件目录解析不到；经 `ctx.loader` 加载会实例化其 default class 并注册 `ctx.directoryPicker`，与远端可用的 browse 后端重名。所以只能自己弹系统框（经典对话框，观感比宿主那套 IFileOpenDialog 旧）。
- API：`POST /remote-web-ui/api/pick-directory`（JSON body）；`mount.nativePick` 只有本机 DSH webServer 挂载面是 `true`；插件的公开监听器面固定 `false` → 404（远端即使硬调也弹不出框）。失败回 501 + 错误原文。
- 创建后切换与宿主 `WorkspaceBrowser` 的 `onPick` 同路径；`workspaces`/`uiWorkspace` 由 ui-workspace 的 client 提供，到达顺序不保证，用 `ctx.inject(['workspaces','uiWorkspace'], …)` 等待。

验证：`pnpm test` 覆盖选择器成功/取消/非零退出/abort（`tests/native-pick.test.mjs`）与两端挂载面差异（`tests/pick-api.test.mjs`）；客户端 UI 与宿主交互尚需真机截图验收。

## 样式与字号（本地副本）

三个 CSS Modules：`src/client/SettingsTab.module.css`、`src/client/CreateWorkspace.module.css` 与 `src/client/FileTransfer.module.css`（媒体播放器与下载控件），类名前缀 `dsrw-`。设计语言以宿主 checkout 为唯一来源：视觉按名引用 `--dsw-*` token；兜底用 CSS 系统色（Canvas / CanvasText / GrayText / AccentColor 及其 color-mix），**禁止抄宿主 hex**；实心状态色块前景用 `--dsw-alias-bg-layer-3` 或 `--dsw-alias-label-primary-foreground`；`border-radius: 50%` / `999px` 等不封顶圆角必须在同一规则里配 `corner-shape: round`（宿主给 `*` 套了 `superellipse(1.5)`）；禁止 inline style 对象，样式写 `*.module.css`、构建期 lightningcss 编译、factory 求值期注入带 `data-plugin-css` 的 `<style>`；`[data-slot]` 是唯一稳定锚点，CSS Module 类名带哈希不可当契约。

**字号响应（全插件统一）**：字号随 `--dsh-content-font-size`（标准 14px）缩放；14/15px 用设计字号，更小以用户字号为上限，更大按 `max(0, 用户字号 - 15px)` 增量上调。变量块是**生成文件** `src/client/tokens.module.css`（规范源在根仓 `_shared/css/tokens.css`，同步时加 `dsrw-` 前缀；`CSS_SHEET_ORDER` 里必须排第一，三张表都引用它）：

```css
body {
  --dsrw-font-boost: max(0px, calc(var(--dsh-content-font-size, 14px) - 15px));
  --dsrw-fs-11: min(var(--dsh-content-font-size, 14px), calc(11px + var(--dsrw-font-boost)));
  --dsrw-fs-12: min(var(--dsh-content-font-size, 14px), calc(12px + var(--dsrw-font-boost)));
  --dsrw-fs-13: min(var(--dsh-content-font-size, 14px), calc(13px + var(--dsrw-font-boost)));
  --dsrw-fs-14: min(var(--dsh-content-font-size, 14px), calc(14px + var(--dsrw-font-boost)));
}
```

- 四档按信息层级：11 = 角标/计数/代码片段/标签胶囊；12 = 辅助说明与元信息；13 = 正文与行标题；14 = 输入框/按钮文字；没有 10px 档。
- 11–14px 写 `var(--dsrw-fs-N, Npx)`；16px+ 结构字号写 `calc(16px + var(--dsrw-font-boost, 0px))`；固定行高同步加 boost。
- `happy-dom` 不解析 `min()`：结构断言测试要把 `--dsrw-fs-*` 覆盖成设计值。

## client bundle 与模块表（本地副本）

`require` 三层 = 平台种子表 `PLATFORM_MODULES`（所有 bundle 共享，require 第一跳命中，与 `dsh.client` 声明无关）→ graph 行（声明 `dsh.client` + `exports["./client"]` 的包；要稳定 require 别的包就列进 `dsh.client.external`，未到达抛 `missed the module table`）→ 包内 `require.async` 局部 chunk。`dsh.client` 四字段：`platform` 只认 `'web'`、`inject` = 包名边（informational），只驱动所列包 factory 的到达/预取顺序，不做 cordis 组合、不提供服务注入；服务注入看 client 入口自己导出的 `inject`（服务名）、`external` 只管模块表请求、`immediately` 启动期预取。表外依赖（`clsx` 等）require 不到；宿主包 face 全 type 绑定写 `import type`。产物检查保持 `lib/client.js` 里没有 `require("@deepseek-ai/...")`、`__ModuleLoader__.load` 的 id 是包名。

## 坑库

> ⚠️ **loader 行 id 不能叫 `remote-access`（撞官方行）**
> 症状：装本插件后桌面冷启动报 `desktop welcome: Web request failed` 反复起不来，报错完全不指向本插件。
> 根因：官方 base bundle 的 `remote-access` 行（`@deepseek-ai/dsh-api-remote-access`）提供 `ctx.remoteAccess` 服务；同名 insert 把官方行顶掉，api-gateway/session-controller/workspace-controller/api-remotes/ui-deliverables 五条目永远 pending，`/api/settings/describe` 404。
> 正解：行 id 用包名去前缀的 `remote-web-ui`（与官方 `remote-access` 不同名）。排查利器：用与桌面相同方式手动起 Host（Electron exe + `ELECTRON_RUN_AS_NODE=1` + `dsh-desktop-host/lib/index.js <asar/dsh> <profile> <primaryRuntime> <pnpm.mjs> <bin>`），stderr 会直接点名 pending 链，再按桌面同序列 curl `/api/settings/describe` 看真实状态码。

> ⚠️ **`list_plugins` 的 `fiberPhase` 不等于 `apply` 已执行**
> 症状：新装的 insert 行显示 active，但插件没有任何副作用。
> 根因：该字段来自静态清单；新行尚未进入 loader 组合。
> 正解：以 `Config.listConfigs` 能否找到 entry、以及 `apply` 的副作用为准（判据见「装载与热重载」）。

> ⚠️ **测试直读 `src/` 时不能用构造函数参数属性**
> 症状：`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX: TypeScript parameter property is not supported in strip-only mode`。
> 根因：测试用 Node 的类型擦除直读 `src/`，strip-only 模式不支持 TypeScript 的参数属性语法。
> 正解：显式字段 + 构造函数赋值（`src/host/server.ts` 的 `options`）。

> ⚠️ **`Origin` 必须删而不是改写**
> 症状：只改写 `Host` 时，页面能打开但所有 `/api` 返回 403。
> 根因：栅栏在 `Origin` 存在时要求它与 `Host` 同 authority，改 `Host` 反而制造了不一致。
> 正解：删掉 `Origin`（栅栏把"没有 Origin"视为非浏览器跨站请求）并同时删 `sec-fetch-*`。

> ⚠️ **远端「添加工作区」点了没反应：宿主的目录选择器是 native**
> 症状：本机桌面窗口创建工作区正常，经远程入口的浏览器里点「添加工作区」后没有可用的选择界面；若坐在 Host 前，会看到 Windows 原生目录框弹在 Host 桌面上。
> 根因：宿主 `directory-picker-auto` 在桌面部署（回环 + 无 `trustedHosts`）下 boot 期固定选 native；远端页面被本插件代理当作 owner，native 交互照常注册，但那套交互只服务 Host 的屏幕/桌面 bridge。
> 正解：本包在 bundle patch 里禁用 `directory-picker` 行（冷启动），并由 Host apply 装载 browse 后端 + 表面（详见「远端创建工作区」）。宿主升级后若行 id 或 browse 包名变化，症状会复发：先 `grep directory-picker packages/bundle/web-app/cordis.patch.yml` 复核行 id，再看 `packages/host/directory-picker-auto/src/index.ts` 的 `BACKEND_PACKAGES`/`SURFACE_PACKAGES`。

> ⚠️ **运行期「关→开」报 `service "directoryPicker" has been registered`**
> 症状：插件管理页点启用，弹出「启用失败：1 entry did not activate remote-web-ui-directory-picker (@deepseek-ai/dsh-host-directory-picker-browse): Error: service "directoryPicker" has been registered at <NativeDirectoryPicker>」。
> 根因：`setBundleEnabled` 只发布本 bundle 的 insert 行（`bundleRows` 只组合本包 patch），**bundle patch 里针对别家行的 `disabled` 覆盖不会重放**；auto 还在跑，静态 insert 的 browse 后端撞同名服务。
> 正解：browse 两行不写进 patch，由 `src/host/directory-picker.ts` 在 apply 里「先停 auto 的 fiber，再 create」；patch 只保留 `- id: directory-picker` + `disabled: true` 供冷启动。改动后要重新启用/重启验证。

> ⚠️ **挪动 hero 行的位置会把同槽其它插件的条目一起带走**
> 症状：入口做成「紧贴工作区 chip」时，同槽其它插件条目跟着前移/后移，页面顺序变成「工作区 chip → 本入口 → 档位 chip → 模式选择器」。
> 根因：宿主把 `conversation.hero.options` 包在 `.heroOptions` 盒子里（`margin-left:auto` 推到行尾），盒内条目的 `order` 出不了盒；「`margin-left:0` + 把 agentPreset 推到 `order:1`」会让整个盒子先于模式选择器，盒内所有条目一起前移。
> 正解：`display:contents` 摊平该 div（无自身视觉，gap 与行同为 2px），子项直接参与行内 flex；然后按区号契约排：本入口 `order:10`（`.wrap.wrap` 双类名自例外），模式选择器 `20`，其余插件条目**一律默认 `30`**、块内由槽位 order 排——不再用 `:not(...)` 分类别人的条目（多个插件互相覆盖就是从这里开始的）。见「本机专用入口」（区号契约的完整副本在该节）。

> ⚠️ **媒体元素不会跟随登录跳转：文件流未登录必须回 401**
> 症状：会话过期后视频/音频只剩空白或「无法播放」，网络面板里是 302 到登录页，错误里没有任何可诊断信息。
> 根因：`<video>/<audio>` 的请求是媒体请求，跟随 302 只拿到 HTML 登录页，无法当作媒体解码；页面路径那条「重定向到 `/__remote/login`」的语义只对页面成立。
> 正解：`src/host/server.ts` 的文件路由分支先 `authenticated()`，未通过直接 401，不要复用页面那条 302。验证：`tests/server.test.mjs` 的「文件流路由要求插件会话，且从不转发给上游」。

> **注册视频渲染器会让宿主的「不可预览」空状态消失，下载入口跟着消失**
> 症状：视频/音频改成面板内播放之后，原本空状态里的下载按钮不见了。
> 根因：`TextPreview` 只在 `selected === undefined && unviewable` 时渲染 `sidebar.right.tab.document.unpreviewable`；`documentPreviews` 里一旦出现匹配实现，`selected` 就是它，空状态不再渲染。注意丢的只是空状态里那一份：`ui-open-in-app` 在工具栏槽 `sidebar.right.tab.document.actions` 也注册了一份（checkout `packages/client/ui-open-in-app/src/client/index.ts`），而工具栏在正常预览、失败态、不可预览三种状态下都渲染，所以桌面壳里播不了的格式（mkv/avi/wmv/flv）仍有「在应用中打开」。
> 正解：下载挂工具栏 `sidebar.right.tab.document.actions`（`DownloadAction.tsx`）——它在正常预览、失败态、不可预览空状态三处都由同一 owner 渲染。不要把下载入口放回 unpreviewable 槽。

> **文件流在 read 途中遇到客户端断开，会在已关闭的响应上写：等背压的 Promise 永不结算**
> 症状：离线复现（真机未遇到）——客户端在 `source.read` 进行中断开、read 又不响应 signal 而照常返回时，那次请求的处理函数不返回：不崩、不报错，只是闭包一直挂着。
> 根因：abort 只在循环顶部查，断开落在 read 途中就错过了那次检查，接下来直接进 `writeChunk`；而真实的 `ServerResponse` 关闭后 `write()` 返回 false，`drain` 与 `close` 都不再触发（实测），于是 `await` 永远挂着。媒体元素 seek 会主动取消上一个请求，这种断开并不罕见。
> 正解：read 之后、写之前再查一次 `signal.aborted`。回归：`tests/file-route.test.mjs` 的「a client that disconnects during a read gets no bytes afterwards」。

## 约定

- 全文中文；代码标识符英文。
- 代码注释写「职责与设计为什么」与单点约束、被否决的方案；不写逐行翻译与过程记录。过时注释比没有更糟，读到与代码矛盾的注释当场以代码为准修/删。
- 包名 `dsh-` + kebab-case；行 id 是包名去掉 `dsh-` 前缀，即 `remote-web-ui`。**不能叫 `remote-access`**：官方 base bundle 已占该行（提供 `ctx.remoteAccess` 服务），同名 insert 会顶掉它，见坑。
- 不导出 `Config`：Host 侧保持零宿主依赖，配置由插件自己的数据文件 + 设置页 API 承担。想改成 settings 表单就得引入 schemastery 的 vendor 构建，得不偿失。
- 文档与代码冲突时以代码为准。

## 添加新功能（标准流程）

1. **先判断落在哪一半**：Host 侧路由/代理/状态 → `src/index.ts` + `src/host/*`；页面 UI → `src/client/*` + 对应 `*.module.css`；两边都要的常量与纯函数进 `src/shared.ts`（client bundle 只能内联，不能 require 宿主包）。
2. **新增设置项**：`src/host/state.ts` 的默认值与归一化 → `ApiMount` 的挂载面差异 → 设置页表单 + `locale/*.json` 文案 → `tests/state.test.mjs`。
3. **新增路由或媒体类型**：路由加在 `src/index.ts` 并复用 `admissionStatus`，公开监听器那一侧要单独接插件会话；媒体后缀改 `src/shared.ts` 的 `VIDEO_EXTENSIONS` / `AUDIO_EXTENSIONS`（Host 与 client 共用一份）。
4. **改宿主契约**（槽位 props、`workspaceFiles` / `fs` 面、`directory-picker` 行）：先按 checkout 复核，再改「契约依据」里的锚点，别让文档停在旧契约上。
5. **验证**：`pnpm build && pnpm test` → 安装后按「装载与热重载」的判据看日志与路由状态码 → 真机验收步骤写进 README（由用户执行）。

## 已知待优化

指针式 backlog，做完即删，不堆 issue 列表。

- 侧栏工作区标题行没有插件槽位，本机入口只能放主会话工作区行；要进侧栏得等宿主开放 header action（见「本机专用入口」）。
- 文件流只认单段 `Range`，多段与非法 `Range` 按整文件流式回（不分段）；播放器极少用多段，大文件的多段下载会退化成整文件传输（见「远程文件流」）。
- 运行期「关→开」后页面里已装载的 client entry 不会卸载，目录选择器要等桌面重启才换面——宿主限制，不是本插件的状态丢失（见「远端创建工作区」）。

## 本文档维护规则

- **核心判据**：只记代码、git log、README 里读不出的东西（设计为什么、坑、硬约束、装载判据）。过时的文档比没有更糟，读到与代码矛盾的断言当场以代码为准修；删留只看记/不记判据，长度不是标尺。
- **记**：设计决策的「为什么」（含被否决方案，如 browse 行不静态 insert、侧栏不加本机入口）、回归坑（症状→根因→正解+验证指针）、与宿主 patch/loader 的契约（directory-picker 行 id 与 browse 包名）、不可复现资源（checkout 路径、诊断日志位置）。**不记**：方法名/行号（checkout 的包路径可以）、数值与超时（归代码常量 + 定义处注释）、流水账与 git log 可查元数据。
- **维护决策**：加/删功能、行为变化 → 关键文件表与对应机制节，行为变化同步 README；修 bug/发现新坑 → 坑库补条目，坑被修复消化 → 删条目不留「已修」；改依赖/构建/装载 → 构建与验证、装载与热重载；**DSH 升级** → 按 checkout 复核机制断言与宿主契约锚点（槽位 props、`workspaceFiles` / `fs` 面、`directory-picker` 行 id 与 browse 包名），改动同步「契约依据」；**改设计语言** → 先改根仓 `_shared/` 的规范源与 checkout 的 token，再同步本文的字号块与样式约定；纯重构不更新（仅修失效锚点）；读到文档与代码矛盾 → 当场修；拿不准 → 先核实（代码、宿主 checkout、问用户）。
- **坑条目格式**：一句话断言根因（高发项用 ⚠️ 块），下写「症状 → 根因 → 正解（+验证指针）」。
- **落位**：模块局部内容默认写进对应子目录的 `AGENTS.md`（本包是单文档结构，就写本文档）；所有任务都需要的限制与警告留本文档；不因量小暂存、不因篇幅拆散。
- **审查执行规程**：合规审查与事实核查分开跑——合规问「按记/不记判据该不该出现」，事实问「说得对不对」，各自逐条出结论（列表一项 / 表一行 / 小节，混杂条目拆子条分判）；灰色内容按判据字面判，仍定不了标存疑。
- **用户要求记录时**（「记下这点」「以后不要再犯 X」）：按判据落位，先查重、优先并入既有条目；❌ 类内容拒记并说明替代落点；落位后回告改了哪份文件、哪一条。
- **锚点三性**：新锚点必须可 grep、唯一、稳定，写入前先验证。
- **质量自检**：新会话 5 分钟测试——只读本文 + README 能完成构建与安装、找到改动落点、说出三个危险区（行 id 勿撞官方 `remote-access` / browse 行不进静态 patch / 代理层 `Origin` 删而不改）、知道怎么验证（诊断日志 + 路由状态码，不用 `fiberPhase`）；抽查 3 个反引号锚点可 grep 命中。
- **代码注释规范**：「约定」节的注释规范是本规则的组成部分，维护文档时同步更新，不得丢失或削弱。
