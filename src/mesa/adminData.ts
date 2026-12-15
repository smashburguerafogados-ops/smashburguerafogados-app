import {
  Timestamp,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import { db } from '../lib/firebase'
import {
  cleanName,
  dataOf,
  millis,
  parseCall,
  parseSession,
  parseTab,
  parseTableOrder,
  seatFromQueue as seatFromQueueIn,
  text,
  watchSalon as watchSalonIn,
  watchStatus as watchStatusIn,
  watchTables as watchTablesIn,
  type SalonStatus,
  type StaffCall,
} from './shared'
import { countsAsRevenue, type PriceList, type Tab, type TableOrder, type TableOrderItem, type TableOrderStatus, type TableSession, type TableSlot } from './logic'

/** The admin reads and writes with the delivery's login, whichever build runs the panel. */
export const watchSalon = (onNext: (openTables: number) => void, onError: () => void) => watchSalonIn(db, onNext, onError)
export const watchStatus = (onNext: (status: SalonStatus) => void, onError: () => void) =>
  watchStatusIn(db, onNext, onError)
export const watchTables = (onNext: (slots: TableSlot[]) => void, onError: () => void) =>
  watchTablesIn(db, onNext, onError)
export const seatFromQueue = (tabId: string, number: number) => seatFromQueueIn(db, tabId, number)

type Data = Record<string, unknown>
type Docs = { docs: Array<{ id: string; data: (options?: { serverTimestamps: 'estimate' }) => unknown }> }

const ESTIMATE = { serverTimestamps: 'estimate' } as const

/** The admin lists the last 30 days of atendimentos and orders. */
export const ADMIN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

export function watchTabsSince(sinceMs: number, onNext: (tabs: Tab[]) => void, onError: () => void): () => void {
  return onSnapshot(
    query(collection(db, 'tabs'), where('openedAt', '>=', Timestamp.fromMillis(sinceMs))),
    (snapshot: Docs) => onNext(snapshot.docs.map((entry) => parseTab(entry.id, (entry.data(ESTIMATE) ?? {}) as Data))),
    () => onError(),
  )
}

export function watchOrdersSince(
  sinceMs: number,
  onNext: (orders: TableOrder[]) => void,
  onError: () => void,
): () => void {
  return onSnapshot(
    query(collection(db, 'tableOrders'), where('createdAtMs', '>=', sinceMs)),
    (snapshot: Docs) =>
      onNext(
        snapshot.docs
          .map((entry) => parseTableOrder(entry.id, (entry.data(ESTIMATE) ?? {}) as Data))
          .filter((order): order is TableOrder => order !== null)
          .sort((a, b) => a.createdAtMs - b.createdAtMs),
      ),
    () => onError(),
  )
}

/** Names of the people at the tables: the phones that scanned in the window. */
export function watchSessionsSince(
  sinceMs: number,
  onNext: (sessions: TableSession[]) => void,
  onError: () => void,
): () => void {
  return onSnapshot(
    query(collection(db, 'tableSessions'), where('startedAt', '>=', Timestamp.fromMillis(sinceMs))),
    (snapshot: Docs) => onNext(snapshot.docs.map((entry) => parseSession(entry.id, (entry.data(ESTIMATE) ?? {}) as Data))),
    () => onError(),
  )
}

export function watchAccessToken(onNext: (token: string) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'access'),
    (snapshot) => {
      const token = snapshot.exists() ? (snapshot.data() as Data).token : ''
      onNext(typeof token === 'string' ? token : '')
    },
    () => onError(),
  )
}

export async function saveOpenTables(openTables: number): Promise<void> {
  await setDoc(doc(db, 'tableConfig', 'salon'), { openTables: Math.max(0, Math.min(60, Math.round(openTables))) })
}

/** A new token ends every table session; tableConfig/status tells the phones the QR changed. */
export async function saveAccessToken(token: string): Promise<void> {
  const batch = writeBatch(db)
  batch.set(doc(db, 'tableConfig', 'access'), { token })
  batch.set(doc(db, 'tableConfig', 'status'), { qrChangedAt: serverTimestamp() }, { merge: true })
  await batch.commit()
}

export function watchCalls(onNext: (calls: StaffCall[]) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'tableCalls'),
    (snapshot: Docs) =>
      onNext(
        snapshot.docs
          .map((entry) => parseCall(entry.id, (entry.data(ESTIMATE) ?? {}) as Data))
          .sort((a, b) => (a.createdAtMs ?? 0) - (b.createdAtMs ?? 0)),
      ),
    () => onError(),
  )
}

export async function clearCall(uid: string): Promise<void> {
  await deleteDoc(doc(db, 'tableCalls', uid))
}

/** Approves a new atendimento: its first order goes to the kitchen. */
export async function approveFirstOrder(tabId: string, orderId: string): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tabId), { approved: true })
  batch.update(doc(db, 'tableOrders', orderId), { status: 'preparo', reason: '', updatedAt: serverTimestamp() })
  await batch.commit()
}

export async function setTableOrderStatus(id: string, status: TableOrderStatus, reason = ''): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', id), { status, reason: reason.trim(), updatedAt: serverTimestamp() })
}

/** The admin changed the items of a round that has not left the kitchen. The total follows the items. */
export async function editTableOrder(id: string, items: TableOrderItem[], totalCents: number): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', id), { items, totalCents, staffEdited: true, updatedAt: serverTimestamp() })
}

export async function ackBill(tabId: string): Promise<void> {
  await updateDoc(doc(db, 'tabs', tabId), { billAck: true })
}

function freeSlotWrite(batch: ReturnType<typeof writeBatch>, tab: Tab, slots: TableSlot[]) {
  if (tab.table <= 0) return
  const slot = slots.find((entry) => entry.number === tab.table)
  if (slot?.tabId !== tab.id) return
  batch.set(doc(db, 'tables', String(tab.table)), { number: tab.table, tabId: '', seatedAt: serverTimestamp() })
}

/**
 * Ends the atendimento: the table frees up, the total, the payment and the
 * names stay on the closed atendimento, and faturamento gets it once, as origem
 * 'mesa', when it was paid. "Não pago" and "Cortesia" stay out of faturamento.
 */
export async function closeTab(
  tab: Tab,
  slots: TableSlot[],
  totalCents: number,
  paidWith: string,
  names: string[],
  now = Date.now(),
): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), {
    state: 'fechado',
    totalCents,
    closedAt: serverTimestamp(),
    paidWith,
    names,
    billAck: true,
  })
  freeSlotWrite(batch, tab, slots)
  if (totalCents > 0 && countsAsRevenue(paidWith)) {
    const revenueId = `mesa_${tab.id}`
    const existing = await getDoc(doc(db, 'faturamento', revenueId))
    if (!existing.exists()) {
      batch.set(doc(db, 'faturamento', revenueId), {
        orderId: revenueId,
        tabId: tab.id,
        origem: 'mesa',
        totalCents,
        finalizedAtMs: now,
      })
    }
  }
  await batch.commit()
}

/** Closes a waiting atendimento that left the queue without ordering. */
export async function expireTab(tab: Tab, slots: TableSlot[]): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { state: 'fechado', closedAt: serverTimestamp(), billAck: true })
  freeSlotWrite(batch, tab, slots)
  await batch.commit()
}

/** The admin takes a waiting atendimento out of the queue; its orders not yet accepted are cancelled. */
export async function removeFromQueue(tab: Tab, orders: TableOrder[]): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { state: 'fechado', closedAt: serverTimestamp(), billAck: true, leftQueue: true })
  for (const order of orders) {
    if (order.tabId === tab.id && order.status === 'enviado') {
      batch.update(doc(db, 'tableOrders', order.id), {
        status: 'cancelado',
        reason: 'Removido da fila pelo atendente.',
        updatedAt: serverTimestamp(),
      })
    }
  }
  await batch.commit()
}

/** Phones read `ordered` to know whether a waiting atendimento still has live orders. */
export async function setOrdered(tabId: string, ordered: boolean): Promise<void> {
  await updateDoc(doc(db, 'tabs', tabId), { ordered })
}

/**
 * Reopens a closed atendimento on its table, while nobody took that table
 * again. The faturamento record goes away in the same write (the refund);
 * closing again records it again.
 */
export async function reopenTab(tab: Tab): Promise<void> {
  const revenueRef = doc(db, 'faturamento', `mesa_${tab.id}`)
  const revenue = await getDoc(revenueRef)
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0, billRequested: false, billAck: false })
  batch.set(doc(db, 'tables', String(tab.table)), { number: tab.table, tabId: tab.id, seatedAt: serverTimestamp() })
  if (revenue.exists()) batch.delete(revenueRef)
  await batch.commit()
}

/** Moves a seated atendimento to a free table, with its orders and bill. */
export async function moveTab(tab: Tab, slots: TableSlot[], table: number): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { table })
  batch.set(doc(db, 'tables', String(table)), { number: table, tabId: tab.id, seatedAt: serverTimestamp() })
  freeSlotWrite(batch, tab, slots)
  await batch.commit()
}

/** The admin corrects names, by phone uid. An empty name goes back to what the phone typed. */
export async function saveNames(tab: Tab, names: Record<string, string>): Promise<void> {
  const overrides = Object.fromEntries(
    Object.entries(names)
      .map(([uid, name]) => [uid, cleanName(name)])
      .filter(([, name]) => name !== ''),
  )
  await updateDoc(doc(db, 'tabs', tab.id), { nameOverrides: overrides })
}

export function watchTabCodes(onNext: (codes: Map<string, string>) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'tabCodes'),
    (snapshot: Docs) => {
      const codes = new Map<string, string>()
      for (const entry of snapshot.docs) {
        const code = ((entry.data() ?? {}) as Data).code
        if (typeof code === 'string') codes.set(entry.id, code)
      }
      onNext(codes)
    },
    () => onError(),
  )
}

/** The table app's own switch, apart from the delivery one. Phones read it. */
export async function saveTableAppOpen(open: boolean): Promise<void> {
  await setDoc(doc(db, 'tableConfig', 'status'), { open }, { merge: true })
}

export function watchPrices(onNext: (prices: PriceList | null) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'prices'),
    (snapshot) => {
      const products = snapshot.exists() ? (snapshot.data() as Data).products : null
      onNext(products && typeof products === 'object' ? (products as PriceList) : null)
    },
    () => onError(),
  )
}

export async function savePrices(products: PriceList): Promise<void> {
  await setDoc(doc(db, 'tableConfig', 'prices'), { products, updatedAt: serverTimestamp() })
}

/** Takes a phone out of the atendimento: it cannot join again with the code, and its session ends. */
export async function removeMember(tab: Tab, uid: string): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { removed: arrayUnion(uid) })
  batch.delete(doc(db, 'tableSessions', uid))
  await batch.commit()
}

/* The employees' access: the QR token and who is in. Rules compare each session with the token. */

export function watchStaffAccess(onNext: (token: string) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'staffAccess'),
    (snapshot) => {
      const token = snapshot.exists() ? (snapshot.data() as Data).token : ''
      onNext(typeof token === 'string' ? token : '')
    },
    () => onError(),
  )
}

/** A new token ends every employee's access, since the rules compare each session with it. */
export async function saveStaffAccess(token: string): Promise<void> {
  await setDoc(doc(db, 'tableConfig', 'staffAccess'), { token })
}

/** A session as the admin lists it. One whose token is no longer the current one is already shut out. */
export type StaffSessionRow = { uid: string; name: string; startedAtMs: number | null; token: string }

export function watchStaffSessions(onNext: (sessions: StaffSessionRow[]) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'staffSessions'),
    (snapshot: Docs) =>
      onNext(
        snapshot.docs
          .map((entry) => {
            const data = dataOf(entry)
            return { uid: entry.id, name: text(data.name), startedAtMs: millis(data.startedAt), token: text(data.token) }
          })
          .sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0)),
      ),
    () => onError(),
  )
}

export async function endStaffSession(uid: string): Promise<void> {
  await deleteDoc(doc(db, 'staffSessions', uid))
}

export async function endAllStaffSessions(uids: string[]): Promise<void> {
  const batch = writeBatch(db)
  for (const uid of uids) batch.delete(doc(db, 'staffSessions', uid))
  await batch.commit()
}
