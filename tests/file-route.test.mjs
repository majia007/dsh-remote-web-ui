import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { contentDisposition, handleFileRequest, parseRange } from '../src/host/file-route.ts'
import { FILE_PREFIX, INLINE_SANDBOX_CSP } from '../src/shared.ts'

/** Enough bytes to force more than one internal read window. */
const PAYLOAD = Buffer.alloc(3 * 1024 * 1024 + 17, 7)

/** Response double: records what the route wrote. */
class FakeResponse extends EventEmitter {
  constructor() {
    super()
    this.headersSent = false
    this.statusCode = 0
    this.headers = {}
    this.chunks = []
    this.ended = false
    this.destroyed = false
  }

  writeHead(status, headers) {
    this.statusCode = status
    this.headers = { ...headers }
    this.headersSent = true
    return this
  }

  write(chunk) {
    this.chunks.push(Buffer.from(chunk))
    return true
  }

  end() {
    this.ended = true
  }

  destroy() {
    this.destroyed = true
  }

  text() {
    return Buffer.concat(this.chunks).toString('utf8')
  }
}

/** Request double carrying only what the route reads. */
class FakeRequest extends EventEmitter {
  constructor(url, headers = {}, method = 'GET') {
    super()
    this.url = url
    this.headers = headers
    this.method = method
  }
}

/** Stream source over a fixed payload, counting reads. */
function sourceFor(bytes) {
  return {
    size: bytes.length,
    reads: 0,
    async read(offset, length) {
      this.reads += 1
      return bytes.subarray(offset, offset + length)
    },
  }
}

/** Deps with one readable file and one refusal; `open` records its arguments. */
function depsFor(bytes, opened = []) {
  return {
    opened,
    log() {},
    async open(sessionId, path) {
      opened.push({ sessionId, path })
      return path === 'missing.bin' ? undefined : sourceFor(bytes)
    },
  }
}

/** URL-encode the query the client half builds. */
function streamUrl(path, extra = '') {
  return `${FILE_PREFIX}?session=s1&path=${encodeURIComponent(path)}${extra}`
}

test('parseRange answers satisfiable windows, refusals, and ignorable headers', () => {
  assert.equal(parseRange(undefined, 100), undefined)
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=90-', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 })
  assert.deepEqual(parseRange('bytes=50-1000', 100), { start: 50, end: 99 })
  // Multi-part and non-byte ranges are ignored, so the caller answers 200.
  assert.equal(parseRange('bytes=0-1,4-5', 100), undefined)
  assert.equal(parseRange('items=0-1', 100), undefined)
  assert.equal(parseRange('bytes=abc', 100), undefined)
  // A syntactically valid range beyond the file MUST be a 416, not a 200.
  assert.equal(parseRange('bytes=100-', 100), 'unsatisfiable')
  assert.equal(parseRange('bytes=-0', 100), 'unsatisfiable')
})

test('contentDisposition keeps the real filename in the RFC 5987 field', () => {
  assert.equal(
    contentDisposition('attachment', '报告 "final".mp4'),
    'attachment; filename="__ _final_.mp4"; filename*=UTF-8\'\'%E6%8A%A5%E5%91%8A%20%22final%22.mp4',
  )
  assert.match(contentDisposition('inline', 'clip.mp4'), /^inline; filename="clip\.mp4"/u)
})

test('serves the complete file with media headers and the payload', async () => {
  const deps = depsFor(PAYLOAD)
  const response = new FakeResponse()
  await handleFileRequest(deps, new FakeRequest(streamUrl('clip.mp4')), response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'video/mp4')
  assert.equal(response.headers['content-length'], PAYLOAD.length)
  assert.equal(response.headers['accept-ranges'], 'bytes')
  assert.match(response.headers['content-disposition'], /^inline;/u)
  assert.equal(response.headers['cache-control'], 'private, no-store')
  assert.equal(response.ended, true)
  assert.equal(Buffer.concat(response.chunks).length, PAYLOAD.length)
  assert.deepEqual(deps.opened, [{ sessionId: 's1', path: 'clip.mp4' }])
})

test('serves a byte window as 206 and marks the content range', async () => {
  const response = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('clip.mp4'), { range: 'bytes=2-5' }), response)

  assert.equal(response.statusCode, 206)
  assert.equal(response.headers['content-range'], `bytes 2-5/${String(PAYLOAD.length)}`)
  assert.equal(response.headers['content-length'], 4)
  assert.deepEqual([...Buffer.concat(response.chunks)], [...PAYLOAD.subarray(2, 6)])
})

test('answers 416 for a range past the end, with the size in the header', async () => {
  const response = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('clip.mp4'), { range: `bytes=${String(PAYLOAD.length)}-` }), response)

  assert.equal(response.statusCode, 416)
  assert.equal(response.headers['content-range'], `bytes */${String(PAYLOAD.length)}`)
  assert.equal(response.chunks.length, 0)
})

test('download requests switch the disposition to attachment', async () => {
  const response = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('archive.zip', '&download=1')), response)

  assert.equal(response.statusCode, 200)
  assert.match(response.headers['content-disposition'], /^attachment;/u)
  assert.equal(response.headers['content-type'], 'application/octet-stream')
})

test('inline requests carry displayable content types and sandbox active documents', async () => {
  const cases = [
    ['photo.png', 'image/png'],
    ['report.pdf', 'application/pdf'],
    ['notes.txt', 'text/plain; charset=utf-8'],
    ['main.ts', 'text/plain; charset=utf-8'],
    ['page.html', 'text/html; charset=utf-8'],
    ['icon.svg', 'image/svg+xml'],
    ['clip.mp4', 'video/mp4'],
  ]
  for (const [path, contentType] of cases) {
    const response = new FakeResponse()
    await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl(path)), response)
    assert.equal(response.statusCode, 200, path)
    assert.equal(response.headers['content-type'], contentType, path)
    assert.match(response.headers['content-disposition'], /^inline;/u, path)
    assert.equal(response.headers['x-content-type-options'], 'nosniff', path)
  }

  // 活动文档（HTML/SVG）在插件同源下内联渲染必须带沙箱，脚本不能带会话调用 DSH API。
  for (const path of ['page.html', 'icon.svg']) {
    const response = new FakeResponse()
    await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl(path)), response)
    assert.equal(response.headers['content-security-policy'], INLINE_SANDBOX_CSP, path)
  }
  for (const path of ['photo.png', 'report.pdf', 'notes.txt', 'clip.mp4']) {
    const response = new FakeResponse()
    await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl(path)), response)
    assert.equal(response.headers['content-security-policy'], undefined, path)
  }
  // 不在白名单里的活动文档后缀按字节流回（浏览器不会有可执行文档上下文），也不加沙箱头。
  for (const path of ['page.xhtml', 'archive.mhtml', 'icon.svgz']) {
    const response = new FakeResponse()
    await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl(path)), response)
    assert.equal(response.headers['content-type'], 'application/octet-stream', path)
    assert.match(response.headers['content-disposition'], /^inline;/u, path)
    assert.equal(response.headers['content-security-policy'], undefined, path)
  }
  // 下载响应不会被当作文档渲染，不需要沙箱头。
  const download = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('page.html', '&download=1')), download)
  assert.match(download.headers['content-disposition'], /^attachment;/u)
  assert.equal(download.headers['content-security-policy'], undefined)
})

test('every file type downloads: unknown, extensionless, executable and media alike', async () => {
  const cases = [
    ['report.docx', 'application/octet-stream'],
    ['tool.exe', 'application/octet-stream'],
    ['no-extension', 'application/octet-stream'],
    ['archive.tar.gz', 'application/octet-stream'],
    ['clip.mp4', 'video/mp4'],
  ]
  for (const [path, contentType] of cases) {
    const response = new FakeResponse()
    await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl(path, '&download=1')), response)
    assert.equal(response.statusCode, 200, path)
    assert.match(response.headers['content-disposition'], /^attachment;/u, path)
    assert.equal(response.headers['content-type'], contentType, path)
    assert.equal(response.ended, true, path)
  }
})

test('HEAD answers the headers without a body', async () => {
  const response = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('clip.mp4'), {}, 'HEAD'), response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.ended, true)
  assert.equal(response.chunks.length, 0)
  assert.equal(response.headers['content-length'], PAYLOAD.length)
})

test('an unreadable path is 404, a bad query is 400, and other methods are 405', async () => {
  const missing = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('missing.bin')), missing)
  assert.equal(missing.statusCode, 404)

  const noPath = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(`${FILE_PREFIX}?session=s1`), noPath)
  assert.equal(noPath.statusCode, 400)

  const post = new FakeResponse()
  await handleFileRequest(depsFor(PAYLOAD), new FakeRequest(streamUrl('clip.mp4'), {}, 'POST'), post)
  assert.equal(post.statusCode, 405)
})

test('a read failure after the headers only tears the response down', async () => {
  const deps = {
    log() {},
    async open() {
      return { size: 10, async read() { throw new Error('read blew up') } }
    },
  }
  const response = new FakeResponse()
  await handleFileRequest(deps, new FakeRequest(streamUrl('clip.mp4')), response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.destroyed, true)
})

test('a client that disconnects during a read gets no bytes afterwards', async () => {
  // 媒体元素 seek 时会主动取消请求,断开经常落在 read 途中。read 若不响应 abort 而照常
  // 返回,循环顶部的 abort 检查已经过去了;此时再写就是在已关闭的响应上写——真实
  // ServerResponse 上 write() 返回 false 且 drain/close 都不再触发,等背压的 Promise
  // 永不结算(实测)。所以 read 之后必须再查一次 abort。
  const response = new FakeResponse()
  const request = new FakeRequest(streamUrl('clip.mp4'))
  const deps = {
    log() {},
    async open() {
      return {
        size: 10,
        // 这个后端不响应 signal:客户端断开(下面的 close)之后仍然把字节送回来。
        read() {
          return new Promise((resolve) => {
            response.emit('close')
            resolve(new Uint8Array(10))
          })
        },
      }
    },
  }
  await handleFileRequest(deps, request, response)
  assert.equal(response.destroyed, true, '断开后的收尾必须销毁响应')
  assert.equal(response.chunks.length, 0, '断开之后不能再写任何字节')
})
