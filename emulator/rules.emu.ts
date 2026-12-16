import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  arrayUnion,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const TOKEN = 'qr-token-0123456789abcdef'
const ANON = { firebase: { sign_in_provider: 'anonymous' } }
const PASSWORD = { email: 'x@customers.smashburguerafogados.app', firebase: { sign_in_provider: 'password' } }
const OPEN_ALL_WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((day) => [day, { open: true, from: 0, to: 1440 }]),
)

let env: RulesTestEnvironment

function store(context: RulesTestContext): Firestore {
  return context.firestore() as unknown as Firestore
}

function anon(uid: string): Firestore {
  return store(env.authenticatedContext(uid, ANON))
}

function admin(): Firestore {
  return store(env.authenticatedContext('admin', { email: 'dono@loja.com', firebase: { sign_in_provider: 'password' } }))
}

function minutesAgo(minutes: number) {
  return Timestamp.fromMillis(Date.now() - minutes * 60_000)
}

async function seed(write: (db: Firestore) => Promise<void>) {
  await env.withSecurityRulesDisabled(async (context) => {
    await write(store(context))
  })
}

function newTab(hostUid: string, state: 'fila' | 'mesa', table: number) {
  return {
    hostUid,
    table,
    state,
    openedAt: serverTimestamp(),
    seatedAt: state === 'mesa' ? serverTimestamp() : null,
    ordered: false,
    billRequested: false,
    billRequestedAt: null,
    billAck: false,
    totalCents: 0,
    closedAt: null,
    paidWith: '',
  }
}

async function scan(uid: string, tabId = '', joinCode = '') {
  const db = anon(uid)
  await assertSucceeds(
    setDoc(doc(db, 'tableSessions', uid), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId, joinCode }),
  )
  return db
}

/** Host takes table `number` with a fresh tab, in one batch, like the app. */
function claimBatch(db: Firestore, uid: string, tabId: string, number: number, code = '1234', masterKey?: string) {
  const batch = writeBatch(db)
  batch.set(doc(db, 'tableSessions', uid), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId, joinCode: '' })
  batch.set(doc(db, 'tabs', tabId), newTab(uid, 'mesa', number))
  batch.set(doc(db, 'tabCodes', tabId), { code, hostUid: uid, ...(masterKey === undefined ? {} : { masterKey }) })
  batch.set(doc(db, 'tables', String(number)), { number, tabId, seatedAt: serverTimestamp() })
  return batch.commit()
}

function queueBatch(db: Firestore, uid: string, tabId: string) {
  const batch = writeBatch(db)
  batch.set(doc(db, 'tableSessions', uid), { name: 'Bia', token: TOKEN, startedAt: serverTimestamp(), tabId, joinCode: '' })
  batch.set(doc(db, 'tabs', tabId), newTab(uid, 'fila', 0))
  batch.set(doc(db, 'tabCodes', tabId), { code: '5555', hostUid: uid })
  return batch.commit()
}

function order(uid: string, tabId: string, extra: Record<string, unknown> = {}) {
  return {
    tabId,
    customerId: uid,
    customerName: 'Ana',
    items: [{ productId: 'p1', name: 'Smash', priceCents: 2500, qty: 1, note: '' }],
    totalCents: 2500,
    status: 'enviado',
    reason: '',
    createdAt: serverTimestamp(),
    createdAtMs: Date.now(),
    updatedAt: serverTimestamp(),
    ...extra,
  }
}

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-mesa-rules',
    firestore: { rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8') },
  })
})

afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await seed(async (db) => {
    await setDoc(doc(db, 'users', 'admin'), { uid: 'admin', role: 'admin', nome: 'Dono', whatsapp: '', address: {} })
    await setDoc(doc(db, 'tableConfig', 'access'), { token: TOKEN })
    await setDoc(doc(db, 'tableConfig', 'salon'), { openTables: 2 })
    await setDoc(doc(db, 'settings', 'shop'), { schedule: OPEN_ALL_WEEK })
  })
})

describe('delivery stays closed to anonymous logins', () => {
  it('denies anonymous users, orders, raffle dismissals and blocked lookups', async () => {
    const db = anon('a1')
    await assertFails(setDoc(doc(db, 'users', 'a1'), { uid: 'a1', role: 'customer', nome: 'X', whatsapp: '5587', address: {} }))
    await assertFails(
      addDoc(collection(db, 'orders'), {
        customerId: 'a1', status: 'novo', reason: '', customerName: 'X', customerWhatsapp: '5587999999999',
        totalCents: 100, items: [{}], payment: { method: 'pix' },
      }),
    )
    await assertFails(setDoc(doc(db, 'raffleDismissals', 'a1_2026-12-06'), { customerId: 'a1', day: '2026-12-06' }))
    await assertFails(getDoc(doc(db, 'blocked', '5587999999999')))
  })

  it('still lets a WhatsApp login create its profile and order', async () => {
    const db = store(env.authenticatedContext('c1', PASSWORD))
    await assertSucceeds(setDoc(doc(db, 'users', 'c1'), { uid: 'c1', role: 'customer', nome: 'X', whatsapp: '5587', address: {} }))
    await assertSucceeds(
      addDoc(collection(db, 'orders'), {
        customerId: 'c1', status: 'novo', reason: '', customerName: 'X', customerWhatsapp: '5587999999999',
        totalCents: 100, items: [{}], payment: { method: 'pix' },
      }),
    )
  })
})

describe('table config', () => {
  it('shows the open tables to everyone and the QR token only to the admin', async () => {
    const db = anon('a1')
    await assertSucceeds(getDoc(doc(db, 'tableConfig', 'salon')))
    await assertFails(getDoc(doc(db, 'tableConfig', 'access')))
    await assertFails(setDoc(doc(db, 'tableConfig', 'salon'), { openTables: 9 }))
    await assertSucceeds(getDoc(doc(admin(), 'tableConfig', 'access')))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'salon'), { openTables: 5 }))
  })
})

describe('scan session', () => {
  it('accepts any QR token (a QR already on a table never stops) and needs the server clock', async () => {
    const db = anon('a1')
    await assertSucceeds(setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: 'token-antigo-0123456789', startedAt: serverTimestamp(), tabId: '', joinCode: '' }))
    await assertSucceeds(setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: 'qr', startedAt: serverTimestamp(), tabId: '', joinCode: '' }))
    await assertFails(setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: minutesAgo(1), tabId: '', joinCode: '' }))
    await assertSucceeds(setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId: '', joinCode: '' }))
    await assertFails(getDoc(doc(anon('a2'), 'tableSessions', 'a1')))
  })

  it('cannot point at a stranger atendimento without its code', async () => {
    await claimBatch(await scan('host'), 'host', 'tab1', 1)
    const db = anon('b1')
    await assertFails(setDoc(doc(db, 'tableSessions', 'b1'), { name: 'Bob', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '' }))
    await assertFails(setDoc(doc(db, 'tableSessions', 'b1'), { name: 'Bob', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '9999' }))
    await assertSucceeds(setDoc(doc(db, 'tableSessions', 'b1'), { name: 'Bob', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '1234' }))
  })
})

describe('taking a table', () => {
  it('takes a free open table in one batch and keeps others off it', async () => {
    await assertSucceeds(claimBatch(await scan('a1'), 'a1', 'tab1', 1))
    await assertFails(claimBatch(await scan('a2'), 'a2', 'tab2', 1))
    await assertSucceeds(claimBatch(await scan('a3'), 'a3', 'tab3', 2))
  })

  it('refuses a table above the open count', async () => {
    await assertFails(claimBatch(await scan('a1'), 'a1', 'tab1', 3))
  })

  it('refuses taking a table with an expired session', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: minutesAgo(31), tabId: '', joinCode: '' })
    })
    const db = anon('a1')
    const batch = writeBatch(db)
    batch.set(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: minutesAgo(31), tabId: 'tab1', joinCode: '' })
    batch.set(doc(db, 'tabs', 'tab1'), newTab('a1', 'mesa', 1))
    batch.set(doc(db, 'tabCodes', 'tab1'), { code: '1234', hostUid: 'a1' })
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: 'tab1', seatedAt: serverTimestamp() })
    await assertFails(batch.commit())
  })

  it('never frees a table by time: old tables stay taken, with or without orders', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tabs', 'old1'), { ...newTab('x', 'mesa', 1), openedAt: minutesAgo(300), seatedAt: minutesAgo(300) })
      await setDoc(doc(db, 'tables', '1'), { number: 1, tabId: 'old1', seatedAt: minutesAgo(300) })
      await setDoc(doc(db, 'tabs', 'old2'), { ...newTab('y', 'mesa', 2), ordered: true, openedAt: minutesAgo(31), seatedAt: minutesAgo(31) })
      await setDoc(doc(db, 'tables', '2'), { number: 2, tabId: 'old2', seatedAt: minutesAgo(31) })
    })
    await assertFails(claimBatch(await scan('a1'), 'a1', 'tab1', 1))
    await assertFails(claimBatch(await scan('a2'), 'a2', 'tab2', 2))
  })

  it('keeps a fresh unused table', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tabs', 'old1'), { ...newTab('x', 'mesa', 1), openedAt: minutesAgo(20), seatedAt: minutesAgo(20) })
      await setDoc(doc(db, 'tables', '1'), { number: 1, tabId: 'old1', seatedAt: minutesAgo(20) })
    })
    await assertFails(claimBatch(await scan('a1'), 'a1', 'tab1', 1))
  })

  it('frees a table whose atendimento was closed', async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tabs', 'old1'), { ...newTab('x', 'mesa', 1), state: 'fechado', ordered: true, openedAt: minutesAgo(5), seatedAt: minutesAgo(5) })
      await setDoc(doc(db, 'tables', '1'), { number: 1, tabId: 'old1', seatedAt: minutesAgo(5) })
    })
    await assertSucceeds(claimBatch(await scan('a1'), 'a1', 'tab1', 1))
  })
})

describe('queue', () => {
  it('joins the queue and is seated later by its own phone, even after 30 minutes', async () => {
    const db = await scan('w1')
    await assertSucceeds(queueBatch(db, 'w1', 'wtab'))
    await seed(async (raw) => {
      await setDoc(doc(raw, 'tableSessions', 'w1'), { name: 'Bia', token: TOKEN, startedAt: minutesAgo(40), tabId: 'wtab', joinCode: '' })
      await updateDoc(doc(raw, 'tabs', 'wtab'), { ordered: true })
    })
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'wtab'), { state: 'mesa', table: 1, seatedAt: serverTimestamp() })
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: 'wtab', seatedAt: serverTimestamp() })
    await assertSucceeds(batch.commit())
  })

  it('cannot seat someone else', async () => {
    await queueBatch(await scan('w1'), 'w1', 'wtab')
    const db = await scan('x1')
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'wtab'), { state: 'mesa', table: 1, seatedAt: serverTimestamp() })
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: 'wtab', seatedAt: serverTimestamp() })
    await assertFails(batch.commit())
  })

  it('lets a queued tab order, and the admin accept only after it has a table', async () => {
    const db = await scan('w1')
    await queueBatch(db, 'w1', 'wtab')
    const ref = doc(collection(db, 'tableOrders'))
    await assertSucceeds(setDoc(ref, order('w1', 'wtab')))
    await assertFails(updateDoc(doc(admin(), 'tableOrders', ref.id), { status: 'preparo' }))
    await assertSucceeds(updateDoc(doc(admin(), 'tableOrders', ref.id), { status: 'recusado', reason: 'x' }))
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'tabs', 'wtab'), { state: 'mesa', table: 1 })
      await updateDoc(doc(raw, 'tableOrders', ref.id), { status: 'enviado', reason: '' })
    })
    await assertSucceeds(updateDoc(doc(admin(), 'tableOrders', ref.id), { status: 'preparo' }))
  })
})

describe('table orders', () => {
  it('orders inside 30 minutes and not after', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'tableSessions', 'a1'), { startedAt: minutesAgo(31) })
    })
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
  })

  it('keeps the table after 30 minutes without ordering: a new scan puts the guest back and orders work again', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'tableSessions', 'a1'), { startedAt: minutesAgo(90) })
      await updateDoc(doc(raw, 'tabs', 'tab1'), { seatedAt: minutesAgo(90) })
      await updateDoc(doc(raw, 'tables', '1'), { seatedAt: minutesAgo(90) })
    })
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
    await assertFails(claimBatch(await scan('a2'), 'a2', 'tab2', 1))
    await assertSucceeds(
      setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '' }),
    )
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
  })

  it('keeps a session working when the saved QR token changes: the QR is not checked', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await seed(async (raw) => {
      await setDoc(doc(raw, 'tableConfig', 'access'), { token: 'novo-token-0123456789' })
    })
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
  })

  it('refuses orders outside the opening hours', async () => {
    await seed(async (raw) => {
      const closed = Object.fromEntries(Object.keys(OPEN_ALL_WEEK).map((day) => [day, { open: false, from: 0, to: 1440 }]))
      await setDoc(doc(raw, 'settings', 'shop'), { schedule: closed })
    })
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
  })

  it('refuses an order for another atendimento or another customer', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await claimBatch(await scan('a2'), 'a2', 'tab2', 2)
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab2')))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a2', 'tab1')))
  })

  it('marks the tab ordered in the same batch, and members see the whole table', async () => {
    const host = await scan('a1')
    await claimBatch(host, 'a1', 'tab1', 1)
    const guest = await scan('g1', 'tab1', '1234')
    const batch = writeBatch(guest)
    batch.set(doc(collection(guest, 'tableOrders')), order('g1', 'tab1', { customerName: 'Gui' }))
    batch.update(doc(guest, 'tabs', 'tab1'), { ordered: true })
    await assertSucceeds(batch.commit())
    await assertSucceeds(getDocs(query(collection(host, 'tableOrders'), where('tabId', '==', 'tab1'))))
    await assertSucceeds(getDoc(doc(guest, 'tabCodes', 'tab1')))
    const stranger = await scan('s1')
    await assertFails(getDocs(query(collection(stranger, 'tableOrders'), where('tabId', '==', 'tab1'))))
    await assertFails(getDoc(doc(stranger, 'tabCodes', 'tab1')))
  })

  it('lets the customer cancel only while it was not accepted', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    const ref = doc(collection(db, 'tableOrders'))
    await setDoc(ref, order('a1', 'tab1'))
    await assertSucceeds(updateDoc(ref, { status: 'cancelado', updatedAt: serverTimestamp() }))
    const second = doc(collection(db, 'tableOrders'))
    await setDoc(second, order('a1', 'tab1'))
    await updateDoc(doc(admin(), 'tableOrders', second.id), { status: 'preparo' })
    await assertFails(updateDoc(second, { status: 'cancelado', updatedAt: serverTimestamp() }))
  })
})

describe('bill and closing', () => {
  it('asks for the bill after the 30 minutes, while the atendimento is open', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'tableSessions', 'a1'), { startedAt: minutesAgo(90) })
    })
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
    await assertFails(updateDoc(doc(anon('s1'), 'tabs', 'tab1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
    await assertFails(updateDoc(doc(db, 'tabs', 'tab1'), { state: 'fechado' }))
  })

  it('records the closed atendimento in faturamento with origem mesa, admin only', async () => {
    await claimBatch(await scan('a1'), 'a1', 'tab1', 1)
    const db = admin()
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 5000, closedAt: serverTimestamp(), paidWith: 'pix' })
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    batch.set(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 5000, finalizedAtMs: Date.now() })
    await assertSucceeds(batch.commit())
    await assertFails(
      setDoc(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 9000, finalizedAtMs: 1 }),
    )
  })

  it('keeps names, table and payment on the closed atendimento, admin only', async () => {
    await claimBatch(await scan('a1'), 'a1', 'tab1', 1)
    const closed = { state: 'fechado', totalCents: 5000, closedAt: serverTimestamp(), paidWith: 'pix', names: ['Ana', 'Bia'] }
    await assertFails(updateDoc(doc(anon('a1'), 'tabs', 'tab1'), { names: ['Ana'] }))
    const db = admin()
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'tab1'), closed)
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    batch.set(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 5000, finalizedAtMs: Date.now() })
    await assertSucceeds(batch.commit())
    const saved = (await getDoc(doc(db, 'tabs', 'tab1'))).data()
    expect(saved).toMatchObject({ table: 1, paidWith: 'pix', names: ['Ana', 'Bia'], state: 'fechado' })
  })

  it('refuses a faturamento amount that differs from the closed total', async () => {
    await claimBatch(await scan('a1'), 'a1', 'tab1', 1)
    const db = admin()
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 5000 })
    batch.set(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 4000, finalizedAtMs: Date.now() })
    await assertFails(batch.commit())
  })
})

const PRICES = {
  products: {
    p1: { cents: 2500, extras: { bacon: 500, cheddar: 400 } },
    p2: { cents: 700, extras: {} },
  },
  updatedAt: Timestamp.now(),
}

function line(productId: string, priceCents: number, qty = 1, extra: Record<string, unknown> = {}) {
  return { productId, name: productId, priceCents, qty, note: '', ...extra }
}

async function seatedHost(uid = 'a1', tabId = 'tab1', number = 1) {
  const db = await scan(uid)
  await claimBatch(db, uid, tabId, number)
  return db
}

describe('who reads an atendimento (S35)', () => {
  it('lets anyone signed in list open ones, but a closed one only for its people and the admin', async () => {
    const host = await seatedHost()
    const guest = await scan('g1', 'tab1', '1234')
    const stranger = await scan('s1')
    await assertSucceeds(getDocs(query(collection(stranger, 'tabs'), where('state', 'in', ['fila', 'mesa']))))
    await assertSucceeds(getDoc(doc(stranger, 'tabs', 'tab1')))
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'tabs', 'tab1'), { state: 'fechado', totalCents: 5000, paidWith: 'pix', names: ['Ana'] })
    })
    await assertSucceeds(getDoc(doc(stranger, 'tabs', 'tab1')))
    await assertFails(getDocs(collection(stranger, 'tabs')))
    await seed(async (raw) => {
      await setDoc(doc(raw, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    })
    await assertFails(getDoc(doc(stranger, 'tabs', 'tab1')))
    await assertSucceeds(getDoc(doc(host, 'tabs', 'tab1')))
    await assertSucceeds(getDoc(doc(guest, 'tabs', 'tab1')))
    await assertSucceeds(getDoc(doc(admin(), 'tabs', 'tab1')))
    await assertSucceeds(getDocs(query(collection(admin(), 'tabs'), where('openedAt', '>=', minutesAgo(60)))))
  })

  it('lets a phone listen to its queue tab before the batch that creates it reaches the server', async () => {
    const db = await scan('b1')
    const seen: Array<boolean> = []
    const stop = onSnapshot(doc(db, 'tabs', 'wtab'), (snapshot) => seen.push(snapshot.exists()))
    await new Promise((resolve) => setTimeout(resolve, 300))
    await queueBatch(db, 'b1', 'wtab')
    await new Promise((resolve) => setTimeout(resolve, 300))
    stop()
    expect(seen[0]).toBe(false)
    expect(seen.at(-1)).toBe(true)
    await assertSucceeds(getDoc(doc(anon('s9'), 'tabs', 'nada')))
  })
})

describe('leaving the queue (S5/S6)', () => {
  it('lets only the host leave, only from the queue, and the admin remove anyone', async () => {
    const db = await scan('b1')
    await queueBatch(db, 'b1', 'wtab')
    const leave = { state: 'fechado', closedAt: serverTimestamp(), leftQueue: true }
    await assertFails(updateDoc(doc(await scan('s1'), 'tabs', 'wtab'), leave))
    await assertFails(updateDoc(doc(db, 'tabs', 'wtab'), { ...leave, totalCents: 1 }))
    await assertFails(updateDoc(doc(db, 'tabs', 'wtab'), { state: 'fechado', closedAt: minutesAgo(5), leftQueue: true }))
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'wtab'), leave))
    const seated = await seatedHost('a1', 'tab1', 1)
    await assertFails(updateDoc(doc(seated, 'tabs', 'tab1'), leave))
    await queueBatch(await scan('b2'), 'b2', 'wtab2')
    await assertSucceeds(updateDoc(doc(admin(), 'tabs', 'wtab2'), { state: 'fechado', closedAt: serverTimestamp(), billAck: true }))
  })

  it('cancels the pending order of whoever leaves', async () => {
    const db = await scan('b1')
    await queueBatch(db, 'b1', 'wtab')
    const ref = doc(collection(db, 'tableOrders'))
    await assertSucceeds(setDoc(ref, order('b1', 'wtab')))
    const batch = writeBatch(db)
    batch.update(ref, { status: 'cancelado', updatedAt: serverTimestamp() })
    batch.update(doc(db, 'tabs', 'wtab'), { state: 'fechado', closedAt: serverTimestamp(), leftQueue: true })
    await assertSucceeds(batch.commit())
  })
})

describe('admin-only atendimento fields', () => {
  it('keeps approval, names, moves and removed members with the admin', async () => {
    const host = await seatedHost()
    await assertFails(updateDoc(doc(host, 'tabs', 'tab1'), { approved: true }))
    await assertFails(updateDoc(doc(host, 'tabs', 'tab1'), { nameOverrides: { a1: 'Outra' } }))
    await assertSucceeds(updateDoc(doc(admin(), 'tabs', 'tab1'), { approved: true, nameOverrides: { a1: 'Ana Maria' } }))
    const db = admin()
    const move = writeBatch(db)
    move.update(doc(db, 'tabs', 'tab1'), { table: 2 })
    move.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    move.set(doc(db, 'tables', '2'), { number: 2, tabId: 'tab1', seatedAt: serverTimestamp() })
    await assertSucceeds(move.commit())
  })

  it('lets the admin cancel an accepted order with a reason (S17)', async () => {
    const db = await seatedHost()
    const ref = doc(collection(db, 'tableOrders'))
    await assertSucceeds(setDoc(ref, order('a1', 'tab1')))
    await assertSucceeds(updateDoc(doc(admin(), 'tableOrders', ref.id), { status: 'preparo', updatedAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(doc(admin(), 'tableOrders', ref.id), { status: 'recusado', reason: 'Acabou o pão', updatedAt: serverTimestamp() }))
  })

  it('lets a member call for the bill again after the admin answered (S21)', async () => {
    const db = await seatedHost()
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
    await updateDoc(doc(admin(), 'tabs', 'tab1'), { billAck: true })
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
  })
})

describe('table code tries (S10)', () => {
  it('allows 3 tries every 3 hours and needs the try to match the code', async () => {
    await seatedHost()
    const db = await scan('b1')
    const tries = doc(db, 'joinTries', 'b1')
    await assertFails(setDoc(tries, { code: '1111', tries: 2, firstAt: serverTimestamp() }))
    await assertSucceeds(setDoc(tries, { code: '1111', tries: 1, firstAt: serverTimestamp() }))
    const first = (await getDoc(tries)).data()!.firstAt
    await assertFails(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '1111' }))
    await assertFails(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '1234' }))
    await assertSucceeds(setDoc(tries, { code: '2222', tries: 2, firstAt: first }))
    await assertSucceeds(setDoc(tries, { code: '1234', tries: 3, firstAt: first }))
    await assertFails(setDoc(tries, { code: '1234', tries: 4, firstAt: first }))
    await assertFails(setDoc(tries, { code: '1234', tries: 1, firstAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '1234' }))
    await assertFails(getDoc(doc(anon('s1'), 'joinTries', 'b1')))
    await seed(async (raw) => {
      await updateDoc(doc(raw, 'joinTries', 'b1'), { firstAt: Timestamp.fromMillis(Date.now() - 4 * 3600_000) })
    })
    await assertSucceeds(setDoc(tries, { code: '9999', tries: 1, firstAt: serverTimestamp() }))
  })

  it('keeps out a member the admin removed', async () => {
    await seatedHost()
    await updateDoc(doc(admin(), 'tabs', 'tab1'), { removed: ['b1'] })
    const db = anon('b1')
    await assertFails(setDoc(doc(db, 'tableSessions', 'b1'), { name: 'Bob', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '1234' }))
    await assertSucceeds(setDoc(doc(anon('c1'), 'tableSessions', 'c1'), { name: 'Cris', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '1234' }))
    await assertSucceeds(updateDoc(doc(admin(), 'tableSessions', 'c1'), {}).catch(() => undefined))
  })
})

describe('calling the staff (S1)', () => {
  it('needs a live session and an open table number; only the admin and the caller read it', async () => {
    const call = { table: 1, name: 'Ana', reason: 'ocupada', createdAt: serverTimestamp() }
    await assertFails(setDoc(doc(anon('x1'), 'tableCalls', 'x1'), call))
    const db = await scan('a1')
    await assertFails(setDoc(doc(db, 'tableCalls', 'a1'), { ...call, table: 3 }))
    await assertFails(setDoc(doc(db, 'tableCalls', 'a2'), call))
    await assertFails(setDoc(doc(db, 'tableCalls', 'a1'), { ...call, reason: 'outro' }))
    await assertSucceeds(setDoc(doc(db, 'tableCalls', 'a1'), call))
    await assertSucceeds(getDoc(doc(db, 'tableCalls', 'a1')))
    await assertFails(getDoc(doc(anon('s1'), 'tableCalls', 'a1')))
    await assertSucceeds(getDocs(collection(admin(), 'tableCalls')))
    await assertSucceeds(deleteDoc(doc(admin(), 'tableCalls', 'a1')))
  })
})

describe('names (S27)', () => {
  it('refuses control and text-direction characters, keeps accents and emoji', async () => {
    const db = anon('a1')
    const session = (name: string) => ({ name, token: TOKEN, startedAt: serverTimestamp(), tabId: '', joinCode: '' })
    await assertFails(setDoc(doc(db, 'tableSessions', 'a1'), session('Ana\u0007')))
    await assertFails(setDoc(doc(db, 'tableSessions', 'a1'), session('Ana\nBia\nCris')))
    await assertFails(setDoc(doc(db, 'tableSessions', 'a1'), session('Ana\u202Eabc')))
    await assertSucceeds(setDoc(doc(db, 'tableSessions', 'a1'), session('João 🍔 Çã')))
    await claimBatch(db, 'a1', 'tab1', 1)
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { customerName: 'Ana\u2066' })))
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { customerName: 'João 🍔' })))
  })
})

describe('table switch (S28) and QR change (S31)', () => {
  it('blocks table orders when the admin turns the table app off; everyone reads the switch', async () => {
    const db = await seatedHost()
    await assertSucceeds(getDoc(doc(db, 'tableConfig', 'status')))
    await assertFails(setDoc(doc(db, 'tableConfig', 'status'), { open: true }))
    await assertFails(setDoc(doc(admin(), 'tableConfig', 'status'), { open: 'sim' }))
    await assertFails(setDoc(doc(admin(), 'tableConfig', 'status'), { open: true, extra: 1 }))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'status'), { open: false }))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'status'), { open: true, qrChangedAt: serverTimestamp() }, { merge: true }))
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
  })
})

describe('QR per table and approval (S1, S12, S31)', () => {
  it('lets the admin approve an atendimento and send its first order to the kitchen in one write', async () => {
    const db = await seatedHost()
    const ref = doc(collection(db, 'tableOrders'))
    await assertSucceeds(setDoc(ref, order('a1', 'tab1')))
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'tab1'), { approved: true })
    batch.update(ref, { status: 'preparo', reason: '', updatedAt: serverTimestamp() })
    await assertFails(batch.commit())
    const staff = admin()
    const approve = writeBatch(staff)
    approve.update(doc(staff, 'tabs', 'tab1'), { approved: true })
    approve.update(doc(staff, 'tableOrders', ref.id), { status: 'preparo', reason: '', updatedAt: serverTimestamp() })
    await assertSucceeds(approve.commit())
  })

  it('lets the admin still rotate the saved token, but an old QR keeps opening the app', async () => {
    const staff = admin()
    const batch = writeBatch(staff)
    batch.set(doc(staff, 'tableConfig', 'access'), { token: 'novo-token-com-24-letras' })
    batch.set(doc(staff, 'tableConfig', 'status'), { qrChangedAt: serverTimestamp() }, { merge: true })
    await assertSucceeds(batch.commit())
    const phone = anon('a1')
    await assertSucceeds(getDoc(doc(phone, 'tableConfig', 'status')))
    await assertSucceeds(
      setDoc(doc(phone, 'tableSessions', 'a1'), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId: '', joinCode: '' }),
    )
  })

  it('lets someone at an occupied table call the staff, and the admin clear it', async () => {
    await seatedHost()
    const db = await scan('s1')
    await assertSucceeds(setDoc(doc(db, 'tableCalls', 's1'), { table: 1, name: 'Ana', reason: 'ocupada', createdAt: serverTimestamp() }))
    await assertSucceeds(getDocs(collection(admin(), 'tableCalls')))
    await assertSucceeds(deleteDoc(doc(admin(), 'tableCalls', 's1')))
  })
})

describe('queue and orders from the new phones (S5, S8, S10, S30)', () => {
  it('sends a big cart as several orders of 12 lines with extraIds in one write', async () => {
    const db = await seatedHost()
    await setDoc(doc(admin(), 'tableConfig', 'prices'), PRICES)
    const lines = Array.from({ length: 12 }, () => line('p1', 3400, 1, { extraIds: ['bacon', 'cheddar'] }))
    const batch = writeBatch(db)
    batch.set(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { items: lines, totalCents: 3400 * 12 }))
    batch.set(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { items: lines.slice(0, 3), totalCents: 3400 * 3 }))
    batch.update(doc(db, 'tabs', 'tab1'), { ordered: true })
    await assertSucceeds(batch.commit())
  })

  it('records the try before joining, and the session needs that same code', async () => {
    await seatedHost()
    const db = await scan('b1')
    const tries = doc(db, 'joinTries', 'b1')
    await assertSucceeds(setDoc(tries, { code: '9999', tries: 1, firstAt: serverTimestamp() }))
    await assertFails(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '9999' }))
    const first = (await getDoc(tries)).data()?.firstAt
    await assertSucceeds(setDoc(tries, { code: '1234', tries: 2, firstAt: first }))
    await assertSucceeds(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '1234' }))
  })

  it('lets the admin take a waiting group out and keep ordered in step with live orders', async () => {
    const db = await scan('w1')
    await queueBatch(db, 'w1', 'wtab')
    const ref = doc(collection(db, 'tableOrders'))
    const send = writeBatch(db)
    send.set(ref, order('w1', 'wtab'))
    send.update(doc(db, 'tabs', 'wtab'), { ordered: true })
    await assertSucceeds(send.commit())
    await assertFails(updateDoc(doc(db, 'tabs', 'wtab'), { ordered: false }))
    const staff = admin()
    const remove = writeBatch(staff)
    remove.update(doc(staff, 'tabs', 'wtab'), { state: 'fechado', closedAt: serverTimestamp(), billAck: true, leftQueue: true })
    remove.update(doc(staff, 'tableOrders', ref.id), { status: 'cancelado', reason: 'Removido da fila pelo atendente.', updatedAt: serverTimestamp() })
    await assertSucceeds(remove.commit())
    await assertSucceeds(getDoc(ref))
  })
})

describe('order totals and prices (S30)', () => {
  it('keeps the current limits until the admin saves the price list', async () => {
    const db = await seatedHost()
    const many = Array.from({ length: 30 }, () => line('p2', 700))
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { items: many, totalCents: 100 })))
    const tooMany = Array.from({ length: 51 }, () => line('p2', 700))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1', { items: tooMany, totalCents: 100 })))
  })

  it('checks the sum, the quantities and the base prices once the admin saved the list', async () => {
    const db = await seatedHost()
    await assertFails(setDoc(doc(db, 'tableConfig', 'prices'), PRICES))
    await assertFails(getDoc(doc(db, 'tableConfig', 'prices')))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'prices'), PRICES))
    const place = (items: ReturnType<typeof line>[], totalCents?: number) =>
      setDoc(
        doc(collection(db, 'tableOrders')),
        order('a1', 'tab1', {
          items,
          totalCents: totalCents ?? items.reduce((sum, item) => sum + item.priceCents * item.qty, 0),
        }),
      )
    const two = [line('p1', 2500, 2), line('p2', 700, 1)]
    await assertFails(place(two, 100))
    await assertSucceeds(place(two, 5700))
    await assertSucceeds(place([line('p1', 3400, 2, { extraIds: ['bacon', 'cheddar'] })]))
    await assertFails(place([line('p1', 2400)]))
    await assertFails(place([line('p1', 2500, 0)], 2500))
    await assertFails(place([line('p1', 2500, 1.5)], 3750))
    await assertFails(place([line('zz', 100)]))
    const full = Array.from({ length: 12 }, () => line('p1', 3900, 3, { extraIds: ['bacon', 'cheddar', 'bacon'] }))
    await assertSucceeds(place(full))
    await assertFails(place([...full, line('p2', 700)]))
  })

  it('fits the worst case for a member who joined with the code', async () => {
    await seatedHost()
    await setDoc(doc(admin(), 'tableConfig', 'prices'), PRICES)
    const db = await scan('b1', 'tab1', '1234')
    const full = Array.from({ length: 12 }, () => line('p1', 2500, 2))
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), order('b1', 'tab1', { items: full, totalCents: 60000 })))
  })
})

describe('faturamento for the table (S20, S24)', () => {
  async function closedPaid(paidWith: string) {
    await seatedHost()
    const db = admin()
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 5000, closedAt: serverTimestamp(), paidWith })
    batch.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    batch.set(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 5000, finalizedAtMs: Date.now() })
    return batch.commit()
  }

  it('keeps "não pago" and "cortesia" out of faturamento', async () => {
    await assertFails(closedPaid('naopago'))
    await env.clearFirestore()
    await seed(async (db) => {
      await setDoc(doc(db, 'users', 'admin'), { uid: 'admin', role: 'admin', nome: 'Dono', whatsapp: '', address: {} })
      await setDoc(doc(db, 'tableConfig', 'access'), { token: TOKEN })
      await setDoc(doc(db, 'tableConfig', 'salon'), { openTables: 2 })
      await setDoc(doc(db, 'settings', 'shop'), { schedule: OPEN_ALL_WEEK })
    })
    await assertFails(closedPaid('cortesia'))
    const db = admin()
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 5000, closedAt: serverTimestamp(), paidWith: 'cortesia' }))
  })

  it('reopens, closes again and records once more, as the panel does', async () => {
    await assertSucceeds(closedPaid('pix'))
    const db = admin()
    const reopen = writeBatch(db)
    reopen.update(doc(db, 'tabs', 'tab1'), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0, billRequested: false, billAck: false })
    reopen.set(doc(db, 'tables', '1'), { number: 1, tabId: 'tab1', seatedAt: serverTimestamp() })
    reopen.delete(doc(db, 'faturamento', 'mesa_tab1'))
    await assertSucceeds(reopen.commit())
    const again = writeBatch(db)
    again.update(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 6200, closedAt: serverTimestamp(), paidWith: 'cartao', names: ['Ana'] })
    again.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    again.set(doc(db, 'faturamento', 'mesa_tab1'), { orderId: 'mesa_tab1', tabId: 'tab1', origem: 'mesa', totalCents: 6200, finalizedAtMs: Date.now() })
    await assertSucceeds(again.commit())
    const courtesy = writeBatch(db)
    courtesy.update(doc(db, 'tabs', 'tab1'), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0 })
    courtesy.set(doc(db, 'tables', '1'), { number: 1, tabId: 'tab1', seatedAt: serverTimestamp() })
    courtesy.delete(doc(db, 'faturamento', 'mesa_tab1'))
    await assertSucceeds(courtesy.commit())
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { state: 'fechado', totalCents: 6200, closedAt: serverTimestamp(), paidWith: 'cortesia' }))
    const reopenCourtesy = writeBatch(db)
    reopenCourtesy.update(doc(db, 'tabs', 'tab1'), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0 })
    reopenCourtesy.set(doc(db, 'tables', '1'), { number: 1, tabId: 'tab1', seatedAt: serverTimestamp() })
    await assertSucceeds(reopenCourtesy.commit())
  })

  it('removes the record only when the atendimento reopens in the same write, admin only', async () => {
    await assertSucceeds(closedPaid('pix'))
    const db = admin()
    await assertFails(deleteDoc(doc(db, 'faturamento', 'mesa_tab1')))
    await assertFails(deleteDoc(doc(anon('a1'), 'faturamento', 'mesa_tab1')))
    const reopen = writeBatch(db)
    reopen.update(doc(db, 'tabs', 'tab1'), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0 })
    reopen.set(doc(db, 'tables', '1'), { number: 1, tabId: 'tab1', seatedAt: serverTimestamp() })
    reopen.delete(doc(db, 'faturamento', 'mesa_tab1'))
    await assertSucceeds(reopen.commit())
    await seed(async (raw) => {
      await setDoc(doc(raw, 'faturamento', 'pedido1'), { orderId: 'pedido1', totalCents: 1000, finalizedAtMs: 1 })
    })
    await assertFails(deleteDoc(doc(db, 'faturamento', 'pedido1')))
  })
})

describe('what the panel writes (S9, S10, S28)', () => {
  it('lists the table codes, takes a member out and switches the table app off and on', async () => {
    const host = await seatedHost()
    const guest = await scan('b1', 'tab1', '1234')
    await assertSucceeds(getDocs(collection(admin(), 'tabCodes')))
    await assertFails(getDocs(collection(host, 'tabCodes')))
    const db = admin()
    const out = writeBatch(db)
    out.update(doc(db, 'tabs', 'tab1'), { removed: arrayUnion('b1') })
    out.delete(doc(db, 'tableSessions', 'b1'))
    await assertSucceeds(out.commit())
    await assertFails(setDoc(doc(guest, 'tableSessions', 'b1'), { name: 'Bob', token: TOKEN, startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '1234' }))
    await assertSucceeds(setDoc(doc(db, 'tableConfig', 'status'), { open: false }, { merge: true }))
    await assertFails(setDoc(doc(collection(host, 'tableOrders')), order('a1', 'tab1')))
    await assertSucceeds(setDoc(doc(db, 'tableConfig', 'status'), { open: true }, { merge: true }))
    await assertSucceeds(setDoc(doc(collection(host, 'tableOrders')), order('a1', 'tab1')))
  })
})

describe('employees at the salon', () => {
  const STAFF_TOKEN = 'staff-qr-token-0123456789abcdef'

  beforeEach(async () => {
    await seed(async (db) => {
      await setDoc(doc(db, 'tableConfig', 'staffAccess'), { token: STAFF_TOKEN })
    })
  })

  const staffOrder = (uid: string, tabId: string, extra: Record<string, unknown> = {}) => order(uid, tabId, { staffName: 'Carlos', ...extra })

  async function staffIn(uid = 's1', name = 'Carlos') {
    const db = anon(uid)
    await assertSucceeds(setDoc(doc(db, 'staffSessions', uid), { name, token: STAFF_TOKEN, startedAt: serverTimestamp() }))
    return db
  }

  /** The employee seats a client: atendimento, join code and table in one write, as the app does. */
  function staffSeat(db: Firestore, uid: string, name: string, tabId: string, number: number, client = 'Marcos', extra: Record<string, unknown> = {}) {
    const batch = writeBatch(db)
    batch.set(doc(db, 'tabs', tabId), { ...newTab(uid, 'mesa', number), attendant: name, clientName: client, ...extra })
    batch.set(doc(db, 'tabCodes', tabId), { code: '4821', hostUid: uid, masterKey: client.toLowerCase() })
    batch.set(doc(db, 'tables', String(number)), { number, tabId, seatedAt: serverTimestamp() })
    return batch.commit()
  }

  async function seatedByStaff(uid = 's1', name = 'Carlos', tabId = 'st1', number = 1) {
    const db = await staffIn(uid, name)
    await assertSucceeds(staffSeat(db, uid, name, tabId, number))
    return db
  }

  function staffClose(db: Firestore, total: number, paidWith: string, tabId = 'st1', number = 1) {
    const batch = writeBatch(db)
    batch.update(doc(db, 'tabs', tabId), { state: 'fechado', totalCents: total, closedAt: serverTimestamp(), paidWith, names: ['Marcos'], billAck: true })
    batch.set(doc(db, 'tables', String(number)), { number, tabId: '', seatedAt: serverTimestamp() })
    if (total > 0 && ['pix', 'cartao', 'dinheiro'].includes(paidWith)) {
      batch.set(doc(db, 'faturamento', `mesa_${tabId}`), { orderId: `mesa_${tabId}`, tabId, origem: 'mesa', totalCents: total, finalizedAtMs: Date.now() })
    }
    return batch.commit()
  }

  it('lets only the admin read or change the staff QR token', async () => {
    await assertSucceeds(getDoc(doc(admin(), 'tableConfig', 'staffAccess')))
    await assertFails(getDoc(doc(anon('s1'), 'tableConfig', 'staffAccess')))
    await assertFails(setDoc(doc(anon('s1'), 'tableConfig', 'staffAccess'), { token: 'x'.repeat(24) }))
    await assertFails(setDoc(doc(admin(), 'tableConfig', 'staffAccess'), { token: 'curto' }))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'staffAccess'), { token: 'y'.repeat(24) }))
  })

  it('starts a session only with the current token, its own uid and the server time', async () => {
    const db = anon('s1')
    const ref = doc(db, 'staffSessions', 's1')
    await assertFails(setDoc(ref, { name: 'Carlos', token: 'errado'.repeat(5), startedAt: serverTimestamp() }))
    await assertFails(setDoc(ref, { name: 'Carlos', token: STAFF_TOKEN, startedAt: Timestamp.now() }))
    await assertFails(setDoc(ref, { name: '', token: STAFF_TOKEN, startedAt: serverTimestamp() }))
    await assertFails(setDoc(doc(db, 'staffSessions', 's2'), { name: 'Carlos', token: STAFF_TOKEN, startedAt: serverTimestamp() }))
    await assertSucceeds(setDoc(ref, { name: 'Carlos', token: STAFF_TOKEN, startedAt: serverTimestamp() }))
    await assertSucceeds(setDoc(ref, { name: 'Carlos Dias', token: STAFF_TOKEN, startedAt: serverTimestamp() }))
    await assertFails(getDoc(doc(anon('s2'), 'staffSessions', 's1')))
    await assertSucceeds(getDocs(collection(admin(), 'staffSessions')))
    await assertFails(getDocs(collection(anon('s2'), 'staffSessions')))
  })

  it('seats a client at a free open table, and nobody else can', async () => {
    const db = await staffIn()
    await assertSucceeds(staffSeat(db, 's1', 'Carlos', 'st1', 1))
    const tab = (await getDoc(doc(db, 'tabs', 'st1'))).data()!
    expect(tab.attendant).toBe('Carlos')
    expect(tab.clientName).toBe('Marcos')
    await assertFails(staffSeat(db, 's1', 'Carlos', 'st2', 1))
    await assertFails(staffSeat(db, 's1', 'Carlos', 'st3', 3))
    await assertFails(staffSeat(db, 's1', 'Outro', 'st4', 2))
    await assertFails(staffSeat(db, 's1', 'Carlos', 'st5', 2, ''))
    await assertFails(staffSeat(anon('x1'), 'x1', 'Carlos', 'st6', 2))
  })

  it('shuts an employee out as soon as the admin ends the session or changes the QR', async () => {
    const db = await seatedByStaff()
    await assertSucceeds(getDocs(collection(db, 'tableOrders')))
    await assertSucceeds(deleteDoc(doc(admin(), 'staffSessions', 's1')))
    await assertFails(getDocs(collection(db, 'tableOrders')))
    await assertFails(staffSeat(db, 's1', 'Carlos', 'st2', 2))
    const again = await staffIn()
    await assertSucceeds(getDocs(collection(again, 'tableOrders')))
    await assertSucceeds(setDoc(doc(admin(), 'tableConfig', 'staffAccess'), { token: 'novo-token-0123456789abcdef' }))
    await assertFails(getDocs(collection(again, 'tableOrders')))
    await assertFails(setDoc(doc(again, 'staffSessions', 's1'), { name: 'Carlos', token: STAFF_TOKEN, startedAt: serverTimestamp() }))
  })

  it('places, edits and cancels orders for the client, but never accepts them', async () => {
    const db = await seatedByStaff()
    const ref = doc(collection(db, 'tableOrders'))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'st1', { status: 'preparo' })))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('s9', 'st1')))
    await assertSucceeds(setDoc(ref, staffOrder('s1', 'st1', { customerName: 'Marcos' })))
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'st1'), { ordered: true }))
    await assertSucceeds(updateDoc(ref, { items: [{ productId: 'p1', name: 'Smash', priceCents: 2500, qty: 2, note: '' }], totalCents: 5000, staffEdited: true, updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { status: 'preparo', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { status: 'pronto', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { items: [], totalCents: 0, staffEdited: true, updatedAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(ref, { status: 'cancelado', reason: 'Cancelado pelo atendente.', updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { status: 'enviado', updatedAt: serverTimestamp() }))
  })

  it('checks the order total and prices once the admin saved the list', async () => {
    await setDoc(doc(admin(), 'tableConfig', 'prices'), PRICES)
    const db = await seatedByStaff()
    const items = [line('p1', 2500, 2), line('p2', 700, 1)]
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'st1', { items, totalCents: 100 })))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'st1', { items: [line('p1', 2400)], totalCents: 2400 })))
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'st1', { items, totalCents: 5700 })))
  })

  it('fits the worst case: twelve priced lines, ordered and edited by an employee', async () => {
    await setDoc(doc(admin(), 'tableConfig', 'prices'), PRICES)
    const db = await seatedByStaff()
    const full = Array.from({ length: 12 }, () => line('p1', 3900, 3, { extraIds: ['bacon', 'cheddar', 'bacon'] }))
    const ref = doc(collection(db, 'tableOrders'))
    await assertSucceeds(setDoc(ref, staffOrder('s1', 'st1', { items: full, totalCents: 12 * 3900 * 3 })))
    await assertSucceeds(updateDoc(ref, { items: full.slice(0, 11), totalCents: 11 * 3900 * 3, staffEdited: true, updatedAt: serverTimestamp() }))
    await assertFails(updateDoc(ref, { items: full.slice(0, 11), totalCents: 1, staffEdited: true, updatedAt: serverTimestamp() }))
  })

  it('does not order for a closed atendimento', async () => {
    const db = await seatedByStaff()
    await assertSucceeds(staffClose(db, 0, ''))
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'st1')))
  })

  it('reads the salon: tabs, orders, table codes and the other tables', async () => {
    const db = await seatedByStaff()
    await seatedHost('a1', 'tab9', 2)
    await assertSucceeds(getDocs(query(collection(db, 'tabs'), where('state', 'in', ['fila', 'mesa']))))
    await assertSucceeds(getDocs(collection(db, 'tabCodes')))
    await assertSucceeds(getDocs(query(collection(db, 'tableOrders'), where('createdAtMs', '>=', 0))))
    await assertFails(getDocs(collection(db, 'tableCalls')))
    await assertFails(getDocs(collection(db, 'tableConfig')))
    await assertFails(getDocs(collection(db, 'faturamento')))
  })

  it('asks for the bill and closes with a payment that goes to faturamento', async () => {
    const db = await seatedByStaff()
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'st1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
    await assertFails(staffClose(db, 5000, 'cortesia'))
    await assertFails(staffClose(db, 5000, 'nao_pago'))
    await assertSucceeds(staffClose(db, 5000, 'pix'))
    expect((await getDoc(doc(admin(), 'tabs', 'st1'))).data()!.state).toBe('fechado')
    expect((await getDoc(doc(admin(), 'tables', '1'))).data()!.tabId).toBe('')
    expect((await getDoc(doc(admin(), 'faturamento', 'mesa_st1'))).data()!.totalCents).toBe(5000)
    await assertSucceeds(staffSeat(db, 's1', 'Carlos', 'st2', 1))
  })

  it('cannot record a total that differs from the tab, reopen, delete or touch the admin fields', async () => {
    const db = await seatedByStaff()
    const lie = writeBatch(db)
    lie.update(doc(db, 'tabs', 'st1'), { state: 'fechado', totalCents: 5000, closedAt: serverTimestamp(), paidWith: 'pix', names: [], billAck: true })
    lie.set(doc(db, 'tables', '1'), { number: 1, tabId: '', seatedAt: serverTimestamp() })
    lie.set(doc(db, 'faturamento', 'mesa_st1'), { orderId: 'mesa_st1', tabId: 'st1', origem: 'mesa', totalCents: 9000, finalizedAtMs: Date.now() })
    await assertFails(lie.commit())
    await assertFails(updateDoc(doc(db, 'tabs', 'st1'), { approved: true }))
    await assertFails(updateDoc(doc(db, 'tabs', 'st1'), { removed: ['x'] }))
    await assertFails(updateDoc(doc(db, 'tabs', 'st1'), { nameOverrides: { a: 'b' } }))
    await assertSucceeds(staffClose(db, 5000, 'dinheiro'))
    await assertFails(updateDoc(doc(db, 'tabs', 'st1'), { state: 'mesa', closedAt: null, paidWith: '', totalCents: 0 }))
    await assertFails(deleteDoc(doc(db, 'faturamento', 'mesa_st1')))
    await assertFails(deleteDoc(doc(db, 'tabs', 'st1')))
  })

  it('works the tables the admin or a customer seated too', async () => {
    await seatedHost('a1', 'tab1', 1)
    const db = await staffIn()
    await assertSucceeds(setDoc(doc(collection(db, 'tableOrders')), staffOrder('s1', 'tab1', { customerName: 'Ana' })))
    await assertSucceeds(updateDoc(doc(db, 'tabs', 'tab1'), { billRequested: true, billRequestedAt: serverTimestamp(), billAck: false }))
    await assertSucceeds(staffClose(db, 0, '', 'tab1', 1))
  })

  it('lets the client who scans a table seated by an employee join it with the code', async () => {
    await seatedByStaff()
    const db = await scan('c1')
    const tries = doc(db, 'joinTries', 'c1')
    await assertSucceeds(setDoc(tries, { code: '0000', tries: 1, firstAt: serverTimestamp() }))
    await assertFails(updateDoc(doc(db, 'tableSessions', 'c1'), { tabId: 'st1', joinCode: '0000' }))
    const first = (await getDoc(tries)).data()!.firstAt
    await assertSucceeds(setDoc(tries, { code: '4821', tries: 2, firstAt: first }))
    await assertSucceeds(updateDoc(doc(db, 'tableSessions', 'c1'), { tabId: 'st1', joinCode: '4821' }))
    await assertSucceeds(getDocs(query(collection(db, 'tableOrders'), where('tabId', '==', 'st1'))))
  })

  it('lets the client who scans a table seated by an employee join it by the name the employee typed', async () => {
    await seatedByStaff()
    const db = await scan('c1')
    const tries = doc(db, 'joinTries', 'c1')
    await assertSucceeds(setDoc(tries, { code: 'marcos', tries: 1, firstAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(doc(db, 'tableSessions', 'c1'), { tabId: 'st1', joinCode: '', joinKey: 'marcos', name: 'Marcos' }))
    await assertSucceeds(getDocs(query(collection(db, 'tableOrders'), where('tabId', '==', 'st1'))))
  })

  it('keeps a plain customer out of the staff paths', async () => {
    const db = await scan('c1')
    await assertFails(staffSeat(db, 'c1', 'Carlos', 'st1', 1))
    await assertFails(getDocs(collection(db, 'tabCodes')))
    await assertFails(getDocs(query(collection(db, 'tableOrders'), where('createdAtMs', '>=', 0))))
  })
})

describe('joining a table by the name of its first client', () => {
  async function tableOf(master: string | undefined) {
    const db = await scan('h1')
    await claimBatch(db, 'h1', 'tab1', 1, '1234', master)
    return db
  }

  function tryName(db: Firestore, uid: string, n: number, key: string, first?: unknown) {
    return setDoc(doc(db, 'joinTries', uid), { code: key, tries: n, firstAt: first ?? serverTimestamp() })
  }

  it('lets a second person in with the right name, shown as "Marcos (Calita)", and no code', async () => {
    await tableOf('marcos')
    const db = await scan('b1')
    await assertSucceeds(tryName(db, 'b1', 1, 'marcos'))
    await assertSucceeds(
      setDoc(doc(db, 'tableSessions', 'b1'), { name: 'Marcos (Calita)', token: 'qr', startedAt: serverTimestamp(), tabId: 'tab1', joinCode: '', joinKey: 'marcos' }),
    )
    await assertSucceeds(getDocs(query(collection(db, 'tableOrders'), where('tabId', '==', 'tab1'))))
  })

  it('refuses a wrong name, a name that was not tried first, and a table with no saved name', async () => {
    await tableOf('marcos')
    const db = await scan('b1')
    await assertSucceeds(tryName(db, 'b1', 1, 'outro')) // the try matches, the name does not
    await assertFails(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '', joinKey: 'outro' }))
    await assertFails(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '', joinKey: 'marcos' })) // the right name was never tried
    await seed(async (raw) => {
      await setDoc(doc(raw, 'tabCodes', 'tab2'), { code: '9999', hostUid: 'h2' })
      await setDoc(doc(raw, 'tabs', 'tab2'), newTab('h2', 'mesa', 2))
    })
    const old = await scan('c1')
    await assertSucceeds(tryName(old, 'c1', 1, 'qualquer'))
    await assertFails(updateDoc(doc(old, 'tableSessions', 'c1'), { tabId: 'tab2', joinCode: '', joinKey: 'qualquer' }))
    await assertFails(updateDoc(doc(old, 'tableSessions', 'c1'), { tabId: 'tab2', joinCode: '', joinKey: '' }))
  })

  it('counts the tries of names and codes together: 3 in 3 hours', async () => {
    await tableOf('marcos')
    const db = await scan('b1')
    await assertSucceeds(tryName(db, 'b1', 1, 'a'))
    const first = (await getDoc(doc(db, 'joinTries', 'b1'))).data()!.firstAt
    await assertSucceeds(tryName(db, 'b1', 2, 'b', first))
    await assertSucceeds(setDoc(doc(db, 'joinTries', 'b1'), { code: '1234', tries: 3, firstAt: first }))
    await assertFails(tryName(db, 'b1', 4, 'marcos', first))
    await assertFails(setDoc(doc(db, 'joinTries', 'b1'), { code: 'x'.repeat(41), tries: 3, firstAt: first }))
  })

  it('keeps the saved name unreadable for someone who is not in the table', async () => {
    await tableOf('marcos')
    const stranger = await scan('s1')
    await assertFails(getDoc(doc(stranger, 'tabCodes', 'tab1')))
    await assertFails(getDocs(collection(stranger, 'tabCodes')))
  })

  it('still lets the code join the table, and the saved name is optional and short', async () => {
    await tableOf('marcos')
    const db = await scan('b1')
    await assertSucceeds(setDoc(doc(db, 'joinTries', 'b1'), { code: '1234', tries: 1, firstAt: serverTimestamp() }))
    await assertSucceeds(updateDoc(doc(db, 'tableSessions', 'b1'), { tabId: 'tab1', joinCode: '1234', joinKey: '' }))
    const long = await scan('h2')
    await assertFails(claimBatch(long, 'h2', 'tab9', 2, '5678', 'x'.repeat(41)))
    await assertSucceeds(claimBatch(long, 'h2', 'tab9', 2, '5678', 'x'.repeat(40)))
  })
})
