import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentSnapshot,
  type Transaction,
} from 'firebase/firestore'
import { cartTotal, type CartLine } from '../lib/menu'
import { db } from './firebase'
import {
  ORDER_STATUSES,
  makeJoinCode,
  splitLines,
  tableFree,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'

type Data = Record<string, unknown>

/** Firestore Timestamp (or a pending server time, estimated) as milliseconds. */
export function millis(value: unknown): number | null {
  if (value && typeof value === 'object' && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis()
  }
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function whole(value: unknown): number {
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
  }
}

const ESTIMATE = { serverTimestamps: 'estimate' } as const

function dataOf(snapshot: { data: (options?: typeof ESTIMATE) => unknown }): Data {
  return (snapshot.data(ESTIMATE) ?? {}) as Data
}

type Docs = { docs: Array<{ id: string; data: (options?: typeof ESTIMATE) => unknown }> }

export function watchSalon(onNext: (openTables: number) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableConfig', 'salon'),
    (snapshot) => onNext(snapshot.exists() ? whole((snapshot.data() as Data).openTables) : 0),
    () => onError(),
  )
}

export type SalonStatus = { open: boolean; qrChangedAtMs: number | null }

/** tableConfig/status: the table app's own switch and when the QR last changed. */
export function watchStatus(onNext: (status: SalonStatus) => void, onError: () => void): () => void {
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

/** The phone calls the staff, at the table it scanned (0 at the entrance). One open call per phone. */
export async function callStaff(session: TableSession, table: number, reason: CallReason): Promise<void> {
  await setDoc(doc(db, 'tableCalls', session.uid), { table, name: session.name, reason, createdAt: serverTimestamp() })
}

export function watchMyCall(uid: string, onNext: (call: StaffCall | null) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tableCalls', uid),
    (snapshot: DocumentSnapshot) => onNext(snapshot.exists() ? parseCall(uid, dataOf(snapshot)) : null),
    () => onError(),
  )
}

export function watchTables(onNext: (slots: TableSlot[]) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'tables'),
    (snapshot: Docs) => onNext(snapshot.docs.map((entry) => parseSlot(entry.id, dataOf(entry)))),
    () => onError(),
  )
}

/** Atendimentos waiting or seated: enough to know free tables and the queue order. */
export function watchOpenTabs(onNext: (tabs: Tab[]) => void, onError: () => void): () => void {
  return onSnapshot(
    query(collection(db, 'tabs'), where('state', 'in', ['fila', 'mesa'])),
    (snapshot: Docs) => onNext(snapshot.docs.map((entry) => parseTab(entry.id, dataOf(entry)))),
    () => onError(),
  )
}

export function watchTab(tabId: string, onNext: (tab: Tab | null) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tabs', tabId),
    (snapshot: DocumentSnapshot) => onNext(snapshot.exists() ? parseTab(tabId, dataOf(snapshot)) : null),
    () => onError(),
  )
}

export function watchSession(
  uid: string,
  onNext: (session: TableSession | null) => void,
  onError: () => void,
): () => void {
  return onSnapshot(
    doc(db, 'tableSessions', uid),
    (snapshot: DocumentSnapshot) => onNext(snapshot.exists() ? parseSession(uid, dataOf(snapshot)) : null),
    () => onError(),
  )
}

export function watchTabCode(tabId: string, onNext: (code: string) => void, onError: () => void): () => void {
  return onSnapshot(
    doc(db, 'tabCodes', tabId),
    (snapshot: DocumentSnapshot) => onNext(snapshot.exists() ? text((snapshot.data() as Data).code) : ''),
    () => onError(),
  )
}

export function watchTabOrders(tabId: string, onNext: (orders: TableOrder[]) => void, onError: () => void): () => void {
  return onSnapshot(
    query(collection(db, 'tableOrders'), where('tabId', '==', tabId)),
    { includeMetadataChanges: true },
    (snapshot) =>
      onNext(
        snapshot.docs
          .map((entry) => {
            const order = parseTableOrder(entry.id, dataOf(entry))
            return order && entry.metadata.hasPendingWrites ? { ...order, pending: true } : order
          })
          .filter((order): order is TableOrder => order !== null)
          .sort((a, b) => a.createdAtMs - b.createdAtMs),
      ),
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

/**
 * A scan: the QR token and the server time start (or restart) the 30 minutes.
 * The phone keeps its atendimento unless that one is over.
 */
export async function startSession(uid: string, name: string, token: string, keep: TableSession | null): Promise<void> {
  await setDoc(doc(db, 'tableSessions', uid), {
    name: cleanName(name),
    token,
    startedAt: serverTimestamp(),
    tabId: keep?.tabId ?? '',
    joinCode: keep?.joinCode ?? '',
  })
}

/** After the atendimento closes, the phone starts over on its next scan. */
export async function forgetTab(uid: string): Promise<void> {
  await updateDoc(doc(db, 'tableSessions', uid), { tabId: '', joinCode: '' })
}

function newTab(hostUid: string, table: number) {
  return {
    hostUid,
    table,
    state: table > 0 ? 'mesa' : 'fila',
    openedAt: serverTimestamp(),
    seatedAt: table > 0 ? serverTimestamp() : null,
    ordered: false,
    billRequested: false,
    billRequestedAt: null,
    billAck: false,
    totalCents: 0,
    closedAt: null,
    paidWith: '',
  }
}

async function assertFree(transaction: Transaction, number: number): Promise<void> {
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
export async function takeTable(uid: string, number: number): Promise<string> {
  const tabRef = doc(collection(db, 'tabs'))
  try {
    await runTransaction(db, async (transaction) => {
      await assertFree(transaction, number)
      transaction.set(tabRef, newTab(uid, number))
      transaction.set(doc(db, 'tabCodes', tabRef.id), { code: makeJoinCode(), hostUid: uid })
      transaction.set(doc(db, 'tables', String(number)), { number, tabId: tabRef.id, seatedAt: serverTimestamp() })
      transaction.update(doc(db, 'tableSessions', uid), { tabId: tabRef.id, joinCode: '' })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'taken') throw new TableTaken()
    throw error
  }
  return tabRef.id
}

/** No free table: a new atendimento waits in the queue and can already order. */
export async function joinQueue(uid: string): Promise<string> {
  const tabRef = doc(collection(db, 'tabs'))
  const batch = writeBatch(db)
  batch.set(tabRef, newTab(uid, 0))
  batch.set(doc(db, 'tabCodes', tabRef.id), { code: makeJoinCode(), hostUid: uid })
  batch.update(doc(db, 'tableSessions', uid), { tabId: tabRef.id, joinCode: '' })
  await batch.commit()
  return tabRef.id
}

/** Moves a waiting atendimento to a free table. Its host's phone or the admin does it. */
export async function seatFromQueue(tabId: string, number: number): Promise<void> {
  try {
    await runTransaction(db, async (transaction) => {
      const tabSnap = await transaction.get(doc(db, 'tabs', tabId))
      if (!tabSnap.exists() || parseTab(tabId, tabSnap.data() as Data).state !== 'fila') throw new Error('seated')
      await assertFree(transaction, number)
      transaction.update(doc(db, 'tabs', tabId), { state: 'mesa', table: number, seatedAt: serverTimestamp() })
      transaction.set(doc(db, 'tables', String(number)), { number, tabId, seatedAt: serverTimestamp() })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'taken') throw new TableTaken()
    if (error instanceof Error && error.message === 'seated') return
    throw error
  }
}

export class JoinRefused extends Error {}

/** Tries of the table code a phone gets in JOIN_WINDOW_MS. The rules count them too. */
export const JOIN_TRIES = 5
export const JOIN_WINDOW_MS = 3 * 60 * 60 * 1000

/**
 * Joins the atendimento at table `number` with the code its host sees. Each
 * try is recorded first in joinTries/{uid}; the session then needs the same code.
 */
export async function joinTable(uid: string, number: number, code: string, now = Date.now()): Promise<string> {
  const slotSnap = await getDoc(doc(db, 'tables', String(number)))
  const tabId = slotSnap.exists() ? text((slotSnap.data() as Data).tabId) : ''
  if (!tabId) throw new JoinRefused(`A mesa ${number} não está ocupada.`)
  const tabSnap = await getDoc(doc(db, 'tabs', tabId)).catch(() => null)
  if (tabSnap?.exists() && parseTab(tabId, tabSnap.data() as Data).removed.includes(uid)) {
    throw new JoinRefused('O atendente tirou você desta mesa. Fale com ele para voltar.')
  }
  const triesRef = doc(db, 'joinTries', uid)
  const triesSnap = await getDoc(triesRef)
  const last = triesSnap.exists() ? (triesSnap.data() as Data) : null
  const firstAtMs = last ? millis(last.firstAt) : null
  const fresh = !last || firstAtMs === null || now > firstAtMs + JOIN_WINDOW_MS
  const tries = fresh ? 0 : whole(last.tries)
  if (tries >= JOIN_TRIES) throw new JoinRefused('Muitas tentativas com o código. Chame o atendente.')
  const clean = code.trim()
  try {
    await setDoc(triesRef, fresh ? { code: clean, tries: 1, firstAt: serverTimestamp() } : { code: clean, tries: tries + 1, firstAt: last.firstAt })
  } catch {
    throw new JoinRefused('Não foi possível conferir o código. Escaneie o QR Code de novo.')
  }
  try {
    await updateDoc(doc(db, 'tableSessions', uid), { tabId, joinCode: clean })
  } catch {
    const left = JOIN_TRIES - tries - 1
    throw new JoinRefused(
      left > 0
        ? `Mesa ou código não conferem. Confira com quem pegou a mesa. ${left === 1 ? 'Resta 1 tentativa' : `Restam ${left} tentativas`}.`
        : 'Mesa ou código não conferem. Acabaram as tentativas: chame o atendente.',
    )
  }
  return tabId
}

/** The host gives up the queue: the atendimento closes and their orders not yet accepted are cancelled. */
export async function leaveQueue(uid: string, tab: Tab, orders: TableOrder[]): Promise<void> {
  const batch = writeBatch(db)
  batch.update(doc(db, 'tabs', tab.id), { state: 'fechado', closedAt: serverTimestamp(), leftQueue: true })
  for (const order of orders) {
    if (order.customerId === uid && order.status === 'enviado') {
      batch.update(doc(db, 'tableOrders', order.id), { status: 'cancelado', updatedAt: serverTimestamp() })
    }
  }
  await batch.commit()
  await forgetTab(uid).catch(() => undefined)
}

export type PlacedOrders = {
  /** Known before the server answers, so a slow send can still be matched later. */
  ids: string[]
  done: Promise<void>
}

/** Sends the cart, as several orders of up to 12 lines in one write when it is bigger. */
export function placeTableOrder(session: TableSession, tab: Tab, lines: CartLine[], now = Date.now()): PlacedOrders {
  const batch = writeBatch(db)
  const ids: string[] = []
  for (const chunk of splitLines(lines)) {
    const ref = doc(collection(db, 'tableOrders'))
    ids.push(ref.id)
    batch.set(ref, {
      tabId: tab.id,
      customerId: session.uid,
      customerName: session.name,
      items: chunk.map((line) => ({
        productId: line.productId,
        name: line.name,
        priceCents: line.priceCents,
        qty: line.qty,
        note: line.note,
        extraIds: line.extraIds ?? [],
      })),
      totalCents: cartTotal(chunk),
      status: 'enviado',
      reason: '',
      createdAt: serverTimestamp(),
      createdAtMs: now,
      updatedAt: serverTimestamp(),
    })
  }
  if (!tab.ordered) batch.update(doc(db, 'tabs', tab.id), { ordered: true })
  return { ids, done: batch.commit() }
}

export async function cancelTableOrder(orderId: string): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', orderId), { status: 'cancelado', updatedAt: serverTimestamp() })
}

export async function requestBill(tabId: string): Promise<void> {
  await updateDoc(doc(db, 'tabs', tabId), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false })
}
