/**
 * Remote access plugin, Host half.
 *
 * Owns one independent HTTP listener in front of the local DSH Web UI. The
 * listener has its own password login; the DSH Host keeps its normal loopback
 * bind and its normal browser authentication, which this plugin mints and
 * replays internally. No `trustedHosts`, no `--public-url`, no assumption
 * about what forwards to the port (frp, cloudflared, a router rule).
 *
 * The settings API is mounted twice with different admission: on the DSH Host
 * listener behind the connection fence (desktop shell), and on this plugin's
 * own listener behind the plugin session (a remote browser configuring the
 * plugin it is using).
 */
import type { Context } from '@deepseek-ai/cordis'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { API_PREFIX, handleApi, writeJson } from './host/api.ts'
import { connectionRejection, prepareFence } from './host/connection-fence.ts'
import { installBrowseDirectoryPicker } from './host/directory-picker.ts'
import { handleFileRequest, type FileSource } from './host/file-route.ts'
import { RemoteAccessServer } from './host/server.ts'
import { FILE_PREFIX } from './shared.ts'

/** 拒绝状态到响应体错误码的映射。 */
function rejectionLabel(rejection: number): string {
  if (rejection === 401) return 'unauthorized'
  if (rejection === 503) return 'unavailable'
  return 'forbidden'
}

/** Diagnostic sink: Host stdout is owned by Electron, so a file is the only observable channel. */
function log(message: string): void {
  console.warn(`[remote-web-ui] ${message}`)
  try {
    const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
    appendFileSync(join(home, 'remote-web-ui.log'), `${new Date().toISOString()} ${message}\n`)
  } catch {
    // Diagnostics must never break the listener.
  }
}

/**
 * Start the listener and expose the loopback-only settings API.
 * @param ctx - Host context carrying `webServer` and `connection`.
 */
export function apply(ctx: Context): void {
  log('apply entered')
  ctx.inject(['webServer', 'connection'], (scoped) => {
    log('services resolved')
    // 预热准入子作用域:0.3.0 的 admit() 读嵌套服务 connection.authentication,注入回调是
    // 异步的,不预热时第一条请求会落到回环回退。旧宿主没有该服务时是无操作。
    prepareFence(scoped)
    // 文件流依赖的可用性：宿主服务名或方法面随版本变化时，这行日志是远程
    // 播放/下载失效的唯一现场证据（Host stdout 归 Electron，看不到）。
    // 只点缺失项，不打印形状——排障看「哪个方法没了」就够。
    const available = (value: unknown, keys: readonly string[]): string => {
      if (value === undefined) return 'missing'
      const record = value as Record<string, unknown>
      const absent = keys.filter(key => typeof record[key] === 'undefined')
      return absent.length === 0 ? 'ok' : `missing:${absent.join(',')}`
    }
    log(`file stream: deps workspaceFiles ${available(scoped.get('workspaceFiles'), ['stat'])}`
      + ` | fs ${available(scoped.get('fs'), ['resolve', 'stat', 'readByteRange'])}`
      + ` | sessions ${available(scoped.get('sessions'), ['get'])}`
      + ` | sandboxPolicy ${available(scoped.get('sandboxPolicy'), ['resolve'])}`)
    /**
     * Resolve a Session's workspace root the way the host's own file scope does.
     *
     * `scopeOf` is a plain instance method and the service this plugin sees only
     * carries the `@Remote` half (`stat` is there, `scopeOf` is not —真机日志
     * `scopeOf:undefined stat:function`), so the scope is built here: a live
     * Session resolves through the sandbox policy, anything else falls back to
     * the deployment root. A wrong root can only produce a 404, never a write.
     */
    const workspaceRootOf = (sessionId: string): string | undefined => {
      const sessions = scoped.get('sessions') as { get(id: string): unknown } | undefined
      const policy = scoped.get('sandboxPolicy') as
        { resolve(input: { session: unknown }): { workspaceRoot: string }; workspaceRoot: string } | undefined
      if (policy === undefined) return undefined
      const live = sessions?.get(sessionId)
      if (live !== undefined) return policy.resolve({ session: live }).workspaceRoot
      return policy.workspaceRoot
    }
    // 文件读取依赖宿主的 workspaceFiles / fs 两个服务。它们不写进上面的
    // inject 名单：本插件的设置页与监听器不能因为某个文件服务缺失就整体
    // 失效，所以这里惰性取，取不到时下载路由回 404（日志点名原因）。
    const openFile = async (sessionId: string, path: string, signal: AbortSignal): Promise<FileSource | undefined> => {
      const workspaceFiles = scoped.get('workspaceFiles') as import('@deepseek-ai/cordis').WorkspaceFilesLike | undefined
      const fs = scoped.get('fs') as import('@deepseek-ai/cordis').FsLike | undefined
      if (workspaceFiles === undefined || fs === undefined) {
        log('file stream: host workspaceFiles/fs services are not available')
        return undefined
      }
      const workspaceRoot = workspaceRootOf(sessionId)
      if (workspaceRoot === undefined) {
        log(`file stream: no workspace root for session ${sessionId}`)
        return undefined
      }
      try {
        // The workspace stat is the gate: it resolves the path (absolute or
        // workspace-relative) and refuses anything that is not a regular file.
        const stat = await workspaceFiles.stat({ sessionId, workspaceRoot }, path, signal)
        const target = await fs.resolve(stat.absolutePath, { signal })
        const info = await fs.stat(target, signal)
        const size = info?.size ?? stat.bytes
        if (info === undefined || info.type !== 'file' || size === undefined) return undefined
        return {
          size,
          read: (offset, length, readSignal) => fs.readByteRange(target, { offset, length }, readSignal),
        }
      } catch (error) {
        log(`file stream: ${path}: ${error instanceof Error ? error.message : String(error)}`)
        return undefined
      }
    }
    const files = async (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): Promise<void> => {
      await handleFileRequest({ open: openFile, log }, request, response)
    }

    /**
     * 取一个能给上游换到浏览器 cookie 的入口 URL。
     *
     * ≤0.2.2 由 `connection.authenticatedUrl()` 直接给带启动令牌的地址；0.3.0 删掉了它，
     * 令牌入口改由 Token Provider 通过 `webserver/entry-url` 同步贡献（官方
     * `remote-connection` 的 `tokenLoginUrl` 是同一手法）。两条路径都返回可直接 fetch 的
     * URL，server 侧照旧抓 `set-cookie`。
     */
    const connectUrl = (port: number): string => {
      const base = `http://127.0.0.1:${String(port)}/`
      const legacy = (scoped.connection as { authenticatedUrl?: (value: string) => string }).authenticatedUrl
      if (typeof legacy === 'function') return legacy.call(scoped.connection, base)
      const root = new URL(base)
      const entries: Array<{ url?: unknown }> = []
      try {
        scoped.emit(scoped.webServer, 'webserver/entry-url', base, entries)
      } catch (error) {
        log(`entry url: ${error instanceof Error ? error.message : String(error)}`)
      }
      const entry = entries.find((candidate) => {
        if (typeof candidate.url !== 'string') return false
        try {
          const url = new URL(candidate.url)
          return url.origin === root.origin && url.pathname === root.pathname
            && url.searchParams.getAll('token').length === 1 && Boolean(url.searchParams.get('token'))
        } catch {
          return false
        }
      })
      if (typeof entry?.url !== 'string') {
        log('entry url: no signed token entry; the upstream cookie cannot be minted')
        return base
      }
      return entry.url
    }

    const server = new RemoteAccessServer({
      internalPort: () => scoped.webServer.port,
      authenticatedUrl: port => connectUrl(port),
      files,
      log,
    })

    // A bind failure is recorded on the server, never thrown at the Host: the
    // DSH window must keep working even when the configured port is taken.
    void server.start()

    scoped.effect(() => scoped.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (request, response) => {
        void (async () => {
          // 宿主 webServer 的默认路由认证不替代这条语义判断：每条插件路由仍自己过准入。
          const rejection = connectionRejection(scoped, request, (service, error) => {
            log(`${service}: ${error instanceof Error ? error.message : String(error)}`)
          }, 401)
          if (rejection !== undefined) {
            writeJson(response, rejection, { error: rejectionLabel(rejection) })
            return
          }
          await handleApi(server, request, response, { nativePick: true, entry: 'host' })
        })()
      },
    }), 'remote-web-ui: settings API')

    // 同一条文件流也挂在本机 DSH 的 webServer 上：本机浏览器打开的页面
    // 用同一份相对路径播放/下载，不需要区分「这段代码跑在哪个入口」。
    // 远程入口那一份在监听器里（插件会话认证），这里过 connection 栅栏。
    scoped.effect(() => scoped.webServer.register({
      kind: 'prefix',
      path: FILE_PREFIX,
      handler: (request, response) => {
        void (async () => {
          const rejection = connectionRejection(scoped, request, (service, error) => {
            log(`${service}: ${error instanceof Error ? error.message : String(error)}`)
          }, 401)
          if (rejection !== undefined) {
            writeJson(response, rejection, { error: rejectionLabel(rejection) })
            return
          }
          await files(request, response)
        })()
      },
    }), 'remote-web-ui: file stream')

    scoped.effect(() => () => { void server.stop() }, 'remote-web-ui: listener')

    // 目录选择器：宿主在桌面部署里固定用 native（对话框只在 Host 屏幕上），
    // 远端浏览器无法使用；换成 browse 交互（页面内浏览 Host 目录）。
    // 失败只记日志：装不上目录选择器不该拖垮远程入口本身。
    scoped.effect(() => {
      let disposed = false
      let cleanup: (() => Promise<void>) | undefined
      void (async () => {
        try {
          const unmount = await installBrowseDirectoryPicker(scoped)
          if (disposed) {
            await unmount()
            return
          }
          cleanup = unmount
        } catch (error) {
          log(`directory picker: ${error instanceof Error ? error.message : String(error)}`)
        }
      })()
      return () => {
        disposed = true
        void cleanup?.()
      }
    }, 'remote-web-ui: directory picker')
  })
}
