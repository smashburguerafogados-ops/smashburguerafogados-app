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
  doc,
  getDoc,
  getDocs,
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
function claimBatch(db: Firestore, uid: string, tabId: string, number: number, code = '1234') {
  const batch = writeBatch(db)
  batch.set(doc(db, 'tableSessions', uid), { name: 'Ana', token: TOKEN, startedAt: serverTimestamp(), tabId, joinCode: '' })
  batch.set(doc(db, 'tabs', tabId), newTab(uid, 'mesa', number))
  batch.set(doc(db, 'tabCodes', tabId), { code, hostUid: uid })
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
  it('needs the QR token and the server clock', async () => {
    const db = anon('a1')
    await assertFails(setDoc(doc(db, 'tableSessions', 'a1'), { name: 'Ana', token: 'errado-0123456789', startedAt: serverTimestamp(), tabId: '', joinCode: '' }))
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

  it('stops every session when the admin rotates the QR token', async () => {
    const db = await scan('a1')
    await claimBatch(db, 'a1', 'tab1', 1)
    await seed(async (raw) => {
      await setDoc(doc(raw, 'tableConfig', 'access'), { token: 'novo-token-0123456789' })
    })
    await assertFails(setDoc(doc(collection(db, 'tableOrders')), order('a1', 'tab1')))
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
