import { afterEach, describe, expect, it, vi } from 'vitest'
import { CART_TTL_MS, checkCart, readTableCart, saveTableCart, takeScan } from './cart'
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
    expect(takeScan()).toEqual({ token: 'abc123', table: 0 })
    expect(window.location.search).toBe('?x=1')
    expect(takeScan()).toEqual({ token: '', table: 0 })
  })

  it('reads the table of a table QR, with any token or none, and ignores a table out of range', () => {
    window.history.replaceState(null, '', '/?t=abc123&m=7')
    expect(takeScan()).toEqual({ token: 'abc123', table: 7 })
    expect(window.location.search).toBe('')
    // A QR printed before any token, or with an old one, still opens its table.
    window.history.replaceState(null, '', '/?m=7')
    expect(takeScan()).toEqual({ token: 'qr', table: 7 })
    window.history.replaceState(null, '', '/?t=token-antigo&m=3')
    expect(takeScan()).toEqual({ token: 'token-antigo', table: 3 })
    window.history.replaceState(null, '', '/?t=abc&m=99')
    expect(takeScan()).toEqual({ token: 'abc', table: 0 })
    window.history.replaceState(null, '', '/?t=abc&m=2.5')
    expect(takeScan()).toEqual({ token: 'abc', table: 0 })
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

describe('checkCart', () => {
  const smash = { id: 'p1', categoryId: 'c', name: 'Smash', description: '', price: 25, image: '', available: true, extras: [{ id: 'bacon', name: 'Bacon', price: 5 }] }
  const soda = { id: 'p2', categoryId: 'c', name: 'Refri', description: '', price: 7, image: '', available: false }

  it('takes out sold-out products and keeps the rest', () => {
    const lines = [LINE, { ...LINE, key: 'p2||', productId: 'p2', name: 'Refri', priceCents: 700, qty: 1 }]
    const check = checkCart(lines, [smash, soda])
    expect(check.lines.map((line) => line.productId)).toEqual(['p1'])
    expect(check.removed).toEqual(['Refri'])
    expect(check.changed).toEqual([])
  })

  it('updates a line whose price or add-on changed, keeping the quantity', () => {
    const withBacon = { ...LINE, key: 'p1||bacon', name: 'Smash + Bacon', priceCents: 2900, extraIds: ['bacon'] }
    const check = checkCart([withBacon], [smash])
    expect(check.changed).toEqual(['Smash + Bacon'])
    expect(check.lines[0]).toMatchObject({ priceCents: 3000, qty: 2, extraIds: ['bacon'] })
    expect(checkCart([withBacon], [{ ...smash, extras: [] }]).lines[0]).toMatchObject({ name: 'Smash', priceCents: 2500, extraIds: [] })
    expect(checkCart([LINE], [{ ...smash, id: 'zz' }]).removed).toEqual(['Smash'])
  })
})
