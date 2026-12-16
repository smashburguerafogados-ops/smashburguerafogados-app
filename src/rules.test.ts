import { describe, expect, it } from 'vitest'
import rules from '../firestore.rules?raw'

const sources = import.meta.glob(['./**/*.{ts,tsx,css}', '../scripts/*', '../*.{json,html,ts,md}', '../.github/**/*.yml'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

function block(name: string): string {
  const start = rules.indexOf(`match /${name}/`)
  expect(start, name).toBeGreaterThan(-1)
  return rules.slice(start, rules.indexOf('\n    }', start))
}

describe('firestore.rules', () => {
  it('lets the public read available products and only admins write them', () => {
    const products = block('products')
    const reads = products.match(/allow read:.*;/g) ?? []
    expect(reads).toEqual([
      'allow read: if isAdmin();',
      'allow read: if resource.data.available == true;',
    ])
    expect(reads[0]).not.toContain('resource.data')
    expect(products).toContain('allow write: if isAdmin();')
    expect(products).not.toMatch(/allow delete: if (?!isAdmin)/)
    const categories = block('categories')
    expect(categories).toContain('allow read: if true;')
    expect(categories).toContain('allow write: if isAdmin();')
    const addons = block('addons')
    expect(addons).toContain('allow read: if true;')
    expect(addons).toContain('allow create, update: if addonWrite();')
    expect(addons).toContain('allow delete: if isAdmin();')
    expect(addons).not.toContain('||')
    expect(rules).toContain("data.keys().hasOnly(['name', 'price'])")
    expect(rules).toContain(".data.role == 'admin'")
  })

  it('lets anyone get one product photo by id and only admins list or write photos', () => {
    const photos = block('productPhotos')
    expect(photos.match(/allow [a-z, ]+:.*;/g)).toEqual([
      'allow get: if true;',
      'allow list: if isAdmin();',
      'allow create, update: if photoWrite();',
      'allow delete: if isAdmin();',
    ])
    expect(rules).toContain("data.keys().hasOnly(['image', 'updatedAtMs'])")
    expect(rules).toContain('data.image.size() <= 1000000')
    const backups = block('productPhotoBackups')
    expect(backups).toContain('allow read, write: if isAdmin();')
    expect(backups).not.toContain('if true')
  })

  it('keeps orders private to their customer and the admin', () => {
    const orders = block('orders')
    const reads = orders.match(/allow read:.*;/g) ?? []
    expect(reads).toEqual([
      'allow read: if isAdmin();',
      'allow read: if fullLogin() && resource.data.customerId == request.auth.uid;',
    ])
    expect(reads[0]).not.toContain('resource.data')
    expect(orders).toContain('allow create: if orderCreate();')
    expect(orders).toContain('allow update: if isAdmin() || customerFinishes();')
    expect(orders).toContain('allow delete: if isAdmin();')
    expect(rules).toContain('data.customerId == request.auth.uid')
    expect(rules).toContain("data.status == 'novo'")
    expect(rules).toContain("resource.data.status == 'enviado'")
    expect(rules).toContain("request.resource.data.status == 'finalizado'")
    expect(rules).toContain("affectedKeys().hasOnly(['status', 'updatedAt'])")
  })

  it('stops blocked phones from ordering and keeps the list private', () => {
    const blocked = block('blocked')
    expect(blocked.match(/allow [a-z, ]+:.*;/g)).toEqual([
      'allow read: if isAdmin();',
      'allow get: if fullLogin();',
      'allow write: if isAdmin();',
    ])
    expect(blocked).not.toContain('||')
    const notes = block('blockedNotes')
    expect(notes).toContain('allow read, write: if isAdmin();')
    expect(notes).not.toContain('request.auth != null')
    expect(rules).toContain("request.auth.token.email.split('[.@]')[0]")
    expect(rules).toContain('exists(/databases/$(database)/documents/blocked/$(phone))')
    const orderRule = rules.slice(rules.indexOf('function orderCreate()'), rules.indexOf('function customerFinishes()'))
    expect(orderRule).toContain('!loginIsBlocked()')
    expect(orderRule).toContain('!phoneIsBlocked(data.customerWhatsapp)')
  })

  it('denies creating an order outside the opening hours, by the server clock in Recife time', () => {
    const orderRule = rules.slice(rules.indexOf('function orderCreate()'), rules.indexOf('function customerFinishes()'))
    expect(orderRule).toContain('shopIsOpen()')
    expect(rules).toContain('request.time - duration.time(3, 0, 0, 0)')
    expect(rules).toContain("settings/shop")
    expect(rules).toContain("entry.get('open', day != 'wed')")
    expect(rules).toContain('minute < entry.get(\'to\', 1380)')
    expect(rules).not.toMatch(/appCheck|request\.auth\.token\.firebase\.app_check/i)
  })

  it('lets an admin list customers on its own rule', () => {
    const users = block('users')
    const reads = users.match(/allow read:.*;/g) ?? []
    expect(reads).toEqual(['allow read: if isAdmin();', 'allow read: if customerAs(userId);'])
    expect(reads[0]).not.toContain('resource.data')
    expect(users).not.toContain('allow read: if isAdmin() ||')
  })

  it('lets everyone read the shop flag and only an admin change it', () => {
    const settings = block('settings')
    expect(settings).toContain("allow read: if settingId == 'shop' || settingId == 'theme' || settingId == 'raffle';")
    expect(settings).toContain(
      "allow write: if (settingId == 'shop' || settingId == 'theme' || settingId == 'raffle') && isAdmin();",
    )
    expect(settings).toContain("allow read: if settingId == 'catalog' && isAdmin();")
    expect(settings).toContain("allow write: if settingId == 'catalog' && isAdmin();")
    expect(settings).not.toContain('isAdmin() ||')
    const dismissals = block('raffleDismissals')
    expect(dismissals).toContain('allow read: if isAdmin();')
    expect(dismissals).toContain('resource.data.customerId == request.auth.uid')
    expect(dismissals).toContain("dismissalId == request.auth.uid + '_' + request.resource.data.day")
    expect(dismissals).toContain('allow update, delete: if false;')
    expect(settings).not.toMatch(/allow write: if true/)
  })

  it('keeps a finalized amount even if the order status changes later', () => {
    const revenue = block('faturamento')
    expect(revenue).toContain('allow read: if isAdmin();')
    expect(revenue).toContain('allow create: if revenueCreate(orderId);')
    expect(revenue).toContain('allow create: if tableRevenueCreate(orderId);')
    expect(revenue).toContain('allow update: if false;')
    expect(revenue).toContain('allow delete: if tableRevenueRefund(orderId);')
    const refund = rules.slice(rules.indexOf('function tableRevenueRefund('), rules.indexOf('match /faturamento/'))
    expect(refund).toContain('isAdmin()')
    expect(refund).toContain("resource.data.get('origem', '') == 'mesa'")
    expect(refund).toContain("getAfter(tabPath(resource.data.tabId)).data.state != 'fechado'")
    expect(rules).toContain("order.status == 'finalizado'")
    expect(rules).toContain('data.totalCents == order.totalCents')
    expect(rules).toContain('order.customerId == request.auth.uid')
  })

  it('keeps anonymous table logins out of every delivery rule', () => {
    expect(rules).toContain("request.auth.token.firebase.sign_in_provider != 'anonymous'")
    const users = block('users')
    expect(users).not.toContain('signedInAs(')
    expect(users.match(/customerAs\(userId\)/g)?.length).toBe(4)
    const orderRule = rules.slice(rules.indexOf('function orderCreate()'), rules.indexOf('function customerFinishes()'))
    expect(orderRule).toContain('return fullLogin()')
    const finishes = rules.slice(rules.indexOf('function customerFinishes()'), rules.indexOf('match /orders/'))
    expect(finishes).toContain('return fullLogin()')
    const dismissals = block('raffleDismissals')
    expect(dismissals).not.toContain('request.auth != null')
    expect(dismissals.match(/fullLogin\(\)/g)?.length).toBe(2)
    const revenue = rules.slice(rules.indexOf('function revenueCreate('), rules.indexOf('function tableRevenueCreate('))
    expect(revenue).toContain('(fullLogin() && order.customerId == request.auth.uid)')
  })

  it('keeps the QR token admin-only and the open table count public', () => {
    const config = block('tableConfig')
    expect(config).toContain("allow read: if configId == 'salon' || configId == 'status';")
    expect(config).toContain("allow read: if (configId == 'access' || configId == 'prices' || configId == 'staffAccess') && isAdmin();")
    expect(config).toContain("allow write: if configId == 'staffAccess' && isAdmin()")
    expect(config).not.toMatch(/allow write: if configId == '[a-z]+';/)
    expect(config.match(/allow write: if configId == '(salon|access)' && isAdmin\(\)/g)?.length).toBe(2)
    expect(config).toContain("allow write: if configId == 'status' && statusWrite();")
    expect(config).toContain("allow write: if configId == 'prices' && pricesWrite();")
    for (const fn of ['statusWrite', 'pricesWrite']) {
      expect(rules.slice(rules.indexOf(`function ${fn}()`), rules.indexOf('match /tableConfig/'))).toContain('isAdmin()')
    }
  })

  it('times table sessions by the server clock, 30 minutes from the scan', () => {
    const session = rules.slice(rules.indexOf('function sessionWrite('), rules.indexOf('match /tableSessions/'))
    // Any table QR opens the app: the token printed in it is not compared with the saved one.
    expect(rules).not.toContain('tableToken()')
    expect(session).toContain('data.token is string')
    expect(session).toContain('data.startedAt == request.time')
    expect(session).toContain("request.time < resource.data.startedAt + duration.value(30, 'm')")
    expect(rules).toContain("request.time < session.startedAt + duration.value(30, 'm')")
    // A second person joins by the master name (compared by the rules, never readable) or by the 4-digit code.
    expect(rules).toContain("data.get('joinKey', '').size() > 0")
    expect(rules).toContain("get(/databases/$(database)/documents/tabCodes/$(data.tabId)).data.get('masterKey', '') == data.joinKey")
    expect(rules).toContain('joinTryOk(data.joinKey)')
    expect(rules).toContain('data.tries <= 3')
    const sessions = block('tableSessions')
    expect(sessions).toContain('allow read: if signedInAs(uid);')
    expect(sessions).toContain('allow create, update: if sessionWrite(uid);')
  })

  it('creates table orders only with a live session, open shop and own atendimento', () => {
    const create = rules.slice(rules.indexOf('function tableOrderCreate()'), rules.indexOf('function tableOrderCancel()'))
    expect(create).toContain('liveSession(session)')
    expect(create).toContain('data.tabId == session.tabId')
    expect(create).toContain('data.customerId == request.auth.uid')
    expect(create).toContain("data.status == 'enviado'")
    expect(create).toContain('shopIsOpen()')
    expect(create).toContain('salonOn()')
    expect(create).toContain('cleanName(data.customerName)')
    expect(create).toContain('orderLinesOk(data.items, data.totalCents)')
    const cancel = rules.slice(rules.indexOf('function tableOrderCancel()'), rules.indexOf('function tableOrderAdmin()'))
    expect(cancel).toContain("resource.data.status == 'enviado'")
    expect(cancel).toContain("request.resource.data.status == 'cancelado'")
    const accept = rules.slice(rules.indexOf('function tableOrderAdmin()'), rules.indexOf('match /tableOrders/'))
    expect(accept).toContain("get(tabPath(resource.data.tabId)).data.state == 'mesa'")
    const orders = block('tableOrders')
    expect(orders.match(/allow read:.*;/g)).toEqual([
      'allow read: if isAdmin() || isStaff();',
      'allow read: if request.auth != null && resource.data.customerId == request.auth.uid;',
      'allow read: if tabMember(resource.data.tabId);',
    ])
  })

  it('frees a table only when its atendimento was closed, never by time', () => {
    const free = rules.slice(rules.indexOf('function tableFree()'), rules.indexOf('function tableClaim('))
    expect(free).toContain("data.state == 'fechado'")
    expect(free).not.toContain('ordered')
    expect(free).not.toContain('duration')
    expect(free).not.toContain('request.time')
    const claim = rules.slice(rules.indexOf('function tableClaim('), rules.indexOf('match /tables/'))
    expect(claim).toContain('data.number <= openTables()')
    expect(claim).toContain('tableFree()')
    expect(block('tables')).toContain('allow create, update: if isAdmin() || tableClaim(number) || staffClaim(number) || staffRelease(number);')
    const codes = block('tabCodes')
    expect(codes).toContain("request.resource.data.code.matches('[0-9]{4}')")
    expect(codes).toContain('allow update: if false;')
  })

  it('lets an employee in only while its session carries the current staff token', () => {
    const fn = rules.slice(rules.indexOf('function isStaff()'), rules.indexOf('function staffName()'))
    expect(fn).toContain('get(staffPath(request.auth.uid)).data.token == staffToken()')
    expect(rules).toContain('tableConfig/staffAccess')
    const sessions = block('staffSessions')
    expect(sessions).toContain('allow read: if isAdmin() || signedInAs(uid);')
    expect(sessions).toContain('request.resource.data.token == staffToken()')
    expect(sessions).toContain('request.resource.data.startedAt == request.time')
    expect(sessions).toContain('allow delete: if isAdmin() || signedInAs(uid);')
  })

  it('keeps accepting, refusing and marking ready with the admin, even for an employee', () => {
    const edit = rules.slice(rules.indexOf('function staffOrderEdit()'), rules.indexOf('function staffOrderCancel()'))
    expect(edit).toContain('data.status == resource.data.status')
    expect(edit).toContain("hasOnly(['items', 'totalCents', 'staffEdited', 'updatedAt'])")
    expect(edit).toContain('orderLinesOk(data.items, data.totalCents)')
    const cancel = rules.slice(rules.indexOf('function staffOrderCancel()'), rules.indexOf('function tableOrderAdmin()'))
    expect(cancel).toContain("data.status == 'cancelado'")
    expect(cancel).not.toContain("data.status == 'preparo'")
    expect(cancel).not.toContain("data.status == 'pronto'")
    const create = rules.slice(rules.indexOf('function staffOrderCreate()'), rules.indexOf('function staffOrderEdit()'))
    expect(create).toContain("data.status == 'enviado'")
    expect(create).toContain('data.staffName == staffName()')
    const orders = block('tableOrders')
    expect(orders).toContain('allow create: if staffOrderCreate();')
    expect(orders).toContain('allow update: if staffOrderEdit() || staffOrderCancel();')
  })

  it('lets an employee close only an open atendimento, paid in cash, Pix or card', () => {
    const update = rules.slice(rules.indexOf('function staffTabUpdate()'), rules.indexOf('function tabCreate('))
    expect(update).toContain("resource.data.state == 'mesa'")
    expect(update).toContain("data.paidWith in ['', 'pix', 'cartao', 'dinheiro']")
    expect(update).not.toContain('cortesia')
    expect(update).not.toContain('nao_pago')
    const create = rules.slice(rules.indexOf('function staffTabCreate('), rules.indexOf('function staffTabUpdate()'))
    expect(create).toContain('data.attendant == staffName()')
    expect(create).toContain('data.table <= openTables()')
  })

  it('records a closed table in faturamento once, by the admin or the employee who closed it, with origem mesa', () => {
    const revenue = rules.slice(rules.indexOf('function tableRevenueCreate('), rules.indexOf('match /faturamento/'))
    expect(revenue).toContain('(isAdmin() || isStaff())')
    expect(revenue).toContain("data.origem == 'mesa'")
    expect(revenue).toContain("revenueId == 'mesa_' + data.tabId")
    expect(revenue).toContain('data.totalCents == tab.totalCents')
    expect(revenue).toContain("tab.state == 'fechado'")
  })

  it('still denies everything else', () => {
    expect(rules).toMatch(/match \/\{document=\*\*\} \{\s*allow read, write: if false;/)
  })
})

describe('source', () => {
  it('holds no admin password or admin login name', () => {
    const banned = ['s', 'm', 'a', 's', 'h', 'a', 'd', 'm'].join('')
    const files = Object.entries(sources).filter(([path]) => !path.endsWith('rules.test.ts'))
    expect(files.length).toBeGreaterThan(20)
    for (const [path, code] of files) {
      expect(code.toLowerCase(), path).not.toContain(banned)
      expect(code, path).not.toMatch(/(password|senha)\s*[:=]\s*['"][^'"]{3,}['"]/i)
    }
  })
})
