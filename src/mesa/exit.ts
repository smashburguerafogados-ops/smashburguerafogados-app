import type { TableSession } from './logic'

const KEY = 'smash.mesa.saiu'
const KEEP = 20

/**
 * Atendimentos this phone already left. Kept on the phone: the server only lets a session
 * change inside its 30 minutes, and the link on the server is what lets an admin reopen an
 * atendimento and bring the phone back.
 */
export function readLeftTabs(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as unknown
    return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string').slice(-KEEP) : []
  } catch {
    return []
  }
}

/** The admin reopened that atendimento: the phone is back in it. */
export function forgetLeftTab(tabId: string, current: string[]): string[] {
  if (!current.includes(tabId)) return current
  const next = current.filter((id) => id !== tabId)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage can be blocked; the phone then keeps the old list until reload.
  }
  return next
}

export function rememberLeftTab(tabId: string, current: string[]): string[] {
  if (!tabId || current.includes(tabId)) return current
  const next = [...current, tabId].slice(-KEEP)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    // Storage can be blocked; the phone then forgets it on reload and leaves again.
  }
  return next
}

/** The atendimento the phone is still in: the one its session points to, unless it already left it. */
export function currentTabId(session: Pick<TableSession, 'tabId'> | null, left: readonly string[]): string {
  const id = session?.tabId ?? ''
  return left.includes(id) ? '' : id
}

/** A closed atendimento found on opening is only announced when it just ended. */
export const EXIT_NOTICE_MS = 60 * 60_000

export type ExitKind = 'closed' | 'queue' | 'removed'

/** "Atendimento encerrado" shows once, when the phone sees it close, never for a queue the phone left itself. */
export function closedNotice(input: { seenOpen: boolean; closedAtMs: number | null; now: number; selfLeft: boolean }): boolean {
  if (input.selfLeft) return false
  if (input.seenOpen) return true
  return input.closedAtMs !== null && input.now - input.closedAtMs <= EXIT_NOTICE_MS
}

/** The admin took this phone out: its session document was deleted while it held an atendimento. */
export function takenOut(before: Pick<TableSession, 'tabId'> | null, now: Pick<TableSession, 'tabId'> | null, left: readonly string[]): string {
  if (now || !before?.tabId || left.includes(before.tabId)) return ''
  return before.tabId
}
