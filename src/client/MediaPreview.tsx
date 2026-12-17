/**
 * In-browser playback for the file types the host preview refuses to render.
 *
 * The body deliberately does not read bytes through the preview's Remote face:
 * that path is capped (host `maxFileBytes`) and buffers the whole file. It
 * points a media element at this plugin's own stream route instead, so a
 * 2 GB video plays with `Range` seeks and no host-side buffering.
 *
 * Registered on every page, the `dsh-app://` desktop shell included: that shell
 * forwards this root-relative stream (measured: 200, and 206 with
 * `content-range` for a `Range` request), so a media element plays there too.
 * The entry-scoped half is the toolbar controls, not this body — see
 * `OpenInWindowAction.tsx`, `DownloadAction.tsx` and `detectRemoteEntry`.
 */
import { useState, type ReactNode } from 'react'
import { fileRouteUrl, mediaKindOf, parseSessionFileAddress } from '../shared.ts'
import css from './FileTransfer.module.css'

/** The preview body props this component reads (owner share + locale). */
export interface MediaPreviewProps {
  /** Decoded path address of the previewed file. */
  resourceAddress: string
  t: (key: string, params?: Record<string, unknown>) => string
}

/**
 * Render one video or audio file inline. Downloads live in the preview toolbar,
 * not here.
 * @param props - the address and copy.
 * @returns the player, or the reason it cannot play.
 */
export function MediaPreview({ resourceAddress, t }: MediaPreviewProps): ReactNode {
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const file = parseSessionFileAddress(resourceAddress)
  if (file === undefined) {
    return <p className={css.status} role="alert">{t('mediaNoAddress')}</p>
  }
  const kind = mediaKindOf(file.path) ?? 'video'
  const streamUrl = fileRouteUrl({ sessionId: file.sessionId, path: file.path })
  // 媒体元素的 error 事件不带状态码。失败时用同一 URL 再探一次，只报状态与
  // 内容类型：206 说明请求与 Range 都正常（问题在解码），401/404 说明是通道
  // 或路径——远程排障时这两种情况的处置完全不同。不读响应体（那是媒体字节）。
  const probe = (): void => {
    void fetch(streamUrl, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' })
      .then(response => `HTTP ${String(response.status)} ${response.headers.get('content-type') ?? ''}`.trim())
      .then(setFailure, (error: unknown) => { setFailure(error instanceof Error ? error.message : String(error)) })
  }
  return (
    <div className={css.media} data-remote-media={kind}>
      {failure !== undefined
        ? (
          <p className={css.status} role="alert">
            {t('mediaPlayFailed')} <code className={css.statusCode}>{failure}</code>
          </p>
        )
        : kind === 'video'
          ? (
            <video
              className={css.player}
              controls
              preload="metadata"
              src={streamUrl}
              data-remote-media-player
              onError={probe}
            />
          )
          : (
            <audio
              className={css.player}
              controls
              preload="metadata"
              src={streamUrl}
              data-remote-media-player
              onError={probe}
            />
          )}
    </div>
  )
}
