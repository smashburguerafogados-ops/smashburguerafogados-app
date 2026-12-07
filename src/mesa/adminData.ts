import {
  Timestamp,
  collection,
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
import { db } from './firebase'
import { parseSession, parseTab, parseTableOrder } from './data'
import type { Tab, TableOrder, TableOrderStatus, TableSession, TableSlot } from './logic'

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

export async function saveAccessToken(token: string): Promise<void> {
  await setDoc(doc(db, 'tableConfig', 'access'), { token })
}

export async function setTableOrderStatus(id: string, status: TableOrderStatus, reason = ''): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', id), { status, reason: reason.trim(), updatedAt: serverTimestamp() })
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
 * names stay on the closed atendimento, and faturamento gets it once, as origem 'mesa'.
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
  if (totalCents > 0) {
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
