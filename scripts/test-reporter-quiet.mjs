// generated from _shared/test/quiet-reporter.mjs@971f59cf757e88c64ccade5f73a14bef2419df71519c1e337f45604713636440 — do not edit
/**
 * 安静版 node --test reporter:只打失败明细 + 一行汇总。
 *
 * 默认的 spec reporter 逐条打印每个通过的用例,输出量随用例数线性膨胀,整仓验证时
 * 一次 test 就刷出上万 token。这里收下全部事件,只把失败明细打出来;汇总计数取
 * runner 自己的 test:diagnostic 事件(与 spec 尾部汇总同源),不自己重算以免口径
 * 漂移(套件失败会重复上报子用例失败,自己数就要先滤掉 suite 事件、再分 skip/todo/
 * cancelled)。看完整逐条日志走 `pnpm run test:verbose`(默认 spec reporter)。
 *
 * 三类失败都要留证据,漏一类等于静默:
 *   - 用例失败:test:fail 的 details.type === 'test';
 *   - 套件失败(钩子抛错):test:fail 的 details.type === 'suite',但要跳过
 *     failureType === 'subtestsFailed' 的那条——它只是子用例失败的重复上报;
 *   - 文件加载失败(语法错/导入错/顶层抛错):test:fail 只说 'test failed',真正的
 *     错误走 test:stderr,所以把失败文件自己的 stdout/stderr 原样补打;干净运行不打印。
 */
export default async function* quietReporter(source) {
  const failures = []
  const output = []
  const summary = new Map()
  for await (const event of source) {
    if (event.type === 'test:fail') {
      const details = event.data?.details
      const onlyChildFailures = details?.type === 'suite' && details.error?.failureType === 'subtestsFailed'
      if (!onlyChildFailures) failures.push(event.data)
    } else if (event.type === 'test:diagnostic' && event.data?.nesting === 0) {
      const match = /^(tests|pass|fail|cancelled|skipped|todo|duration_ms) (.+)$/.exec(event.data.message ?? '')
      if (match) summary.set(match[1], match[2])
    } else if ((event.type === 'test:stdout' || event.type === 'test:stderr') && event.data?.message) {
      output.push(event.data)
    }
  }
  // 文件级失败的 test:stderr 用基名标注(file 是文件名,entryFile 才是绝对路径),
  // 用例失败的事件则给绝对路径,两边都按基名对齐才能配上。
  const baseName = (file) => String(file ?? '').split(/[\\/]/).pop()
  const failingFiles = new Set(failures.map((data) => baseName(data.file ?? data.entryFile)).filter((name) => name !== ''))
  const indent = (text) => String(text).split('\n').map((line) => `    ${line}`).join('\n')
  const lines = []
  for (const data of failures) {
    const scope = data.classname ? `${data.classname} > ` : ''
    const where = data.file ? ` (${data.file}:${data.line ?? '?'})` : ''
    lines.push(`✖ ${scope}${data.name}${where}`)
    const error = data.details?.error
    const cause = error?.cause
    const detail = String(cause?.stack ?? cause?.message ?? error?.stack ?? error?.message ?? '')
    // 'test failed' 是 runner 给用例失败套的通用外壳,真实原因在 cause 里;断言错误的
    // message 与 cause 栈内容重叠,只留栈。套件失败的 'failed running before hook'
    // 这类上下文不重叠,要留。
    const primary = typeof error?.message === 'string' ? error.message.trim() : ''
    if (primary !== '' && primary !== 'test failed' && !detail.includes(primary)) lines.push(indent(primary))
    if (detail !== '') lines.push(indent(detail))
  }
  for (const chunk of output) {
    if (!failingFiles.has(baseName(chunk.file ?? chunk.entryFile))) continue
    lines.push(String(chunk.message).replace(/\n$/, ''))
  }
  const durationMs = Number(summary.get('duration_ms'))
  const duration = Number.isFinite(durationMs)
    ? ` · duration ${durationMs < 1000 ? `${Math.round(durationMs)}ms` : `${(durationMs / 1000).toFixed(2)}s`}`
    : ''
  lines.push(
    `test: tests ${summary.get('tests') ?? '?'} · pass ${summary.get('pass') ?? '?'} · fail ${summary.get('fail') ?? '?'}`
    + ` · cancelled ${summary.get('cancelled') ?? '?'} · skipped ${summary.get('skipped') ?? '?'} · todo ${summary.get('todo') ?? '?'}${duration}`,
  )
  yield `${lines.join('\n')}\n`
}
