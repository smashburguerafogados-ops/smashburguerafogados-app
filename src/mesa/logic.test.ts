import { describe, expect, it } from 'vitest'
import {
  IDLE_MS,
  cardStage,
  cardStatusText,
  groupByPerson,
  groupByTab,
  joinerLabel,
  masterKey,
  nameKey,
  OLD_MS,
  SESSION_MS,
  canReopen,
  countsAsRevenue,
  expectedLineCents,
  priceList,
  samePrices,
  freeTables,
  isIdle,
  itemsByPerson,
  oldTabs,
  orderName,
  tabMembers,
  housekeeping,
  makeJoinCode,
  makeToken,
  needsApproval,
  pendingBills,
  qrChanged,
  queue,
  queuePosition,
  scanChoice,
  QR_ORIGIN,
  scanUrl,
  seatings,
  sessionLeftMs,
  splitLines,
  sessionLive,
  tabNames,
  tabTotal,
  tableForNewcomer,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'

const T0 = Date.UTC(2026, 11, 3, 22, 0)
const MIN = 60_000

function tab(id: string, extra: Partial<Tab> = {}): Tab {
  return {
    id,
    hostUid: `host-${id}`,
    table: 0,
    state: 'fila',
    openedAtMs: T0,
    seatedAtMs: null,
    ordered: false,
    billRequested: false,
    billRequestedAtMs: null,
    billAck: false,
    totalCents: 0,
    closedAtMs: null,
    paidWith: '',
    names: [],
    approved: false,
    removed: [],
    nameOverrides: {},
    attendant: '',
    clientName: '',
    ...extra,
  }
}

function seated(id: string, table: number, extra: Partial<Tab> = {}): Tab {
  return tab(id, { state: 'mesa', table, seatedAtMs: T0, ...extra })
}

function slot(number: number, tabId: string, seatedAtMs = T0): TableSlot {
  return { number, tabId, seatedAtMs }
}

function order(id: string, status: TableOrder['status'], totalCents: number): TableOrder {
  return { id, tabId: 't', customerId: 'c', customerName: 'Ana', items: [], totalCents, status, reason: '', createdAtMs: T0 }
}

describe('session of 30 minutes from the scan', () => {
  it('is live until 30 minutes after the server start and not a moment later', () => {
    const session = { startedAtMs: T0 }
    expect(sessionLive(session, T0)).toBe(true)
    expect(sessionLive(session, T0 + SESSION_MS - 1)).toBe(true)
    expect(sessionLive(session, T0 + SESSION_MS)).toBe(false)
    expect(sessionLeftMs(session, T0 + 25 * MIN)).toBe(5 * MIN)
    expect(sessionLeftMs(session, T0 + 40 * MIN)).toBe(0)
    expect(sessionLeftMs(session, T0 - 5000)).toBe(SESSION_MS)
  })

  it('has no time before the server answered the scan', () => {
    expect(sessionLive({ startedAtMs: null }, T0)).toBe(false)
    expect(sessionLive(null, T0)).toBe(false)
  })
})

describe('free tables', () => {
  it('gives the lowest open table nobody holds', () => {
    const tabs = [seated('a', 1)]
    expect(freeTables(3, [slot(1, 'a')], tabs)).toEqual([2, 3])
    expect(tableForNewcomer(3, [slot(1, 'a')], tabs, T0 + MIN)).toBe(2)
  })

  it('never offers a table above the open count', () => {
    expect(freeTables(0, [], [])).toEqual([])
    expect(freeTables(2, [], [])).toEqual([1, 2])
  })

  it('frees a table whose atendimento closed', () => {
    const tabs = [seated('a', 1, { state: 'fechado' })]
    expect(freeTables(1, [slot(1, 'a')], tabs)).toEqual([1])
  })

  it('never frees a table by time, with or without orders; only closing frees it', () => {
    const tabs = [seated('a', 1), seated('b', 2, { ordered: true })]
    const slots = [slot(1, 'a'), slot(2, 'b')]
    expect(freeTables(2, slots, tabs)).toEqual([])
    const closed = [seated('a', 1, { state: 'fechado' }), seated('b', 2, { ordered: true })]
    expect(freeTables(2, slots, closed)).toEqual([1])
  })

  it('treats a table pointing at an atendimento not loaded yet as taken', () => {
    expect(freeTables(1, [slot(1, 'ghost')], [])).toEqual([])
  })
})

describe('queue', () => {
  it('serves first come, first served', () => {
    const tabs = [tab('late', { openedAtMs: T0 + 5 * MIN }), tab('early', { openedAtMs: T0 + MIN })]
    expect(queue(tabs, T0 + 6 * MIN).map((entry) => entry.id)).toEqual(['early', 'late'])
    expect(queuePosition(tabs, 'late', T0 + 6 * MIN)).toBe(2)
  })

  it('makes a newcomer wait while anyone is in line, even with a free table', () => {
    expect(tableForNewcomer(2, [], [tab('w')], T0 + MIN)).toBeNull()
  })

  it('drops a waiter who neither ordered nor came back in 30 minutes, keeps one who ordered', () => {
    const tabs = [tab('idle'), tab('hungry', { ordered: true })]
    expect(queue(tabs, T0 + 31 * MIN).map((entry) => entry.id)).toEqual(['hungry'])
  })

  it('moves the line onto free tables in order', () => {
    const tabs = [seated('a', 1, { ordered: true }), tab('w1', { openedAtMs: T0 + MIN }), tab('w2', { openedAtMs: T0 + 2 * MIN })]
    const moves = seatings(3, [slot(1, 'a')], tabs, T0 + 3 * MIN)
    expect(moves.map((move) => [move.tab.id, move.table])).toEqual([
      ['w1', 2],
      ['w2', 3],
    ])
  })
})

describe('housekeeping done by the admin panel', () => {
  it('keeps a seated table that never ordered, however long it waits', () => {
    const tabs = [seated('idle', 1), tab('w1', { openedAtMs: T0 + 10 * MIN, ordered: true })]
    const plan = housekeeping(1, [slot(1, 'idle')], tabs, T0 + 3 * 60 * MIN, [])
    expect(plan.expire).toEqual([])
    expect(plan.seat).toEqual([])
  })

  it('drops a stale waiter and seats the next one on a table the admin closed', () => {
    const tabs = [
      seated('done', 1, { state: 'fechado' }),
      tab('stale', { openedAtMs: T0 }),
      tab('w1', { openedAtMs: T0 + 20 * MIN, ordered: true }),
    ]
    const plan = housekeeping(1, [slot(1, 'done')], tabs, T0 + 31 * MIN, [])
    expect(plan.expire.map((entry) => entry.id)).toEqual(['stale'])
    expect(plan.seat.map((move) => [move.tab.id, move.table])).toEqual([['w1', 1]])
  })

  it('counts live orders, not the ordered flag: a waiter whose orders were all refused leaves the line', () => {
    const tabs = [seated('busy', 1, { ordered: true }), tab('w1', { ordered: true }), tab('w2', { openedAtMs: T0 + MIN })]
    const refused = { ...order('o1', 'recusado', 900), tabId: 'w1' }
    const sent = { ...order('o2', 'enviado', 900), tabId: 'w2' }
    const plan = housekeeping(1, [slot(1, 'busy')], tabs, T0 + 31 * MIN, [refused, sent])
    expect(plan.expire.map((entry) => entry.id)).toEqual(['w1'])
    expect(plan.ordered.map(({ tab, ordered }) => [tab.id, ordered])).toEqual([['w2', true]])
  })

  it('syncs ordered back to false while the waiter is still inside the 30 minutes', () => {
    const tabs = [tab('w1', { ordered: true })]
    const cancelled = { ...order('o1', 'cancelado', 900), tabId: 'w1' }
    const plan = housekeeping(0, [], tabs, T0 + 5 * MIN, [cancelled])
    expect(plan.expire).toEqual([])
    expect(plan.ordered.map(({ tab, ordered }) => [tab.id, ordered])).toEqual([['w1', false]])
  })

  it('keeps ordered when the panel has not seen the orders of that atendimento yet', () => {
    const plan = housekeeping(0, [], [tab('w1', { ordered: true })], T0 + 40 * MIN, [])
    expect(plan.expire).toEqual([])
    expect(plan.ordered).toEqual([])
  })

  it('finds orders still pending on a closed atendimento', () => {
    const tabs = [tab('gone', { state: 'fechado' }), tab('w1')]
    const orders = [{ ...order('a', 'enviado', 900), tabId: 'gone' }, { ...order('b', 'recusado', 900), tabId: 'gone' }, { ...order('c', 'enviado', 900), tabId: 'w1' }]
    expect(housekeeping(0, [], tabs, T0, orders).orphans.map((entry) => entry.id)).toEqual(['a'])
  })

  it('splits a big cart into orders of up to 12 lines', () => {
    expect(splitLines(Array.from({ length: 25 }, (_, index) => index)).map((chunk) => chunk.length)).toEqual([12, 12, 1])
    expect(splitLines([])).toEqual([])
  })

  it('leaves live waiters alone', () => {
    const tabs = [seated('busy', 1, { ordered: true }), tab('w1', { openedAtMs: T0 + 20 * MIN })]
    const plan = housekeeping(1, [slot(1, 'busy')], tabs, T0 + 31 * MIN, [])
    expect(plan.expire).toEqual([])
    expect(plan.seat).toEqual([])
  })
})

describe('bill', () => {
  it('counts only accepted orders', () => {
    const orders = [order('1', 'preparo', 2500), order('2', 'pronto', 1000), order('3', 'enviado', 900), order('4', 'cancelado', 700), order('5', 'recusado', 500)]
    expect(tabTotal(orders)).toBe(3500)
  })

  it('rings for a bill until the admin handles it or closes the table', () => {
    const tabs = [seated('a', 1, { billRequested: true }), seated('b', 2, { billRequested: true, billAck: true }), seated('c', 3, { billRequested: true, state: 'fechado' })]
    expect(pendingBills(tabs).map((entry) => entry.id)).toEqual(['a'])
  })
})

describe('codes and QR', () => {
  it('makes a 4-digit join code', () => {
    expect(makeJoinCode(() => 0)).toBe('0000')
    expect(makeJoinCode(() => 0.0421)).toBe('0421')
    expect(makeJoinCode(() => 0.99999)).toBe('9999')
  })

  it('makes a 24-character token and a scan address with it', () => {
    const token = makeToken(new Uint8Array(24).fill(7))
    expect(token).toHaveLength(24)
    expect(makeToken()).not.toBe(makeToken())
    expect(scanUrl('https://smashburguerafogados-mesa.web.app/', token)).toBe(`https://smashburguerafogados-mesa.web.app/?t=${token}`)
    expect(scanUrl('https://smashburguerafogados-mesa.web.app', token, 4)).toBe(`https://smashburguerafogados-mesa.web.app/?t=${token}&m=4`)
  })

  it('prints the QR with the fixed table site address, whatever page shows the sheet', () => {
    expect(QR_ORIGIN).toBe('https://smashburguerafogados-mesa.web.app')
    expect(scanUrl(QR_ORIGIN, 'abc', 3)).toBe('https://smashburguerafogados-mesa.web.app/?t=abc&m=3')
  })

  it('says the QR changed only when the admin generated one after the scan', () => {
    // Any table QR opens the app now, so a QR never goes stale.
    expect(qrChanged({ startedAtMs: T0 }, T0 + 1)).toBe(false)
    expect(qrChanged({ startedAtMs: T0 }, T0 - 1)).toBe(false)
    expect(qrChanged({ startedAtMs: T0 }, null)).toBe(false)
    expect(qrChanged(null, T0)).toBe(false)
    expect(qrChanged({ startedAtMs: null }, T0)).toBe(false)
  })
})

describe('scanChoice (one QR per table)', () => {
  const slots = [slot(1, 'a'), slot(2, '')]
  const tabs = [seated('a', 1), tab('w', { hostUid: 'me', openedAtMs: T0 })]

  it('offers the scanned table when free, even with people in the queue', () => {
    expect(scanChoice(2, 3, slots, tabs, null, 'me')).toEqual({ kind: 'free', table: 2, fromQueue: false })
    expect(scanChoice(3, 3, slots, tabs, null, 'me')).toEqual({ kind: 'free', table: 3, fromQueue: false })
  })

  it('never seats a newcomer at a table another group holds', () => {
    expect(scanChoice(1, 3, slots, tabs, null, 'me')).toEqual({ kind: 'taken', table: 1 })
    expect(scanChoice(5, 3, slots, tabs, null, 'me')).toEqual({ kind: 'closed', table: 5 })
  })

  it('takes the phone back to its own atendimento', () => {
    const mine = seated('a', 1, { hostUid: 'me' })
    expect(scanChoice(1, 3, slots, tabs, mine, 'me')).toEqual({ kind: 'mine' })
    expect(scanChoice(2, 3, slots, tabs, mine, 'me')).toEqual({ kind: 'mine' })
    expect(scanChoice(0, 3, slots, tabs, mine, 'me')).toEqual({ kind: 'mine' })
  })

  it('moves the host of a waiting atendimento to the free table they scanned', () => {
    const waiting = tabs[1]
    expect(scanChoice(2, 3, slots, tabs, waiting, 'me')).toEqual({ kind: 'free', table: 2, fromQueue: true })
    expect(scanChoice(1, 3, slots, tabs, waiting, 'me')).toEqual({ kind: 'mine' })
    expect(scanChoice(2, 3, slots, tabs, waiting, 'guest')).toEqual({ kind: 'mine' })
  })

  it('keeps the entrance QR as before and starts over after the atendimento closed', () => {
    expect(scanChoice(0, 3, slots, tabs, null, 'me')).toEqual({ kind: 'entrance' })
    const closed = seated('a', 1, { hostUid: 'me', state: 'fechado' })
    expect(scanChoice(2, 3, slots, tabs, closed, 'me')).toEqual({ kind: 'free', table: 2, fromQueue: false })
  })
})

describe('needsApproval', () => {
  const at = (status: TableOrder['status'], tabId = 'a') => ({ ...order('o', status, 1000), tabId })

  it('holds the first order of a new atendimento until the admin approves', () => {
    const open = seated('a', 1)
    expect(needsApproval(open, [])).toBe(true)
    expect(needsApproval(open, [at('enviado'), at('recusado')])).toBe(true)
    expect(needsApproval(open, [at('preparo', 'b')])).toBe(true)
    expect(needsApproval({ ...open, approved: true }, [at('enviado')])).toBe(false)
  })

  it('does not hold atendimentos that already had an order accepted', () => {
    expect(needsApproval(seated('a', 1), [at('preparo')])).toBe(false)
    expect(needsApproval(seated('a', 1), [at('pronto')])).toBe(false)
  })
})

describe('tabNames', () => {
  const session = (uid: string, name: string, tabId: string): TableSession => ({ uid, name, startedAtMs: T0, tabId, joinCode: '' })
  const order = (id: string, customerId: string, customerName: string, tabId = 'a'): TableOrder => ({
    id,
    tabId,
    customerId,
    customerName,
    items: [],
    totalCents: 1000,
    status: 'pronto',
    reason: '',
    createdAtMs: T0,
  })

  it('lists the phones at the atendimento, host first', () => {
    const open = tab('a', { hostUid: 'h', state: 'mesa', table: 2 })
    const sessions = [session('g', 'Bia', 'a'), session('h', 'Ana', 'a'), session('z', 'Outro', 'b')]
    expect(tabNames(open, sessions, [])).toEqual(['Ana', 'Bia'])
  })

  it('keeps a name that only appears on an order, once per phone', () => {
    const open = tab('a', { hostUid: 'h', state: 'mesa', table: 2 })
    const sessions = [session('h', 'Ana', 'a')]
    const orders = [order('1', 'h', 'Ana'), order('2', 'g', 'Bia'), order('3', 'g', 'Bia'), order('4', 'x', 'Fora', 'b')]
    expect(tabNames(open, sessions, orders)).toEqual(['Ana', 'Bia'])
  })

  it('still names an atendimento after the phone scanned again and 24 hours passed', () => {
    const closed = tab('a', { hostUid: 'h', state: 'fechado', table: 2 })
    expect(tabNames(closed, [session('h', 'Ana', 'novo')], [order('1', 'h', 'Ana')])).toEqual(['Ana'])
    expect(tabNames(closed, [], [])).toEqual([])
  })

  it('uses the names saved at closing over anything else', () => {
    const closed = tab('a', { hostUid: 'h', state: 'fechado', table: 2, names: ['Ana', 'Bia'], paidWith: 'pix' })
    expect(tabNames(closed, [session('h', 'Trocou', 'a')], [order('1', 'h', 'Outro')])).toEqual(['Ana', 'Bia'])
  })
})

describe('closing and bills (S20, S22, S24, S25, S3/S29)', () => {
  const item = (name: string, priceCents: number) => ({ productId: name, name, priceCents, qty: 1, note: '' })
  const by = (id: string, customerId: string, customerName: string, status: TableOrder['status'], items: ReturnType<typeof item>[]): TableOrder => ({
    id,
    tabId: 'm',
    customerId,
    customerName,
    items,
    totalCents: items.reduce((sum, line) => sum + line.priceCents, 0),
    status,
    reason: '',
    createdAtMs: T0,
  })

  it('keeps "não pago" and "cortesia" out of faturamento', () => {
    expect(['pix', 'cartao', 'dinheiro'].every(countsAsRevenue)).toBe(true)
    expect(countsAsRevenue('nao_pago')).toBe(false)
    expect(countsAsRevenue('cortesia')).toBe(false)
    expect(countsAsRevenue('')).toBe(false)
  })

  it('groups the accepted items by person, with the corrected names', () => {
    const mesa = seated('m', 1, { hostUid: 'a', nameOverrides: { b: 'Beatriz' } })
    const orders = [
      by('1', 'a', 'Ana', 'preparo', [item('Smash', 2800)]),
      by('2', 'b', 'Bia', 'pronto', [item('Batata', 1600), item('Refri', 700)]),
      by('3', 'a', 'Ana', 'pronto', [item('Suco', 1000)]),
      by('4', 'b', 'Bia', 'recusado', [item('Onion', 1800)]),
      by('5', 'a', 'Ana', 'enviado', [item('Smash', 2800)]),
    ]
    expect(itemsByPerson(mesa, orders)).toEqual([
      { uid: 'a', name: 'Ana', items: [item('Smash', 2800), item('Suco', 1000)], totalCents: 3800 },
      { uid: 'b', name: 'Beatriz', items: [item('Batata', 1600), item('Refri', 700)], totalCents: 2300 },
    ])
    expect(orderName(mesa, orders[1])).toBe('Beatriz')
    const sessions: TableSession[] = [
      { uid: 'b', name: 'Bia', startedAtMs: T0, tabId: 'm', joinCode: '1234' },
      { uid: 'a', name: 'Ana', startedAtMs: T0, tabId: 'm', joinCode: '' },
    ]
    expect(tabMembers(mesa, sessions, orders)).toEqual([
      { uid: 'a', name: 'Ana' },
      { uid: 'b', name: 'Beatriz' },
    ])
    expect(tabNames(mesa, sessions, orders)).toEqual(['Ana', 'Beatriz'])
  })

  it('reopens only while the table was not taken again', () => {
    const closed = seated('m', 2, { state: 'fechado', closedAtMs: T0 + 60 * MIN })
    expect(canReopen(closed, [slot(2, '', T0 + 60 * MIN)], 3)).toBe(true)
    expect(canReopen(closed, [slot(2, 'm')], 3)).toBe(true)
    expect(canReopen(closed, [], 3)).toBe(true)
    expect(canReopen(closed, [slot(2, 'outra', T0 + 70 * MIN)], 3)).toBe(false)
    expect(canReopen(closed, [slot(2, '', T0 + 90 * MIN)], 3)).toBe(false)
    expect(canReopen(closed, [slot(2, '', T0 + 60 * MIN)], 1)).toBe(false)
    expect(canReopen({ ...closed, table: 0, state: 'fechado' }, [], 3)).toBe(false)
    expect(canReopen(seated('m', 2), [slot(2, 'm')], 3)).toBe(false)
  })

  it('marks tables without activity for 2 hours and offers atendimentos open for 12 hours', () => {
    const mesa = seated('m', 1)
    const orders = [by('1', 'a', 'Ana', 'preparo', [item('Smash', 2800)])]
    expect(isIdle(mesa, [], T0 + IDLE_MS - 1)).toBe(false)
    expect(isIdle(mesa, [], T0 + IDLE_MS)).toBe(true)
    expect(isIdle(mesa, [{ ...orders[0], createdAtMs: T0 + 60 * MIN }], T0 + IDLE_MS)).toBe(false)
    const old = seated('velha', 2, { openedAtMs: T0 - OLD_MS })
    const waiting = tab('fila', { openedAtMs: T0 - OLD_MS - MIN, ordered: true })
    expect(oldTabs([mesa, old, waiting, { ...old, id: 'f', state: 'fechado' }], T0).map((entry) => entry.id)).toEqual(['fila', 'velha'])
  })
})

describe('price list for the rules (S30)', () => {
  const products = [
    { id: 'smash', price: 28, extras: [{ id: 'bacon', price: 5 }, { id: 'cheddar', price: 4.5 }] },
    { id: 'refri', price: 7 },
  ]

  it('turns the menu into cents and notices any change', () => {
    const list = priceList(products)
    expect(list).toEqual({ refri: { cents: 700, extras: {} }, smash: { cents: 2800, extras: { bacon: 500, cheddar: 450 } } })
    expect(samePrices(list, priceList([...products].reverse()))).toBe(true)
    expect(samePrices(null, list)).toBe(false)
    expect(samePrices(list, priceList([{ ...products[0], price: 29 }, products[1]]))).toBe(false)
    expect(samePrices(list, priceList([products[0]]))).toBe(false)
    expect(samePrices(list, priceList([{ ...products[0], extras: [{ id: 'bacon', price: 6 }, { id: 'cheddar', price: 4.5 }] }, products[1]]))).toBe(false)
  })

  it('knows what a line should cost, and says so only when it can tell', () => {
    const list = priceList(products)
    const line = { productId: 'smash', name: 'Smash', priceCents: 3300, qty: 2, note: '' }
    expect(expectedLineCents({ ...line, extraIds: ['bacon'] }, list)).toBe(3300)
    expect(expectedLineCents({ ...line, extraIds: ['bacon', 'cheddar'] }, list)).toBe(3750)
    expect(expectedLineCents({ ...line, extraIds: [] }, list)).toBe(2800)
    expect(expectedLineCents(line, list)).toBeNull()
    expect(expectedLineCents({ ...line, extraIds: ['ovo'] }, list)).toBeNull()
    expect(expectedLineCents({ ...line, productId: 'sumiu', extraIds: [] }, list)).toBeNull()
  })
})

describe('one card per name (groupByPerson)', () => {
  const line = (name: string, priceCents: number) => ({ productId: name, name, priceCents, qty: 1, note: '' })
  const round = (id: string, customerId: string, customerName: string, status: TableOrder['status'], cents: number, minute: number, reason = ''): TableOrder => ({
    id,
    tabId: 'm',
    customerId,
    customerName,
    items: [line(id, cents)],
    totalCents: cents,
    status,
    reason,
    createdAtMs: T0 + minute * MIN,
  })
  const mesa = seated('m', 1, { hostUid: 'a' })

  it('ignores case, accents and extra spaces in the name', () => {
    expect(nameKey('  JAM ')).toBe('jam')
    expect(nameKey('Jam')).toBe('jam')
    expect(nameKey('João   Silva')).toBe('joao silva')
    expect(nameKey('JOAO silva')).toBe('joao silva')
    expect(nameKey('   ', 'uid-1')).toBe('uid-1')
  })

  it('joins the rounds of the same name and keeps different names apart', () => {
    const orders = [
      round('1', 'a', 'Jam', 'pronto', 13100, 0),
      round('3', 'b', 'Bia', 'enviado', 5000, 24),
      round('2', 'a', 'jam ', 'preparo', 1000, 21),
    ]
    const groups = groupByPerson(mesa, orders)
    expect(groups.map((g) => g.name)).toEqual(['Jam', 'Bia'])
    expect(groups[0].orders.map((o) => o.id)).toEqual(['1', '2'])
    expect(groups[0].totalCents).toBe(14100)
    expect(groups[0].waitingCents).toBe(0)
    expect(groups[1].orders.map((o) => o.id)).toEqual(['3'])
    expect(groups[1].totalCents).toBe(0)
    expect(groups[1].waitingCents).toBe(5000)
    expect(groups.reduce((sum, g) => sum + g.totalCents, 0)).toBe(tabTotal(orders))
  })

  it('merges two phones that typed the same name, and the admin correction splits them', () => {
    const orders = [round('1', 'a', 'João', 'preparo', 2000, 0), round('2', 'b', 'JOÃO', 'preparo', 3000, 5)]
    const same = groupByPerson(mesa, orders)
    expect(same).toHaveLength(1)
    expect(same[0].uids).toEqual(['a', 'b'])
    expect(same[0].totalCents).toBe(5000)
    const split = groupByPerson({ ...mesa, nameOverrides: { b: 'João do bar' } }, orders)
    expect(split.map((g) => g.name)).toEqual(['João', 'João do bar'])
  })

  it('has no name: the phone is the person', () => {
    const groups = groupByPerson(mesa, [round('1', 'a', '', 'preparo', 100, 0), round('2', 'b', ' ', 'preparo', 100, 1), round('3', 'a', '', 'pronto', 100, 2)])
    expect(groups.map((g) => g.uids)).toEqual([['a'], ['b']])
  })

  it('takes the stage of the round furthest from the table', () => {
    expect(cardStage([round('1', 'a', 'Jam', 'pronto', 1, 0), round('2', 'a', 'Jam', 'preparo', 1, 1)])).toBe('preparo')
    expect(cardStage([round('1', 'a', 'Jam', 'pronto', 1, 0), round('2', 'a', 'Jam', 'enviado', 1, 1)])).toBe('enviado')
    expect(cardStage([round('1', 'a', 'Jam', 'pronto', 1, 0), round('2', 'a', 'Jam', 'pronto', 1, 1)])).toBe('pronto')
    expect(cardStage([round('1', 'a', 'Jam', 'recusado', 1, 0), round('2', 'a', 'Jam', 'preparo', 1, 1)])).toBe('preparo')
    expect(cardStage([round('1', 'a', 'Jam', 'recusado', 1, 0), round('2', 'a', 'Jam', 'cancelado', 1, 1)])).toBe('cancelado')
    expect(cardStage([round('1', 'a', 'Jam', 'cancelado', 1, 0), round('2', 'a', 'Jam', 'recusado', 1, 1)])).toBe('recusado')
  })

  it('counts only accepted rounds and mutes the ended ones', () => {
    const [group] = groupByPerson(mesa, [
      round('1', 'a', 'Jam', 'pronto', 1000, 0),
      round('2', 'a', 'Jam', 'preparo', 2000, 1),
      round('3', 'a', 'Jam', 'enviado', 400, 2),
      round('4', 'a', 'Jam', 'recusado', 800, 3),
      round('5', 'a', 'Jam', 'cancelado', 900, 4),
    ])
    expect(group.totalCents).toBe(3000)
    expect(group.waitingCents).toBe(400)
    expect(group.stage).toBe('enviado')
  })

  it('writes the status line for each stage', () => {
    const one = (status: TableOrder['status'], extra: Partial<TableOrder> = {}) => groupByPerson(mesa, [{ ...round('1', 'a', 'Jam', status, 100, 0), ...extra }])[0]
    expect(cardStatusText(one('enviado'), true)).toBe('Enviado, aguardando o atendente aprovar')
    expect(cardStatusText(one('enviado'), false)).toBe('Enviado')
    expect(cardStatusText(one('enviado', { pending: true }), true)).toBe('Enviando…')
    expect(cardStatusText(one('preparo'), true)).toBe('Aceito, em preparo')
    expect(cardStatusText(one('pronto'), false)).toBe('Pronto, indo para a mesa')
    expect(cardStatusText(one('recusado', { reason: 'Acabou o pão' }), false)).toBe('Recusado · Acabou o pão')
    expect(cardStatusText(one('cancelado'), false)).toBe('Cancelado')
  })

  it('groups the bill by name as well', () => {
    const orders = [round('1', 'a', 'Jam', 'preparo', 1000, 0), round('2', 'b', 'jam', 'pronto', 500, 1), round('3', 'c', 'Bia', 'pronto', 700, 2)]
    expect(itemsByPerson(mesa, orders).map((p) => [p.name, p.totalCents])).toEqual([
      ['Jam', 1500],
      ['Bia', 700],
    ])
  })

  it('groups the live rounds by table, with what each table owes', () => {
    const tabs = new Map([
      ['m', mesa],
      ['n', seated('n', 2)],
      ['f', seated('f', 3, { state: 'fechado' })],
    ])
    const at = (id: string, tabId: string, status: TableOrder['status'], cents: number, minute: number): TableOrder => ({ ...round(id, 'a', 'Ana', status, cents, minute), tabId })
    const groups = groupByTab(tabs, [
      at('1', 'm', 'pronto', 1000, 5),
      at('2', 'n', 'preparo', 700, 1),
      at('3', 'm', 'enviado', 300, 6),
      at('4', 'm', 'recusado', 900, 7),
      at('5', 'f', 'preparo', 500, 8),
    ])
    expect(groups.map((g) => g.tabId)).toEqual(['n', 'm'])
    expect(groups[1].orders.map((o) => o.id)).toEqual(['1', '3'])
    expect(groups[1].totalCents).toBe(1000)
    expect(groups[1].waitingCents).toBe(300)
    expect(groups[1].people).toHaveLength(1)
  })

  it('does not repeat the reason in the round the status line already shows', () => {
    const [group] = groupByPerson(mesa, [round('1', 'a', 'Jam', 'recusado', 100, 0, 'Sem estoque'), round('2', 'a', 'Jam', 'recusado', 100, 1, 'Fechou a cozinha')])
    expect(group.endedBy).toBe('2')
    expect(groupByPerson(mesa, [round('1', 'a', 'Jam', 'preparo', 100, 0)])[0].endedBy).toBe('')
  })
})

describe('nome do cliente da mesa', () => {
  it('ignora acento, maiúscula, pontuação e espaço a mais', () => {
    expect(masterKey('  João   da Silva ')).toBe('joao da silva')
    expect(masterKey('JOAO DA SILVA')).toBe('joao da silva')
    expect(masterKey("Ana-Maria D'Ávila")).toBe('ana maria d avila')
    expect(masterKey('   ')).toBe('')
  })

  it('mostra quem entrou pelo nome do primeiro cliente como "Marcos (Calita)"', () => {
    expect(joinerLabel('marcos', 'Calita')).toBe('Marcos (Calita)')
    expect(joinerLabel('joão da silva', 'Ana')).toBe('João Da Silva (Ana)')
    expect(joinerLabel('CÂMILA', 'Calita')).toBe('Câmila (Calita)')
  })

  it('o próprio cliente que o garçom sentou fica só com o nome', () => {
    expect(joinerLabel('marcos', 'Marcos')).toBe('Marcos')
    expect(joinerLabel('JOÃO', 'joao')).toBe('joao')
  })

  it('cabe nos 40 caracteres do nome', () => {
    const label = joinerLabel('a'.repeat(60), 'Calita')
    expect(label.length).toBeLessThanOrEqual(40)
    expect(label.endsWith('(Calita)')).toBe(true)
  })
})
