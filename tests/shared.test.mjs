import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AUDIO_EXTENSIONS, VIDEO_EXTENSIONS, baseNameOf, extensionOf, fileRouteUrl,
  mediaKindOf, mimeTypeOf, parseSessionFileAddress,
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

test('mimeTypeOf maps playable suffixes and falls back to octet-stream', () => {
  assert.equal(mimeTypeOf('a.mp4'), 'video/mp4')
  assert.equal(mimeTypeOf('a.MKV'), 'video/x-matroska')
  assert.equal(mimeTypeOf('a.mp3'), 'audio/mpeg')
  // 下载不限类型：未知后缀、无后缀、点开头的隐藏文件都按字节流回。
  assert.equal(mimeTypeOf('a.zip'), 'application/octet-stream')
  assert.equal(mimeTypeOf('a.xyz'), 'application/octet-stream')
  assert.equal(mimeTypeOf('LICENSE'), 'application/octet-stream')
  assert.equal(mimeTypeOf('.env'), 'application/octet-stream')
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
