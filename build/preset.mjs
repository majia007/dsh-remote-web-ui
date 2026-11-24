/**
 * 本包的产物声明:稳定内核在 `./preset-kernel.mjs`(生成文件,勿手改)。
 *
 * Node 半边(监听器 + 设置 API)+ client bundle;类名映射 `dsrw-[local]`,
 * 样式走定序注册表(`ordered`):`dsrw-` 前缀让跨文件同名类坍缩成同一选择器,
 * 注入顺序即视觉契约,所以清单式登记而不是按 import 顺序即注。
 */
import { defineConfigs } from './preset-kernel.mjs'

/** CSS Modules 类名前缀(不含连字符);与样式里的 `dsrw-` 类名空间一致。 */
export const CSS_PREFIX = 'dsrw'

/**
 * 样式表注入顺序(相对 `src/client` 的 POSIX 路径)。`tokens.module.css` 必须首位:
 * 它是共享字号变量块的生成文件,后面的表都引用 `--dsrw-fs-*`。
 * 新增 *.module.css 必须登记进这里,漏登记构建直接报错。
 */
const CSS_SHEET_ORDER = [
  'tokens.module.css',
  'SettingsTab.module.css',
  'CreateWorkspace.module.css',
  'FileTransfer.module.css',
]

export function makeConfigs() {
  return defineConfigs({
    client: { cssPrefix: CSS_PREFIX, sheets: 'ordered', sheetOrder: CSS_SHEET_ORDER },
  })
}
