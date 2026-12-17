/**
 * The file stream behind the remote entry, and the reason it exists.
 *
 * The host preview reads a document through one capped Remote call
 * (`workspaceFiles.readBytes`, whose full-file cap is the host's own
 * `maxFileBytes`), and its renderer contract only ever carries complete bytes.
 * Neither survives a video: a browser wants a seekable URL, and a 2 GB file
 * does not fit one buffer. This route hands the browser a URL instead — the
 * bytes stay on the host, one window at a time, and `Range` is answered so
 * `<video>`/`<audio>` can seek.
 *
 * The same URL also backs the preview toolbar's download and new-window
 * controls: `download=1` switches the disposition, while a plain request is
 * rendered inline by the browser (with a sandboxing CSP for active document
 * types — see `inlineSandboxCspOf`).
 *
 * Admission is deliberately NOT this module's business: the plugin listener
 * checks its own session before calling in, and the host mount walks the
 * connection fence. Both are already authenticated callers, which is why the
 * only gate left here is the workspace resolver (`open`).
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { baseNameOf, inlineSandboxCspOf, mimeTypeOf } from '../shared.ts'

/** Largest window read per iteration; one request holds at most this much memory. */
const CHUNK_BYTES = 2 * 1024 * 1024

/** One resolved, streamable host file. */
export interface FileSource {
  /** Complete file size in bytes, from the resolving stat. */
  readonly size: number
  /**
   * Read the bytes at `[offset, offset + length)`.
   * @param offset - 0-based first byte.
   * @param length - maximum byte count; shorter at end of file.
   * @param signal - cancellation.
   * @returns the window's bytes.
   */
  read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array>
}

/** What the route needs from the host: a resolver and a diagnostic sink. */
export interface FileRouteDeps {
  /**
   * Resolve a session-scoped path the host may read.
   * @param sessionId - session whose workspace resolves the path.
   * @param path - absolute or workspace-relative path.
   * @param signal - cancellation.
   * @returns the streamable source, or undefined when this path is not readable.
   */
  open(sessionId: string, path: string, signal: AbortSignal): Promise<FileSource | undefined>
  /** Diagnostic sink; never receives file contents. */
  log(message: string): void
}

/** A single satisfiable byte window. */
interface ByteRange {
  readonly start: number
  /** Inclusive last byte. */
  readonly end: number
}

/**
 * The `Content-Disposition` value for one filename.
 *
 * RFC 6266 both ways: an ASCII `filename` for old clients and the RFC 5987
 * `filename*` carrying the real name, so a Chinese filename saves as itself.
 * @param disposition - inline (play) or attachment (save).
 * @param name - decoded filename.
 * @returns the header value.
 */
export function contentDisposition(disposition: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\u0020-\u007e]/gu, '_').replace(/["\\]/gu, '_')
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/**
 * Parse one `Range` header against a known size.
 *
 * A missing, malformed, multi-part or non-`bytes` range is ignored and the
 * caller answers the complete file (RFC 7233 lets a server ignore Range). A
 * syntactically valid range that cannot be met is reported separately, because
 * that one MUST be answered 416.
 * @param header - the request's `Range` value.
 * @param size - complete file size.
 * @returns the window, `'unsatisfiable'`, or undefined for "serve everything".
 */
export function parseRange(header: string | undefined, size: number): ByteRange | 'unsatisfiable' | undefined {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (match === null) return undefined
  const [, rawStart = '', rawEnd = ''] = match
  if (rawStart === '' && rawEnd === '') return undefined
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start < 0) return undefined
  if (start >= size) return 'unsatisfiable'
  const end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1)
  if (!Number.isSafeInteger(end) || end < start) return undefined
  return { start, end }
}

/** The session and path one stream URL names, or a reason it names none. */
function fileQuery(url: URL): { sessionId: string; path: string; download: boolean } | string {
  const sessionId = url.searchParams.get('session') ?? ''
  const path = url.searchParams.get('path') ?? ''
  if (sessionId.length === 0) return 'session is required'
  if (path.length === 0) return 'path is required'
  return { sessionId, path, download: url.searchParams.get('download') !== null }
}

/** Await one write's backpressure when the socket buffer is full. */
async function writeChunk(response: ServerResponse, chunk: Uint8Array): Promise<void> {
  if (response.write(chunk)) return
  await new Promise<void>((resolve) => {
    const done = (): void => { response.off('drain', done); response.off('close', done); resolve() }
    response.once('drain', done)
    response.once('close', done)
  })
}

/**
 * Answer one file request: complete file, byte window, or a refusal.
 * @param deps - resolver and diagnostic sink.
 * @param request - the browser's request.
 * @param response - the response to own.
 */
export async function handleFileRequest(
  deps: FileRouteDeps,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const method = request.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
    response.end('method not allowed')
    return
  }
  const url = new URL(request.url ?? '/', 'http://remote.invalid')
  const query = fileQuery(url)
  if (typeof query === 'string') {
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
    response.end(query)
    return
  }
  const controller = new AbortController()
  const abort = (): void => { controller.abort() }
  // A media element cancels its own request all the time (seek, source change);
  // the read loop must stop instead of streaming into a dead socket.
  request.once('aborted', abort)
  response.once('close', abort)

  try {
    const source = await deps.open(query.sessionId, query.path, controller.signal)
    // One line per request: whether the path resolved is the difference between
    // "the browser asked and the host said no" and "the browser never asked".
    deps.log(`file stream: ${query.path} ${source === undefined ? 'unreadable' : `${String(source.size)} bytes`}`)
    if (source === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      response.end('file not readable')
      return
    }
    const name = baseNameOf(query.path)
    const headers: Record<string, string | number> = {
      'content-type': mimeTypeOf(query.path),
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
      'content-disposition': contentDisposition(query.download ? 'attachment' : 'inline', name),
      'x-content-type-options': 'nosniff',
    }
    // 内联的 HTML/SVG 在插件同源下渲染；沙箱头阻止脚本带着登录会话调用 DSH API。
    // 下载响应不会被当作文档渲染，不需要这层。
    if (!query.download) {
      const sandbox = inlineSandboxCspOf(query.path)
      if (sandbox !== undefined) headers['content-security-policy'] = sandbox
    }
    const range = parseRange(request.headers.range, source.size)
    if (range === 'unsatisfiable') {
      response.writeHead(416, { ...headers, 'content-range': `bytes */${String(source.size)}` })
      response.end()
      return
    }
    const start = range?.start ?? 0
    const end = range?.end ?? source.size - 1
    const length = end - start + 1
    if (range !== undefined) headers['content-range'] = `bytes ${String(start)}-${String(end)}/${String(source.size)}`
    headers['content-length'] = length
    response.writeHead(range === undefined ? 200 : 206, headers)
    if (method === 'HEAD' || length === 0) {
      response.end()
      return
    }
    let offset = start
    const stop = end + 1
    while (offset < stop) {
      if (controller.signal.aborted) {
        response.destroy()
        return
      }
      const wanted = Math.min(CHUNK_BYTES, stop - offset)
      const chunk = await source.read(offset, wanted, controller.signal)
      // The client can go away while the read is in flight. On a closed response
      // `write()` reports false and neither drain nor close fires again, so
      // `writeChunk` would wait forever (measured); the abort check above cannot
      // see it because the close event landed during the read.
      if (controller.signal.aborted) {
        response.destroy()
        return
      }
      if (chunk.length === 0) break
      await writeChunk(response, chunk)
      offset += chunk.length
    }
    response.end()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    deps.log(`file stream failed: ${message}`)
    if (!response.headersSent) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      response.end('file stream failed')
    } else {
      response.destroy()
    }
  } finally {
    request.off('aborted', abort)
    response.off('close', abort)
  }
}
