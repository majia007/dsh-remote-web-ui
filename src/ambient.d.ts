/**
 * Host 与 Client 两半消费到的宿主包最小类型面。
 *
 * 这些包不在本仓库 node_modules 里（运行期由宿主进程 / module-table 供给），
 * 所以裸名对 tsc 不可解析；此处只声明实际用到的成员。宿主升级后按 checkout 复核。
 */

declare module '@deepseek-ai/cordis' {
  export type Disposable<T = any> = () => T

  /** Host 侧 HTTP 载体（packages/host/webserver/src/index.ts 的消费面）。 */
  export interface WebServerLike {
    /** 实际监听端口（listen 之后才有值）。 */
    readonly port: number
    readonly protocol: 'http:' | 'https:'
    register(route: {
      kind: 'exact' | 'prefix'
      path: string
      handler: (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) => void | Promise<void>
    }): () => void
  }

  /** Host 侧 connection 服务（packages/client/connection/src/rpc-host.ts 的消费面）。 */
  export interface ConnectionLike {
    /**
     * 请求准入：rc.1 起返回 `{ peer }` 或 `{ rejection }`（master 把拒绝码扩到 503
     * 并删除 `requestRejection`），统一走它兼容两代宿主。
     */
    admit?(request: { readonly headers: import('node:http').IncomingMessage['headers'] }): {
      readonly peer?: unknown
      readonly rejection?: 401 | 403 | 503
    }
    /** rc.5 及更早构建的等价入口；新宿主已删除，仅作兜底。 */
    requestRejection?(request: { readonly headers: import('node:http').IncomingMessage['headers'] }): 401 | 403 | undefined
    /**
     * 给应用 URL 附上本进程启动令牌（≤0.2.2）。
     *
     * 0.3.0 删除；令牌入口改由 Token Provider 通过 `webserver/entry-url` 贡献，调用点必须
     * 按“方法在不在”分支，不能直接调用。
     */
    authenticatedUrl?(baseUrl: string): string
  }

  /** 会话工作区作用域（packages/api/workspace-files/src/scope-auth.ts 的 WorkspaceFileScope）。 */
  export type WorkspaceFileHostLike =
    | { readonly kind: 'local' }
    | { readonly kind: 'exec-host'; readonly id: string }

  export interface WorkspaceRootBindingLike {
    readonly host: WorkspaceFileHostLike
    readonly rootDir: string
  }

  export interface WorkspaceScopeLike {
    readonly sessionId: string
    readonly roots: readonly WorkspaceRootBindingLike[]
  }

  /** 文件位置坐标（packages/api/workspace-files/src/types.ts 的 WorkspaceLocation）。 */
  export interface WorkspaceLocationLike {
    readonly hostId?: string
    readonly path: string
  }

  /** 一次工作区文件 stat 的结果（只取本插件用到的字段）。 */
  export interface WorkspaceFileStatLike {
    /** 后端执行世界里的绝对路径。 */
    readonly absolutePath: string
    readonly version: string
    /** 普通文件大小；非普通文件缺省。 */
    readonly bytes?: number
  }

  /**
   * `workspaceFiles` 服务的消费面（packages/api/workspace-files/src/index.ts）。
   *
   * ⚠️ 插件上下文里拿到的是 **Remote 方法面**：`@Remote` 的 `stat` / `readBytes`
   * 在，普通实例方法 `scopeOf` 被剥掉（真机日志：`scopeOf:undefined stat:function`）。
   * 所以作用域由本插件自己拼（`sessions.get` + `sandboxPolicy.resolve`）。
   * 读取仍走 `fs.readByteRange`：这条服务没有流式入口，整文件读取受宿主
   * `maxFileBytes` 上限，下载/播放不能用它。
   */
  export interface WorkspaceFilesLike {
    stat(scope: WorkspaceScopeLike, location: WorkspaceLocationLike, signal: AbortSignal): Promise<WorkspaceFileStatLike>
  }

  /** 后端文件句柄（packages/fs/fs/src/types.ts 的 FsTarget）。 */
  export interface FsTargetLike {
    readonly targetKey: unknown
    readonly displayPath: string
  }

  /** 文件元数据（packages/fs/fs/src/types.ts 的 FsInfo）。 */
  export interface FsInfoLike {
    readonly type: string
    readonly size?: number
    readonly version?: string
  }

  /** `fs` 服务的消费面（packages/fs/fs/src/index.ts）。 */
  export interface FsLike {
    resolve(path: string, options?: { cwd?: string; signal?: AbortSignal }): Promise<FsTargetLike>
    stat(target: FsTargetLike, signal?: AbortSignal): Promise<FsInfoLike | undefined>
    readByteRange(target: FsTargetLike, range: { offset: number; length: number }, signal?: AbortSignal): Promise<Uint8Array>
  }

  /** 文档渲染器定义（packages/client/ui-sidebar-documentpreview 的公开面）。 */
  export interface DocumentPreviewDefinitionLike {
    readonly id: string
    readonly extensions: readonly string[]
    readonly binaryExtensions?: readonly string[]
    readonly priority?: 'builtin' | 'extension'
    readonly title: () => string
    readonly loading: 'text-pages' | 'bytes-complete' | 'renderer'
    readonly wrap?: boolean
  }

  /** `documentPreviews` 服务（宿主 client 半边 `ctx.reflect.provide` 提供）。 */
  export interface DocumentPreviewsLike {
    register(definition: DocumentPreviewDefinitionLike): () => void
  }

  export interface Context {
    effect(execute: () => Disposable | Iterable<Disposable> | void, label?: string): Disposable
    get(name: string): unknown
    /** 触发宿主事件（`webserver/entry-url(baseUrl, entries)` 用来收集令牌入口）。 */
    emit(thisArg: unknown, event: string, ...args: unknown[]): void
    inject(names: readonly string[], callback: (scoped: this) => void): Disposable
    slots: import('@deepseek-ai/dsh-client-ui-slots').SlotRegistry
    locale: import('@deepseek-ai/dsh-client-locale/client').LocaleRuntime
    webServer: WebServerLike
    connection: ConnectionLike
    /** 只有页面里有宿主文档预览插件时才提供。 */
    documentPreviews?: DocumentPreviewsLike
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  export type SlotLabel = string | (() => string)

  /** 本包用到的槽位注册表面。 */
  export interface SlotRegistry {
    register(options: {
      name: string
      id?: string
      /** keyed 槽的条目键（文档预览按实现 id 分派）。 */
      key?: string
      order?: number
      label?: SlotLabel
      locale?: string
      inject?: () => Record<string, unknown>
    }, component: unknown): () => void
    inject(key: string, callback: () => (() => void) | Iterable<() => void>): () => void
  }
}

declare module '@deepseek-ai/dsh-client-locale/client' {
  export type LocaleDict = Record<string, string>

  export interface LocaleRuntime {
    register(namespace: string, dicts: Record<string, LocaleDict>): () => void
    bind(namespace: string): (key: string, params?: Record<string, unknown>) => string
  }
}
