import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/**
 * 目录选择器的取向写在 bundle patch 里：不再接管官方行，而是给 connection 行
 * 声明一个 remote-authority 条目，让 directory-picker-auto 启动时自己选 browse，
 * 并自己占住 ui-workspace 的三个 directoryFlow 洞。
 *
 * 下面几条守的都是「宿主升级后悄悄失效」的形态，不报错、只是远端再也选不了目录。
 */
const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')

/** Split the file into top-level patch entries (each starts with `- ` at column 0). */
function entries(source) {
  return source.split(/^- /m).slice(1).map(block => `- ${block}`)
}

const blocks = entries(patch)

test('目录选择器：不改官方 directory-picker 行的启停', () => {
  assert.equal(
    blocks.some(block => /^- id: directory-picker\s*$/m.test(block)),
    false,
    '不要再覆盖官方 directory-picker 行：0.2.3 起两个 surface 常驻注册 factory、由 auto 的浏览器半边'
    + '按启动广告占住 directoryFlow 洞，禁掉它会让三个洞无人占，「添加工作区」的浏览按钮被禁用',
  )
})

test('目录选择器：connection 行声明 remote-authority，且不吞掉命令行 --trusted-host', () => {
  const connection = blocks.find(block => /^- id: connection\s*$/m.test(block))
  assert.ok(connection, '缺少 `- id: connection` 覆盖：桌面部署是回环绑定 + 无 trustedHosts，官方会选 native')
  // 必须带引号写成标量字符串：裸写以 `[` 开头会被 YAML 解析成 flow sequence。
  const match = connection.match(/^\s+trustedHosts:\s+!!js\s+"([^"\r\n]+)"\s*$/m)
  assert.ok(match, 'trustedHosts 必须是带引号的 !!js 表达式标量，否则会吞掉 --trusted-host 或被 YAML 误判为数组')

  const expr = match[1]
  assert.match(expr, /ctx\.get\('webStartup'\)/, '表达式要读 webStartup.trustedHosts')
  assert.doesNotMatch(expr, /127\.0\.0\.1|localhost/, '标记必须是 remote authority：回环条目不翻转判定')

  // 在三种启动场景下真实求值：无 webStartup、空数组、已有 --trusted-host。
  const evaluate = new Function('ctx', `return (${expr})`)
  const withoutStartup = evaluate({ get: () => undefined })
  const emptyStartup = evaluate({ get: key => (key === 'webStartup' ? { trustedHosts: [] } : undefined) })
  const withFlags = evaluate({
    get: key => (key === 'webStartup' ? { trustedHosts: ['app.example', '10.0.0.5:3080'] } : undefined),
  })

  assert.equal(Array.isArray(withoutStartup) && withoutStartup.length === 1, true, '无 webStartup 时应产出唯一标记项')
  assert.deepEqual(emptyStartup, withoutStartup, '空 trustedHosts 时应产出相同标记项')
  assert.deepEqual(
    withFlags,
    ['app.example', '10.0.0.5:3080', ...withoutStartup],
    '必须保留命令行 --trusted-host 的既有条目',
  )

  // 核对标记项符合宿主 assertTrustedAuthority（规范裸 host[:port]）且为不可解析的 .invalid 远端域名。
  const marker = withoutStartup[0]
  assert.equal(typeof marker, 'string')
  assert.match(marker, /\.invalid$/, '标记应落入 RFC 2606 .invalid 保留域，避免单标签主机名在内网被解析')
  const parsed = new URL(`http://${marker}`)
  const canonical = parsed.port === '' ? parsed.hostname : `${parsed.hostname}:${parsed.port}`
  assert.equal(canonical, marker.toLowerCase(), '标记必须是规范裸 authority（宿主 assertTrustedAuthority 口径）')
  assert.notEqual(parsed.hostname, 'localhost')
  assert.notEqual(parsed.hostname, '[::1]')
  assert.equal(parsed.hostname.startsWith('127.'), false)
})

test('不再自装 browse 后端/表面行', () => {
  assert.doesNotMatch(
    patch,
    /@deepseek-ai\/dsh-(?:client-ui-)?directory-picker-(?:browse|native)/,
    'browse 后端由官方 directory-picker-auto 按判定装载，页面表面由 web-app 静态装载：再引一次是重复行',
  )
})

test('insert 行 id 不与官方行 id 相撞', () => {
  // Insert rows are indented under `- insert:`; top-level `- id: …` entries are
  // patch targets, not new rows.
  const ids = [...patch.matchAll(/^ {4}- id: (\S+)\s*$/gm)].map(match => match[1])
  assert.ok(ids.includes('remote-web-ui'), '缺少插件自己的 loader 行')
  const duplicates = ids.filter((id, index) => ids.indexOf(id) !== index)
  assert.deepEqual(duplicates, [], '同一个 patch 里出现重复 id')
  // 官方 base/web-app bundle 已占的行 id：撞名会顶掉官方行（remote-access 的先例）。
  for (const reserved of ['remote-access', 'directory-picker', 'connection']) {
    assert.equal(
      ids.includes(reserved),
      false,
      `insert 行 id 不能叫 ${reserved}：那是官方行 id，同名 insert 会顶掉它`,
    )
  }
})
