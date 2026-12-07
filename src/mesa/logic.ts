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

/** A seated atendimento that never ordered gives its table back 30 minutes after sitting down. */
export function unusedExpired(tab: Tab, now: number): boolean {
  if (tab.state !== 'mesa' || tab.ordered) return false
  const since = tab.seatedAtMs ?? tab.openedAtMs
  return now > since + SESSION_MS
}

/** Same test as the rules: no atendimento, a closed one, or one that never ordered in 30 minutes. */
export function tableFree(slot: TableSlot | undefined, tabs: ReadonlyMap<string, Tab>, now: number): boolean {
  if (!slot || !slot.tabId) return true
  const tab = tabs.get(slot.tabId)
  if (!tab) return false
  if (tab.state === 'fechado') return true
  if (tab.ordered) return false
  return now > (slot.seatedAtMs ?? tab.seatedAtMs ?? tab.openedAtMs) + SESSION_MS
}

export function byId(tabs: Tab[]): Map<string, Tab> {
  return new Map(tabs.map((tab) => [tab.id, tab]))
}

export function bySlot(slots: TableSlot[]): Map<number, TableSlot> {
  return new Map(slots.map((slot) => [slot.number, slot]))
}

/** Open tables nobody holds, lowest number first. */
export function freeTables(openTables: number, slots: TableSlot[], tabs: Tab[], now: number): number[] {
  const slotMap = bySlot(slots)
  const tabMap = byId(tabs)
  const free: number[] = []
  for (let number = 1; number <= openTables; number += 1) {
    if (tableFree(slotMap.get(number), tabMap, now)) free.push(number)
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
  return freeTables(openTables, slots, tabs, now)[0] ?? null
}

export type Seating = { tab: Tab; table: number }

/** First in line goes to the lowest free table, and so on while both last. */
export function seatings(openTables: number, slots: TableSlot[], tabs: Tab[], now: number): Seating[] {
  const free = freeTables(openTables, slots, tabs, now)
  return queue(tabs, now)
    .slice(0, free.length)
    .map((tab, index) => ({ tab, table: free[index] }))
}

/** Listeners answer one by one; a table and its atendimento can disagree for a moment after seating. */
export const SEAT_GRACE_MS = 60_000

/** A seated atendimento whose table now points somewhere else (released for not ordering). */
export function tableLost(tab: Tab, slots: TableSlot[], now: number): boolean {
  if (tab.state !== 'mesa') return false
  if (now - (tab.seatedAtMs ?? tab.openedAtMs) < SEAT_GRACE_MS) return false
  const slot = bySlot(slots).get(tab.table)
  return !slot || slot.tabId !== tab.id
}

export type Housekeeping = {
  /** Atendimentos to close: left the queue, or a table that never ordered. */
  expire: Tab[]
  /** Queue moves to free tables, after the expired ones are gone. */
  seat: Seating[]
}

/** What the admin panel does on its own: release unused tables, drop stale waiters, move the queue. */
export function housekeeping(openTables: number, slots: TableSlot[], tabs: Tab[], now: number): Housekeeping {
  const expire = tabs.filter(
    (tab) =>
      (tab.state === 'fila' && !waitingActive(tab, now)) ||
      (tab.state === 'mesa' && !tab.ordered && (unusedExpired(tab, now) || tableLost(tab, slots, now))),
  )
  const gone = new Set(expire.map((tab) => tab.id))
  const remaining = tabs.map((tab) => (gone.has(tab.id) ? { ...tab, state: 'fechado' as const } : tab))
  return { expire, seat: seatings(openTables, slots, remaining, now) }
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

/** The address printed in the QR Code. */
export function scanUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/?t=${encodeURIComponent(token)}`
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
