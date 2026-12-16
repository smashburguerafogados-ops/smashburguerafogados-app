import type { Product } from '../data/catalog'
import { cartLineFor, type CartLine } from '../lib/menu'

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

export type Scan = { token: string; table: number }

/**
 * The QR arrives once in the address: `?t=` is the token, `&m=` the table
 * (none on the entrance QR). Both are taken out so a copied link carries no token.
 */
export function takeScan(): Scan {
  try {
    const url = new URL(window.location.href)
    const token = (url.searchParams.get('t') ?? '').trim()
    const table = Number(url.searchParams.get('m') ?? '')
    if (url.searchParams.has('t') || url.searchParams.has('m')) {
      url.searchParams.delete('t')
      url.searchParams.delete('m')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    const validTable = Number.isInteger(table) && table > 0 && table <= 60 ? table : 0
    // Any table QR opens the app: the table in the link is enough, with or without the old token.
    return { token: token || (validTable > 0 ? 'qr' : ''), table: validTable }
  } catch {
    return { token: '', table: 0 }
  }
}

/** The staff QR arrives once in the address, as `?s=`. It is taken out so a copied link carries no token. */
export function takeStaffScan(): string {
  try {
    const url = new URL(window.location.href)
    const token = (url.searchParams.get('s') ?? '').trim()
    if (url.searchParams.has('s')) {
      url.searchParams.delete('s')
      window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
    }
    return token
  } catch {
    return ''
  }
}

export type CartCheck = {
  lines: CartLine[]
  /** Names of lines taken out: the product is sold out or left the menu. */
  removed: string[]
  /** Names of lines whose price or add-ons changed in the menu. */
  changed: string[]
}

/** Checks the cart against the menu right before sending. */
export function checkCart(lines: CartLine[], products: Product[]): CartCheck {
  const byId = new Map(products.map((product) => [product.id, product]))
  const kept: CartLine[] = []
  const removed: string[] = []
  const changed: string[] = []
  for (const line of lines) {
    const product = byId.get(line.productId)
    if (!product || !product.available) {
      removed.push(line.name)
      continue
    }
    const fresh = cartLineFor(product, line.note, line.extraIds ?? [])
    if (fresh.priceCents !== line.priceCents || fresh.name !== line.name) changed.push(fresh.name)
    kept.push({ ...line, ...fresh, image: line.image || fresh.image })
  }
  return { lines: kept, removed, changed }
}
