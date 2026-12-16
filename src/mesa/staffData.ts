import {
  collection,
  deleteDoc,
  doc,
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
import { TableTaken, assertFree, cleanName, dataOf, millis, parseTableOrder, text, type Docs } from './shared'
import { countsAsRevenue, makeJoinCode, masterKey, splitLines, type Tab, type TableOrder, type TableOrderItem, type TableSlot } from './logic'

/**
 * The employee side. An employee's phone logs in anonymously like a customer's, then proves it scanned
 * the staff QR with the token in staffSessions/{uid}. The rules read that token, so the admin ends one
 * phone by deleting its session, and every phone by changing the token.
 */
export type StaffSession = { uid: string; name: string; startedAtMs: number | null }

export function watchStaffSession(
  uid: string,
  onNext: (session: StaffSession | null) => void,
  onError: () => void,
): () => void {
  return onSnapshot(
    doc(db, 'staffSessions', uid),
    (snapshot: DocumentSnapshot) => {
      const data = snapshot.exists() ? dataOf(snapshot) : null
      onNext(data ? { uid, name: text(data.name), startedAtMs: millis(data.startedAt) } : null)
    },
    () => onError(),
  )
}

/** A scan of the staff QR: the token and the typed name make this phone an employee. */
export async function startStaffSession(uid: string, name: string, token: string): Promise<void> {
  await setDoc(doc(db, 'staffSessions', uid), { name: cleanName(name), token, startedAt: serverTimestamp() })
}

export async function leaveStaffSession(uid: string): Promise<void> {
  await deleteDoc(doc(db, 'staffSessions', uid))
}

/** The orders of the evening for the whole salon, newest last. */
export function watchSalonOrders(sinceMs: number, onNext: (orders: TableOrder[]) => void, onError: () => void): () => void {
  return onSnapshot(
    query(collection(db, 'tableOrders'), where('createdAtMs', '>=', sinceMs)),
    (snapshot: Docs) =>
      onNext(
        snapshot.docs
          .map((entry) => parseTableOrder(entry.id, dataOf(entry)))
          .filter((order): order is TableOrder => order !== null)
          .sort((a, b) => a.createdAtMs - b.createdAtMs),
      ),
    () => onError(),
  )
}

/** The code each table gives its guests to join; the employee passes it on to whoever sits down later. */
export function watchSalonCodes(onNext: (codes: Map<string, string>) => void, onError: () => void): () => void {
  return onSnapshot(
    collection(db, 'tabCodes'),
    (snapshot: Docs) => {
      const codes = new Map<string, string>()
      for (const entry of snapshot.docs) {
        const code = dataOf(entry).code
        if (typeof code === 'string') codes.set(entry.id, code)
      }
      onNext(codes)
    },
    () => onError(),
  )
}

/** Seats a client at a free table: atendimento, join code and table in one write. Returns the atendimento id. */
export async function seatClient(staff: { uid: string; name: string }, clientName: string, number: number): Promise<string> {
  const tabRef = doc(collection(db, 'tabs'))
  try {
    await runTransaction(db, async (transaction) => {
      await assertFree(db, transaction, number)
      transaction.set(tabRef, {
        hostUid: staff.uid,
        table: number,
        state: 'mesa',
        openedAt: serverTimestamp(),
        seatedAt: serverTimestamp(),
        ordered: false,
        billRequested: false,
        billRequestedAt: null,
        billAck: false,
        totalCents: 0,
        closedAt: null,
        paidWith: '',
        attendant: staff.name,
        clientName: cleanName(clientName),
      })
      transaction.set(doc(db, 'tabCodes', tabRef.id), { code: makeJoinCode(), hostUid: staff.uid, masterKey: masterKey(clientName) })
      transaction.set(doc(db, 'tables', String(number)), { number, tabId: tabRef.id, seatedAt: serverTimestamp() })
    })
  } catch (error) {
    if (error instanceof Error && error.message === 'taken') throw new TableTaken()
    throw error
  }
  return tabRef.id
}

/** The employee orders for the client: rounds of up to 12 lines, sent as "enviado" for the admin to accept. */
export async function placeStaffOrder(staff: { uid: string; name: string }, tab: Tab, lines: CartLine[], now = Date.now()): Promise<void> {
  const batch = writeBatch(db)
  for (const chunk of splitLines(lines)) {
    batch.set(doc(collection(db, 'tableOrders')), {
      tabId: tab.id,
      customerId: staff.uid,
      customerName: cleanName(tab.clientName) || 'Cliente',
      staffName: staff.name,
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
  await batch.commit()
}

/** The employee changed the items of a round. The total follows the items. */
export async function staffEditOrder(id: string, items: TableOrderItem[], totalCents: number): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', id), { items, totalCents, staffEdited: true, updatedAt: serverTimestamp() })
}

export async function staffCancelOrder(orderId: string): Promise<void> {
  await updateDoc(doc(db, 'tableOrders', orderId), {
    status: 'cancelado',
    reason: 'Cancelado pelo atendente.',
    updatedAt: serverTimestamp(),
  })
}

/**
 * Closes the atendimento with its payment: the table frees up and faturamento gets the total once.
 * Same writes as the admin's, minus the read of faturamento that only the admin may do.
 */
export async function staffCloseTab(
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
  if (slots.find((slot) => slot.number === tab.table)?.tabId === tab.id) {
    batch.set(doc(db, 'tables', String(tab.table)), { number: tab.table, tabId: '', seatedAt: serverTimestamp() })
  }
  if (totalCents > 0 && countsAsRevenue(paidWith)) {
    const revenueId = `mesa_${tab.id}`
    batch.set(doc(db, 'faturamento', revenueId), {
      orderId: revenueId,
      tabId: tab.id,
      origem: 'mesa',
      totalCents,
      finalizedAtMs: now,
    })
  }
  await batch.commit()
}
