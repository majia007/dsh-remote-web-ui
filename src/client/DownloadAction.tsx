/**
 * Download control in the preview's own toolbar (`sidebar.right.tab.document.actions`).
 *
 * The host's own exit for an unreadable file hands it to a system application on
 * the host's screen, which is useless to a browser somewhere else. This control
 * saves the file to the reader instead, through the plugin's stream route, so it
 * works for every file the preview can show — and for the ones it cannot, whose
 * toolbar is rendered from the same owner.
 *
 * Registered only on the plugin's own entry (see `detectRemoteEntry`): a local
 * desktop or a same-machine browser already has the host's exits, and DSH itself
 * gains nothing from downloading a file it can open.
 */
import type { ReactNode } from 'react'
import { baseNameOf, fileRouteUrl } from '../shared.ts'
import css from './FileTransfer.module.css'

/** Props the actions slot provides (owner share + session standard + copy). */
export interface DownloadActionProps {
  /** Absolute path in the file's execution environment. */
  absolutePath: string
  /** Session whose workspace resolves the path; absent only outside a session. */
  sessionId?: string
  t: (key: string, params?: Record<string, unknown>) => string
}

/** The download glyph: a tray with an arrow down, drawn inline (no host imports). */
function DownloadIcon(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.5v7.5" />
      <path d="M4.9 7.2 8 10.3l3.1-3.1" />
      <path d="M3 12.8h10" />
    </svg>
  )
}

/**
 * Render the toolbar download control for one previewed file.
 * @param props - host path, session identity and copy.
 * @returns the link, or nothing when the session identity is missing.
 */
export function DownloadAction({ absolutePath, sessionId, t }: DownloadActionProps): ReactNode {
  if (sessionId === undefined) return null
  const label = t('download')
  return (
    <a
      className={css.toolButton}
      href={fileRouteUrl({ sessionId, path: absolutePath, download: true })}
      download={baseNameOf(absolutePath)}
      title={label}
      aria-label={label}
      data-remote-download
    >
      <DownloadIcon />
    </a>
  )
}
