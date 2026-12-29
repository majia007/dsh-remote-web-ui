# @jia-tools/dsh-remote-web-ui

给本机 DSH 加一个**带独立密码的 Web 入口**：插件在本机多监听一个端口（默认 `127.0.0.1:39321`），自己提供登录页、密码校验和会话 cookie，再把通过校验的请求反向代理到 DSH 自己的回环端口。外部浏览器因此不需要 DSH 的启动 token，也不用给 DSH 配 `trustedHosts`。

桌面端和外部浏览器访问的是同一个 DSH 进程、同一份会话与工作区。插件自身只与本机 DSH 通信：不建隧道、不经过中转服务器、没有账号体系。公网入口、域名、TLS 与访问控制都由你在插件之外自备（cloudflared、frp、路由器端口转发、自建反代等）。

## 安装

要求 DSH `>=0.4.0-rc.1 <0.5.0`（`engines.dsh`，prerelease 参与匹配）。包名：`@jia-tools/dsh-remote-web-ui`。

命令行：

```sh
dsh plugin --profile <profile> add @jia-tools/dsh-remote-web-ui
```

桌面端 / Web：侧边栏「插件」→「添加插件」，填入包名后安装。

装好后打开 **设置 → 远程访问**（设置面板顶层的导航行）。如果看不到这一项，重启一次 DSH 再找。

### 首次配置

1. 在「访问密码」里设置密码（至少 8 位）。
2. 打开「服务开关」。
3. 打开状态行里的地址（默认 `http://127.0.0.1:39321`），输入密码登录。

需要外网访问时，再把隧道或反向代理指向这个地址，见下面「接到外网」。

### 开发安装

```sh
dsh plugin --profile <profile> add <本目录>
pnpm install && pnpm build
```

改 DSH 主机侧代码后，在插件页把本插件关→开（或重启桌面端）才会装载新产物；前端产物（client bundle）由桌面自带的热更新（HMR）在 build 后重挂。改了 `cordis.patch.yml` 必须重启宿主或重新装载插件：bundle patch 只在组合装载时读取。

## 它做什么

- 默认监听 `127.0.0.1:39321`；端口和监听地址都可以在设置页改。
- 请求先过插件自己的登录页与密码校验。在插件自己的入口上，未登录的页面请求跳到登录页；设置 API 与文件流直接回 `401`，不做跳转。
- 登录后发一枚 HMAC 签名的会话 cookie（`HttpOnly; SameSite=Lax`），有效期按「会话有效期（天）」设置，默认 30 天。
- 代理时把 `Host` 改写成 `127.0.0.1:<DSH 端口>`、删掉 `Origin` 与 `Sec-Fetch-*`，并注入 DSH 自己签发的浏览器 cookie；HTTP 请求和 WebSocket 升级都走这条通道。
- DSH 的 `/api` 默认只接受回环、DSH 自身绑定的地址或 `trustedHosts` 里的来源。上面的改写让外部域名在 DSH 看来就是本机，所以**不需要**改 DSH 的 profile，也不需要每次去取启动 token。
- 入口是明文 HTTP；TLS 由前面的隧道或反向代理终止。

## 安全模型

插件这个入口只有一层应用层认证：访问密码 + 会话 cookie。请按这个前提部署。

- 没有密码时监听器不会启动，服务开关也打不开；手改状态文件把 `enabled` 写成 `true`，启动时还会被拦一次。
- 连续登录失败按 TCP 对端地址限速：60 秒内失败 5 次后冷却 60 秒。经前置代理时，所有外部客户端在插件看来都是代理地址，会共享同一份额度。
- 改密码会换签名密钥并把密码版本 +1，所有已登录会话立即失效。
- cookie 是 `HttpOnly; SameSite=Lax`，刻意不带 `Secure`：入口是明文 HTTP，带上会让 HTTP 接入在登录后掉线。整条链路都是 HTTP 时密码是明文过网的；HTTPS 由前置代理负责。
- 登录成功后，外部浏览器拥有与本机窗口同等的 DSH 权限（当前沙箱与审批策略不变），也能在远程页面里改这个插件的密码和监听设置。别把密码和入口地址一起泄露。
- 插件自身不做 IP 白名单、设备管理或多用户；需要这些能力时在前置代理/零信任网关侧做。
- 不要把监听地址改成 `0.0.0.0` 后直接暴露到公网；确实要监听所有网卡时，至少用系统防火墙限制来源。

## 配置

路径：**设置 → 远程访问**。

| 项 | 说明 |
|---|---|
| 服务开关 | 默认关闭；未设置密码时不能打开 |
| 访问密码 | 至少 8 位；修改后所有已登录会话立即失效 |
| 监听地址 | 默认 `127.0.0.1`；可多选具体网卡地址。选「所有 IPv4 网卡」会覆盖全部地址，并禁用其余 IPv4 选项 |
| 监听端口 | 默认 `39321`，范围 1-65535 的整数；服务开启时保存后立即重绑，被占用会在状态行显示错误 |
| 会话有效期（天） | 默认 30，范围 1-365 的整数 |
| 外部地址 | 可选。只用于展示和复制，不参与鉴权，也不会自动配置 TLS 或反向代理 |

设置与密码材料存在 `$DSH_HOME/remote-web-ui.json`（默认 Windows 为 `%USERPROFILE%\.dsh\remote-web-ui.json`）。密码以 scrypt 派生（每个密码独立 salt，64 字节密钥），不保存明文，也不进 DSH 的 settings。

## 远端创建工作区

「添加工作区」和「选择工作区目录」操作的都是 **DSH 主机上的文件系统**，不是浏览器所在电脑的。

宿主的目录选择器在启动时二选一：系统原生目录框（只开在 DSH 主机的屏幕上），或页面内的「选择工作区目录」对话框（浏览 DSH 主机的目录）。桌面部署默认是前者，远端浏览器看不到也点不到——表现就是远端没法创建工作区。

本插件在冷启动组合时给宿主的 `connection` 行追加一个「本部署承认远端访问」的标记，宿主的目录选择器据此自己解析成页面内的「选择工作区目录」对话框。于是本机桌面和远端看到同一个对话框：可以浏览 DSH 主机的磁盘、新建文件夹，返回的就是 DSH 主机上的路径。代价是本机用宿主的「添加工作区」时也不再弹 Windows/macOS 原生目录框；本机想用系统框时用下面的「选择文件夹…」入口。

目录选择器的交互模式只在启动时按这层标记决定，**已经打开的页面不会换掉已装载的目录框**：安装、启用或卸载插件后，都需要重启一次 DSH 桌面客户端才会切换目录框，刷新页面没用。

### 桌面客户端快捷入口

在 DSH 桌面客户端（Electron 窗口）的新会话工作区行，会多一个「选择文件夹…」按钮，紧贴工作区名称：

- 点击弹出 Windows 系统目录框（系统自带 PowerShell 的 `FolderBrowserDialog`），选中目录后创建为工作区并直接切过去。
- 这个按钮只在桌面客户端里出现；远程入口和普通浏览器不渲染它，对应的 DSH 主机接口在远程入口上回 `404`。
- 目录框本身只在 Windows 上可用；在其它桌面系统上按钮仍会出现，点击会提示「系统目录框只在 Windows 上可用」。
- 侧栏工作区列表的「添加工作区」仍用宿主自带的加号（页面内目录浏览，两端可用）；侧栏标题行没有插件槽位，所以这个自建入口只放在主会话工作区行。

## 视频音频预览、文件下载与新窗口打开

右侧预览面板对视频、音频、压缩包这类文件原本只给「在应用中打开」——那是把文件交给 DSH 主机屏幕上的系统应用，远程浏览器的用户既看不到结果，也拿不到文件。本插件补三条：

- **视频、音频在预览面板内播放**，桌面客户端、远程入口、本机浏览器都能用：`mp4 / m4v / mov / webm / mkv / avi / flv / wmv / ogv` 和 `mp3 / wav / flac / ogg / m4a / aac / wma / opus`。能否解码取决于浏览器自身。
- **新窗口打开**与**下载按钮**只出现在插件自己的入口页面（远程浏览器登录后看到的那个页面），位置是预览面板的工具栏：
  - **新窗口打开**（在下载按钮左侧）：把文件流直接开在浏览器的新标签页或新窗口里，用浏览器自带的查看器全屏查看、缩放。只在浏览器能直接显示的类型上出现——图片（`png / jpg / jpeg / gif / webp / bmp / ico`）、PDF、视频/音频（能否播放同样取决于浏览器解码）、常见文本与源码（按纯文本显示），以及 SVG/HTML（静态渲染）。压缩包、Office 文档、可执行文件等浏览器只能保存的类型没有这枚按钮，用下载取回。
  - **下载**：预览面板里显示的文件都有这枚按钮——包括压缩包、可执行文件、字体、磁盘镜像，以及超过整文件读取上限、无法渲染的 PDF/图片。
  - DSH 自己的页面（桌面壳、直接打开 DSH 回环地址的浏览器）这两枚按钮都没有，它们有宿主的打开方式。

这些能力都走插件的文件流（`/remote-web-ui/file`）：分块读取、按 `Range` 回字节段，播放器拖动进度条时只取需要的字节段，不把整份文件读进内存。远程入口要求插件会话，未登录直接 `401`（媒体元素跟随不了登录页跳转）；本机页面走 DSH 自己的连接准入。

**HTML/SVG 在新窗口里是静态的**：文件流与 DSH 页面同源，所以这类文档内联打开时带沙箱响应头（`Content-Security-Policy: sandbox; script-src 'none'; object-src 'none'`），脚本不会执行（已用无头 Chrome 实测；其它浏览器取决于对 CSP `sandbox` 的支持）；其它文本类型按 `text/plain` 显示。文档里的相对路径样式/图片/链接会按文件流地址而不是原文件目录解析，带外部资源的 HTML/SVG 在新窗口里会缺资源，只适合单文件静态查看。需要脚本交互或取回文件时用下载按钮。

**可读范围**：文件经宿主的 `workspaceFiles` / `fs` 读取，只要求路径是普通文件。绝对路径可用，而且**不限于会话工作区**——登录后的远程用户能读到 DSH 主机上 fs 后端可读的任意普通文件（宿主 `workspaceFiles` 的读取接口本身就允许工作区外的路径）。这与宿主自己的预览读取口径一致；也意味着这个入口的密码约等于该用户文件系统的访问凭证。

### 验证

1. 在 DSH 桌面端打开 **设置 → 远程访问**，设好访问密码并打开服务开关；用另一个浏览器（或同一浏览器的隐身窗口）打开状态行里的地址并登录。
2. 在远程页面右侧预览面板打开一个浏览器能显示的文件（如 `.png`、`.pdf`、`.md`、`.mp4`）：预览工具栏应出现两枚按钮——「新窗口打开」在左、「下载文件」在右，悬停显示对应提示。
3. 点「新窗口打开」：浏览器新标签页或新窗口打开 `/remote-web-ui/file?session=…&path=…`，图片/PDF/视频/文本正常显示，地址栏不带 `download=1`；HTML/SVG 显示静态内容且不执行脚本。
4. 点「下载文件」：浏览器保存文件，响应头为 `content-disposition: attachment`。
5. 打开 `.zip`、`.docx` 等浏览器不能直接显示的文件：只有「下载文件」，没有「新窗口打开」。在 DSH 桌面窗口或直接访问 DSH 回环地址的页面里，两枚按钮都不出现。
6. 失败取证：新窗口显示 `unauthorized` 说明插件会话已过期或未登录；显示 `file not readable` 说明路径被宿主拒绝（看 `$DSH_HOME/remote-web-ui.log` 的 `file stream:` 行）；按钮没出现先确认当前页面地址是插件监听端口，而不是 DSH 回环端口。

### 关于「文件大小上限」

宿主预览有一条整文件读取上限 `workspaceFiles.maxFileBytes`（默认 32 MiB），超过时预览会提示超过上限、无法读取。它是**可配置的**：在 profile 的 `cordis.patch.yml` 里覆盖那一行：

```yaml
- id: workspace-files
  config:
    maxFileBytes: 536870912   # 512 MiB
```

profile patch 按行 id 整份替换目标行的 `config`，不是逐键合并：这一行默认没有其它配置项，直接覆盖即可；如果你已经给它配过别的键，记得一并写回。这个上限管的是「把整份文件读进内存」，调大只是抬高内存与传输门槛（页面要缓冲整份字节才能渲染）。

视频/音频播放与下载走插件的流式通道，不经过这个上限，几 GB 的文件也能流式播放或下载（能否播放仍取决于浏览器解码），通常不需要改它。

## 接到外网

插件不关心谁来转发，只要把请求送到监听地址。默认是 `http://127.0.0.1:39321`。

通用要求：

- 隧道/反向代理指向设置页里显示的监听地址。如果改过监听地址，确认 `127.0.0.1` 仍在监听列表里，否则本机回环指不到。
- 外部入口挂在**域名根**（`https://dsh.example.com/`），不要挂子路径：插件不改写路径前缀。
- TLS 在隧道/反向代理侧终止；插件只监听明文 HTTP。
- 不要把监听地址改成 `0.0.0.0` 后直接对公网开放。

### Cloudflare Tunnel

适合有域名、想让 Cloudflare 终结 TLS 的情况。

1. 安装 `cloudflared`（Windows 可用 `winget install --id Cloudflare.cloudflared`）。
2. 登录并授权域名：`cloudflared tunnel login`。
3. 创建 tunnel：`cloudflared tunnel create dsh`。
4. 在 `%USERPROFILE%\.cloudflared\config.yml` 写入口配置（`<tunnel-id>` 用上一步输出的 id）：

   ```yaml
   tunnel: <tunnel-id>
   credentials-file: C:\Users\<你>\.cloudflared\<tunnel-id>.json
   ingress:
     - hostname: dsh.example.com
       service: http://127.0.0.1:39321
     - service: http_status:404
   ```

5. 绑定 DNS：`cloudflared tunnel route dns dsh dsh.example.com`。
6. 前台试跑：`cloudflared tunnel run dsh`；确认可用后，用 `cloudflared service install` 做成系统服务。
7. 打开 `https://dsh.example.com`，应看到插件的登录页。

临时验证可以不走域名：`cloudflared tunnel --url http://127.0.0.1:39321` 会生成一个 `trycloudflare.com` 随机域名，不需要域名和账号；只适合短时间验证，不要长期用。

Cloudflare 只加密到边缘，`cloudflared` 到 `127.0.0.1:39321` 这一段是本机明文回环。插件只认自己的密码，不校验 Cloudflare Access 头；需要额外一层访问控制时，在 Cloudflare Zero Trust 里配 Access，它会在请求到达插件之前拦截。

### frp

frpc 配置片段（还需 `[common]` 里的 `server_addr` / `server_port`）：

```ini
[dsh]
type = http
local_port = 39321
custom_domains = dsh.example.com
```

TLS 可以在 frps 侧终止，也可以在前面再套一层 Nginx/Caddy。

## 限制

- 桌面端退出、更新或重启，外部入口立即断开——它就是同一个 DSH 主机进程。
- 同一时间只有一个全局密码，没有多用户/多角色。
- 设置 API 与文件流由插件就地处理（`/remote-web-ui/api`、`/remote-web-ui/file`），不转发给上游 DSH；其余路径按普通请求代理。
- 文件流只处理单段 `Range`；多段或无法解析的 `Range` 会按整文件流式回，不做分段；越界范围回 `416`。
- 文件流依赖宿主的 `workspaceFiles`、`fs` 与 `sandboxPolicy`；缺失时该路由回 `404`，诊断日志会点名缺了哪个。
- 视频/音频能否播放取决于浏览器支持的编码（例如常见浏览器不解 mkv 的部分编码，也不解 wmv/flv）；远程入口播放失败时用预览工具栏的下载按钮取回文件。
- 新窗口打开只对浏览器能直接显示的类型出现；HTML/SVG 以沙箱静态渲染，不执行脚本。压缩包、Office 文档、可执行文件等用预览工具栏的下载按钮取回。
- 插件不管理隧道进程、证书与 DNS；公网可达性取决于你的隧道/端口映射与防火墙，插件不做网络探测。

## 诊断

- 日志写在 `$DSH_HOME/remote-web-ui.log`（默认 Windows 为 `%USERPROFILE%\.dsh\remote-web-ui.log`）；DSH 主机的 stdout 归 Electron，看不到。
- 正常启动会看到 `apply entered`、`services resolved`、`start requested`、`binding http://…`、`listening on http://…`；其中还有一行 `file stream: deps …` 报告文件服务是否可用。
- 看到 `binding` 没有 `listening` 说明端口绑定失败，下一行是错误原文。开关关闭时是 `disabled: not listening`（默认状态，不是故障）。

## 开发

```bash
pnpm install
pnpm build      # tsc → tsdown，产出 lib/index.js、lib/client.js、lib/types
pnpm test       # 默认层（门禁 + 核心快测）：apply / patch / shared-vendored + 核心快测（auth / state / shared / login-page；门禁读 lib/，先 build）
pnpm run test:auth / test:server / test:files / test:pick / test:state  # 模块层：直读 src/，改哪个模块跑哪个
pnpm run test:all  # 全量 tests/**（发版前）
pnpm typecheck  # tsc --noEmit
```

改 DSH 主机侧代码后，在插件页把本插件关→开（或重启桌面端）才会装载新产物；前端产物（client bundle）由桌面自带的热更新（HMR）在 build 后重挂。改了 `cordis.patch.yml` 后必须重启宿主或重新装载本插件。

## 许可

MIT。仓库：<https://github.com/majia007/dsh-remote-web-ui>
