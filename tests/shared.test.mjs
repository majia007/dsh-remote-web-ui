import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AUDIO_EXTENSIONS, INLINE_SANDBOX_CSP, VIDEO_EXTENSIONS, baseNameOf, extensionOf, fileRouteUrl,
  inlineSandboxCspOf, inlineViewableOf, mediaKindOf, mimeTypeOf, parseSessionFileAddress,
} from '../src/shared.ts'

test('parseSessionFileAddress decodes the session and every path segment', () => {
  assert.deepEqual(
    parseSessionFileAddress('dsh-resource://file/session/s-1/media/%E6%8A%A5%E5%91%8A%20v2.mp4'),
    { sessionId: 's-1', path: 'media/报告 v2.mp4' },
  )
  // A drive path keeps its literal colon through the address grammar.
  assert.deepEqual(
    parseSessionFileAddress('dsh-resource://file/session/s-1/C:/videos/a%23b.mp4'),
    { sessionId: 's-1', path: 'C:/videos/a#b.mp4' },
  )
  assert.equal(parseSessionFileAddress('dsh-resource://file/absolute/home/a.mp4'), undefined)
  assert.equal(parseSessionFileAddress('dsh-resource://file/session/s-1'), undefined)
  assert.equal(parseSessionFileAddress('https://example.com/a.mp4'), undefined)
})

test('mediaKindOf covers the video and audio suffixes the host refuses to render', () => {
  for (const extension of VIDEO_EXTENSIONS) assert.equal(mediaKindOf(`a.${extension}`), 'video')
  for (const extension of AUDIO_EXTENSIONS) assert.equal(mediaKindOf(`a.${extension}`), 'audio')
  assert.equal(mediaKindOf('CLIP.MP4'), 'video')
  assert.equal(mediaKindOf('archive.zip'), undefined)
  assert.equal(mediaKindOf('notes'), undefined)
  assert.equal(mediaKindOf('dir.mp4/report.txt'), undefined)
})

test('mimeTypeOf maps inline-viewable suffixes and falls back to octet-stream', () => {
  assert.equal(mimeTypeOf('a.mp4'), 'video/mp4')
  assert.equal(mimeTypeOf('a.MKV'), 'video/x-matroska')
  assert.equal(mimeTypeOf('a.mp3'), 'audio/mpeg')
  // 浏览器能直接显示的类型：图片、PDF、文本/源码与活动文档。
  assert.equal(mimeTypeOf('a.png'), 'image/png')
  assert.equal(mimeTypeOf('a.JPEG'), 'image/jpeg')
  assert.equal(mimeTypeOf('a.pdf'), 'application/pdf')
  assert.equal(mimeTypeOf('a.md'), 'text/plain; charset=utf-8')
  assert.equal(mimeTypeOf('a.js'), 'text/plain; charset=utf-8')
  assert.equal(mimeTypeOf('a.xml'), 'text/plain; charset=utf-8')
  assert.equal(mimeTypeOf('a.html'), 'text/html; charset=utf-8')
  assert.equal(mimeTypeOf('a.svg'), 'image/svg+xml')
  // 下载不限类型：未知后缀、无后缀、点开头的隐藏文件都按字节流回。
  assert.equal(mimeTypeOf('a.zip'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.docx'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.exe'), 'application/octet-stream')
  // 其它活动文档后缀不在白名单：按字节流回，不能被浏览器当文档渲染。
  assert.equal(mimeTypeOf('a.xhtml'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.mhtml'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.svgz'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.xyz'), 'application/octet-stream')
  assert.equal(mimeTypeOf('LICENSE'), 'application/octet-stream')
  assert.equal(mimeTypeOf('.env'), 'application/octet-stream')
})

test('inlineViewableOf marks only files the browser can display', () => {
  for (const path of ['a.png', 'a.pdf', 'a.mp4', 'a.mp3', 'a.txt', 'README.md', 'a.html', 'a.svg', 'a.json']) {
    assert.equal(inlineViewableOf(path), true, path)
  }
  for (const path of ['a.zip', 'a.docx', 'a.exe', 'a.bin', 'a.dat', 'a.xhtml', 'a.mhtml', 'a.svgz', 'LICENSE', 'noext', 'dir.png/a.zip']) {
    assert.equal(inlineViewableOf(path), false, path)
  }
})

test('inlineSandboxCspOf sandboxes active documents only', () => {
  assert.equal(INLINE_SANDBOX_CSP, "sandbox; script-src 'none'; object-src 'none'")
  for (const path of ['page.html', 'PAGE.HTM', 'icon.svg']) {
    assert.equal(inlineSandboxCspOf(path), INLINE_SANDBOX_CSP, path)
  }
  for (const path of ['photo.png', 'report.pdf', 'clip.mp4', 'notes.txt', 'a.js', 'a.xml', 'a.xhtml', 'a.svgz', 'a.zip']) {
    assert.equal(inlineSandboxCspOf(path), undefined, path)
  }
})

test('fileRouteUrl encodes the path once as a query parameter', () => {
  const url = fileRouteUrl({ sessionId: 's 1', path: 'dir/a&b #2.mp4', download: true })
  const parsed = new URL(url, 'http://remote.invalid')
  assert.equal(parsed.pathname, '/remote-web-ui/file')
  assert.equal(parsed.searchParams.get('session'), 's 1')
  assert.equal(parsed.searchParams.get('path'), 'dir/a&b #2.mp4')
  assert.equal(parsed.searchParams.get('download'), '1')
  assert.equal(fileRouteUrl({ sessionId: 's', path: 'a.mp4' }).includes('download'), false)
})

test('extensionOf and baseNameOf read either separator', () => {
  assert.equal(extensionOf('D:\\clips\\report.MP4'), 'mp4')
  assert.equal(extensionOf('.env'), '')
  assert.equal(extensionOf('plain'), '')
  assert.equal(baseNameOf('D:\\clips\\report.mp4'), 'report.mp4')
  assert.equal(baseNameOf('/tmp/a b.mp4'), 'a b.mp4')
})
