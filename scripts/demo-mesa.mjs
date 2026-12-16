// Demo of the table app with sample data, entirely on the local Firebase emulators.
// Nothing here touches the real project: the emulators use the project id "demo-mesa" and the app is
// pointed at them with VITE_MESA_EMULATOR=1. Needs Java 21 (same as `npm run test:rules`).
//
//   npm run demo:mesa
//
// The admin login is printed when it is ready. Press Ctrl+C to stop everything.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'

const ROOT = resolve(process.platform === 'win32' ? process.cwd().replace(/^[a-z]:/, (d) => d.toUpperCase()) : process.cwd())
const EMU = join(ROOT, 'emulator')
const PROJECT = 'demo-mesa'
// Not the usual 8080/9099, so the demo never collides with an emulator that is already running.
const FIRESTORE_PORT = 8180
const AUTH_PORT = 9199
// A new throwaway login for every run. It only exists inside the emulator.
const ADMIN = { email: 'admin@demo.local', password: randomBytes(5).toString('hex') }
// The employees' QR token, also new on every run.
const STAFF_TOKEN = randomBytes(18).toString('hex')
const children = []

function stop() {
  for (const child of children) child.kill()
}
process.on('SIGINT', () => {
  stop()
  process.exit(0)
})
process.on('exit', stop)

function fail(message) {
  console.error(`\n${message}`)
  stop()
  process.exit(1)
}

if (spawnSync('java', ['-version'], { stdio: 'ignore' }).status !== 0) fail('Java 21 não encontrado. Instale o Java e tente de novo.')

if (!existsSync(join(EMU, 'node_modules', 'firebase-tools'))) {
  console.log('Instalando as ferramentas do emulador (só na primeira vez)...')
  const install = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: EMU, stdio: 'inherit', shell: true })
  if (install.status !== 0) fail('Não foi possível instalar as ferramentas do emulador.')
}

const firebaseCli = join(EMU, 'node_modules', 'firebase-tools', 'lib', 'bin', 'firebase.js')
console.log('Ligando os emuladores do Firebase...')
const emulators = spawn(process.execPath, [firebaseCli, 'emulators:start', '--only', 'auth,firestore', '--project', PROJECT, '--config', 'firebase.demo.json'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
})
children.push(emulators)
let emulatorLog = ''
for (const stream of [emulators.stdout, emulators.stderr]) stream.on('data', (chunk) => (emulatorLog = (emulatorLog + chunk).slice(-4000)))
emulators.on('exit', (code) => {
  if (code) fail(`Os emuladores pararam:\n${emulatorLog}`)
})

async function waitFor(url, label) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await fetch(url)
      return
    } catch {
      await new Promise((done) => setTimeout(done, 500))
    }
  }
  fail(`${label} não ligou a tempo.`)
}

// Firestore REST value encoding (the emulator accepts "Bearer owner" and skips the rules, which is what seeding needs).
function encode(value) {
  if (value === null) return { nullValue: null }
  if (value instanceof Date) return { timestampValue: value.toISOString() }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encode(entry)])) } }
}

async function put(path, data) {
  const response = await fetch(`http://127.0.0.1:${FIRESTORE_PORT}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, {
    method: 'PATCH',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)])) }),
  })
  if (!response.ok) fail(`Não foi possível gravar ${path}: ${response.status} ${await response.text()}`)
}

async function createAdmin() {
  const response = await fetch(`http://127.0.0.1:${AUTH_PORT}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...ADMIN, returnSecureToken: true }),
  })
  const body = await response.json()
  if (!response.ok) fail(`Não foi possível criar o admin: ${JSON.stringify(body)}`)
  return body.localId
}

async function seed() {
  const now = Date.now()
  const ago = (minutes) => new Date(now - minutes * 60_000)
  const adminUid = await createAdmin()
  await put(`users/${adminUid}`, { uid: adminUid, role: 'admin', name: 'Admin demo', email: ADMIN.email })

  await put('tableConfig/salon', { openTables: 8 })
  await put('tableConfig/status', { open: true })
  await put('tableConfig/access', { token: 'demo-token' })
  await put('tableConfig/staffAccess', { token: STAFF_TOKEN })

  const categories = [
    ['burgers', 'Smash Burgers', 1],
    ['sides', 'Acompanhamentos', 2],
    ['drinks', 'Bebidas', 3],
  ]
  for (const [id, name, order] of categories) await put(`categories/${id}`, { name, order })
  const products = [
    ['smash-simples', 'Smash Simples', 2600, 'burgers'],
    ['smash-duplo', 'Smash Duplo', 3400, 'burgers'],
    ['smash-bacon', 'Smash Bacon', 3600, 'burgers'],
    ['batata-g', 'Batata G', 2200, 'sides'],
    ['milkshake', 'Milkshake', 2400, 'drinks'],
    ['refri', 'Refri', 700, 'drinks'],
  ]
  for (const [id, name, cents, categoryId] of products) await put(`products/${id}`, { name, price: cents / 100, categoryId, available: true, description: '' })
  const line = (productId, name, priceCents, qty) => ({ productId, name, priceCents, qty, note: '' })

  // [table, host name, minutes since seated, bill requested, orders: [[status, minutes ago, items]]]
  const tables = [
    [1, 'Marcos', 12, false, [['enviado', 2, [line('smash-duplo', 'Smash Duplo', 3400, 2), line('batata-g', 'Batata G', 2200, 1)]]]],
    [3, 'Ana Paula', 25, false, [['preparo', 15, [line('smash-bacon', 'Smash Bacon', 3600, 1)]], ['enviado', 1, [line('milkshake', 'Milkshake', 2400, 1)]]]],
    [4, 'Roberto', 50, true, [['pronto', 20, [line('smash-simples', 'Smash Simples', 2600, 3)]]]],
    // Seated by an employee: no customer phone, the atendimento carries the attendant and the client's name.
    [6, 'Camila', 3, false, [['preparo', 1, [line('smash-simples', 'Smash Simples', 2600, 1), line('refri', 'Refri', 700, 1)]]], 'Carlos'],
  ]
  for (const [table, name, minutes, bill, orders, attendant] of tables) {
    const tabId = `demo-tab-${table}`
    const hostUid = attendant ? 'demo-staff-carlos' : `demo-host-${table}`
    const paid = orders.filter(([status]) => status === 'preparo' || status === 'pronto').reduce((sum, [, , items]) => sum + items.reduce((s, i) => s + i.priceCents * i.qty, 0), 0)
    await put(`tabs/${tabId}`, {
      hostUid, table, state: 'mesa', openedAt: ago(minutes), seatedAt: ago(minutes), ordered: true, approved: true,
      billRequested: bill, billAck: false, totalCents: paid,
      ...(bill ? { billRequestedAt: ago(4) } : {}),
      ...(attendant ? { attendant, clientName: name } : {}),
    })
    await put(`tables/${table}`, { number: table, tabId, seatedAt: ago(minutes) })
    const key = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
    // masterKey is the name a second person types to join the table (no accents, no capitals).
    await put(`tabCodes/${tabId}`, { code: String(1000 + table * 111), hostUid, masterKey: key })
    if (!attendant) await put(`tableSessions/${hostUid}`, { name, startedAt: ago(minutes), tabId, joinCode: String(1000 + table * 111) })
    let index = 0
    for (const [status, minutesAgo, items] of orders) {
      index += 1
      await put(`tableOrders/demo-order-${table}-${index}`, {
        tabId, customerId: hostUid, customerName: name, items, status,
        totalCents: items.reduce((sum, i) => sum + i.priceCents * i.qty, 0),
        createdAtMs: now - minutesAgo * 60_000, updatedAt: ago(minutesAgo),
      })
    }
  }
}

await waitFor(`http://127.0.0.1:${AUTH_PORT}/`, 'O emulador de login')
await waitFor(`http://127.0.0.1:${FIRESTORE_PORT}/`, 'O emulador do banco')
console.log('Gravando os dados de exemplo...')
await seed()

console.log(`
Pronto. Abra:
  Painel do admin: http://127.0.0.1:5174/admin   (login ${ADMIN.email} / ${ADMIN.password})
  App do cliente:  http://127.0.0.1:5174/
  Funcionário:     http://127.0.0.1:5174/atendente?s=${STAFF_TOKEN}
Ctrl+C para parar.
`)
const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
const server = spawn(process.execPath, [vite, '--config', 'vite.mesa.config.ts'], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, VITE_MESA_EMULATOR: '1', VITE_FIREBASE_PROJECT_ID: PROJECT, VITE_MESA_FIRESTORE_PORT: String(FIRESTORE_PORT), VITE_MESA_AUTH_PORT: String(AUTH_PORT) },
})
children.push(server)
server.on('exit', () => process.exit(0))
