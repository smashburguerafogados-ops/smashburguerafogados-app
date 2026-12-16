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
} from 'firebase/firestore'
import { cartTotal, type CartLine } from '../lib/menu'
import { db } from './firebase'
import {
  TableTaken,
  assertFree,
  cleanName,
  dataOf,
  millis,
  parseCall,
  parseSession,
  parseSlot,
  parseTab,
  parseTableOrder,
  seatFromQueue as seatFromQueueIn,
  text,
  whole,
  watchSalon as watchSalonIn,
  watchStatus as watchStatusIn,
  watchTables as watchTablesIn,
  type CallReason,
  type Data,
  type Docs,
  type SalonStatus,
  type StaffCall,
} from './shared'
import { joinerLabel, makeJoinCode, masterKey, splitLines, type Tab, type TableOrder, type TableSession, type TableSlot } from './logic'

export { TableTaken, cleanName, millis, parseCall, parseSession, parseSlot, parseTab, parseTableOrder }
export type { CallReason, SalonStatus, StaffCall }

/** The customer side: the table app's own anonymous login. */
export const watchSalon = (onNext: (openTables: number) => void, onError: () => void) => watchSalonIn(db, onNext, onError)
export const watchStatus = (onNext: (status: SalonStatus) => void, onError: () => void) =>
  watchStatusIn(db, onNext, onError)
export const watchTables = (onNext: (slots: TableSlot[]) => void, onError: () => void) =>
  watchTablesIn(db, onNext, onError)
export const seatFromQueue = (tabId: string, number: number) => seatFromQueueIn(db, tabId, number)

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
  await updateDoc(doc(db, 'tableSessions', uid), { tabId: '', joinCode: '', joinKey: '' })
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

export async function takeTable(uid: string, number: number, hostName: string): Promise<string> {
  const tabRef = doc(collection(db, 'tabs'))
  try {
    await runTransaction(db, async (transaction) => {
      await assertFree(db, transaction, number)
      transaction.set(tabRef, newTab(uid, number))
      transaction.set(doc(db, 'tabCodes', tabRef.id), { code: makeJoinCode(), hostUid: uid, masterKey: masterKey(hostName) })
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
export async function joinQueue(uid: string, hostName: string): Promise<string> {
  const tabRef = doc(collection(db, 'tabs'))
  const batch = writeBatch(db)
  batch.set(tabRef, newTab(uid, 0))
  batch.set(doc(db, 'tabCodes', tabRef.id), { code: makeJoinCode(), hostUid: uid, masterKey: masterKey(hostName) })
  batch.update(doc(db, 'tableSessions', uid), { tabId: tabRef.id, joinCode: '' })
  await batch.commit()
  return tabRef.id
}

export class JoinRefused extends Error {}

/** Tries of the table code or master name a phone gets in JOIN_WINDOW_MS. The rules count them too. */
export const JOIN_TRIES = 3
export const JOIN_WINDOW_MS = 3 * 60 * 60 * 1000

/** What a try to join gives back: the atendimento, or the reason it cannot be tried. */
async function recordJoinTry(uid: string, number: number, attempt: string, now: number): Promise<{ tabId: string; tries: number }> {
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
  if (tries >= JOIN_TRIES) throw new JoinRefused('Muitas tentativas. Chame o atendente ou peça o código da mesa ao garçom.')
  try {
    await setDoc(triesRef, fresh ? { code: attempt, tries: 1, firstAt: serverTimestamp() } : { code: attempt, tries: tries + 1, firstAt: last.firstAt })
  } catch {
    throw new JoinRefused('Não foi possível conferir. Escaneie o QR Code de novo.')
  }
  return { tabId, tries }
}

/**
 * Joins the atendimento at table `number` with the code its host sees. Each
 * try is recorded first in joinTries/{uid}; the session then needs the same code.
 */
export async function joinTable(uid: string, number: number, code: string, now = Date.now()): Promise<string> {
  const clean = code.trim()
  const { tabId, tries } = await recordJoinTry(uid, number, clean, now)
  try {
    await updateDoc(doc(db, 'tableSessions', uid), { tabId, joinCode: clean, joinKey: '' })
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

/**
 * Joins the table by the name of the first client. The name is compared without accents or capitals;
 * the rules do the comparison, so a wrong name never reveals the right one. The phone then shows up as "Master (Own)".
 */
export async function joinTableByName(uid: string, number: number, masterTyped: string, own: string, now = Date.now()): Promise<string> {
  const key = masterKey(masterTyped)
  if (key.length === 0) throw new JoinRefused('Digite o nome do cliente da mesa.')
  const { tabId, tries } = await recordJoinTry(uid, number, key, now)
  try {
    await updateDoc(doc(db, 'tableSessions', uid), { tabId, joinCode: '', joinKey: key, name: cleanName(joinerLabel(masterTyped, own)) })
  } catch {
    const left = JOIN_TRIES - tries - 1
    throw new JoinRefused(
      left > 0
        ? `O nome não confere. Digite igual ao do primeiro cliente da mesa, ou peça o código da mesa ao garçom. ${left === 1 ? 'Resta 1 tentativa' : `Restam ${left} tentativas`}.`
        : 'O nome não confere e acabaram as tentativas. Chame o atendente ou peça o código da mesa ao garçom.',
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
