import {
  collection,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  type Firestore,
  type Transaction,
} from 'firebase/firestore'
import { ORDER_STATUSES, tableFree, type Tab, type TableOrder, type TableSession, type TableSlot } from './logic'

/**
 * Table data that does not own a Firebase. The customer side (data.ts) hands
 * it the table app's anonymous login; the admin hands it the delivery's.
 */

export type Data = Record<string, unknown>

/** Firestore Timestamp (or a pending server time, estimated) as milliseconds. */
export function millis(value: unknown): number | null {
  if (value && typeof value === 'object' && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis()
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function whole(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0
}

export function parseTab(id: string, data: Data): Tab {
  const state = data.state === 'mesa' || data.state === 'fechado' ? data.state : 'fila'
  return {
    id,
    hostUid: text(data.hostUid),
    table: whole(data.table),
    state,
    openedAtMs: millis(data.openedAt) ?? 0,
    seatedAtMs: millis(data.seatedAt),
    ordered: data.ordered === true,
    billRequested: data.billRequested === true,
    billRequestedAtMs: millis(data.billRequestedAt),
    billAck: data.billAck === true,
    totalCents: whole(data.totalCents),
    closedAtMs: millis(data.closedAt),
    paidWith: text(data.paidWith),
    names: Array.isArray(data.names) ? data.names.filter((name): name is string => typeof name === 'string' && name !== '') : [],
    approved: data.approved === true,
    removed: Array.isArray(data.removed) ? data.removed.filter((uid): uid is string => typeof uid === 'string') : [],
    nameOverrides: Object.fromEntries(
      Object.entries(data.nameOverrides && typeof data.nameOverrides === 'object' ? (data.nameOverrides as Data) : {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '',
      ),
    ),
    attendant: text(data.attendant),
    clientName: text(data.clientName),
  }
}

export function parseSlot(id: string, data: Data): TableSlot {
  return { number: whole(data.number) || Number(id) || 0, tabId: text(data.tabId), seatedAtMs: millis(data.seatedAt) }
}

export function parseSession(uid: string, data: Data): TableSession {
  return {
    uid,
    name: text(data.name),
    startedAtMs: millis(data.startedAt),
    tabId: text(data.tabId),
    joinCode: text(data.joinCode),
  }
}

export function parseTableOrder(id: string, data: Data): TableOrder | null {
  const status = ORDER_STATUSES.find((value) => value === data.status)
  if (!status || typeof data.tabId !== 'string') return null
  const items = Array.isArray(data.items)
    ? data.items
        .filter((item): item is Data => Boolean(item) && typeof item === 'object')
        .map((item) => ({
          productId: text(item.productId),
          name: text(item.name),
          priceCents: whole(item.priceCents),
          qty: Math.max(1, whole(item.qty)),
          note: text(item.note),
          ...(Array.isArray(item.extraIds)
            ? { extraIds: item.extraIds.filter((extra): extra is string => typeof extra === 'string') }
            : {}),
        }))
    : []
  return {
    id,
    tabId: data.tabId,
    customerId: text(data.customerId),
    customerName: text(data.customerName),
    items,
    totalCents: whole(data.totalCents),
    status,
    reason: text(data.reason),
    createdAtMs: whole(data.createdAtMs),
    updatedAtMs: millis(data.updatedAt),
    staffEdited: data.staffEdited === true,
  }
}

export const ESTIMATE = { serverTimestamps: 'estimate' } as const

export function dataOf(snapshot: { data: (options?: typeof ESTIMATE) => unknown }): Data {
  return (snapshot.data(ESTIMATE) ?? {}) as Data
}

export type Docs = { docs: Array<{ id: string; data: (options?: typeof ESTIMATE) => unknown }> }


export function watchSalon(db: Firestore, onNext: (openTables: number) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'salon'),
    (snapshot) => onNext(snapshot.exists() ? whole((snapshot.data() as Data).openTables) : 0),
    () => onError(),
  )
}

export type SalonStatus = { open: boolean; qrChangedAtMs: number | null }

/** tableConfig/status: the table app's own switch and when the QR last changed. */
export function watchStatus(db: Firestore, onNext: (status: SalonStatus) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'status'),
    (snapshot) => {
      const data = snapshot.exists() ? dataOf(snapshot) : {}
      onNext({ open: data.open !== false, qrChangedAtMs: millis(data.qrChangedAt) })
    },
    () => onError(),
  )
}


export type CallReason = 'ocupada' | 'atendente'

export type StaffCall = { uid: string; table: number; name: string; reason: CallReason; createdAtMs: number | null }

export function parseCall(uid: string, data: Data): StaffCall {
  return {
    uid,
    table: whole(data.table),
    name: text(data.name),
    reason: data.reason === 'ocupada' ? 'ocupada' : 'atendente',
    createdAtMs: millis(data.createdAt),
  }
}


export function watchTables(db: Firestore, onNext: (slots: TableSlot[]) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'tables'),
    (snapshot: Docs) => onNext(snapshot.docs.map((entry) => parseSlot(entry.id, dataOf(entry)))),
    () => onError(),
  )
}


/** Names cannot carry control or text-direction characters (the rules refuse them). */
export function cleanName(name: string): string {
  return name
    .replace(/[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 40)
}


export async function assertFree(db: Firestore, transaction: Transaction, number: number): Promise<void> {
  const slotSnap = await transaction.get(doc(db, 'tables', String(number)))
  if (!slotSnap.exists()) return
  const slot = parseSlot(slotSnap.id, slotSnap.data() as Data)
  if (!slot.tabId) return
  const tabSnap = await transaction.get(doc(db, 'tabs', slot.tabId))
  const tabs = new Map<string, Tab>()
  if (tabSnap.exists()) tabs.set(slot.tabId, parseTab(slot.tabId, tabSnap.data() as Data))
  else tabs.set(slot.tabId, { ...parseTab(slot.tabId, {}), state: 'fechado' })
  if (!tableFree(slot, tabs)) throw new Error('taken')
}


export class TableTaken extends Error {
  constructor() {
    super('Essa mesa acabou de ser ocupada.')
  }
}

/** Takes table `number` for a new atendimento hosted by this phone. */

/** Moves a waiting atendimento to a free table. Its host's phone or the admin does it. */
export async function seatFromQueue(db: Firestore, tabId: string, number: number): Promise<void> {
  try {
    await runTransaction(db, async (transaction) => {
      const tabSnap = await transaction.get(doc(db, 'tabs', tabId))
      if (!tabSnap.exists() || parseTab(tabId, tabSnap.data() as Data).state !== 'fila') throw new Error('seated')
      await assertFree(db, transaction, number)
      transaction.update(doc(db, 'tabs', tabId), { state: 'mesa', table: number, seatedAt: serverTimestamp() })
      transaction.set(doc(db, 'tables', String(number)), { number, tabId, seatedAt: serverTimestamp() })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'taken') throw new TableTaken()
    if (error instanceof Error && error.message === 'seated') return
    throw error
  }
}

