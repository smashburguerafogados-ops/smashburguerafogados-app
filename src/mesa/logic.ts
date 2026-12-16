/** A scan gives 30 minutes to order. The server clock decides; the app only mirrors it. */
export const SESSION_MS = 30 * 60_000

export type TabState = 'fila' | 'mesa' | 'fechado'

/** One atendimento: one bill, one table (or a place in the queue). */
export type Tab = {
  id: string
  hostUid: string
  table: number
  state: TabState
  openedAtMs: number
  seatedAtMs: number | null
  ordered: boolean
  billRequested: boolean
  billRequestedAtMs: number | null
  billAck: boolean
  totalCents: number
  closedAtMs: number | null
  paidWith: string
  /** Names saved when the admin closed the atendimento. Empty while open. */
  names: string[]
  /** The admin approved the atendimento's first order. */
  approved: boolean
  /** Phones the admin took out of the atendimento. They cannot join it again. */
  removed: string[]
  /** Names the admin corrected, by phone uid. */
  nameOverrides: Record<string, string>
  /** The employee who seated and serves this atendimento. Empty when the client sat alone. */
  attendant: string
  /** The client's name, as the employee typed it when seating. Empty when the client sat alone. */
  clientName: string
}

/** tables/{number}: which atendimento sits there. An empty tabId is a free table. */
export type TableSlot = {
  number: number
  tabId: string
  seatedAtMs: number | null
}

export type TableSession = {
  uid: string
  name: string
  startedAtMs: number | null
  tabId: string
  joinCode: string
}

export type TableOrderStatus = 'enviado' | 'preparo' | 'pronto' | 'cancelado' | 'recusado'

export type TableOrderItem = {
  productId: string
  name: string
  priceCents: number
  qty: number
  note: string
  /** Missing on orders sent before the app recorded the add-ons. */
  extraIds?: string[]
}

export type TableOrder = {
  id: string
  tabId: string
  customerId: string
  customerName: string
  items: TableOrderItem[]
  totalCents: number
  status: TableOrderStatus
  reason: string
  createdAtMs: number
  /** Last server write, when the panel knows it. Orders from before the panel read it have none. */
  updatedAtMs?: number | null
  /** The staff changed the items after the customer sent the order. */
  staffEdited?: boolean
  /** Written on this phone and not yet confirmed by the server. */
  pending?: boolean
}

export const ORDER_STATUSES: TableOrderStatus[] = ['enviado', 'preparo', 'pronto', 'cancelado', 'recusado']

export const CUSTOMER_STATUS: Record<TableOrderStatus, string> = {
  enviado: 'Enviado',
  preparo: 'Aceito, em preparo',
  pronto: 'Pronto, indo para a mesa',
  cancelado: 'Cancelado',
  recusado: 'Recusado',
}

export const ADMIN_STATUS: Record<TableOrderStatus, string> = {
  enviado: 'Novo',
  preparo: 'Em preparo',
  pronto: 'Pronto',
  cancelado: 'Cancelado pelo cliente',
  recusado: 'Recusado',
}

export const PAYMENT_LABEL: Record<string, string> = {
  pix: 'Pix',
  cartao: 'Cartão',
  dinheiro: 'Dinheiro',
  nao_pago: 'Não pago',
  cortesia: 'Cortesia',
}

/** Payments that go to faturamento. "Não pago" and "Cortesia" stay on the atendimento only. */
export const REVENUE_PAYMENTS = ['pix', 'cartao', 'dinheiro']

export function countsAsRevenue(paidWith: string): boolean {
  return REVENUE_PAYMENTS.includes(paidWith)
}

export function sessionEndsAt(session: Pick<TableSession, 'startedAtMs'> | null): number | null {
  if (!session || session.startedAtMs === null) return null
  return session.startedAtMs + SESSION_MS
}

export function sessionLive(session: Pick<TableSession, 'startedAtMs'> | null, now: number): boolean {
  const end = sessionEndsAt(session)
  return end !== null && now < end
}

export function sessionLeftMs(session: Pick<TableSession, 'startedAtMs'> | null, now: number): number {
  const end = sessionEndsAt(session)
  // A phone clock behind the server's must not show more than the 30 minutes.
  return end === null ? 0 : Math.min(SESSION_MS, Math.max(0, end - now))
}

/** Same test as the rules: no atendimento, or one the admin closed. Time never frees a table. */
export function tableFree(slot: TableSlot | undefined, tabs: ReadonlyMap<string, Tab>): boolean {
  if (!slot || !slot.tabId) return true
  const tab = tabs.get(slot.tabId)
  return tab?.state === 'fechado'
}

export function byId(tabs: Tab[]): Map<string, Tab> {
  return new Map(tabs.map((tab) => [tab.id, tab]))
}

export function bySlot(slots: TableSlot[]): Map<number, TableSlot> {
  return new Map(slots.map((slot) => [slot.number, slot]))
}

/** Open tables nobody holds, lowest number first. */
export function freeTables(openTables: number, slots: TableSlot[], tabs: Tab[]): number[] {
  const slotMap = bySlot(slots)
  const tabMap = byId(tabs)
  const free: number[] = []
  for (let number = 1; number <= openTables; number += 1) {
    if (tableFree(slotMap.get(number), tabMap)) free.push(number)
  }
  return free
}

/** Someone who neither ordered nor stayed inside their 30 minutes has left the queue. */
export function waitingActive(tab: Tab, now: number): boolean {
  return tab.state === 'fila' && (tab.ordered || now < tab.openedAtMs + SESSION_MS)
}

/** The queue, first come first served. */
export function queue(tabs: Tab[], now: number): Tab[] {
  return tabs
    .filter((tab) => waitingActive(tab, now))
    .sort((a, b) => a.openedAtMs - b.openedAtMs || a.id.localeCompare(b.id))
}

/** 1 for the first in line, 0 when not waiting. */
export function queuePosition(tabs: Tab[], tabId: string, now: number): number {
  return queue(tabs, now).findIndex((tab) => tab.id === tabId) + 1
}

/** The table a newcomer may take now. Nobody skips the queue. */
export function tableForNewcomer(openTables: number, slots: TableSlot[], tabs: Tab[], now: number): number | null {
  if (queue(tabs, now).length > 0) return null
  return freeTables(openTables, slots, tabs)[0] ?? null
}

export type Seating = { tab: Tab; table: number }

/** First in line goes to the lowest free table, and so on while both last. */
export function seatings(openTables: number, slots: TableSlot[], tabs: Tab[], now: number): Seating[] {
  const free = freeTables(openTables, slots, tabs)
  return queue(tabs, now)
    .slice(0, free.length)
    .map((tab, index) => ({ tab, table: free[index] }))
}

export type Housekeeping = {
  /** Atendimentos to close: waiters who left the queue. */
  expire: Tab[]
  /** Queue moves to free tables, after the expired ones are gone. */
  seat: Seating[]
  /** Waiting atendimentos whose `ordered` must follow their live orders (phones only see `ordered`). */
  ordered: Array<{ tab: Tab; ordered: boolean }>
  /** Orders still 'enviado' on an atendimento that is already closed. */
  orphans: TableOrder[]
}

/**
 * What the admin panel does on its own: keep `ordered` true only while a
 * waiting atendimento has live orders, drop stale waiters, move the queue onto
 * free tables and cancel orders left on closed atendimentos. An atendimento
 * whose orders the panel does not see yet keeps its `ordered`.
 */
export function housekeeping(openTables: number, slots: TableSlot[], tabs: Tab[], now: number, orders: TableOrder[]): Housekeeping {
  const alive = new Set(liveOrders(orders).map((order) => order.tabId))
  const known = new Set(orders.map((order) => order.tabId))
  const open = tabs.filter((tab) => tab.state !== 'fechado')
  const synced = open.map((tab) => {
    if (tab.state !== 'fila') return tab
    const ordered = alive.has(tab.id) || (tab.ordered && !known.has(tab.id))
    return ordered === tab.ordered ? tab : { ...tab, ordered }
  })
  const expire = synced.filter((tab) => tab.state === 'fila' && !waitingActive(tab, now))
  const gone = new Set(expire.map((tab) => tab.id))
  const closedTabs = tabs.filter((tab) => tab.state === 'fechado')
  const remaining = [...closedTabs, ...synced.map((tab) => (gone.has(tab.id) ? { ...tab, state: 'fechado' as const } : tab))]
  const ordered = synced
    .filter((tab, index) => !gone.has(tab.id) && tab.ordered !== open[index].ordered)
    .map((tab) => ({ tab, ordered: tab.ordered }))
  const closed = new Set(closedTabs.map((tab) => tab.id))
  const orphans = orders.filter((order) => order.status === 'enviado' && closed.has(order.tabId))
  return { expire, seat: seatings(openTables, slots, remaining, now), ordered, orphans }
}

/** A cart bigger than this goes as several orders, sent together: the rules check up to 12 lines per order. */
export const MAX_ORDER_LINES = 12

export function splitLines<T>(lines: T[], size = MAX_ORDER_LINES): T[][] {
  const chunks: T[][] = []
  for (let start = 0; start < lines.length; start += size) chunks.push(lines.slice(start, start + size))
  return chunks
}

/** What the table pays: accepted orders. Sent ones still wait for the kitchen; cancelled and refused do not count. */
export function tabTotal(orders: TableOrder[]): number {
  return orders
    .filter((order) => order.status === 'preparo' || order.status === 'pronto')
    .reduce((sum, order) => sum + order.totalCents, 0)
}

export function pendingOrders(orders: TableOrder[]): TableOrder[] {
  return orders.filter((order) => order.status === 'enviado')
}

/** Orders still with the kitchen or the floor. */
export function liveOrders(orders: TableOrder[]): TableOrder[] {
  return orders.filter((order) => order.status === 'enviado' || order.status === 'preparo' || order.status === 'pronto')
}

/** Bills asked for and not yet handled by the admin. */
export function pendingBills(tabs: Tab[]): Tab[] {
  return tabs.filter((tab) => tab.state !== 'fechado' && tab.billRequested && !tab.billAck)
}

export function makeJoinCode(random: () => number = Math.random): string {
  return String(Math.floor(random() * 10_000)).padStart(4, '0')
}

const TOKEN_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

/** The salon QR token. Random from the browser crypto, 24 characters. */
export function makeToken(bytes: Uint8Array = crypto.getRandomValues(new Uint8Array(24))): string {
  return Array.from(bytes, (byte) => TOKEN_CHARS[byte % TOKEN_CHARS.length]).join('')
}

/**
 * Where the printed QR Codes point. A fixed address, not the page the admin
 * happens to be open on, so the printed sheets survive any change of host.
 * VITE_MESA_QR_ORIGIN only exists for local runs.
 */
export const QR_ORIGIN: string = import.meta.env.VITE_MESA_QR_ORIGIN || 'https://smashburguerafogados-mesa.web.app'

/**
 * The public delivery app (GitHub Pages): the Pages host of the repo owner plus
 * the `base` of vite.config.ts, with no ?t= or &m=. A test keeps it in step
 * with both.
 */
export const DELIVERY_URL = 'https://smashburguerafogados-ops.github.io/smashburguerafogados-app/'

/** The address printed in a QR Code. Table 0 is the entrance one (next free table or the queue). */
export function scanUrl(origin: string, token: string, table = 0): string {
  const base = `${origin.replace(/\/$/, '')}/?t=${encodeURIComponent(token)}`
  return table > 0 ? `${base}&m=${table}` : base
}

/**
 * One fixed color per table. The hue steps by the golden angle, so any two neighbors differ and
 * no table number (9, 17, 30...) ever repeats the color of another one.
 */
export function tableColor(number: number): string {
  const n = Math.max(number, 1)
  const hue = Math.round((n * 137.508) % 360)
  const lightness = 58 + (n % 3) * 4
  return `hsl(${hue} 72% ${lightness}%)`
}

/** The employees' QR: one for all of them, at its own path. */
export function staffUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/atendente?s=${encodeURIComponent(token)}`
}

export type ScanChoice =
  /** The phone already has an open atendimento: back to it. */
  | { kind: 'mine' }
  /** The entrance QR: next free table, or the queue. */
  | { kind: 'entrance' }
  /** The scanned table is free. `fromQueue` when the phone hosts a waiting atendimento. */
  | { kind: 'free'; table: number; fromQueue: boolean }
  /** Another group sits there: join with their code or call the staff, never sit alone. */
  | { kind: 'taken'; table: number }
  /** The table is not open now. */
  | { kind: 'closed'; table: number }

/**
 * What a scan offers. Being at the table wins over the queue: a free table
 * goes to whoever scanned its QR.
 */
export function scanChoice(
  table: number,
  openTables: number,
  slots: TableSlot[],
  tabs: Tab[],
  mine: Tab | null,
  uid: string,
): ScanChoice {
  const open = mine !== null && mine.state !== 'fechado'
  const waitingHost = open && mine.state === 'fila' && mine.hostUid === uid
  if (open && !waitingHost) return { kind: 'mine' }
  if (table <= 0) return open ? { kind: 'mine' } : { kind: 'entrance' }
  if (table > openTables) return open ? { kind: 'mine' } : { kind: 'closed', table }
  if (tableFree(bySlot(slots).get(table), byId(tabs))) return { kind: 'free', table, fromQueue: waitingHost }
  return open ? { kind: 'mine' } : { kind: 'taken', table }
}

/** The first order of a new atendimento waits for the admin's approval before the kitchen. */
export function needsApproval(tab: Tab, orders: TableOrder[]): boolean {
  if (tab.approved) return false
  return !orders.some((order) => order.tabId === tab.id && (order.status === 'preparo' || order.status === 'pronto'))
}

/** Any table QR opens the app now, so a QR can no longer go stale. Kept so old callers still compile. */
export function qrChanged(_session: Pick<TableSession, 'startedAtMs'> | null, _qrChangedAtMs: number | null): boolean {
  return false
}

/**
 * The name a second person types to join a table, and the key the host is saved under (not the same as nameKey, which only merges one person typed twice):
 * no accents, no capitals, no punctuation, one space between words. "João  da Silva" and
 * "joao da silva" are the same name.
 */
export function masterKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
}

function titleCase(name: string): string {
  return name.toLowerCase().replace(/(^|\s)(\p{L})/gu, (_all, space: string, letter: string) => space + letter.toUpperCase())
}

/**
 * How someone who joined by the master's name shows up on orders and the bill: "Marcos (Calita)".
 * The master joining his own table (staff seated him) keeps just his name.
 */
export function joinerLabel(masterTyped: string, own: string): string {
  const ownName = own.trim().replace(/\s+/g, ' ')
  const master = titleCase(masterTyped.trim().replace(/\s+/g, ' '))
  if (masterKey(ownName) === masterKey(master)) return ownName.slice(0, 40)
  const tail = ` (${ownName})`
  return (master.slice(0, Math.max(1, 40 - tail.length)) + tail).slice(0, 40)
}

export function formatClock(ms: number | null): string {
  if (ms === null) return ''
  return new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Recife',
  }).format(new Date(ms))
}

export function formatDayClock(ms: number | null): string {
  if (ms === null) return ''
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'America/Recife',
  }).format(new Date(ms))
}

export function formatLeft(ms: number): string {
  const minutes = Math.ceil(ms / 60_000)
  return minutes <= 1 ? 'menos de 1 min' : `${minutes} min`
}

/**
 * Who is at the atendimento. A closed one shows the names saved when it closed.
 * Open ones list the phones attached to it (host first), then anyone who only
 * appears on an order, so a name survives a new scan by the same phone.
 */
export type Member = { uid: string; name: string }

/** People at an atendimento, host first, with the names the admin corrected. */
export function tabMembers(tab: Tab, sessions: TableSession[], orders: TableOrder[]): Member[] {
  const byUid = new Map<string, string>()
  const members = sessions.filter((session) => session.tabId === tab.id && session.name)
  members.sort((a, b) => (a.uid === tab.hostUid ? -1 : b.uid === tab.hostUid ? 1 : 0))
  /* An employee seated the client: the name exists before the client's phone or any order does. */
  if (tab.clientName) byUid.set(tab.hostUid, tab.clientName)
  for (const session of members) if (!byUid.has(session.uid)) byUid.set(session.uid, session.name)
  for (const order of orders) {
    if (order.tabId === tab.id && order.customerName && !byUid.has(order.customerId)) byUid.set(order.customerId, order.customerName)
  }
  return [...byUid].map(([uid, name]) => ({ uid, name: tab.nameOverrides[uid] || name }))
}

export function tabNames(tab: Tab, sessions: TableSession[], orders: TableOrder[]): string[] {
  if (tab.state === 'fechado' && tab.names.length > 0) return tab.names
  return tabMembers(tab, sessions, orders).map((member) => member.name)
}

/** The name the admin sees on an order. */
export function orderName(tab: Tab | undefined, order: TableOrder): string {
  return tab?.nameOverrides[order.customerId] || order.customerName
}

/** Same person typed twice: "  JAM " and "jam" are one name. Without a name, the phone is the person. */
export function nameKey(name: string, fallback = ''): string {
  const key = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
  return key || fallback
}

/** Where a person's card stands: the live round that is furthest from the table, or how it ended. */
export type CardStage = TableOrderStatus

const LIVE_ORDER: TableOrderStatus[] = ['enviado', 'preparo', 'pronto']

export function cardStage(orders: TableOrder[]): CardStage {
  const live = orders.filter((order) => LIVE_ORDER.includes(order.status))
  if (live.length > 0) return live.reduce((far, order) => (LIVE_ORDER.indexOf(order.status) < LIVE_ORDER.indexOf(far.status) ? order : far)).status
  const ended = [...orders].sort((a, b) => b.createdAtMs - a.createdAtMs)[0]
  return ended?.status ?? 'cancelado'
}

/** Everything one name ordered at an atendimento, all rounds together. */
export type PersonGroup = {
  key: string
  name: string
  /** Phones behind this name. More than one when two people typed the same name. */
  uids: string[]
  /** Rounds, oldest first. */
  orders: TableOrder[]
  stage: CardStage
  /** Accepted rounds only: the same rule as `tabTotal`. */
  totalCents: number
  /** Rounds still waiting for the kitchen. */
  waitingCents: number
  firstAtMs: number
  /** The round whose reason the status line already shows, when the card ended without a live round. */
  endedBy: string
}

/** One group per name, in order of the first round. The name shown is the first spelling (or the admin's correction). */
export function groupByPerson(tab: Tab | undefined, orders: TableOrder[]): PersonGroup[] {
  const sorted = [...orders].sort((a, b) => a.createdAtMs - b.createdAtMs)
  const groups = new Map<string, PersonGroup>()
  for (const order of sorted) {
    const name = orderName(tab, order)
    const key = nameKey(name, order.customerId)
    const group = groups.get(key) ?? { key, name: name.trim(), uids: [], orders: [], stage: 'cancelado' as CardStage, totalCents: 0, waitingCents: 0, firstAtMs: order.createdAtMs, endedBy: '' }
    if (!group.uids.includes(order.customerId)) group.uids.push(order.customerId)
    group.orders.push(order)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => {
    const stage = cardStage(group.orders)
    const ended = stage === 'recusado' || stage === 'cancelado' ? [...group.orders].reverse().find((order) => order.status === stage) : undefined
    return {
      ...group,
      stage,
      endedBy: ended?.id ?? '',
      totalCents: tabTotal(group.orders),
      waitingCents: pendingOrders(group.orders).reduce((sum, order) => sum + order.totalCents, 0),
    }
  })
}

/** What one atendimento has with the kitchen: the live rounds grouped by name, and what the table owes. */
export type TableGroup = {
  tabId: string
  tab: Tab | undefined
  /** Live rounds, oldest first. */
  orders: TableOrder[]
  people: PersonGroup[]
  /** Accepted rounds only, like `tabTotal`. */
  totalCents: number
  waitingCents: number
}

/** One group per open atendimento with live rounds, in order of the first round. */
export function groupByTab(tabs: ReadonlyMap<string, Tab>, orders: TableOrder[]): TableGroup[] {
  const byTab = new Map<string, TableOrder[]>()
  for (const order of [...liveOrders(orders)].sort((a, b) => a.createdAtMs - b.createdAtMs)) {
    if (tabs.get(order.tabId)?.state === 'fechado') continue
    byTab.set(order.tabId, [...(byTab.get(order.tabId) ?? []), order])
  }
  return [...byTab].map(([tabId, live]) => {
    const tab = tabs.get(tabId)
    return {
      tabId,
      tab,
      orders: live,
      people: groupByPerson(tab, live),
      totalCents: tabTotal(live),
      waitingCents: pendingOrders(live).reduce((sum, order) => sum + order.totalCents, 0),
    }
  })
}

/** The line under the person's name. `awaiting`: the first order still waits for the admin. */
export function cardStatusText(group: PersonGroup, awaiting: boolean): string {
  if (group.stage === 'enviado') {
    if (group.orders.some((order) => order.status === 'enviado' && order.pending)) return 'Enviando…'
    return awaiting ? 'Enviado, aguardando o atendente aprovar' : CUSTOMER_STATUS.enviado
  }
  if (group.stage === 'recusado' || group.stage === 'cancelado') {
    const last = [...group.orders].reverse().find((order) => order.status === group.stage)
    return last?.reason ? `${CUSTOMER_STATUS[group.stage]} · ${last.reason}` : CUSTOMER_STATUS[group.stage]
  }
  return CUSTOMER_STATUS[group.stage]
}

export type PersonItems = { uid: string; name: string; items: TableOrderItem[]; totalCents: number }

/** Accepted items of an atendimento, grouped by name like the order cards, in order of the first order. */
export function itemsByPerson(tab: Tab, orders: TableOrder[]): PersonItems[] {
  const accepted = orders.filter((order) => order.tabId === tab.id && (order.status === 'preparo' || order.status === 'pronto'))
  return groupByPerson(tab, accepted).map((group) => ({
    uid: group.uids[0],
    name: group.name,
    items: group.orders.flatMap((order) => order.items),
    totalCents: group.totalCents,
  }))
}

/** No order and no seat change for this long: the card stands out. */
export const IDLE_MS = 2 * 60 * 60 * 1000
/** Open for this long: offered in the bulk close. */
export const OLD_MS = 12 * 60 * 60 * 1000

export function lastActivityMs(tab: Tab, orders: TableOrder[]): number {
  return orders.reduce((last, order) => (order.tabId === tab.id ? Math.max(last, order.createdAtMs) : last), tab.seatedAtMs ?? tab.openedAtMs)
}

export function isIdle(tab: Tab, orders: TableOrder[], now: number): boolean {
  return tab.state === 'mesa' && now - lastActivityMs(tab, orders) >= IDLE_MS
}

export function oldTabs(tabs: Tab[], now: number): Tab[] {
  return tabs.filter((tab) => tab.state !== 'fechado' && now - tab.openedAtMs >= OLD_MS).sort((a, b) => a.openedAtMs - b.openedAtMs)
}

/**
 * A closed atendimento can be reopened while its table was not taken again:
 * the table still points at it or is free since it closed.
 */
export function canReopen(tab: Tab, slots: TableSlot[], openTables: number): boolean {
  if (tab.state !== 'fechado' || tab.table <= 0 || tab.table > openTables || tab.closedAtMs === null) return false
  const slot = bySlot(slots).get(tab.table)
  if (!slot || slot.tabId === tab.id) return true
  return slot.tabId === '' && (slot.seatedAtMs ?? 0) <= tab.closedAtMs + 60_000
}

/** tableConfig/prices: what the rules check table orders against. */
export type PriceList = Record<string, { cents: number; extras: Record<string, number> }>

type PricedProduct = { id: string; price: number; extras?: Array<{ id: string; price: number }> }

/** The price list for the products on sale now, in cents. */
export function priceList(products: PricedProduct[]): PriceList {
  const list: PriceList = {}
  for (const product of [...products].sort((a, b) => a.id.localeCompare(b.id))) {
    const extras: Record<string, number> = {}
    for (const extra of [...(product.extras ?? [])].sort((a, b) => a.id.localeCompare(b.id))) extras[extra.id] = Math.round(extra.price * 100)
    list[product.id] = { cents: Math.round(product.price * 100), extras }
  }
  return list
}

export function samePrices(a: PriceList | null, b: PriceList): boolean {
  if (!a) return false
  const keys = Object.keys(b)
  if (Object.keys(a).length !== keys.length) return false
  return keys.every((id) => {
    const left = a[id]
    const right = b[id]
    if (!left || left.cents !== right.cents) return false
    const extraKeys = Object.keys(right.extras)
    return Object.keys(left.extras).length === extraKeys.length && extraKeys.every((extra) => left.extras[extra] === right.extras[extra])
  })
}

/**
 * What a line should cost by the price list, or null when it cannot tell (an
 * older order without add-ons recorded, or a product off the list).
 */
export function expectedLineCents(item: TableOrderItem, prices: PriceList): number | null {
  const entry = prices[item.productId]
  if (!entry || !item.extraIds) return null
  let cents = entry.cents
  for (const extra of item.extraIds) {
    if (entry.extras[extra] === undefined) return null
    cents += entry.extras[extra]
  }
  return cents
}

/** How long the panel waits before it nudges (warn) and before it shouts (late), in minutes. */
export const DELAY_MINUTES = {
  /** A round the admin has not accepted. */
  enviado: { warn: 3, late: 6 },
  /** Accepted, not marked ready. */
  preparo: { warn: 20, late: 30 },
  /** Ready, not yet at the table. */
  pronto: { warn: 5, late: 10 },
  /** The bill was asked for and nobody answered. */
  conta: { warn: 2, late: 5 },
  /** Seated, nothing ordered yet. */
  parada: { warn: 10, late: 20 },
} as const

export type DelayLevel = 'warn' | 'late'
export type Delay = { level: DelayLevel; reason: string; minutes: number }

function levelFor(kind: keyof typeof DELAY_MINUTES, ms: number): DelayLevel | null {
  const minutes = ms / 60_000
  if (minutes >= DELAY_MINUTES[kind].late) return 'late'
  if (minutes >= DELAY_MINUTES[kind].warn) return 'warn'
  return null
}

/** The worst delay of an atendimento, or null when everything is on time. */
export function delayOf(tab: Tab, orders: TableOrder[], now: number): Delay | null {
  const found: Array<Delay & { rank: number }> = []
  const add = (kind: keyof typeof DELAY_MINUTES, since: number | null, reason: string) => {
    if (since === null || since <= 0) return
    const level = levelFor(kind, now - since)
    if (level) found.push({ level, reason, minutes: Math.floor((now - since) / 60_000), rank: level === 'late' ? 2 : 1 })
  }
  const own = orders.filter((order) => order.tabId === tab.id)
  for (const order of own) {
    if (order.pending) continue
    if (order.status === 'enviado') add('enviado', order.createdAtMs, 'Pedido sem aceite')
    if (order.status === 'preparo') add('preparo', order.updatedAtMs ?? order.createdAtMs, 'Pedido demorando no preparo')
    if (order.status === 'pronto') add('pronto', order.updatedAtMs ?? order.createdAtMs, 'Pedido pronto, não entregue')
  }
  if (tab.billRequested && !tab.billAck) add('conta', tab.billRequestedAtMs, 'Conta pedida sem resposta')
  if (tab.state === 'mesa' && !own.some((order) => liveOrders([order]).length > 0 || order.status === 'pronto') && !tab.billRequested) {
    if (!own.some((order) => order.status !== 'cancelado' && order.status !== 'recusado')) add('parada', tab.seatedAtMs, 'Mesa sentada sem pedido')
  }
  found.sort((a, b) => b.rank - a.rank || b.minutes - a.minutes)
  const worst = found[0]
  return worst ? { level: worst.level, reason: worst.reason, minutes: worst.minutes } : null
}

/** What the admin changes in one line of a round. */
export type ItemEdit =
  | { kind: 'qty'; index: number; qty: number }
  | { kind: 'remove'; index: number }
  | { kind: 'add'; item: TableOrderItem }

/** The items after the edits, and what they cost. Quantities below 1 drop the line. */
export function editItems(items: TableOrderItem[], edits: ItemEdit[]): { items: TableOrderItem[]; totalCents: number } {
  let next = items.map((item) => ({ ...item }))
  for (const edit of edits) {
    if (edit.kind === 'qty') next = next.map((item, index) => (index === edit.index ? { ...item, qty: edit.qty } : item))
    else if (edit.kind === 'remove') next = next.filter((_, index) => index !== edit.index)
    else next = [...next, { ...edit.item }]
  }
  next = next.filter((item) => item.qty >= 1)
  return { items: next, totalCents: next.reduce((sum, item) => sum + item.priceCents * item.qty, 0) }
}

/** What would make this atendimento blink on the panel: new rounds, the bill, a call, a delay. Empty when quiet. */
export function attentionSignature(parts: { pending: string[]; bill: boolean; call: boolean; approval: boolean; late: boolean }): string {
  if (parts.pending.length === 0 && !parts.bill && !parts.call && !parts.approval && !parts.late) return ''
  return [parts.pending.slice().sort().join(','), parts.bill ? 'b' : '', parts.call ? 'c' : '', parts.approval ? 'a' : '', parts.late ? 'l' : ''].join('|')
}
