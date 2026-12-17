/**
 * "Open in new window" control in the preview's own toolbar
 * (`sidebar.right.tab.document.actions`), beside the download control.
 *
 * It points a new browsing context at the plain stream URL, so the remote
 * reader gets the browser's own full-window viewer — image zoom, the PDF
 * viewer, the native media player — instead of the narrow preview pane. Only
 * browser-displayable files get the control: for a type the browser can only
 * save, opening the link would trigger the same download the sibling button
 * already offers.
 *
 * Registered only on the plugin's own entry (see `detectRemoteEntry`): local
 * DSH pages already have the host's exits and need neither control.
 */
import type { ReactNode } from 'react'
import { fileRouteUrl, inlineViewableOf } from '../shared.ts'
import css from './FileTransfer.module.css'

/** Props the actions slot provides (owner share + session standard + copy). */
export interface OpenInWindowActionProps {
  /** Absolute path in the file's execution environment. */
  absolutePath: string
  /** Session whose workspace resolves the path; absent only outside a session. */
  sessionId?: string
  t: (key: string, params?: Record<string, unknown>) => string
}

/** The open-in-new-window glyph: a box with an arrow leaving its top-right corner. */
function OpenInWindowIcon(): ReactNode {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h8A1.5 1.5 0 0 0 14 12V7.5" />
      <path d="M9.5 2.5h4v4" />
      <path d="M13.5 2.5 8.5 7.5" />
    </svg>
  )
}

/**
 * Render the toolbar new-window control for one previewed file.
 *
 * A real anchor with `target="_blank"` rather than `window.open`: it keeps
 * middle-click / open-in-new-tab semantics and never trips the popup blocker;
 * the browser decides whether the new context is a tab or a window.
 * @param props - host path, session identity and copy.
 * @returns the link, or nothing for a missing session or a save-only type.
 */
export function OpenInWindowAction({ absolutePath, sessionId, t }: OpenInWindowActionProps): ReactNode {
  if (sessionId === undefined || !inlineViewableOf(absolutePath)) return null
  const label = t('openInNewWindow')
  return (
    <a
      className={css.toolButton}
      href={fileRouteUrl({ sessionId, path: absolutePath })}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
      data-remote-open-window
    >
      <OpenInWindowIcon />
    </a>
  )
}
