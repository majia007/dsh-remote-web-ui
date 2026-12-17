/**
 * Remote access plugin, browser half.
 *
 * Surfaces:
 * - the Web Settings page (`settings.section`) reading the Host settings API;
 * - video/audio document previews (`documentPreviews`), registered on every page;
 * - on the plugin's own remote entry only: the preview toolbar's new-window and
 *   download controls;
 * - a desktop-client-only quick entry that opens the Windows folder chooser,
 *   creates the picked directory as a Workspace, and switches to it.
 *
 * The quick entry renders only inside the DSH desktop client: the chooser runs
 * on the Host display, so a remote browser (or a plain browser on this
 * machine) must not offer it. The desktop client serves its page from the
 * custom `dsh-app://` scheme, while every browser (remote entry or local) is
 * http/https — the page's own protocol is the exact signal.
 */
// 共享字号变量块(生成文件,勿手改):三张样式表的 --dsrw-fs-* 由它提供(注入序见 preset 的 CSS_SHEET_ORDER)。
import './tokens.module.css'
import type { Context, DocumentPreviewsLike } from '@deepseek-ai/cordis'
import { API_PREFIX, AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from '../shared.ts'
import { CreateWorkspaceEntry } from './CreateWorkspace.tsx'
import { DownloadAction } from './DownloadAction.tsx'
import { MediaPreview } from './MediaPreview.tsx'
import { OpenInWindowAction } from './OpenInWindowAction.tsx'
import { RemoteAccessNavIcon } from './SectionIcon.tsx'
import { createApi, RemoteAccessSection } from './SettingsTab.tsx'
import { en, LOCALE_NS, zh } from './locales.ts'

/**
 * Services `apply` touches. Cordis gates property access on this list, and a
 * missing export fails activation — which, on the desktop shell, rewrites the
 * profile (see the package AGENTS.md).
 */
export const inject = ['slots', 'locale']

/** The Workspace Controller's create face (only `create` is needed here). */
interface WorkspaceCreateApi {
  create(input: { path: string }): Promise<{ workspaceId: string }>
}

/** The ui-workspace navigation face used to switch after creating. */
interface UiWorkspaceApi {
  startSession(workspaceId: string, options?: { clearPreviousDraft?: boolean }): void
}

/** Whether this page runs inside the DSH desktop client (Electron renderer). */
function inDesktopClient(): boolean {
  // 桌面客户端把页面装在自己的自定义协议下（`dsh-app://app/`，见
  // apps/desktop/src/main.ts 的 protocol.handle），普通浏览器——包括远程
  // 入口和本机浏览器——都是 http/https。协议是页面自己就能读到的精确信号。
  return globalThis.location?.protocol === 'dsh-app:'
}

/**
 * Register the dictionaries, the settings section, and (desktop client only)
 * the quick workspace entry.
 * @param ctx - browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, { zh, en }), 'remote-web-ui: dictionaries')

  const t = ctx.locale.bind(LOCALE_NS)
  // Stable references: the page's load effect depends on `load`, so an API
  // object rebuilt per render would re-request on every keystroke.
  const api = createApi()

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'remote-web-ui',
    order: 80,
    label: () => t('nav'),
    inject: () => ({ t, ...api }),
  }, RemoteAccessSection))

  // 导航行图标：不注册就落回宿主的设置齿轮（和「设置」本身同一个字形），
  // id 必须与上面的 section id 一致，否则宿主永远不渲染。
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'remote-web-ui',
  }, RemoteAccessNavIcon))

  // 视频/音频预览：桌面壳与浏览器都注册。数据源是插件自己的流路由（分块
  // Range），所以既不受宿主整文件读取上限约束，也不把媒体整份读进内存。
  // 桌面壳的根相对路径会被转发到 Host（实测 <video> 能加载元数据：时长 5.04s）。
  applyMediaPreview(ctx, t)

  if (!inDesktopClient()) {
    // 新窗口打开与下载入口只给插件的公开入口：那是唯一缺「把文件拿到手 / 用浏览器
    // 打开」这条路的地方。本机桌面与本机浏览器都有宿主的打开方式，不加这两枚按钮。
    // 探测是异步的：插件可能在这期间卸载，卸载后不能再往已失效的 ctx 上注册槽位。
    let disposed = false
    ctx.effect(() => () => { disposed = true }, 'remote-web-ui: file actions probe')
    void detectRemoteEntry().then((remote) => {
      if (remote && !disposed) applyFileActions(ctx, t)
    })
    return
  }
  // 桌面客户端专用：系统目录框开在 Host 屏幕上。workspaces / uiWorkspace
  // 由 ui-workspace 的 client 半边提供服务，到达顺序不保证，所以用
  // ctx.inject 等待而不是直接 ctx.get。
  ctx.inject(['workspaces', 'uiWorkspace'], (scoped) => {
    const workspaces = scoped.get('workspaces') as WorkspaceCreateApi | undefined
    const uiWorkspace = scoped.get('uiWorkspace') as UiWorkspaceApi | undefined
    if (workspaces === undefined) return

    const pick = async (): Promise<void> => {
      const response = await fetch(`${API_PREFIX}/pick-directory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      const payload = await response.json().catch(() => ({})) as {
        ok?: unknown
        path?: unknown
        error?: unknown
      }
      if (!response.ok || payload.ok !== true) {
        throw new Error(typeof payload.error === 'string' ? payload.error : `HTTP ${String(response.status)}`)
      }
      // 取消：系统框返回空，什么也不做。
      if (typeof payload.path !== 'string' || payload.path === '') return
      const workspace = await workspaces.create({ path: payload.path })
      uiWorkspace?.startSession?.(workspace.workspaceId, { clearPreviousDraft: false })
    }
    // 主会话工作区行：紧贴工作区 chip（order 0 排在 heroOptions 内最前；
    // 侧栏工作区标题行的右侧是宿主 WorkspaceBrowser 的内部按钮组，没有
    // 插件槽，所以侧栏不放入口）。位置由 CreateWorkspace.module.css 的
    // hero 行规则配合（把 heroOptions 拉回左侧、模式选择器排到后面）。
    scoped.slots.inject('conversation.hero.options', () => scoped.slots.register({
      name: 'conversation.hero.options',
      id: 'remote-web-ui-create',
      order: 0,
      label: () => t('createLabel'),
      inject: () => ({ t, pick }),
    }, CreateWorkspaceEntry))
  })
}

/** The media body's implementation id: the definition id and its keyed slot entry key. */
const MEDIA_BODY_ID = '@jia-tools/dsh-remote-web-ui/media'

/**
 * Video and audio previews, registered on every page including the desktop shell.
 *
 * A `documentPreviews` implementation for the suffixes the host preview refuses:
 * external implementations outrank built-ins, and a matching implementation also
 * retires the host's `unviewable` empty state for those suffixes, so the player
 * replaces that dead end instead of sitting beside it.
 *
 * `loading: 'renderer'` is what keeps the host out of the read. A body that owns
 * its source can point a media element at the streaming route, where the host's
 * complete-byte read would cap the file and buffer it whole — which is also why
 * this needs no `maxFileBytes` change to play a file of any size.
 *
 * `documentPreviews` arrives late (the host's preview plugin provides it), so
 * the implementation waits for it with `ctx.inject` rather than listing it in
 * the entry's own `inject`: a service that never arrives must not fail
 * activation, which on the desktop shell rewrites the profile.
 * @param ctx - client plugin context.
 * @param t - namespace-bound translate.
 */
function applyMediaPreview(
  ctx: Context,
  t: (key: string, params?: Record<string, unknown>) => string,
): void {
  ctx.inject(['documentPreviews'], (scoped) => {
    const previews = scoped.get('documentPreviews') as DocumentPreviewsLike | undefined
    if (previews === undefined) return
    const extensions = [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]
    scoped.effect(() => previews.register({
      id: MEDIA_BODY_ID,
      extensions,
      // These bytes are never readable text, so the plain-text fallback is not
      // offered: declaring them binary drops it from the viewer choices.
      binaryExtensions: extensions,
      priority: 'extension',
      title: () => t('mediaTitle'),
      loading: 'renderer',
      wrap: false,
    }), 'remote-web-ui: media previews')
    scoped.slots.inject('sidebar.right.tab.document', () => scoped.slots.register({
      name: 'sidebar.right.tab.document',
      key: MEDIA_BODY_ID,
      locale: LOCALE_NS,
      inject: () => ({ t }),
    }, MediaPreview))
  })
}

/**
 * The file controls in the preview's toolbar, on the plugin's own entry only:
 * open in a new window first, then download.
 *
 * The toolbar is rendered for every file the preview opens — including one it
 * cannot render — so the download control covers archives, executables,
 * oversized documents, and media alike, while the new-window control shows for
 * types the browser can display (the component hides itself for save-only
 * files). Both stay off the desktop shell and off the host's own loopback page:
 * those already have the host's exits.
 * @param ctx - client plugin context.
 * @param t - namespace-bound translate.
 */
function applyFileActions(
  ctx: Context,
  t: (key: string, params?: Record<string, unknown>) => string,
): void {
  // 同一 list 槽内同 order 保持注册顺序：新窗口打开排在下载左侧。
  ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: 'remote-web-ui-open-window',
    locale: LOCALE_NS,
    inject: () => ({ t }),
  }, OpenInWindowAction))
  ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
    name: 'sidebar.right.tab.document.actions',
    id: 'remote-web-ui-download',
    locale: LOCALE_NS,
    inject: () => ({ t }),
  }, DownloadAction))
}

/**
 * Whether this page came from the plugin's own listener.
 *
 * The same `/state` route is mounted twice, and only the listener mount answers
 * `entry: 'remote'` — a page loaded from the host's loopback port can tell the
 * two apart with nothing but a same-origin request. A failed probe means "not
 * the remote entry": the file controls are an addition, never the reason a page
 * stops working.
 * @returns true when this page is served by the plugin entry.
 */
async function detectRemoteEntry(): Promise<boolean> {
  try {
    const response = await fetch(`${API_PREFIX}/state`, { cache: 'no-store', credentials: 'same-origin' })
    if (!response.ok) return false
    const body = await response.json() as { entry?: unknown }
    return body.entry === 'remote'
  } catch {
    return false
  }
}
