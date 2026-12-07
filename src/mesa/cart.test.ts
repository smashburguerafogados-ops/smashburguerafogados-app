import { afterEach, describe, expect, it, vi } from 'vitest'
import { CART_TTL_MS, readTableCart, saveTableCart, takeScanToken } from './cart'
import { millis, parseTab } from './data'

vi.mock('./firebase', () => ({ db: {}, auth: {}, authReady: Promise.resolve() }))

const LINE = { key: 'p1||', productId: 'p1', name: 'Smash', image: '', priceCents: 2500, note: '', qty: 2 }

afterEach(() => {
  localStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('scan token', () => {
  it('reads ?t= once and removes it from the address, so a copied link has no token', () => {
    window.history.replaceState(null, '', '/?t=abc123&x=1')
    expect(takeScanToken()).toBe('abc123')
    expect(window.location.search).toBe('?x=1')
    expect(takeScanToken()).toBe('')
  })
})

describe('table cart', () => {
  it('survives a reload for a few hours, then empties', () => {
    saveTableCart([LINE], 1000)
    expect(readTableCart(1000 + CART_TTL_MS - 1)).toEqual([LINE])
    expect(readTableCart(1000 + CART_TTL_MS + 1)).toEqual([])
  })

  it('ignores broken lines', () => {
    localStorage.setItem('smash.mesa.carrinho', JSON.stringify({ savedAt: 1, lines: [LINE, { ...LINE, qty: 0 }, 'x'] }))
    expect(readTableCart(2)).toEqual([LINE])
  })
})

describe('reading Firestore', () => {
  it('turns server timestamps into milliseconds and fills a tab with safe defaults', () => {
    expect(millis({ toMillis: () => 42 })).toBe(42)
    expect(millis(null)).toBeNull()
    const tab = parseTab('t1', { state: 'mesa', table: 3, openedAt: { toMillis: () => 10 }, ordered: true })
    expect(tab).toMatchObject({ id: 't1', state: 'mesa', table: 3, openedAtMs: 10, ordered: true, billRequested: false, seatedAtMs: null })
    expect(parseTab('t2', { state: 'qualquer' }).state).toBe('fila')
  })
})
