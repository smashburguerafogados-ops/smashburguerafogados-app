import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { onAuthStateChanged, signInAnonymously } from 'firebase/auth'
import { Overlay } from '../components/Overlay'
import type { Catalog, Product } from '../data/catalog'
import { cartLineFor, sortCategories, type CartLine } from '../lib/menu'
import { formatPrice } from '../lib/money'
import { watchRemoteCatalog } from '../lib/remoteCatalog'
import { applyDocumentTheme } from '../lib/theme'
import { takeStaffScan } from './cart'
import { requestBill, watchOpenTabs, watchSalon, watchTables } from './data'
import { EditOrderDialog } from './EditOrderDialog'
import { auth, authReady } from './firebase'
import {
  ADMIN_STATUS,
  PAYMENT_LABEL,
  pendingOrders,
  tabNames,
  tabTotal,
  tableColor,
  tableFree,
  type Tab,
  type TableOrder,
  type TableSlot,
} from './logic'
import {
  leaveStaffSession,
  placeStaffOrder,
  seatClient,
  startStaffSession,
  staffCancelOrder,
  staffCloseTab,
  staffEditOrder,
  watchSalonCodes,
  watchSalonOrders,
  watchStaffSession,
  type StaffSession,
} from './staffData'
import { TableTaken } from './shared'

const NAME_KEY = 'smash.mesa.atendente'
/** An employee's phone lists the orders of the last day: more than an evening, less than the admin's month. */
const WINDOW_MS = 24 * 60 * 60 * 1000
/** What an employee can take as payment. "Não pago" and "Cortesia" stay with the admin. */
const STAFF_PAYMENTS = ['dinheiro', 'pix', 'cartao']

function savedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? ''
  } catch {
    return ''
  }
}

function useStaffUid(): { uid: string; failed: boolean } {
  const [uid, setUid] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let stop = () => {}
    authReady
      .catch(() => undefined)
      .then(() => {
        if (!active) return
        stop = onAuthStateChanged(auth, (user) => {
          if (user) {
            setUid(user.uid)
            return
          }
          signInAnonymously(auth).catch(() => setFailed(true))
        })
      })
    return () => {
      active = false
      stop()
    }
  }, [])
  return { uid, failed }
}

function ConfirmDialog({ text, confirm, busy, onYes, onNo }: { text: string; confirm: string; busy: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <Overlay label={text} onClose={onNo} variant="popup">
      <h2>{text}</h2>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onYes} data-testid="staff-confirm-yes">
          {confirm}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onNo}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

function SeatDialog({ table, busy, error, onSubmit, onClose }: { table: number; busy: boolean; error: string; onSubmit: (name: string) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  const clean = name.trim()
  function submit(event: FormEvent) {
    event.preventDefault()
    if (clean && !busy) onSubmit(clean)
  }
  return (
    <Overlay label={`Sentar cliente na mesa ${table}`} onClose={onClose} variant="popup">
      <form onSubmit={submit}>
        <p className="eyebrow">Mesa {table}</p>
        <h2>Nome do cliente</h2>
        <label className="field">
          <span>Nome</span>
          <input autoFocus maxLength={40} value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Marcos" />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="btn" disabled={!clean || busy}>
            {busy ? 'Sentando...' : 'Sentar e abrir o cardápio'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Voltar
          </button>
        </div>
      </form>
    </Overlay>
  )
}

type MenuProps = {
  tab: Tab
  catalog: Catalog | null
  busy: boolean
  error: string
  onSend: (lines: CartLine[]) => void
  onClose: () => void
}

/** The cardápio for the employee: the client's choices, a stepper per product, one round sent at the end. */
function StaffMenu({ tab, catalog, busy, error, onSend, onClose }: MenuProps) {
  const [qty, setQty] = useState<Record<string, number>>({})
  const categories = useMemo(() => sortCategories(catalog?.categories ?? []), [catalog])
  const products = (catalog?.products ?? []).filter((product) => product.available)
  const lines: CartLine[] = products
    .filter((product) => (qty[product.id] ?? 0) > 0)
    .map((product) => ({ ...cartLineFor(product, '', []), qty: qty[product.id] }))
  const count = lines.reduce((sum, line) => sum + line.qty, 0)
  const total = lines.reduce((sum, line) => sum + line.priceCents * line.qty, 0)

  function step(product: Product, delta: number) {
    setQty((current) => ({ ...current, [product.id]: Math.max(0, Math.min(99, (current[product.id] ?? 0) + delta)) }))
  }

  return (
    <Overlay label="Cardápio" onClose={onClose} variant="drawer" panelClass="mesa-detail">
      <p className="eyebrow">Mesa {tab.table}</p>
      <h2>Cardápio · {tab.clientName || 'Cliente'}</h2>
      {!catalog && <p className="muted">Carregando o cardápio.</p>}
      {categories.map((category) => {
        const own = products.filter((product) => product.categoryId === category.id)
        if (own.length === 0) return null
        return (
          <section key={category.id} className="mesa-staff__category">
            <h3>{category.name}</h3>
            <ul className="mesa-staff__products">
              {own.map((product) => (
                <li key={product.id}>
                  <span>
                    <strong>{product.name}</strong>
                    <small>{formatPrice(Math.round(product.price * 100))}</small>
                  </span>
                  <span className="mesa-edit__qty">
                    <button type="button" className="btn btn--ghost" aria-label={`Menos um ${product.name}`} onClick={() => step(product, -1)}>
                      −
                    </button>
                    <strong data-testid={`qty-${product.id}`}>{qty[product.id] ?? 0}</strong>
                    <button type="button" className="btn btn--ghost" aria-label={`Mais um ${product.name}`} onClick={() => step(product, 1)}>
                      +
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="mesa-detail__actions">
        <button type="button" className="btn" disabled={busy || count === 0} onClick={() => onSend(lines)}>
          {busy ? 'Enviando...' : count === 0 ? 'Escolha os itens' : `Enviar pedido (${count} ${count === 1 ? 'item' : 'itens'} · ${formatPrice(total)})`}
        </button>
      </div>
    </Overlay>
  )
}

type CloseProps = { tab: Tab; orders: TableOrder[]; busy: boolean; error: string; onDone: (paidWith: string) => void; onClose: () => void }

function StaffCloseDialog({ tab, orders, busy, error, onDone, onClose }: CloseProps) {
  const [paidWith, setPaidWith] = useState('')
  const total = tabTotal(orders)
  const waiting = pendingOrders(orders).length
  return (
    <Overlay label={`Receber a mesa ${tab.table}`} onClose={onClose} variant="popup">
      <p className="eyebrow">Concluir o atendimento e liberar mesa?</p>
      <h2>
        Mesa {tab.table} · {tab.clientName}
      </h2>
      <p className="cart__total">
        Total a receber <strong data-testid="staff-close-total">{formatPrice(total)}</strong>
      </p>
      {total > 0 && (
        <fieldset className="pay">
          <legend>Forma de pagamento</legend>
          <div className="pay__options">
            {STAFF_PAYMENTS.map((id) => (
              <label key={id} className={paidWith === id ? 'pay__option is-active' : 'pay__option'}>
                <input type="radio" name="staffPaidWith" value={id} checked={paidWith === id} onChange={() => setPaidWith(id)} />
                <span>{PAYMENT_LABEL[id]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {waiting > 0 && (
        <p className="alert" role="status">
          Há {waiting} {waiting === 1 ? 'pedido novo' : 'pedidos novos'} que o admin ainda não aceitou. Peça para aceitar, ou cancele, antes de fechar.
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" disabled={busy || waiting > 0 || (total > 0 && !paidWith)} onClick={() => onDone(total > 0 ? paidWith : '')}>
          {busy ? 'Fechando...' : total === 0 ? 'Liberar a mesa' : 'Confirmar pagamento e liberar mesa'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type PanelProps = { session: StaffSession; onLost: () => void }

function StaffPanel({ session, onLost }: PanelProps) {
  const [openTables, setOpenTables] = useState(0)
  const [slots, setSlots] = useState<TableSlot[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [orders, setOrders] = useState<TableOrder[]>([])
  const [codes, setCodes] = useState<Map<string, string>>(new Map())
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [seating, setSeating] = useState(0)
  const [openTabId, setOpenTabId] = useState('')
  const [menuTabId, setMenuTabId] = useState('')
  const [editing, setEditing] = useState<TableOrder | null>(null)
  const [cancelling, setCancelling] = useState<TableOrder | null>(null)
  const [billFor, setBillFor] = useState<Tab | null>(null)
  const [closing, setClosing] = useState<Tab | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [since] = useState(() => Date.now() - WINDOW_MS)

  useEffect(() => {
    applyDocumentTheme(null)
  }, [])

  useEffect(() => {
    const lost = () => onLost()
    const stops = [
      watchSalon(setOpenTables, lost),
      watchTables(setSlots, lost),
      watchOpenTabs(setTabs, lost),
      watchSalonOrders(since, setOrders, lost),
      watchSalonCodes(setCodes, lost),
      watchRemoteCatalog(setCatalog, () => undefined),
    ]
    return () => stops.forEach((stop) => stop())
  }, [since, onLost])

  const tabMap = useMemo(() => new Map(tabs.map((tab) => [tab.id, tab])), [tabs])
  const slotMap = useMemo(() => new Map(slots.map((slot) => [slot.number, slot])), [slots])
  const ordersOf = (tabId: string) => orders.filter((order) => order.tabId === tabId)
  const numbers = Array.from({ length: openTables }, (_, index) => index + 1)
  const openTab = openTabId ? tabMap.get(openTabId) : undefined
  const menuTab = menuTabId ? tabMap.get(menuTabId) : undefined
  const products = (catalog?.products ?? []).filter((product) => product.available)

  /* A table just seated is not in the list until the server confirms it: only close the details of one that was there and left. */
  const seenTab = useRef('')
  useEffect(() => {
    if (openTabId && tabMap.has(openTabId)) seenTab.current = openTabId
    else if (openTabId && seenTab.current === openTabId) {
      seenTab.current = ''
      setOpenTabId('')
    }
  }, [openTabId, tabMap])

  async function run(key: string, action: () => Promise<void>, failure: string): Promise<boolean> {
    setBusy(key)
    setError('')
    try {
      await action()
      return true
    } catch {
      setError(failure)
      return false
    } finally {
      setBusy('')
    }
  }

  async function seat(number: number, name: string) {
    setBusy('seat')
    setError('')
    try {
      const tabId = await seatClient(session, name, number)
      setSeating(0)
      setOpenTabId(tabId)
      setMenuTabId(tabId)
    } catch (failure) {
      setError(failure instanceof TableTaken ? 'Essa mesa acabou de ser ocupada.' : 'Não foi possível sentar o cliente.')
    } finally {
      setBusy('')
    }
  }

  return (
    <main className="mesa-admin mesa-staff">
      <header className="mesa-staff__head">
        <div>
          <p className="eyebrow">Atendimento</p>
          <h1>Olá, {session.name}</h1>
        </div>
        <button type="button" className="btn btn--ghost" onClick={() => void leaveStaffSession(session.uid).catch(() => undefined)}>
          Sair
        </button>
      </header>
      <p className="muted">Toque numa mesa livre para sentar um cliente. Toque numa mesa ocupada para ver os detalhes.</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {openTables === 0 ? (
        <p className="muted">Nenhuma mesa aberta no salão.</p>
      ) : (
        <ul className="mesa-tiles">
          {numbers.map((number) => {
            const slot = slotMap.get(number)
            const tab = slot?.tabId ? tabMap.get(slot.tabId) : undefined
            if (tableFree(slot, tabMap) || !tab) {
              return (
                <li key={number} data-testid={`table-${number}`}>
                  <button type="button" className="mesa-tile is-free is-pick" aria-label={`Mesa ${number}, livre, sentar cliente`} onClick={() => setSeating(number)}>
                    <strong>{number}</strong>
                    <span className="mesa-tile__name">Livre</span>
                  </button>
                </li>
              )
            }
            const guest = tabNames(tab, [], ordersOf(tab.id)).join(', ')
            return (
              <li key={number} data-testid={`table-${number}`}>
                <button
                  type="button"
                  className="mesa-tile"
                  style={{ '--tile': tableColor(number) } as CSSProperties}
                  aria-label={`Mesa ${number}${guest ? `, ${guest}` : ''}, ver detalhes`}
                  onClick={() => setOpenTabId(tab.id)}
                >
                  <strong>{number}</strong>
                  <span className="mesa-tile__name">{guest || 'Sem nome'}</span>
                  {tab.attendant && <small className="mesa-tile__att">Atend.: {tab.attendant}</small>}
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {seating > 0 && <SeatDialog table={seating} busy={busy === 'seat'} error={error} onSubmit={(name) => void seat(seating, name)} onClose={() => setSeating(0)} />}

      {openTab && !menuTab && (
        <Overlay label={`Mesa ${openTab.table}`} onClose={() => setOpenTabId('')} variant="drawer" panelClass="mesa-detail">
          <p className="eyebrow">Mesa {openTab.table}</p>
          <h2>
            Mesa {openTab.table} · {tabNames(openTab, [], ordersOf(openTab.id)).join(', ') || 'Sem nome'}
          </h2>
          <dl className="mesa-detail__info" data-testid="staff-table-info">
            {openTab.attendant && (
              <div>
                <dt>Atendente</dt>
                <dd>{openTab.attendant}</dd>
              </div>
            )}
            {codes.get(openTab.id) && (
              <div>
                <dt>Código da mesa</dt>
                <dd data-testid="staff-table-code">{codes.get(openTab.id)}</dd>
              </div>
            )}
          </dl>
          {openTab.billRequested && !openTab.billAck && <p className="alert">Conta pedida.</p>}
          {ordersOf(openTab.id).length === 0 && <p className="muted">Ainda sem pedidos.</p>}
          {ordersOf(openTab.id).map((order, index) => {
            const live = order.status === 'enviado' || order.status === 'preparo' || order.status === 'pronto'
            return (
              <section key={order.id} className="mesa-guest" data-testid="staff-order" data-status={order.status}>
                <div className="mesa-guest__head">
                  <span>
                    <strong>Pedido {index + 1}</strong>
                  </span>
                  <span className="mesa-guest__total">{order.reason && !live ? order.reason : ADMIN_STATUS[order.status]}</span>
                </div>
                <ul className="order-items">
                  {order.items.map((item, position) => (
                    <li key={`${item.productId}-${position}`}>
                      <span>
                        {item.qty}× {item.name}
                        {item.note && <em> · Obs.: {item.note}</em>}
                      </span>
                      <span>{formatPrice(item.priceCents * item.qty)}</span>
                    </li>
                  ))}
                </ul>
                {live && (
                  <div className="mesa-detail__actions">
                    <button type="button" className="btn btn--ghost" onClick={() => setEditing(order)}>
                      Editar pedido
                    </button>
                    <button type="button" className="btn btn--ghost" onClick={() => setCancelling(order)}>
                      Cancelar pedido
                    </button>
                  </div>
                )}
              </section>
            )
          })}
          <p className="mesa-admin__total">
            Total da mesa{' '}
            <strong data-testid="staff-total">
              {formatPrice(tabTotal(ordersOf(openTab.id)) + pendingOrders(ordersOf(openTab.id)).reduce((sum, order) => sum + order.totalCents, 0))}
            </strong>
          </p>
          <div className="mesa-detail__actions">
            <button type="button" className="btn" onClick={() => setMenuTabId(openTab.id)}>
              Adicionar itens
            </button>
            <button type="button" className="btn btn--ghost" disabled={openTab.billRequested || ordersOf(openTab.id).length === 0} onClick={() => setBillFor(openTab)}>
              {openTab.billRequested ? 'Conta já pedida' : 'Pedir a conta'}
            </button>
            <button type="button" className="btn" onClick={() => setClosing(openTab)}>
              Receber e fechar conta
            </button>
          </div>
        </Overlay>
      )}

      {menuTab && (
        <StaffMenu
          tab={menuTab}
          catalog={catalog}
          busy={busy === 'order'}
          error={error}
          onClose={() => setMenuTabId('')}
          onSend={(lines) =>
            void run('order', () => placeStaffOrder(session, menuTab, lines), 'Não foi possível enviar o pedido.').then((ok) => {
              if (ok) setMenuTabId('')
            })
          }
        />
      )}

      {editing && (
        <EditOrderDialog
          order={editing}
          products={products}
          onClose={() => setEditing(null)}
          onDone={(items, total) => (items.length === 0 ? staffCancelOrder(editing.id) : staffEditOrder(editing.id, items, total))}
        />
      )}

      {cancelling && (
        <ConfirmDialog
          text="Cancelar este pedido?"
          confirm="Sim, cancelar"
          busy={busy === 'cancel'}
          onNo={() => setCancelling(null)}
          onYes={() => void run('cancel', () => staffCancelOrder(cancelling.id), 'Não foi possível cancelar o pedido.').then(() => setCancelling(null))}
        />
      )}

      {billFor && (
        <ConfirmDialog
          text="Pedir a conta desta mesa?"
          confirm="Sim, pedir a conta"
          busy={busy === 'bill'}
          onNo={() => setBillFor(null)}
          onYes={() => void run('bill', () => requestBill(billFor.id), 'Não foi possível pedir a conta.').then(() => setBillFor(null))}
        />
      )}

      {closing && (
        <StaffCloseDialog
          tab={closing}
          orders={ordersOf(closing.id)}
          busy={busy === 'close'}
          error={error}
          onClose={() => setClosing(null)}
          onDone={(paidWith) =>
            void run(
              'close',
              () => staffCloseTab(closing, slots, tabTotal(ordersOf(closing.id)), paidWith, closing.clientName ? [closing.clientName] : []),
              'Não foi possível fechar a conta.',
            ).then((ok) => {
              if (ok) {
                setClosing(null)
                setOpenTabId('')
              }
            })
          }
        />
      )}
    </main>
  )
}

/** The employees' door at /atendente: scan, type the name, work the salon. */
export function MesaStaff() {
  const { uid, failed } = useStaffUid()
  const [token, setToken] = useState(() => takeStaffScan())
  const [session, setSession] = useState<StaffSession | null | undefined>(undefined)
  const [lost, setLost] = useState(false)
  const [name, setName] = useState(savedName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const had = useRef(false)
  const markLost = useCallback(() => setLost(true), [])

  useEffect(() => {
    applyDocumentTheme(null)
  }, [])

  useEffect(() => {
    if (!uid) return
    return watchStaffSession(uid, setSession, () => setSession(null))
  }, [uid])

  useEffect(() => {
    if (session) had.current = true
    else if (session === null && had.current) setLost(true)
  }, [session])

  async function enter(event: FormEvent) {
    event.preventDefault()
    const clean = name.trim()
    if (!clean || busy) return
    setBusy(true)
    setError('')
    try {
      await startStaffSession(uid, clean, token)
      try {
        localStorage.setItem(NAME_KEY, clean)
      } catch {
        // The name is only a convenience for the next scan.
      }
      setToken('')
      setLost(false)
    } catch {
      setError('Este QR não vale mais. Peça ao administrador o QR atual.')
    } finally {
      setBusy(false)
    }
  }

  if (failed) {
    return (
      <main className="mesa-admin mesa-admin--login">
        <p className="alert" role="alert">
          Não foi possível entrar. Recarregue a página.
        </p>
      </main>
    )
  }
  if (!uid || session === undefined) {
    return (
      <main className="mesa-admin mesa-admin--login">
        <p className="muted" role="status">
          Abrindo.
        </p>
      </main>
    )
  }

  if (token) {
    return (
      <main className="mesa-admin mesa-admin--login">
        <form className="mesa-step" onSubmit={(event) => void enter(event)} aria-labelledby="staff-name-title">
          <p className="eyebrow">Funcionário</p>
          <h1 id="staff-name-title">Qual é o seu nome?</h1>
          <p className="muted">Ele aparece para o administrador em cada mesa que você atender.</p>
          <label className="field">
            <span>Seu nome</span>
            <input autoFocus maxLength={40} value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Carlos" />
          </label>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="btn" disabled={!name.trim() || busy}>
            {busy ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
      </main>
    )
  }

  if (lost || !session) {
    return (
      <main className="mesa-admin mesa-admin--login">
        <section className="mesa-step" data-testid="staff-ended">
          <p className="eyebrow">Funcionário</p>
          <h1>{lost ? 'Acesso encerrado' : 'Escaneie o QR do funcionário'}</h1>
          <p className="muted">
            {lost
              ? 'O administrador encerrou o seu acesso. Escaneie o QR do funcionário de novo e digite o seu nome para continuar.'
              : 'Aponte a câmera para o QR do funcionário, que fica com o administrador.'}
          </p>
        </section>
      </main>
    )
  }

  return <StaffPanel session={session} onLost={markLost} />
}
