import { describe, expect, it } from 'vitest'
import { attentionSignature, delayOf, editItems, type Tab, type TableOrder } from './logic'

const NOW = 1_000_000_000_000
const min = (n: number) => n * 60_000
const tab = (extra: Partial<Tab> = {}): Tab => ({
  id: 't1', hostUid: 'h', table: 1, state: 'mesa', openedAtMs: NOW - min(60), seatedAtMs: NOW - min(60), ordered: true,
  billRequested: false, billRequestedAtMs: null, billAck: false, totalCents: 0, closedAtMs: null, paidWith: '', names: [],
  approved: true, removed: [], nameOverrides: {}, attendant: '', clientName: '', ...extra,
})
const order = (status: TableOrder['status'], agoMin: number, extra: Partial<TableOrder> = {}): TableOrder => ({
  id: `o-${status}-${agoMin}`, tabId: 't1', customerId: 'u', customerName: 'Ana', items: [], totalCents: 1000, status, reason: '', createdAtMs: NOW - min(agoMin), ...extra,
})

describe('delayOf', () => {
  it('is quiet when everything is recent', () => {
    expect(delayOf(tab(), [order('enviado', 1)], NOW)).toBeNull()
  })
  it('warns and then shouts about an order nobody accepted', () => {
    expect(delayOf(tab(), [order('enviado', 4)], NOW)?.level).toBe('warn')
    expect(delayOf(tab(), [order('enviado', 7)], NOW)?.level).toBe('late')
  })
  it('counts the kitchen time from the last server write when it knows it', () => {
    expect(delayOf(tab(), [order('preparo', 40, { updatedAtMs: NOW - min(5) })], NOW)).toBeNull()
    expect(delayOf(tab(), [order('preparo', 40)], NOW)?.level).toBe('late')
  })
  it('flags a ready order not delivered and a bill nobody answered', () => {
    expect(delayOf(tab(), [order('pronto', 6)], NOW)?.level).toBe('warn')
    const bill = tab({ billRequested: true, billRequestedAtMs: NOW - min(6) })
    expect(delayOf(bill, [], NOW)).toMatchObject({ level: 'late', reason: 'Conta pedida sem resposta' })
    expect(delayOf({ ...bill, billAck: true }, [], NOW)).toBeNull()
  })
  it('flags a seated table that never ordered', () => {
    expect(delayOf(tab({ seatedAtMs: NOW - min(12) }), [], NOW)?.level).toBe('warn')
    expect(delayOf(tab({ seatedAtMs: NOW - min(12) }), [order('cancelado', 12)], NOW)?.level).toBe('warn')
    expect(delayOf(tab({ seatedAtMs: NOW - min(12) }), [order('pronto', 1)], NOW)).toBeNull()
  })
  it('reports the worst one', () => {
    const result = delayOf(tab(), [order('enviado', 4), order('preparo', 31)], NOW)
    expect(result?.level).toBe('late')
  })
})

describe('editItems', () => {
  const items = [
    { productId: 'a', name: 'A', priceCents: 1000, qty: 2, note: '' },
    { productId: 'b', name: 'B', priceCents: 500, qty: 1, note: '' },
  ]
  it('changes quantity, drops a line at zero, removes and adds, and totals', () => {
    expect(editItems(items, [{ kind: 'qty', index: 0, qty: 3 }]).totalCents).toBe(3500)
    expect(editItems(items, [{ kind: 'qty', index: 1, qty: 0 }]).items).toHaveLength(1)
    expect(editItems(items, [{ kind: 'remove', index: 0 }]).totalCents).toBe(500)
    expect(editItems(items, [{ kind: 'add', item: { productId: 'c', name: 'C', priceCents: 700, qty: 1, note: '' } }]).totalCents).toBe(3200)
    expect(editItems(items, [{ kind: 'remove', index: 0 }, { kind: 'remove', index: 0 }]).items).toEqual([])
  })
  it('does not change the input', () => {
    editItems(items, [{ kind: 'qty', index: 0, qty: 9 }])
    expect(items[0].qty).toBe(2)
  })
})

describe('attentionSignature', () => {
  const quiet = { pending: [], bill: false, call: false, approval: false, late: false }
  it('is empty when nothing waits and changes when something new arrives', () => {
    expect(attentionSignature(quiet)).toBe('')
    const one = attentionSignature({ ...quiet, pending: ['x'] })
    expect(one).not.toBe('')
    expect(attentionSignature({ ...quiet, pending: ['x', 'y'] })).not.toBe(one)
    expect(attentionSignature({ ...quiet, pending: ['y', 'x'] })).toBe(attentionSignature({ ...quiet, pending: ['x', 'y'] }))
  })
})
