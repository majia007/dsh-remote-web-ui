/**
 * Host 与 client 两半共享的常量与纯函数（无 node 依赖，client bundle 可内联）。
 */

/** Path prefix of this plugin's settings API on both mounts. */
export const API_PREFIX = '/remote-web-ui/api'

/** Path prefix of this plugin's file stream on both mounts. */
export const FILE_PREFIX = '/remote-web-ui/file'

/**
 * Video suffixes this plugin can stream to a browser `<video>`.
 *
 * These are exactly the suffixes the host preview refuses to render
 * (`sidebar-documentpreview`'s `unviewable.ts`): registering a body for them
 * replaces that empty state on a browser page.
 */
export const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'flv', 'wmv', 'ogv'] as const

/** Audio suffixes this plugin can stream to a browser `<audio>`. */
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma', 'opus'] as const

/** Content types a browser can play inline; everything else downloads as bytes. */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wma: 'audio/x-ms-wma',
  opus: 'audio/ogg',
}

/**
 * The file's final suffix, lower-cased.
 * @param path - decoded path or bare filename.
 * @returns the suffix without its dot, or an empty string.
 */
export function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/**
 * Which media body, if any, renders a file inline in a browser.
 * @param path - decoded path or bare filename.
 * @returns `video`, `audio`, or undefined for everything else.
 */
export function mediaKindOf(path: string): 'video' | 'audio' | undefined {
  const extension = extensionOf(path)
  if ((VIDEO_EXTENSIONS as readonly string[]).includes(extension)) return 'video'
  if ((AUDIO_EXTENSIONS as readonly string[]).includes(extension)) return 'audio'
  return undefined
}

/**
 * Content type for a streamed file.
 * @param path - decoded path or bare filename.
 * @returns the mapped type, or `application/octet-stream` for everything unmapped.
 */
export function mimeTypeOf(path: string): string {
  return MIME_BY_EXTENSION[extensionOf(path)] ?? 'application/octet-stream'
}

/** One file stream request as the client half writes it. */
export interface FileRouteQuery {
  /** Session whose workspace resolves the path. */
  readonly sessionId: string
  /** Absolute or workspace-relative path (the address grammar's decoded form). */
  readonly path: string
  /** Save instead of playing inline. */
  readonly download?: boolean
}

/**
 * Build the same-origin stream URL for one file.
 *
 * The path stays a decoded string and travels as a query parameter: the route
 * decodes it once with `URLSearchParams`, so a filename carrying `&`, `#` or a
 * space survives without a second encoding round.
 * @param query - session, path and disposition.
 * @returns a root-relative URL valid on both mounts.
 */
export function fileRouteUrl(query: FileRouteQuery): string {
  const params = new URLSearchParams({ session: query.sessionId, path: query.path })
  if (query.download === true) params.set('download', '1')
  return `${FILE_PREFIX}?${params.toString()}`
}

/**
 * Read a `dsh-resource://file/session/…` address into the session and decoded path.
 *
 * A local copy of the host's `parseFileAddress` session branch: the host
 * package is not resolvable from this plugin at runtime, and the address is the
 * only identity the preview hands a body.
 * @param address - candidate resource address.
 * @returns the parts, or undefined when the address is not a session file address.
 */
export function parseSessionFileAddress(address: string): { sessionId: string; path: string } | undefined {
  const prefix = 'dsh-resource://file/'
  if (!address.startsWith(prefix)) return undefined
  const end = address.search(/[?#]/)
  const [scope, ...rest] = address.slice(prefix.length, end === -1 ? undefined : end).split('/')
  if (scope !== 'session') return undefined
  const [id, ...segments] = rest
  if (id === undefined || id === '' || segments.length === 0) return undefined
  try {
    return { sessionId: decodeURIComponent(id), path: segments.map(decodeURIComponent).join('/') }
  } catch {
    // A malformed escape is not an address.
    return undefined
  }
}

/**
 * The last path segment of a decoded path, for the download filename.
 * @param path - absolute or relative path using either separator.
 * @returns the final segment, or the whole input when it has none.
 */
export function baseNameOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  return name === '' ? path : name
}
