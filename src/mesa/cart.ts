import type { CartLine } from '../lib/menu'

const KEY = 'smash.mesa.carrinho'
/** A table cart outlives a reload or a new scan, not the evening. */
export const CART_TTL_MS = 3 * 60 * 60 * 1000

function validLine(value: unknown): value is CartLine {
  if (!value || typeof value !== 'object') return false
  const line = value as Record<string, unknown>
  return (
    typeof line.key === 'string' &&
    typeof line.productId === 'string' &&
    typeof line.name === 'string' &&
    typeof line.image === 'string' &&
    typeof line.note === 'string' &&
    typeof line.priceCents === 'number' &&
    Number.isInteger(line.priceCents) &&
    line.priceCents >= 0 &&
    typeof line.qty === 'number' &&
    Number.isInteger(line.qty) &&
    line.qty >= 1 &&
    line.qty <= 99
  )
}

export function readTableCart(now = Date.now()): CartLine[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { savedAt?: unknown; lines?: unknown } | null
    if (!raw || typeof raw.savedAt !== 'number' || now - raw.savedAt > CART_TTL_MS) return []
    return Array.isArray(raw.lines) ? raw.lines.filter(validLine).slice(0, 50) : []
  } catch {
    return []
  }
}

export function saveTableCart(lines: CartLine[], now = Date.now()): void {
  try {
    if (lines.length === 0) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify({ savedAt: now, lines }))
  } catch {
    // Storage can be blocked; the cart then lives only on the open page.
  }
}

/** The QR token arrives once in the address, `?t=`. It is taken out so a copied link carries no token. */
export function takeScanToken(): string {
  try {
    const url = new URL(window.location.href)
    const token = url.searchParams.get('t') ?? ''
    if (token) {
      url.searchParams.delete('t')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    return token.trim()
  } catch {
    return ''
  }
}
