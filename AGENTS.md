# AGENTS.md — @jia-tools/dsh-remote-web-ui

给本机 DSH 加一个带独立密码的 Web 入口：插件自己监听一个可配置的本地端口（默认回环，默认值归代码常量），自己登录，再把请求反向代理到 DSH 的随机回环端口。插件不提供公网访问渠道、自身不经过中转服务器，也没有账号体系；隧道、域名、TLS 与访问控制由部署方自备。

**权限与作用边界**：只开一个自己的本地监听端口（地址与端口归设置页，默认回环）、读写 `$DSH_HOME/remote-web-ui.json`、在 Host 的 `webServer` 上注册两条前缀路由（`/remote-web-ui/api` 供本机设置页调用，`/remote-web-ui/file` 供页面播放、新窗口打开与下载），并由插件自己的监听器在插件会话校验后提供同一套 API 与文件流（供远程浏览器）；文件内容经宿主的 `workspaceFiles` / `fs` 服务读取，可读范围就是宿主 fs 后端能读的文件（不只会话工作区，见「远程文件流」）。另在**自己的 bundle patch 层**给 `connection` 行追加一个 remote-authority 条目（`trustedHosts`），让宿主的目录选择器自己解析成 browse（见「远端创建工作区」）。不改 profile 官方行，不碰监听绑定，不读会话记录。

## 为什么外部域名不需要 trustedHosts / 启动 token

DSH 的 `/api` 栅栏（`packages/client/connection/src/api-request-trust.ts`）只认回环、监听绑定 IP 或 `trustedHosts`；带 `Origin` 时还要求它与 `Host` 同 authority。外部域名直接访问必然 403。

本插件的做法是**在代理这一跳把视角改回本机**：

1. `Host` 改写成 `127.0.0.1:<DSH 端口>`；
2. `Origin` 直接删掉（栅栏对"没有 Origin"放行；`sec-fetch-site` 也一并删，因为上游 authority 已经和浏览器看到的不一致）；
3. 启动时用 `ctx.connection.authenticatedUrl()` 换到 DSH 自己的浏览器 cookie，逐请求注入。

因此外部浏览器既不需要 `?token=`，也不需要 profile 里声明公网域名。代价是：**到达插件的请求被视为已由插件认证**——插件自己的登录就是唯一防线。

## 关键文件

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Host 入口：`ctx.inject(['webServer','connection'])` 后起监听、注册 `/remote-web-ui/api` 与 `/remote-web-ui/file`（后者的文件服务惰性获取，见「远程文件流」）、写诊断日志 |
| `src/host/server.ts` | 监听器本体：登录页/登录/登出、会话 cookie、限速、代理调度 |
| `src/host/auth.ts` | scrypt 密码哈希、HMAC 会话签名、按 IP 的失败窗口 |
| `src/host/proxy.ts` | HTTP 与 WebSocket upgrade 的反向代理；头改写规则在这里 |
| `src/host/state.ts` | `$DSH_HOME/remote-web-ui.json` 的读写与归一化 |
| `src/host/api.ts` | 设置 API 的双挂载共用实现（本机 webServer 面 + 插件监听器面，仅 `nativePick` 挂载面不同）与可达地址枚举 |
| `src/host/file-route.ts` | 远程文件流：会话作用域准入、单段 Range、内联/下载头（活动文档带沙箱 CSP）、分窗口回写（宿主整文件读取上限与全量 bytes 契约都不适合视频） |
| `src/host/login-page.ts` | 自包含登录页 HTML（无外部资源、无内联脚本） |
| `src/client/index.ts` | 注册 `settings.section` 页面与 `settings.section.icon` 导航图标，以及文案字典；所有页面加视频/音频预览，远程入口再探测入口身份并加新窗口打开与下载按钮 |
| `src/client/SectionIcon.tsx` | 导航行图标（手写地球 SVG）：不注册该槽位时宿主落回设置齿轮，与「设置」本身同字形 |
| `src/client/SettingsTab.tsx` | 配置页；只调当前 origin 的 `/remote-web-ui/api`（本机与远程入口共用同一实现，后者要求插件会话）。可达地址与「外部地址」共用同一行结构（地址 / 类型标签 / 复制按钮） |
| `src/client/MediaPreview.tsx` | 视频/音频预览体：注册进宿主 `documentPreviews`（renderer 模式），媒体元素直接指向文件流；桌面与浏览器都注册，失败时用同一 URL 探一次把 HTTP 状态显示出来 |
| `src/client/DownloadAction.tsx` | 预览工具栏（`sidebar.right.tab.document.actions`）的下载按钮：所有文件可用，只在插件的公开入口注册 |
| `src/client/OpenInWindowAction.tsx` | 同槽的新窗口打开按钮：流 URL 以 `target="_blank"` 打开，仅浏览器可内联显示的类型（`inlineViewableOf`），只在插件的公开入口注册 |
| `src/client/CreateWorkspace.tsx` | 桌面客户端专用的「选择文件夹…」入口（`conversation.hero.options`，紧贴工作区 chip）：弹 Host 的 Windows 系统目录框 → `workspaces.create({path})` → `uiWorkspace.startSession`；非桌面客户端不注册 |
| `src/host/native-pick.ts` | PowerShell + `FolderBrowserDialog` 的系统目录框（插件 import 不到宿主 native 包，见「本机专用入口」） |
| `src/shared.ts` | Host 与 client 共享的纯常量与纯函数：`API_PREFIX` / `FILE_PREFIX`、媒体后缀分组与内联 MIME 表、`inlineViewableOf` / `inlineSandboxCspOf` 与 `INLINE_SANDBOX_CSP`、`dsh-resource://file/` 地址解析（宿主包运行期不可 require，必须本地复刻）；宿主 `parseFileAddress` 的 session 分支也在这里复刻 |
| `build/preset.mjs` | 复刻官方产物契约；CSS 前缀 `dsrw-` |
| `cordis.patch.yml` | 插件行 + `connection` 行的 `trustedHosts` 追加（表达式保留命令行 `--trusted-host`）：官方 `directory-picker` 据此解析成 browse，不接管它的启停 |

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
pnpm test             # 默认门禁层：apply / patch / shared-vendored（读 lib/，先 build）
pnpm run test:auth / test:server / test:files / test:pick / test:state
                      # 模块层：直测 src/（Node 类型擦除，不读 lib/、无需先 build），改哪个模块跑哪个
pnpm run test:all     # 全量：tests/**（发版前或整仓回归时跑）
```

- 输出收敛：`pnpm build`（tsdown `--logLevel warn`，干净构建零输出、警告与错误照常）与 `pnpm test`（安静 reporter，只打失败明细 + 一行汇总）默认安静；完整日志用 `pnpm run build:verbose` / `pnpm run test:verbose`（后者是默认门禁层的 verbose 版，全量 verbose 用 `test:all:verbose`）。
- **测试分层**：默认 `pnpm test` 只跑门禁层三道门禁——`tests/apply.test.mjs`（加载 `lib/index.js`，用假 ctx 走完整 `apply → listen → health` 的 Host 装配面）、`tests/patch.test.mjs`（守 patch 形态：connection 覆盖在位、官方行不被覆盖、patch 里不出现 browse/native 包名）、`tests/shared-vendored.test.mjs`（vendored 哈希、CSS 前缀与 `lib/client.js` 前缀门禁，见上「共享基础设施」）。模块逻辑测试不进默认层，改完模块在开发期跑对应模块脚本即为验证，发版前用 `test:all` 全量兜底。模块测试直读 `src/`（Node 类型擦除）；**门禁读 `lib/` 产物，改 `src/` 后必须先 build 再跑 `pnpm test`（apply 测试尤其）**。模块脚本与各功能节的对应：认证与会话→`test:auth`（`auth.ts` 密码/会话/限速 + `login-page.ts` 登录页）、监听器本体→`test:server`（`server.ts` 登录/代理调度/启停）、远程文件流→`test:files`（`file-route.ts` + `shared.ts` 的地址解析、后缀分类、内联可显示与沙箱判定）、本机专用入口→`test:pick`（系统目录框成功/取消/失败/abort + 两端挂载面差异）、状态设置→`test:state`（`state.ts` 默认值与归一化）；跨域文件在各所属模块脚本中重复列出：`tests/server.test.mjs` 同时列入 `test:server` 与 `test:files`（远程文件流节引用其「文件流未登录 401 且不转发上游」用例，其余用例属监听器面）。门禁层三文件（`apply` / `patch` / `shared-vendored`）不归任何模块脚本，只走默认层与 `test:all`；默认层 + 模块脚本并集须恒等于 `tests/**/*.test.mjs`，增删测试文件时同步改对应脚本。本包没有 `scripts/harness.mjs`，默认层不加 harness。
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

## 远程文件流（视频预览、新窗口打开与下载）

桌面里右侧预览对视频、音频、压缩包只给「用系统应用打开」——那是 `ui-open-in-app` 注册在空状态槽 `sidebar.right.tab.document.unpreviewable`（以及预览工具栏 `sidebar.right.tab.document.actions`）里、把文件交给 Host 屏幕上系统应用的出口。远端浏览器点它既看不到结果也拿不到文件，这正是本插件要补的那一块。三个能力**分开放**：视频/音频预览对所有页面开放（含桌面壳）；**新窗口打开**与**下载**两枚工具栏按钮只在插件的公开入口出现。

- Host `src/host/file-route.ts`：`GET/HEAD {FILE_PREFIX}?session=<id>&path=<解码后路径>&download=1`。作用域由本插件自己拼：宿主 `workspaceFiles` 在插件上下文里只暴露 `@Remote` 方法面，`scopeOf` 不在（真机日志 `scopeOf:undefined stat:function`），所以走 `sessions.get(sessionId)` + `sandboxPolicy.resolve({session}).workspaceRoot`（live 会话），拿不到 live 会话时退到 `sandboxPolicy.workspaceRoot`；再 `workspaceFiles.stat({sessionId, workspaceRoot}, path)` 准入（绝对路径与工作区相对路径都走它，非普通文件由它拒），随后用 `fs.resolve(absolutePath)` 拿后端句柄、`fs.readByteRange` 分窗口流式回写。只认单段 `Range`（206 + `content-range`，越界 416）；多段与非法 `Range` 忽略、按整文件 200 回；`download=1` 切 `attachment`，文件名同时给 ASCII `filename` 与 RFC 5987 `filename*`（中文名不丢）。不带 `download` 时回 `inline` 与按后缀映射的 `Content-Type`（媒体、常见图片、PDF 各按自己的 MIME；文本/源码为 `text/plain; charset=utf-8`）；**HTML/HTM/SVG 额外带 `Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`**（见下与坑库）。PDF 有意不沙箱：交给浏览器内置查看器，加 `sandbox` 是否影响查看器未验证，不贸然加。其它活动文档后缀（`xhtml` / `mhtml` / `svgz` 等）不在白名单，落 `application/octet-stream`；未知后缀同样是 `application/octet-stream`。窗口大小就是单请求的内存上界，见 `file-route.ts` 的常量与注释。
- **契约依据（DSH 升级后按 checkout 复核）**：媒体体拿的 `resourceAddress` 来自 `DocumentBodyOwner`（`packages/client/ui-sidebar-documentpreview/src/client/document/contract.ts`），下载按钮的 `sessionId` 是 session 作用域槽位的标准 props（`packages/client/ui-slots/src/index.ts` 的 `SessionStandardProps`，由 ui-session 合并声明）；宿主 `parseFileAddress` 的 session 分支由 `src/shared.ts` 本地复刻（`packages/util/workspace-path/src/file-address.ts`，宿主包运行期 require 不到）；`FsInfo.type` 的取值与 `readByteRange(target, range, signal?)` 在 `packages/fs/fs/src`。
- 两个挂载面共用实现：插件监听器在**插件会话校验后**就地处理；DSH `webServer` 的 `prefix` 路由先过 `admissionStatus`。client 一律用根相对 URL，所以「远程入口」与「同机浏览器」不需要判别自己跑在哪个入口。
- **可读范围 = 宿主的 fs 权限面**：`workspaceFiles.stat` 的契约原文是 `files outside it are allowed`（checkout `packages/api/workspace-files/src/index.ts` 的 `stat` / `readBytes`），所以登录后的远程用户能读 Host 上 fs 后端可读的任意文件，不只是会话工作区里的。这是**有意保留**的口径（与宿主自己的预览读取一致，也让技能文件、全局 `AGENTS.md` 这类工作区外的路径能预览）。**否决过**「收窄到会话工作区」：宿主契约不支持这个过滤，自己按 realpath 前缀拦会拒掉上面那类合法预览，还得另造一套与宿主不一致的规则。
- 为什么不用宿主读取、也不去调大它的上限：`workspaceFiles.readBytes` 的无 range 读取受 `maxFileBytes` 上限，且渲染器契约里二进制只有「完整字节」一种形态（`DocumentContent` 的 `bytes`）——两件事都不适合视频。那个上限**可以**用 profile patch 覆盖（`- id: workspace-files` + `config: {...}`；`vendor/include/src/patch.ts` 对 override 是整值赋值，`name` 可选校验），但它的语义就是「整份文件读进内存」，调大只是抬高内存与传输代价。流式通道不经过它，所以视频/下载的任何大小都不需要改这个配置。
- Client `src/client/MediaPreview.tsx`：向 `documentPreviews` 注册视频/音频实现（`priority:'extension'`、`binaryExtensions` 与扩展名同列表、`loading:'renderer'`），**桌面壳与浏览器都注册**。renderer 模式让 body 自选数据源：`<video src={FILE_PREFIX?...}>`——桌面壳的 `dsh-app://` 页面会把根相对路径转发到 Host，实测 `<video>` 能加载元数据，所以本地也能播。它**不调** `loaded()`：没有可报的版本，owner 的 `hasContent` 保持 false 不影响渲染，改由媒体元素自己报告错误；失败时用同一 URL 再 `fetch` 一次 `Range: bytes=0-1`，把 `HTTP <状态> <content-type>` 显示出来（媒体元素自身不带状态码）。
- 下载按钮 `src/client/DownloadAction.tsx`：挂 `sidebar.right.tab.document.actions`（预览工具栏，与宿主的「在应用中打开」同一排），对所有文件可用——包括不可预览的压缩包/可执行文件/超上限文档，那个空状态的工具栏也由同一 owner 渲染。**只在公开入口注册**：client 启动时 `GET /remote-web-ui/api/state` 读 `entry`，只有 `'remote'` 才注册（`ApiMount` 两个挂载面分别写 `host` / `remote`）。不要用端口、协议或 origin 猜入口身份。
- 新窗口打开 `src/client/OpenInWindowAction.tsx`：同一工具栏槽、同一公开入口门禁，与下载同排且排在下载左侧（同一 list 槽同 order 按注册序）。`<a target="_blank" rel="noopener noreferrer">` 指向不带 `download` 的流 URL，用锚点不用 `window.open`：不触发弹窗拦截、保留中键/右键菜单语义，新标签页还是新窗口由浏览器决定。**只对浏览器可内联显示的类型渲染**（`inlineViewableOf`）：压缩包/Office/可执行文件/未知后缀点了也只会触发下载，不显示。安全约束：文件流与 DSH 页面同源（插件监听器把请求转到 DSH 并带登录 cookie），HTML/SVG 不能裸发——不沙箱的页面脚本能带会话调 `/api`，所以路由对活动文档加沙箱 CSP，其余文本一律 `text/plain`、未知后缀保持 `octet-stream`；不要改成按内容嗅探或放宽沙箱。限制：HTML/SVG 里的相对路径资源按流 URL（`/remote-web-ui/file`）解析而不是原文件目录，所以只适合单文件静态查看，不是宿主 HTML 预览的替代品。
- **联动（记住）**：这些后缀本在宿主 `unviewable.ts` 的清单里，而 `TextPreview` 只在 `selected === undefined && unviewable` 时渲染那个空状态——**一旦有实现匹配，宿主的「不可预览」就消失**。因此播放器不能依赖那套空状态里的入口：下载与新窗口打开都挂工具栏（工具栏在正常预览、失败态、不可预览空状态三处都渲染）。
- 可见面不同，**不要混成一条规则**：视频/音频预览全端注册（桌面壳实测能播）；新窗口打开与下载按钮只认插件的公开入口。入口身份一律用 `/state` 的 `entry` 判定（见上），不要用端口、origin 或「路由不可达」之类的理由去推——桌面壳的根相对路径本来就能转发到 Host。
- 依赖必须惰性获取：`workspaceFiles` / `fs` **不写进** `ctx.inject(['webServer','connection'])` 名单；取不到时文件路由 404（日志点名），设置页与监听器照旧——少一个宿主服务不能拖垮整个入口。

验证：`tests/file-route.test.mjs` 覆盖 Range/416/下载头/内联 MIME 与活动文档沙箱头/HEAD/分块、读失败与读途中断连，`tests/shared.test.mjs` 覆盖地址解析、后缀分类、内联可显示判定与沙箱判定，`tests/server.test.mjs` 覆盖「文件路由未登录 401 且不转发上游」。真机验收在 `README.md` 的验证步骤里，需要用户执行。

## 远端创建工作区（让官方选择器解析成 browse）

宿主把「选择工作区目录」固定成一次 boot 期二选一：`directory-picker` 行（`@deepseek-ai/dsh-host-directory-picker-auto`）按 `webServer.host`、`connection.allowsRemoteAuthorities`（由 `trustedHosts` 算出）、SSH、显示会话解析 `native | browse`（`packages/host/directory-picker-auto/src/resolve.ts`）。桌面部署（Windows/macOS、回环、无 `trustedHosts`）**必然解析成 native**：对话框开在 Host 屏幕上；浏览器里没有 Electron preload 的 `__DSH_DIRECTORY_PICKER__` bridge，pick 落到 `uiWorkspace.pickDirectory()`（Host 的 OS chooser），经本插件进来的远端浏览器既看不到也点不到——现象就是「远端没法创建工作区」。

本插件的监听器就是把远端浏览器当 owner 服务的，所以做法是**如实声明一个 remote-authority 条目**，让官方那一行自己选 browse：

```yaml
- id: connection
  config:
    # 表达式必须以标量字符串给出：裸写会以 `[` 开头，被 YAML 当成 flow sequence。
    trustedHosts: !!js "[...(ctx.get('webStartup')?.trustedHosts ?? []), 'remote-web-ui.invalid']"
```

- 只加一个 RFC 2606 `.invalid` 裸 host（满足 `assertTrustedAuthority` 且避免单标签名在内网 DNS / LLMNR 下被解析）；表达式保留命令行 `--trusted-host` 的值，Web 部署的既有条目不被吞掉。patch 层按 `dsh.profile.bundles` 顺序叠加、本包排在 web-app 之后，非 insert 条目按 id 覆盖（`vendor/include/src/patch.ts`）；卸载插件即撤销这一层。
- **版本兼容（新老都成立，无运行时分支）**：`allowsRemoteAuthorities` 自 0.2.0 起就有，覆盖 `engines.dsh` 下限 0.2.2-rc.1；而两代目录流布局都只需要「resolve 选 browse」这一个结果——0.2.2 由 browse 包自己占三个洞（auto 当时没有 client 半边），0.2.3 起由 auto 的浏览器半边按广告占洞。对 `config` 是整值替换，各版本 web-app 都只给 `connection` 设 `trustedHosts`（`recovery` / `maxRequestBodyBytes` 等走 schema 默认值），所以替换不会丢键。
- **不禁用官方 `directory-picker` 行**：0.2.3 起两个 picking surface 都常驻注册 factory，由 auto 的浏览器半边按启动广告占住 ui-workspace 的三个 `directoryFlow` 洞（`conversation.hero.workspace.directoryFlow`、`sidebar.workspaces.directoryFlow`、`workspace.picker.directoryFlow`）。禁掉 auto 等于让洞无人占：「添加工作区」的浏览按钮被禁用、快捷键报洞为空（`ui-workspace` 的 `flowAvailable` / `addReason`）。
- **不自己装载 browse 后端/表面**：后端由 auto 按判定装载，页面里的 browse 表面本来就由 web-app 静态装载（`ui-directory-picker-browse` 行），再 `loader.create` 一份是重复行。
- **被否决的方案**：① 自己占三个洞（渲染 `directory.browser` 工厂）——依赖官方 factory 名，且 0.2.3 的同一次重构就改过这套布局；② 复刻 0.2.2 时代「browse 包自己占洞」的行为——等于长期维护一份官方插件的副本。用官方判定输入是唯一不用跟官方布局赛跑的写法。

browse 的浏览与新建都在页面里，读写的仍是 **Host 文件系统**，返回的路径直接就是 Host 路径；本机桌面窗口也用同一对话框（方案取舍：远端可用优先，代价是本机不再弹系统原生框——本机需要系统框时用下面的「选择文件夹…」入口）。

验证口径：冷启动后本机与远端点「添加工作区」都应出现「选择工作区目录」对话框、`POST /api/directoryPicker/list` 能列出 Host 目录。`tests/patch.test.mjs` 守 patch 形态：connection 覆盖在位、官方行不被覆盖、patch 里不出现 browse/native 包名。

## 本机专用入口（Windows 系统目录框）

除宿主自带的「添加工作区」（browse 交互，两端可用）外，插件自己还挂一个「选择文件夹…」入口：`conversation.hero.options`（session 作用域，主会话工作区行，紧贴工作区 chip），点一下弹 Windows 系统目录框 → 选中目录 → `workspaces.create({ path })` → `uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false })` 切过去。

**侧栏不放这个入口**：工作区标题行右侧（搜索/视图/加号那一排）是宿主 `WorkspaceBrowser` 的内部按钮组，`sidebar.workspaces` 的子槽只有 directoryFlow 与 session 行，没有 header action；要进那一排只能替换整个 `sidebar.workspaces` 组件（复刻整套组件，且与 dsh-workspace-mods 的替换冲突），不做。侧栏的「添加工作区」用宿主自带加号即可（browse，两端可用）。

hero 行的位置靠 CSS 配合，**行级摊平由本插件独占**（跨插件契约，内容同步自根仓 `_docs/slot-mount-points.md` 的「hero 行 order 契约」）：宿主把插件选项包进 `.heroOptions`（`margin-left:auto` 推到行尾），盒内的 `order` 出不了盒，所以本包把该 div 摊平成 `display: contents`（无边框/内距/底色，gap 与行同为 2px），子项直接参与行内 flex。本包只做两件 owner 的事：摊平（上）与模式选择器区号（20，行内唯一能动的宿主件）；本入口的前区区号（10）在自己根元素 `.wrap` 上自声明。**跨界区号各条目自声明**，本包不替别人发默认区（渲染器每条目套的 `[data-slot-item]` contents Anchor 会把 `[data-slot] > *` 拦在根元素之外，实测失效过）：其它插件在自己根元素上写区号（双类名，或根类跨槽共用时「槽位 + 自有类」）——默认区 30（模式右侧）、前区 10、负区 −10（工作区 chip 左侧，目前由工作组 chip 占用）；槽位 order 只定同区内先后。owner 不在时没有摊平，选项回到 `.heroOptions` 盒内（模式右侧），各条目区号在盒内仍生效。

**只在 DSH 桌面客户端里注册**：系统目录框开在 Host 屏幕上，浏览器（含远程入口）里不出现这个入口。

- Host 侧 `src/host/native-pick.ts`：`powershell.exe -NoProfile -NonInteractive -STA -EncodedCommand <UTF-16LE base64>` 跑 `System.Windows.Forms.FolderBrowserDialog`；超时与 AbortSignal 取消（kill 子进程；超时值归常量）、stdout 去行尾换行、空输出=用户取消。
- 为什么不复用宿主 `@deepseek-ai/dsh-host-directory-picker-native`：它在宿主 asar 的依赖树里，本包裸 `import` 从插件目录解析不到；经 `ctx.loader` 加载会实例化其 default class 并注册 `ctx.directoryPicker`，与远端可用的 browse 后端重名。所以只能自己弹系统框（经典对话框，观感比宿主那套 IFileOpenDialog 旧）。
- API：`POST /remote-web-ui/api/pick-directory`（JSON body）；`mount.nativePick` 只有本机 DSH webServer 挂载面是 `true`；插件的公开监听器面固定 `false` → 404（远端即使硬调也弹不出框）。失败回 501 + 错误原文。
- 创建后切换与宿主 `WorkspaceBrowser` 的 `onPick` 同路径；`workspaces`/`uiWorkspace` 由 ui-workspace 的 client 提供，到达顺序不保证，用 `ctx.inject(['workspaces','uiWorkspace'], …)` 等待。

验证：`pnpm run test:pick` 覆盖选择器成功/取消/非零退出/abort（`tests/native-pick.test.mjs`）与两端挂载面差异（`tests/pick-api.test.mjs`）；客户端 UI 与宿主交互尚需真机截图验收。

## 样式与字号（本地副本）

三个 CSS Modules：`src/client/SettingsTab.module.css`、`src/client/CreateWorkspace.module.css` 与 `src/client/FileTransfer.module.css`（媒体播放器与工具栏文件操作控件），类名前缀 `dsrw-`。设计语言以宿主 checkout 为唯一来源：视觉按名引用 `--dsw-*` token；兜底用 CSS 系统色（Canvas / CanvasText / GrayText / AccentColor 及其 color-mix），**禁止抄宿主 hex**；实心状态色块前景用 `--dsw-alias-bg-layer-3` 或 `--dsw-alias-label-primary-foreground`；`border-radius: 50%` / `999px` 等不封顶圆角必须在同一规则里配 `corner-shape: round`（宿主给 `*` 套了 `superellipse(1.5)`）；禁止 inline style 对象，样式写 `*.module.css`、构建期 lightningcss 编译、factory 求值期注入带 `data-plugin-css` 的 `<style>`；`[data-slot]` 是唯一稳定锚点，CSS Module 类名带哈希不可当契约。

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

> ⚠️ **远端「添加工作区」点了没反应：宿主目录选择器解析成了 native**
> 症状：本机桌面窗口创建工作区正常，经远程入口的浏览器里点「添加工作区」后没有可用的选择界面；若坐在 Host 前，会看到 Windows 原生目录框弹在 Host 桌面上。
> 根因：`directory-picker-auto` 在桌面部署（回环 + 无 `trustedHosts`）下 boot 期固定选 native；浏览器里没有 Electron preload 的 `__DSH_DIRECTORY_PICKER__` bridge，pick 落到 `uiWorkspace.pickDirectory()`，对话框只服务 Host 的屏幕。
> 正解：bundle patch 给 `connection` 行追加 remote-authority 条目，让官方判定成 browse（详见「远端创建工作区」）。宿主升级后若判定输入改名，症状会复发：先看 `packages/host/directory-picker-auto/src/resolve.ts` 的 `allowsRemoteAuthorities`，再看 `packages/client/connection/src/rpc-host.ts` 怎么从 `trustedHosts` 算出它。

> ⚠️ **不要再禁用官方 `directory-picker` 行：三个 directoryFlow 洞会没人占**
> 症状：远端与本机的「添加工作区」都没有选择界面（浏览按钮禁用、快捷键提示洞为空），插件侧没有任何报错，只是点不出东西。
> 根因：0.2.3 起重构成「browse/native 两个 surface 都常驻注册 factory，由 auto 的浏览器半边按启动广告占住 ui-workspace 的三个 directoryFlow 洞」；禁用 auto 会把占洞者一起停掉，而 browse 包自己不再占洞。
> 正解：改用 `connection.trustedHosts` 让官方判定成 browse（见「远端创建工作区」）。`tests/patch.test.mjs` 守着「不覆盖该行、不自装 browse 行」两条。

> ⚠️ **挪动 hero 行的位置会把同槽其它插件的条目一起带走**
> 症状：入口做成「紧贴工作区 chip」时，同槽其它插件条目跟着前移/后移，页面顺序变成「工作区 chip → 本入口 → 档位 chip → 模式选择器」。
> 根因：宿主把 `conversation.hero.options` 包在 `.heroOptions` 盒子里（`margin-left:auto` 推到行尾），盒内条目的 `order` 出不了盒；「`margin-left:0` + 把 agentPreset 推到 `order:1`」会让整个盒子先于模式选择器，盒内所有条目一起前移。
> 正解：`display:contents` 摊平该 div（无自身视觉，gap 与行同为 2px），子项直接参与行内 flex；跨界区号各条目自声明（本入口前区 `10` 写在自己根元素上、模式选择器 `20` 由本包作为摊平 owner 定，其余条目的默认区 `30` 与工作组标记负区 `−10` 各自在其根元素上写），同区内先后由槽位 order 决定。owner 不替别人发默认区：渲染器给每个 list 条目套 `display:contents` 的 `[data-slot-item]` Anchor，owner 的 `[data-slot="conversation.hero.options"] > *` 命中的是 Anchor 而非条目根元素、`order` 落在无盒子的元素上等于没写（实测失效：默认区条目全落回 0、挤到前区与模式左侧）。见「本机专用入口」（区号契约的完整副本在该节）。

> ⚠️ **媒体元素不会跟随登录跳转：文件流未登录必须回 401**
> 症状：会话过期后视频/音频只剩空白或「无法播放」，网络面板里是 302 到登录页，错误里没有任何可诊断信息。
> 根因：`<video>/<audio>` 的请求是媒体请求，跟随 302 只拿到 HTML 登录页，无法当作媒体解码；页面路径那条「重定向到 `/__remote/login`」的语义只对页面成立。
> 正解：`src/host/server.ts` 的文件路由分支先 `authenticated()`，未通过直接 401，不要复用页面那条 302。验证：`tests/server.test.mjs` 的「文件流路由要求插件会话，且从不转发给上游」。

> **注册视频渲染器会让宿主的「不可预览」空状态消失，下载入口跟着消失**
> 症状：视频/音频改成面板内播放之后，原本空状态里的下载按钮不见了。
> 根因：`TextPreview` 只在 `selected === undefined && unviewable` 时渲染 `sidebar.right.tab.document.unpreviewable`；`documentPreviews` 里一旦出现匹配实现，`selected` 就是它，空状态不再渲染。注意丢的只是空状态里那一份：`ui-open-in-app` 在工具栏槽 `sidebar.right.tab.document.actions` 也注册了一份（checkout `packages/client/ui-open-in-app/src/client/index.ts`），而工具栏在正常预览、失败态、不可预览三种状态下都渲染，所以桌面壳里播不了的格式（mkv/avi/wmv/flv）仍有「在应用中打开」。
> 正解：下载挂工具栏 `sidebar.right.tab.document.actions`（`DownloadAction.tsx`）——它在正常预览、失败态、不可预览空状态三处都由同一 owner 渲染。不要把下载入口放回 unpreviewable 槽。

> ⚠️ **新窗口打开不能把 HTML/SVG 当可执行文档直接发**
> 症状（去掉沙箱头时）：远程入口点 HTML/SVG 的「新窗口打开」，文档脚本在插件源上执行，能带着登录 cookie 调 DSH 的 `/api`；单测拿不到这种页面行为，只靠响应头断言兜。
> 根因：文件流与 DSH 页面同源（插件监听器把请求转给上游并注入内部 cookie）；浏览器按 `text/html` / `image/svg+xml` 内联渲染就会执行文档脚本，`Content-Disposition: inline` 只是展示方式，不构成隔离。
> 正解：`src/host/file-route.ts` 给 `html/htm/svg` 的内联响应加 `Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`（`src/shared.ts` 的 `INLINE_SANDBOX_CSP` / `inlineSandboxCspOf`）；其它文本后缀统一 `text/plain; charset=utf-8`，未知后缀保持 `application/octet-stream`，不要改成按内容嗅探或放宽沙箱。回归：`tests/file-route.test.mjs` 的「inline requests carry displayable content types and sandbox active documents」。

> ⚠️ **client 已热更、Host 没重载：新窗口打开全变下载**
> 症状：build 后远程页面立刻出现「新窗口打开」按钮，但点图片/PDF/文本都是浏览器下载而不是预览；日志有 `file stream:` 记录且不是 401。
> 根因：client bundle 由桌面 HMR 自动重挂，Host 的 `lib/index.js` 不热更；旧 `file-route.ts` 只给音视频映射 MIME，其它类型回 `application/octet-stream` + `inline` + `nosniff`，浏览器只能下载。`$DSH_HOME/remote-web-ui.log` 的 `apply entered` 早于 `lib/` 构建时间即可确认。
> 正解：`src/host/*` 或 `src/shared.ts` 的 MIME/响应头改动后，把 `include:remote-web-ui` 行关→开（或重启桌面）；判据是新 `apply entered`/`listening`，且实际响应头为对应 `Content-Type`（图片 `image/png`、文本 `text/plain; charset=utf-8`）而不是 `application/octet-stream`。回归：本轮实测（README.md 与 png 先变下载，重载后 206 对应 MIME）。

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
3. **新增路由或媒体类型**：路由加在 `src/index.ts` 并复用 `admissionStatus`，公开监听器那一侧要单独接插件会话；媒体后缀改 `src/shared.ts` 的 `VIDEO_EXTENSIONS` / `AUDIO_EXTENSIONS`（Host 与 client 共用一份）；「新窗口打开」可显示的类型与活动文档沙箱同在该文件的 `MIME_BY_EXTENSION` / `ACTIVE_DOCUMENT_EXTENSIONS`，前后端共用一份判定。
4. **改宿主契约**（槽位 props、`workspaceFiles` / `fs` 面、`connection` 的 `allowsRemoteAuthorities`）：先按 checkout 复核，再改「契约依据」里的锚点，别让文档停在旧契约上。
5. **验证**：`pnpm build && pnpm test`（门禁层）+ 对应模块脚本（发版前 `test:all`）→ 安装后按「装载与热重载」的判据看日志与路由状态码 → 真机验收步骤写进 README（由用户执行）。

## 已知待优化

指针式 backlog，做完即删，不堆 issue 列表。

- 侧栏工作区标题行没有插件槽位，本机入口只能放主会话工作区行；要进侧栏得等宿主开放 header action（见「本机专用入口」）。
- 文件流只认单段 `Range`，多段与非法 `Range` 按整文件流式回（不分段）；播放器极少用多段，大文件的多段下载会退化成整文件传输（见「远程文件流」）。

## 本文档维护规则

- **核心判据**：只记代码、git log、README 里读不出的东西（设计为什么、坑、硬约束、装载判据）。过时的文档比没有更糟，读到与代码矛盾的断言当场以代码为准修；删留只看记/不记判据，长度不是标尺。
- **记**：设计决策的「为什么」（含被否决方案，如禁用官方目录选择行、自占 directoryFlow 洞、侧栏不加本机入口）、回归坑（症状→根因→正解+验证指针）、与宿主 patch/loader 的契约（`connection.trustedHosts` 的声明形态与 `allowsRemoteAuthorities` 的判定输入）、不可复现资源（checkout 路径、诊断日志位置）。**不记**：方法名/行号（checkout 的包路径可以）、数值与超时（归代码常量 + 定义处注释）、流水账与 git log 可查元数据。
- **维护决策**：加/删功能、行为变化 → 关键文件表与对应机制节，行为变化同步 README；修 bug/发现新坑 → 坑库补条目，坑被修复消化 → 删条目不留「已修」；改依赖/构建/装载 → 构建与验证、装载与热重载；**DSH 升级** → 按 checkout 复核机制断言与宿主契约锚点（槽位 props、`workspaceFiles` / `fs` 面、`allowsRemoteAuthorities` 的判定输入），改动同步「契约依据」；**改设计语言** → 先改根仓 `_shared/` 的规范源与 checkout 的 token，再同步本文的字号块与样式约定；纯重构不更新（仅修失效锚点）；读到文档与代码矛盾 → 当场修；拿不准 → 先核实（代码、宿主 checkout、问用户）。
- **坑条目格式**：一句话断言根因（高发项用 ⚠️ 块），下写「症状 → 根因 → 正解（+验证指针）」。
- **落位**：模块局部内容默认写进对应子目录的 `AGENTS.md`（本包是单文档结构，就写本文档）；所有任务都需要的限制与警告留本文档；不因量小暂存、不因篇幅拆散。
- **审查执行规程**：合规审查与事实核查分开跑——合规问「按记/不记判据该不该出现」，事实问「说得对不对」，各自逐条出结论（列表一项 / 表一行 / 小节，混杂条目拆子条分判）；灰色内容按判据字面判，仍定不了标存疑。
- **用户要求记录时**（「记下这点」「以后不要再犯 X」）：按判据落位，先查重、优先并入既有条目；❌ 类内容拒记并说明替代落点；落位后回告改了哪份文件、哪一条。
- **锚点三性**：新锚点必须可 grep、唯一、稳定，写入前先验证。
- **质量自检**：新会话 5 分钟测试——只读本文 + README 能完成构建与安装、找到改动落点、说出三个危险区（行 id 勿撞官方 `remote-access` / 别禁用官方 `directory-picker` 行 / 代理层 `Origin` 删而不改）、知道怎么验证（诊断日志 + 路由状态码，不用 `fiberPhase`）；抽查 3 个反引号锚点可 grep 命中。
- **代码注释规范**：「约定」节的注释规范是本规则的组成部分，维护文档时同步更新，不得丢失或削弱。
