import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { Overlay } from '../components/Overlay'
import { mapAuthError } from '../lib/errors'
import { formatPrice } from '../lib/money'
import { applyDocumentTheme } from '../lib/theme'
import { auth, authReady, db } from '../lib/firebase'
import type { SalonStatus, StaffCall } from './shared'
import { watchRemoteCatalog } from '../lib/remoteCatalog'
import type { Product } from '../data/catalog'
import { useOnline } from './useOnline'
import {
  ADMIN_WINDOW_MS,
  ackBill,
  approveFirstOrder,
  clearCall,
  closeTab,
  editTableOrder,
  expireTab,
  moveTab,
  removeFromQueue,
  removeMember,
  reopenTab,
  saveAccessToken,
  saveNames,
  saveOpenTables,
  savePrices,
  saveTableAppOpen,
  seatFromQueue,
  setOrdered,
  setTableOrderStatus,
  watchAccessToken,
  watchCalls,
  watchOrdersSince,
  watchPrices,
  watchSalon,
  watchSessionsSince,
  watchStatus,
  watchTabCodes,
  watchTables,
  watchTabsSince,
} from './adminData'
import { useAlarm } from './alerts'
import {
  ADMIN_STATUS,
  PAYMENT_LABEL,
  QR_ORIGIN,
  attentionSignature,
  bySlot,
  canReopen,
  countsAsRevenue,
  delayOf,
  editItems,
  expectedLineCents,
  formatClock,
  formatDayClock,
  freeTables,
  housekeeping,
  isIdle,
  itemsByPerson,
  lastActivityMs,
  groupByTab,
  liveOrders,
  makeToken,
  needsApproval,
  oldTabs,
  orderName,
  pendingBills,
  pendingOrders,
  priceList,
  samePrices,
  queue,
  tabMembers,
  tabNames,
  tabTotal,
  tableFree,
  byId,
  type PersonItems,
  type TableOrderItem,
  type TableGroup,
  type PriceList,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'
import { QrSheet } from './QrSheet'
import { useNow } from './useNow'
import './mesa.css'

type Gate = { status: 'loading' } | { status: 'signedOut' } | { status: 'ready'; user: User }
type Section = 'mesas' | 'fila' | 'pedidos' | 'contas' | 'historico'

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'mesas', label: 'Mesas' },
  { id: 'fila', label: 'Fila' },
  { id: 'pedidos', label: 'Pedidos' },
  { id: 'contas', label: 'Contas' },
  { id: 'historico', label: 'Histórico' },
]

async function isAdminUser(user: User): Promise<boolean> {
  if (user.isAnonymous) return false
  const snap = await getDoc(doc(db, 'users', user.uid))
  return snap.exists() && (snap.data() as { role?: unknown }).role === 'admin'
}

function useAdminGate(): Gate {
  const [gate, setGate] = useState<Gate>({ status: 'loading' })
  useEffect(() => {
    let active = true
    let stop = () => {}
    authReady
      .catch(() => undefined)
      .then(() => {
        if (!active) return
        stop = onAuthStateChanged(auth, (user) => {
          if (!user || user.isAnonymous) {
            setGate({ status: 'signedOut' })
            return
          }
          isAdminUser(user)
            .then((ok) => setGate(ok ? { status: 'ready', user } : { status: 'signedOut' }))
            .catch(() => setGate({ status: 'signedOut' }))
        })
      })
    return () => {
      active = false
      stop()
    }
  }, [])
  return gate
}

function AdminLogin() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const credential = await signInWithEmailAndPassword(auth, email.trim(), password)
      if (!(await isAdminUser(credential.user))) {
        await signOut(auth)
        setError('Acesso restrito.')
      }
    } catch (failure) {
      setError(mapAuthError(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="mesa-admin mesa-admin--login">
      <form className="mesa-admin__login" onSubmit={submit}>
        <h1>Painel da mesa</h1>
        <p className="muted">Entre com o mesmo e-mail de administrador do delivery.</p>
        <label className="field">
          <span>E-mail</span>
          <input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} />
        </label>
        <label className="field">
          <span>Senha</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn" disabled={busy || !email.trim() || !password}>
          {busy ? 'Entrando...' : 'Entrar'}
        </button>
      </form>
    </main>
  )
}

/** Names at an atendimento, host first, kept after it closes. */
function namesOf(tab: Tab, sessions: TableSession[], orders: TableOrder[]): string {
  return tabNames(tab, sessions, orders).join(', ')
}

/**
 * One fixed color per table. The hue steps by the golden angle, so any two neighbors differ and
 * no table number (9, 17, 30...) ever repeats the color of another one.
 */
function tileColor(tab: Tab | undefined, position: number): string {
  const number = Math.max(tab?.state === 'mesa' ? tab.table : 100 + position, 1)
  const hue = Math.round((number * 137.508) % 360)
  const lightness = 58 + (number % 3) * 4
  return `hsl(${hue} 72% ${lightness}%)`
}

const isLive = (order: TableOrder) => order.status === 'enviado' || order.status === 'preparo' || order.status === 'pronto'

function placeOf(tab: Tab | undefined, position: number): string {
  if (!tab) return 'Atendimento'
  if (tab.state === 'mesa' || (tab.state === 'fechado' && tab.table > 0)) return `Mesa ${tab.table}`
  return position > 0 ? `Fila · ${position}º` : 'Fila'
}

/** What each person at the table ordered and had accepted. */
function ItemsByPerson({ people }: { people: PersonItems[] }) {
  return (
    <div className="mesa-admin__people">
      {people.map((person) => (
        <section key={person.uid} className="mesa-admin__person" data-testid="person-items">
          <p className="mesa-admin__person-head">
            <strong>{person.name}</strong>
            <span>{formatPrice(person.totalCents)}</span>
          </p>
          <ul className="order-items">
            {person.items.map((item, index) => (
              <li key={`${item.productId}-${index}`}>
                <span>
                  {item.qty}× {item.name}
                  {item.note && <em> · Obs.: {item.note}</em>}
                </span>
                <span>{formatPrice(item.priceCents * item.qty)}</span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function PaymentChoice({ value, onChange }: { value: string; onChange: (paidWith: string) => void }) {
  return (
    <fieldset className="pay">
      <legend>Pagamento</legend>
      <div className="pay__options">
        {Object.entries(PAYMENT_LABEL).map(([id, label]) => (
          <label key={id} className={value === id ? 'pay__option is-active' : 'pay__option'}>
            <input type="radio" name="paidWith" value={id} checked={value === id} onChange={() => onChange(id)} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      {value && !countsAsRevenue(value) && <p className="muted">Fica registrado no atendimento e fora do faturamento.</p>}
    </fieldset>
  )
}

type CloseDialogProps = {
  tab: Tab
  orders: TableOrder[]
  names: string[]
  onClose: () => void
  onDone: (paidWith: string) => Promise<void>
}

function CloseDialog({ tab, orders, names, onClose, onDone }: CloseDialogProps) {
  const [paidWith, setPaidWith] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const people = itemsByPerson(tab, orders)
  const waiting = pendingOrders(orders).length
  const cooking = orders.filter((order) => order.status === 'preparo').length
  const total = tabTotal(orders)

  async function finish() {
    setBusy(true)
    setError('')
    try {
      await onDone(total > 0 ? paidWith : '')
      onClose()
    } catch {
      setError('Não foi possível encerrar o atendimento.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Overlay label={`Encerrar ${placeOf(tab, 0)}`} onClose={onClose} variant="popup">
      <p className="eyebrow">Concluir o atendimento e liberar mesa?</p>
      <h2>{placeOf(tab, 0)}</h2>
      {names.length > 0 && <p className="muted">{names.join(', ')}</p>}
      {people.length === 0 ? (
        <p className="muted">Nenhum pedido aceito. Encerrar libera a mesa sem lançar valor.</p>
      ) : (
        <ItemsByPerson people={people} />
      )}
      <p className="cart__total">
        Total da mesa <strong data-testid="admin-close-total">{formatPrice(total)}</strong>
      </p>
      {total > 0 && <PaymentChoice value={paidWith} onChange={setPaidWith} />}
      {cooking > 0 && (
        <p className="alert" role="status" data-testid="close-cooking">
          Há {cooking} {cooking === 1 ? 'pedido em preparo' : 'pedidos em preparo'}.
        </p>
      )}
      {waiting > 0 && (
        <p className="alert" role="status">
          Há {waiting} {waiting === 1 ? 'pedido novo' : 'pedidos novos'} sem resposta. Aceite ou recuse antes de encerrar.
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={busy || waiting > 0 || (total > 0 && !paidWith)}
          onClick={() => void finish()}
        >
          {busy
            ? 'Encerrando...'
            : total === 0
              ? 'Encerrar e liberar a mesa'
              : paidWith && !countsAsRevenue(paidWith)
                ? `Encerrar como ${PAYMENT_LABEL[paidWith]}`
                : `Encerrar e lançar ${formatPrice(total)}`}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type BulkCloseDialogProps = {
  tabs: Tab[]
  totalOf: (tab: Tab) => number
  namesOf: (tab: Tab) => string
  onClose: () => void
  onDone: (paidWith: string) => Promise<void>
}

/** Closes atendimentos left open for hours, all with the same payment. */
function BulkCloseDialog({ tabs, totalOf, namesOf: names, onClose, onDone }: BulkCloseDialogProps) {
  const [paidWith, setPaidWith] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const charged = tabs.some((tab) => totalOf(tab) > 0)
  return (
    <Overlay label="Encerrar atendimentos antigos" onClose={onClose} variant="popup">
      <p className="eyebrow">Abertos há mais de 12 horas</p>
      <h2>Encerrar {tabs.length === 1 ? '1 atendimento' : `${tabs.length} atendimentos`}</h2>
      <ul className="mesa-admin__list" data-testid="bulk-list">
        {tabs.map((tab) => (
          <li key={tab.id}>
            <strong>{placeOf(tab, 0)}</strong> · desde {formatDayClock(tab.openedAtMs)} · {formatPrice(totalOf(tab))}
            {names(tab) ? ` · ${names(tab)}` : ''}
          </li>
        ))}
      </ul>
      {charged && <PaymentChoice value={paidWith} onChange={setPaidWith} />}
      <p className="muted">Os pedidos sem resposta são cancelados.</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={busy || (charged && !paidWith)}
          onClick={() => {
            setBusy(true)
            setError('')
            void onDone(paidWith)
              .then(onClose)
              .catch(() => setError('Não foi possível encerrar todos. Confira a lista e tente de novo.'))
              .finally(() => setBusy(false))
          }}
        >
          {busy ? 'Encerrando...' : 'Encerrar todos'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type MoveDialogProps = { tab: Tab; free: number[]; onClose: () => void; onDone: (table: number) => Promise<void> }

/** Moves the atendimento to a free table, keeping its orders and bill. */
function MoveDialog({ tab, free, onClose, onDone }: MoveDialogProps) {
  const [busy, setBusy] = useState(0)
  const [error, setError] = useState('')
  return (
    <Overlay label={`Mudar ${placeOf(tab, 0)} de mesa`} onClose={onClose} variant="popup">
      <p className="eyebrow">Mudar de mesa</p>
      <h2>{placeOf(tab, 0)} vai para</h2>
      {free.length === 0 ? (
        <p className="muted">Nenhuma mesa livre agora.</p>
      ) : (
        <div className="mesa-admin__move">
          {free.map((table) => (
            <button
              key={table}
              type="button"
              className="btn btn--ghost"
              disabled={busy > 0}
              onClick={() => {
                setBusy(table)
                setError('')
                void onDone(table)
                  .then(onClose)
                  .catch(() => setError('Não foi possível mudar de mesa.'))
                  .finally(() => setBusy(0))
              }}
            >
              Mesa {table}
            </button>
          ))}
        </div>
      )}
      <p className="muted">Pedidos e conta vão junto. Os celulares passam a mostrar a mesa nova.</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type NamesDialogProps = {
  tab: Tab
  sessions: TableSession[]
  orders: TableOrder[]
  onClose: () => void
  onDone: (names: Record<string, string>) => Promise<void>
  onRemove: (uid: string) => Promise<void>
}

function NamesDialog({ tab, sessions, orders, onClose, onDone, onRemove }: NamesDialogProps) {
  const typed = tabMembers({ ...tab, nameOverrides: {} }, sessions, orders)
  const [names, setNames] = useState(() => Object.fromEntries(typed.map((member) => [member.uid, tab.nameOverrides[member.uid] ?? member.name])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <Overlay label="Editar nomes" onClose={onClose} variant="popup">
      <p className="eyebrow">{placeOf(tab, 0)}</p>
      <h2>Editar nomes</h2>
      {typed.map((member) => {
        const removable = member.uid !== tab.hostUid && sessions.some((session) => session.uid === member.uid && session.tabId === tab.id)
        return (
          <div key={member.uid} className="mesa-admin__member" data-testid="member">
            <label className="field">
              <span>Digitado: {member.name}</span>
              <input
                maxLength={40}
                value={names[member.uid] ?? ''}
                onChange={(event) => setNames((current) => ({ ...current, [member.uid]: event.target.value }))}
              />
            </label>
            {removable && (
              <button
                type="button"
                className="text-btn"
                disabled={busy}
                onClick={() => {
                  if (!window.confirm(`Tirar ${member.name} da mesa? O celular sai do atendimento e não volta com o código.`)) return
                  setBusy(true)
                  setError('')
                  void onRemove(member.uid)
                    .catch(() => setError('Não foi possível tirar da mesa.'))
                    .finally(() => setBusy(false))
                }}
              >
                Tirar da mesa
              </button>
            )}
          </div>
        )
      })}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setError('')
            const changed = Object.fromEntries(
              typed.filter((member) => (names[member.uid] ?? '').trim() !== member.name).map((member) => [member.uid, names[member.uid] ?? '']),
            )
            void onDone(changed)
              .then(onClose)
              .catch(() => setError('Não foi possível salvar os nomes.'))
              .finally(() => setBusy(false))
          }}
        >
          Salvar nomes
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type EditOrderDialogProps = {
  order: TableOrder
  products: Product[]
  onClose: () => void
  onDone: (items: TableOrderItem[], totalCents: number) => Promise<void>
}

/** The admin fixes a round before it reaches the table: quantities, removing a line, adding something from the cardápio. */
function EditOrderDialog({ order, products, onClose, onDone }: EditOrderDialogProps) {
  const [items, setItems] = useState<TableOrderItem[]>(order.items)
  const [pick, setPick] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const total = editItems(items, []).totalCents
  const changed = JSON.stringify(items) !== JSON.stringify(order.items)

  function add() {
    const product = products.find((entry) => entry.id === pick)
    if (!product) return
    const same = items.findIndex((item) => item.productId === product.id && !item.note && !(item.extraIds?.length))
    setItems(
      same >= 0
        ? editItems(items, [{ kind: 'qty', index: same, qty: items[same].qty + 1 }]).items
        : editItems(items, [{ kind: 'add', item: { productId: product.id, name: product.name, priceCents: Math.round(product.price * 100), qty: 1, note: '' } }]).items,
    )
    setPick('')
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      await onDone(items, total)
      onClose()
    } catch {
      setError('Não foi possível salvar o pedido.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Overlay label="Editar pedido" onClose={onClose} variant="popup">
      <h2>Editar pedido de {order.customerName}</h2>
      <ul className="order-items mesa-edit__items">
        {items.map((item, index) => (
          <li key={`${item.productId}-${index}`}>
            <span>
              {item.name}
              {item.note && <em> · Obs.: {item.note}</em>}
            </span>
            <span className="mesa-edit__qty">
              <button type="button" className="btn btn--ghost" aria-label={`Menos um ${item.name}`} onClick={() => setItems(editItems(items, [{ kind: 'qty', index, qty: item.qty - 1 }]).items)}>
                −
              </button>
              <strong>{item.qty}</strong>
              <button type="button" className="btn btn--ghost" aria-label={`Mais um ${item.name}`} onClick={() => setItems(editItems(items, [{ kind: 'qty', index, qty: item.qty + 1 }]).items)}>
                +
              </button>
              <button type="button" className="text-btn" aria-label={`Remover ${item.name}`} onClick={() => setItems(editItems(items, [{ kind: 'remove', index }]).items)}>
                Remover
              </button>
            </span>
          </li>
        ))}
      </ul>
      {items.length === 0 && <p className="muted">Sem itens, o pedido é cancelado.</p>}
      <div className="mesa-edit__add">
        <label className="field">
          <span>Adicionar item</span>
          <select value={pick} onChange={(event) => setPick(event.target.value)}>
            <option value="">Escolha no cardápio</option>
            {products.map((product) => (
              <option key={product.id} value={product.id}>
                {product.name} · {formatPrice(Math.round(product.price * 100))}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn btn--ghost" disabled={!pick} onClick={add}>
          Adicionar
        </button>
      </div>
      <p className="mesa-admin__total">Total do pedido: {formatPrice(total)}</p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" disabled={busy || !changed} onClick={() => void save()}>
          {items.length === 0 ? 'Cancelar o pedido' : 'Salvar alterações'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

type RefuseDialogProps = { order: TableOrder; onClose: () => void; onDone: (reason: string) => Promise<void> }

/** Refuses a new order, or cancels one already accepted (in preparation or ready). Either way the customer sees why. */
function RefuseDialog({ order, onClose, onDone }: RefuseDialogProps) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const accepted = order.status === 'preparo' || order.status === 'pronto'
  const verb = accepted ? 'Cancelar' : 'Recusar'
  return (
    <Overlay label={`${verb} pedido`} onClose={onClose} variant="popup">
      <h2>
        {verb} pedido de {order.customerName}
      </h2>
      {accepted && <p className="muted">O pedido sai da conta da mesa.</p>}
      <label className="field">
        <span>Motivo (o cliente vê)</span>
        <textarea rows={3} maxLength={240} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <div className="actions">
        <button
          type="button"
          className="btn"
          disabled={busy || !reason.trim()}
          onClick={() => {
            setBusy(true)
            void onDone(reason)
              .then(onClose)
              .finally(() => setBusy(false))
          }}
        >
          {verb}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Voltar
        </button>
      </div>
    </Overlay>
  )
}

/** Inside the delivery panel: where the shared alarm shows, and whether the table view is the one on screen. */
export type DeskProps = {
  slot: HTMLElement | null
  active: boolean
  onAttention: (count: number) => void
  /** Brings the table view to the front, when the alarm is tapped from the delivery view. */
  onOpen?: () => void
}

type PanelProps = { user?: User; desk?: DeskProps }

function Panel({ user, desk }: PanelProps) {
  const now = useNow(5_000)
  const [section, setSection] = useState<Section>('pedidos')
  const [openTables, setOpenTables] = useState(0)
  const [draftTables, setDraftTables] = useState<number | null>(null)
  const [slots, setSlots] = useState<TableSlot[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [orders, setOrders] = useState<TableOrder[]>([])
  const [sessions, setSessions] = useState<TableSession[]>([])
  const [token, setToken] = useState('')
  const [closing, setClosing] = useState<Tab | null>(null)
  const [refusing, setRefusing] = useState<TableOrder | null>(null)
  const [editing, setEditing] = useState<TableOrder | null>(null)
  const [openTabId, setOpenTabId] = useState<string | null>(null)
  const [seen, setSeen] = useState<Record<string, string>>({})
  const [products, setProducts] = useState<Product[]>([])
  const [moving, setMoving] = useState<Tab | null>(null)
  const [naming, setNaming] = useState<Tab | null>(null)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [calls, setCalls] = useState<StaffCall[]>([])
  const [qrOpen, setQrOpen] = useState(false)
  const [codes, setCodes] = useState<Map<string, string>>(new Map())
  const [status, setStatus] = useState<SalonStatus>({ open: true, qrChangedAtMs: null })
  const [prices, setPrices] = useState<PriceList | null | undefined>(undefined)
  const [menuPrices, setMenuPrices] = useState<PriceList | null>(null)
  const syncing = useRef(false)
  const online = useOnline()
  const working = useRef(false)
  const [since] = useState(() => Date.now() - ADMIN_WINDOW_MS)

  useEffect(() => {
    applyDocumentTheme(null)
  }, [])

  useEffect(() => {
    const fail = () => setError('A conexão com o banco caiu. Recarregue a página.')
    const stops = [
      watchSalon(setOpenTables, fail),
      watchTables(setSlots, fail),
      watchTabsSince(since, setTabs, fail),
      watchOrdersSince(since, setOrders, fail),
      watchSessionsSince(Date.now() - 24 * 60 * 60 * 1000, setSessions, fail),
      watchAccessToken(setToken, fail),
      watchCalls(setCalls, fail),
      watchTabCodes(setCodes, () => undefined),
      watchStatus(setStatus, () => undefined),
      watchPrices(setPrices, () => undefined),
      watchRemoteCatalog(
        (catalog) => {
          setMenuPrices(priceList(catalog.products))
          setProducts(catalog.products.filter((product) => product.available))
        },
        () => undefined,
      ),
    ]
    return () => stops.forEach((stop) => stop())
  }, [since])

  useEffect(() => {
    if (prices === undefined || !menuPrices || syncing.current || samePrices(prices, menuPrices)) return
    syncing.current = true
    void savePrices(menuPrices)
      .catch(() => undefined)
      .finally(() => {
        syncing.current = false
      })
  }, [prices, menuPrices])

  const openTabs = useMemo(() => tabs.filter((tab) => tab.state !== 'fechado'), [tabs])

  useEffect(() => {
    if (working.current) return
    const plan = housekeeping(openTables, slots, tabs, now, orders)
    if (plan.expire.length + plan.seat.length + plan.ordered.length + plan.orphans.length === 0) return
    working.current = true
    void (async () => {
      for (const { tab, ordered } of plan.ordered) await setOrdered(tab.id, ordered).catch(() => undefined)
      for (const tab of plan.expire) await expireTab(tab, slots).catch(() => undefined)
      for (const { tab, table } of plan.seat) await seatFromQueue(tab.id, table).catch(() => undefined)
      for (const order of plan.orphans) {
        await setTableOrderStatus(order.id, 'cancelado', 'O atendimento foi encerrado.').catch(() => undefined)
      }
    })().finally(() => {
      working.current = false
    })
  }, [openTables, slots, tabs, orders, now])

  const tabMap = byId(tabs)
  const line = queue(openTabs, now)
  const positionOf = (tab: Tab | undefined) => (tab ? line.findIndex((entry) => entry.id === tab.id) + 1 : 0)
  const ordersOf = (tabId: string) => orders.filter((order) => order.tabId === tabId)
  const newOrders = pendingOrders(orders).filter((order) => tabMap.get(order.tabId)?.state !== 'fechado')
  const bills = pendingBills(openTabs)
  const approvals = new Map<string, TableOrder>()
  for (const order of newOrders) {
    const tab = tabMap.get(order.tabId)
    if (tab && !approvals.has(tab.id) && needsApproval(tab, orders)) approvals.set(tab.id, order)
  }
  const callAt = (tab: Tab) => tab.state === 'mesa' && calls.some((call) => call.table === tab.table)
  const sigOf = (tab: Tab) => {
    const delay = delayOf(tab, ordersOf(tab.id), now)
    return attentionSignature({
      pending: pendingOrders(ordersOf(tab.id)).map((order) => order.id),
      bill: tab.billRequested && !tab.billAck,
      call: callAt(tab),
      approval: approvals.has(tab.id),
      late: delay?.level === 'late',
    })
  }
  const lateTabs = openTabs.filter((tab) => delayOf(tab, ordersOf(tab.id), now)?.level === 'late' && seen[tab.id] !== sigOf(tab))
  const firstOrders = new Set([...approvals.values()].map((order) => order.id))
  const regularOrders = newOrders.length - firstOrders.size
  const alarmText = [
    approvals.size > 0 ? `${approvals.size} ${approvals.size === 1 ? 'atendimento novo para aprovar' : 'atendimentos novos para aprovar'}` : '',
    regularOrders > 0 ? `${regularOrders} ${regularOrders === 1 ? 'pedido novo' : 'pedidos novos'}` : '',
    bills.length > 0 ? `${bills.length} ${bills.length === 1 ? 'conta pedida' : 'contas pedidas'}` : '',
    calls.length > 0 ? `${calls.length} ${calls.length === 1 ? 'chamado' : 'chamados'}` : '',
    lateTabs.length > 0 ? `${lateTabs.length} ${lateTabs.length === 1 ? 'mesa demorando' : 'mesas demorando'}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const alarm = useAlarm(alarmText)
  /** The alarm opens the first thing it counts: a new attendance first, then new orders, bills and late tables. */
  function openAlarm() {
    const target = [...approvals.keys()][0] ?? newOrders.map((order) => order.tabId)[0] ?? bills[0]?.id ?? lateTabs[0]?.id
    desk?.onOpen?.()
    setSection('pedidos')
    if (target) setOpenTabId(target)
  }
  const attention = approvals.size + regularOrders + bills.length + calls.length + lateTabs.length
  const reportAttention = desk?.onAttention
  useEffect(() => {
    reportAttention?.(attention)
  }, [attention, reportAttention])
  const kitchenTables = groupByTab(tabMap, orders)
    .map((group) => ({
      group,
      approval: approvals.has(group.tabId),
      fresh: pendingOrders(group.orders).length > 0,
      place: group.tab?.state === 'mesa' ? group.tab.table : 1000 + positionOf(group.tab),
    }))
    .sort((a, b) => Number(b.approval) - Number(a.approval) || Number(b.fresh) - Number(a.fresh) || a.place - b.place)
  const history = tabs
    .filter((tab) => tab.state === 'fechado' && (tab.totalCents > 0 || ordersOf(tab.id).length > 0))
    .sort((a, b) => (b.closedAtMs ?? 0) - (a.closedAtMs ?? 0))
  const billOnly = openTabs
    .filter((tab) => tab.billRequested && !kitchenTables.some((entry) => entry.group.tabId === tab.id))
    .map((tab) => ({
      group: { tabId: tab.id, tab, orders: [], people: [], totalCents: tabTotal(ordersOf(tab.id)), waitingCents: 0 } as TableGroup,
      approval: false,
      fresh: false,
      place: tab.state === 'mesa' ? tab.table : 1000 + positionOf(tab),
    }))
  const tileList = [...kitchenTables, ...billOnly]
  /* The Mesas tab opens any occupied table, even one that has not ordered yet. */
  const openedTab = openTabId ? openTabs.find((tab) => tab.id === openTabId) : undefined
  const detail = openTabId
    ? (tileList.find((entry) => entry.group.tabId === openTabId) ??
      (openedTab
        ? {
            group: { tabId: openedTab.id, tab: openedTab, orders: [], people: [], totalCents: tabTotal(ordersOf(openedTab.id)), waitingCents: 0 } as TableGroup,
            approval: false,
            fresh: false,
            place: openedTab.state === 'mesa' ? openedTab.table : 1000 + positionOf(openedTab),
          }
        : undefined))
    : undefined
  const openSig = detail?.group.tab ? sigOf(detail.group.tab) : ''
  useEffect(() => {
    if (!openTabId) return
    setSeen((prev) => (prev[openTabId] === openSig ? prev : { ...prev, [openTabId]: openSig }))
  }, [openTabId, openSig])
  const slotMap = bySlot(slots)
  const highest = Math.max(openTables, ...openTabs.filter((tab) => tab.state === 'mesa').map((tab) => tab.table), 0)
  const tableNumbers = Array.from({ length: highest }, (_, index) => index + 1)
  const shownTables = draftTables ?? openTables
  const stale = oldTabs(openTabs, now)

  async function run(key: string, action: () => Promise<void>, failure: string) {
    setBusy(key)
    setError('')
    try {
      await action()
    } catch {
      setError(failure)
    } finally {
      setBusy('')
    }
  }

  function counts(id: Section): number {
    if (id === 'fila') return line.length
    if (id === 'pedidos') return newOrders.length
    if (id === 'contas') return bills.length
    if (id === 'mesas') return openTabs.filter((tab) => tab.state === 'mesa').length
    return 0
  }

  function roundCard(order: TableOrder, name: string) {
    const tab = tabMap.get(order.tabId)
    const seated = tab?.state === 'mesa'
    const first = firstOrders.has(order.id)
    const held = !first && order.status === 'enviado' && tab !== undefined && approvals.has(tab.id)
    const expected = order.items.map((item) => (order.status === 'enviado' && prices ? expectedLineCents(item, prices) : null))
    const flagged = order.items.some((item, index) => expected[index] !== null && expected[index] !== item.priceCents)
    const qty = order.items.reduce((sum, item) => sum + item.qty, 0)
    const allReady = tab !== undefined && ordersOf(tab.id).filter(isLive).every((entry) => entry.status === 'pronto')
    return (
      <section
        key={order.id}
        className={`mesa-admin__order mesa-round is-${order.status}${first ? ' is-approval' : ''}${flagged ? ' is-flagged' : ''}`}
        aria-label={`Pedido de ${name} às ${formatClock(order.createdAtMs)}`}
      >
        {flagged && (
          <p className="mesa-admin__flag" role="alert" data-testid="price-flag">
            Preço diferente do cardápio. Confira antes de aceitar.
          </p>
        )}
        <p className="mesa-round__head">
          <span>
            {formatClock(order.createdAtMs)} · {qty} {qty === 1 ? 'item' : 'itens'}
          </span>
          <span className={`mesa-chip is-${order.status}`}>{first ? 'Aprovar' : ADMIN_STATUS[order.status]}</span>
          {order.staffEdited && <span className="mesa-chip">Editado</span>}
        </p>
        <ul className="order-items">
          {order.items.map((item, index) => (
            <li key={`${item.productId}-${index}`}>
              <span>
                {item.qty}× {item.name}
                {item.note && <em> · Obs.: {item.note}</em>}
                {expected[index] !== null && expected[index] !== item.priceCents && (
                  <em className="mesa-admin__flag-line"> · Cardápio: {formatPrice((expected[index] ?? 0) * item.qty)}</em>
                )}
              </span>
              <span>{formatPrice(item.priceCents * item.qty)}</span>
            </li>
          ))}
        </ul>
        <div className="mesa-round__actions">
          {order.status === 'enviado' &&
            (first ? (
              <button
                type="button"
                className="btn mesa-round__main"
                disabled={!seated || busy === order.id}
                onClick={() => void run(order.id, () => approveFirstOrder(order.tabId, order.id), 'Não foi possível aprovar.')}
              >
                {seated ? 'Aprovar' : 'Aguardando mesa'}
              </button>
            ) : (
              <button
                type="button"
                className="btn mesa-round__main"
                disabled={!seated || held || busy === order.id}
                onClick={() => void run(order.id, () => setTableOrderStatus(order.id, 'preparo'), 'Não foi possível aceitar.')}
              >
                {held ? 'Aprove o primeiro pedido' : seated ? 'Aceitar' : 'Aguardando mesa'}
              </button>
            ))}
          {order.status === 'preparo' && (
            <button
              type="button"
              className="btn mesa-round__main"
              disabled={busy === order.id}
              onClick={() => void run(order.id, () => setTableOrderStatus(order.id, 'pronto'), 'Não foi possível marcar pronto.')}
            >
              Pronto
            </button>
          )}
          {order.status === 'pronto' && tab && allReady && (
            <button type="button" className="btn mesa-round__main" onClick={() => setClosing(tab)}>
              Concluir
            </button>
          )}
          {(order.status === 'enviado' || order.status === 'preparo' || order.status === 'pronto') && (
            <div className="mesa-round__grid">
              {order.status !== 'pronto' && (
                <button type="button" className="btn btn--ghost" onClick={() => setEditing(order)}>
                  Editar
                </button>
              )}
              <button type="button" className="btn btn--ghost" onClick={() => setRefusing(order)}>
                {order.status === 'enviado' ? 'Recusar' : 'Cancelar'}
              </button>
            </div>
          )}
        </div>
      </section>
    )
  }

  function tile({ group, approval }: { group: TableGroup; approval: boolean }) {
    const { tab } = group
    const place = placeOf(tab, positionOf(tab))
    const sig = tab ? sigOf(tab) : ''
    const delay = tab ? delayOf(tab, ordersOf(tab.id), now) : null
    const fresh = pendingOrders(group.orders).length > 0
    /* Blinks while an order (or an addition) waits for Aceitar, and for other news until the admin opens the card. */
    const blinking = fresh || (sig !== '' && seen[group.tabId] !== sig)
    const guest = tab ? namesOf(tab, sessions, ordersOf(tab.id)) : ''
    const hint = approval
      ? 'novo atendimento'
      : fresh
        ? 'pedido novo'
        : tab?.billRequested && !tab.billAck
          ? 'conta pedida'
          : tab && callAt(tab)
            ? 'chamou o atendente'
            : delay
              ? delay.reason
              : ''
    const label = tab?.state === 'mesa' ? String(tab.table) : `F${positionOf(tab) || ''}`
    return (
      <li key={group.tabId}>
        <button
          type="button"
          className={`mesa-tile${sig ? ' has-attention' : ''}${blinking ? ' is-blinking' : ''}${delay ? ` is-${delay.level}` : ''}`}
          style={{ '--tile': tileColor(tab, positionOf(tab)) } as CSSProperties}
          aria-label={`${place}${guest ? `, ${guest}` : ''}${hint ? `, ${hint}` : ''}`}
          data-testid={`tile-${group.tabId}`}
          onClick={() => setOpenTabId(group.tabId)}
        >
          <strong>{label}</strong>
          <span className="mesa-tile__name">{guest || 'Sem nome'}</span>
          {delay && <small>{delay.minutes} min</small>}
        </button>
      </li>
    )
  }

  function tableCard({ group, approval }: { group: TableGroup; approval: boolean }) {
    const { tab } = group
    const place = placeOf(tab, positionOf(tab))
    const fresh = pendingOrders(group.orders).length
    const firstOrder = approvals.get(group.tabId)
    const names = group.people.length > 0 ? group.people.map((person) => person.name).join(', ') : tab ? namesOf(tab, sessions, ordersOf(tab.id)) : ''
    return (
      <li key={group.tabId} className={`mesa-table${fresh > 0 ? ' has-new' : ''}${approval ? ' is-approval' : ''}`} aria-label={`${place}, pedidos`}>
        {approval && firstOrder && (
          <div className="mesa-admin__approve" data-testid="approval">
            <span className="eyebrow">Novo atendimento · aprovar</span>
            <strong>{place}</strong>
            <span className="mesa-admin__approve-name">{orderName(tab, firstOrder)}</span>
          </div>
        )}
        <div className="mesa-table__head">
          {!approval && <strong>{place}</strong>}
          <span className="mesa-table__names">
            {group.people.length > 0 && <>{group.people.length === 1 ? '1 nome' : `${group.people.length} nomes`} · </>}
            {names}
          </span>
          {fresh > 0 && !approval && <span className="mesa-table__badge">{fresh === 1 ? '1 pedido novo' : `${fresh} pedidos novos`}</span>}
        </div>
        <p className="mesa-table__total">
          <span>Total da mesa</span>
          <span>
            <strong data-testid="table-total">{formatPrice(group.totalCents > 0 || group.waitingCents === 0 ? group.totalCents : group.waitingCents)}</strong>
            {group.waitingCents > 0 && <small>{group.totalCents > 0 ? '+ ' : ''}{formatPrice(group.waitingCents)} aguardando aceite</small>}
          </span>
        </p>
        {group.people.map((person) => (
          <section key={person.key} className="mesa-guest" data-stage={person.stage} aria-label={`${place}, ${person.name}`}>
            <div className="mesa-guest__head">
              <span>
                <strong>{person.name}</strong>
                {person.uids.length > 1 && <small className="mesa-guest__phones">{person.uids.length} celulares com este nome</small>}
              </span>
              <span className="mesa-guest__total" data-testid="person-total">
                {(person.totalCents > 0 || person.waitingCents === 0) && <span>{formatPrice(person.totalCents)}</span>}
                <small>
                  {person.waitingCents > 0
                    ? `${person.totalCents > 0 ? '+ ' : ''}${formatPrice(person.waitingCents)} aguardando aceite`
                    : `total de ${person.name}`}
                </small>
              </span>
            </div>
            {person.orders.map((order) => roundCard(order, person.name))}
          </section>
        ))}
      </li>
    )
  }

  const Root = desk ? 'section' : 'main'
  const alertButtons = (
    <>
      <button
        type="button"
        className={alarm.enabled ? 'btn btn--ghost' : 'btn'}
        onClick={() => void (alarm.enabled ? alarm.disable() : alarm.enable())}
        aria-pressed={alarm.enabled}
      >
        {alarm.enabled ? 'Alertas ativos' : 'Ativar alertas'}
      </button>
      {(!desk || desk.active) && (
        <button type="button" className="btn btn--ghost" aria-haspopup="dialog" onClick={() => setQrOpen(true)}>
          QR do salão
        </button>
      )}
    </>
  )
  const strips = (
    <>
      {!online && (
        <p className="mesa-admin__strip mesa-admin__strip--offline no-print" role="alert" data-testid="admin-offline">
          Sem conexão. Pedidos, contas e chamados novos só aparecem quando a internet voltar.
        </p>
      )}
      {alarm.enabled && !alarm.awake && (
        <p className="mesa-admin__strip no-print" role="status" data-testid="alerts-awake">
          Este aparelho não mantém a tela acesa. Deixe o painel aberto e a tela ligada.
        </p>
      )}
      {alarmText && (
        <button type="button" className="mesa-admin__alarm no-print" aria-live="assertive" onClick={openAlarm}>
          {alarmText}
        </button>
      )}
      {calls.length > 0 && (
        <ul className="mesa-admin__calls no-print" aria-label="Chamados">
          {calls.map((call) => (
            <li key={call.uid} data-testid="staff-call">
              <span>
                <strong>{call.table > 0 ? `Mesa ${call.table}` : 'Entrada'}</strong> · {call.name}{' '}
                {call.reason === 'ocupada' ? 'escaneou uma mesa ocupada e chamou o atendente' : 'chamou o atendente'} ·{' '}
                {formatClock(call.createdAtMs)}
              </span>
              <button
                type="button"
                className="btn btn--ghost"
                disabled={busy === `call-${call.uid}`}
                onClick={() => void run(`call-${call.uid}`, () => clearCall(call.uid), 'Não foi possível encerrar o chamado.')}
              >
                Atendido
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  return (
    <Root className={desk ? 'mesa-admin mesa-admin--embedded' : 'mesa-admin'} hidden={desk ? !desk.active : undefined}>
      {desk ? (
        desk.slot &&
        createPortal(
          <div className="mesa-admin mesa-admin--embedded">
            <div className="mesa-admin__bar no-print">
              <div className="mesa-admin__alerts">{alertButtons}</div>
            </div>
            {strips}
          </div>,
          desk.slot,
        )
      ) : (
        <>
          <header className="mesa-admin__bar no-print">
            <h1>Painel da mesa</h1>
            <button
              type="button"
              className="text-btn mesa-admin__signout"
              aria-label={`Sair (${user?.email ?? ''})`}
              onClick={() => void signOut(auth)}
            >
              Sair
            </button>
            <div className="mesa-admin__alerts">{alertButtons}</div>
          </header>
          {strips}
        </>
      )}
      {qrOpen ? (
        <QrSheet
          token={token}
          openTables={openTables}
          origin={QR_ORIGIN}
          busy={busy === 'token'}
          onNewToken={() => void run('token', () => saveAccessToken(makeToken()), 'Não foi possível gerar o QR Code.')}
          onClose={() => setQrOpen(false)}
        />
      ) : (
        <>
          <nav className="mesa-admin__tabs" aria-label="Seções">
            {SECTIONS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={section === entry.id ? 'is-active' : ''}
                aria-current={section === entry.id ? 'page' : undefined}
                onClick={() => setSection(entry.id)}
              >
                {entry.label}
                {counts(entry.id) > 0 && <span className="mesa-admin__count">{counts(entry.id)}</span>}
              </button>
            ))}
          </nav>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}

          {section === 'mesas' && (
            <section aria-label="Mesas" className="mesa-admin__section">
              <div className="mesa-admin__row">
                <span>
                  Pedido pelo celular: <strong data-testid="table-app-state">{status.open ? 'aberto' : 'fechado'}</strong>
                </span>
                <button
                  type="button"
                  className={status.open ? 'btn btn--ghost' : 'btn'}
                  disabled={busy === 'switch'}
                  onClick={() =>
                    void run('switch', () => saveTableAppOpen(!status.open), 'Não foi possível mudar o pedido pelo celular.')
                  }
                >
                  {status.open ? 'Fechar pedidos' : 'Abrir pedidos'}
                </button>
              </div>
              {!status.open && <p className="muted">Os clientes veem o cardápio, mas não enviam pedidos. O delivery não muda.</p>}
              <div className="mesa-admin__row">
                <span>Mesas abertas</span>
                <div className="mesa-admin__stepper">
                  <button type="button" className="btn btn--ghost" aria-label="Menos uma mesa" onClick={() => setDraftTables(Math.max(0, shownTables - 1))}>
                    −
                  </button>
                  <strong data-testid="open-tables">{shownTables}</strong>
                  <button type="button" className="btn btn--ghost" aria-label="Mais uma mesa" onClick={() => setDraftTables(Math.min(60, shownTables + 1))}>
                    +
                  </button>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={draftTables === null || draftTables === openTables || busy === 'tables'}
                  onClick={() =>
                    void run('tables', async () => {
                      await saveOpenTables(shownTables)
                      setDraftTables(null)
                    }, 'Não foi possível salvar as mesas.')
                  }
                >
                  Salvar
                </button>
              </div>
              {stale.length > 0 && (
                <div className="mesa-admin__stale" role="status">
                  <span>
                    {stale.length === 1 ? '1 atendimento aberto' : `${stale.length} atendimentos abertos`} há mais de 12 horas.
                  </span>
                  <button type="button" className="btn btn--ghost" onClick={() => setBulkOpen(true)}>
                    Encerrar antigos
                  </button>
                </div>
              )}
              <ul className="mesa-tiles">
                {tableNumbers.map((number) => {
                  const slot = slotMap.get(number)
                  const tab = slot?.tabId ? tabMap.get(slot.tabId) : undefined
                  const free = tableFree(slot, tabMap)
                  const closedNow = number > openTables
                  if (free || !tab) {
                    return (
                      <li key={number} data-testid={`table-${number}`}>
                        <div className="mesa-tile is-free" aria-label={`Mesa ${number}, ${closedNow ? 'fechada' : 'livre'}`}>
                          <strong>{number}</strong>
                          <span className="mesa-tile__name">{closedNow ? 'Fechada' : 'Livre'}</span>
                        </div>
                      </li>
                    )
                  }
                  const guest = namesOf(tab, sessions, ordersOf(tab.id))
                  return (
                    <li key={number} data-testid={`table-${number}`}>
                      <button
                        type="button"
                        className="mesa-tile"
                        style={{ '--tile': tileColor(tab, positionOf(tab)) } as CSSProperties}
                        aria-label={`Mesa ${number}${guest ? `, ${guest}` : ''}, ver detalhes`}
                        onClick={() => setOpenTabId(tab.id)}
                      >
                        <strong>{number}</strong>
                        <span className="mesa-tile__name">{guest || 'Sem nome'}</span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {section === 'fila' && (
            <section aria-label="Fila de espera" className="mesa-admin__section">
              <p className="muted">A fila anda sozinha, por ordem de chegada, quando uma mesa libera.</p>
              {line.length === 0 ? (
                <p className="muted">Ninguém esperando.</p>
              ) : (
                <ol className="mesa-admin__list">
                  {line.map((tab, index) => {
                    const live = liveOrders(ordersOf(tab.id)).length
                    const who = namesOf(tab, sessions, ordersOf(tab.id)) || 'Cliente'
                    return (
                      <li key={tab.id} className="mesa-admin__waiting">
                        <span>
                          <strong>{index + 1}º</strong> {who} · desde {formatClock(tab.openedAtMs)} · {live}{' '}
                          {live === 1 ? 'pedido' : 'pedidos'}
                        </span>
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy === `remove-${tab.id}`}
                          onClick={() => {
                            if (!window.confirm(`Remover ${who} da fila? Os pedidos ainda não aceitos são cancelados.`)) return
                            void run(`remove-${tab.id}`, () => removeFromQueue(tab, orders), 'Não foi possível remover da fila.')
                          }}
                        >
                          Remover
                        </button>
                      </li>
                    )
                  })}
                </ol>
              )}
            </section>
          )}

          {section === 'pedidos' && (
            <section aria-label="Pedidos" className="mesa-admin__section">
              {tileList.length === 0 ? <p className="muted">Nenhum pedido em aberto.</p> : <ul className="mesa-tiles">{tileList.map(tile)}</ul>}
            </section>
          )}

          {section === 'contas' && (
            <section aria-label="Contas" className="mesa-admin__section">
              {openTabs.filter((tab) => tab.billRequested).length === 0 ? (
                <p className="muted">Nenhuma conta pedida.</p>
              ) : (
                <ul className="mesa-admin__orders">
                  {openTabs
                    .filter((tab) => tab.billRequested)
                    .sort((a, b) => (a.billRequestedAtMs ?? 0) - (b.billRequestedAtMs ?? 0))
                    .map((tab) => (
                      <li key={tab.id} className={tab.billAck ? 'mesa-admin__order' : 'mesa-admin__order is-bill'}>
                        <div className="mesa-admin__order-head">
                          <strong>{placeOf(tab, positionOf(tab))}</strong>
                          <span>
                            {namesOf(tab, sessions, ordersOf(tab.id))} · pediu às {formatClock(tab.billRequestedAtMs)}
                          </span>
                        </div>
                        <ItemsByPerson people={itemsByPerson(tab, ordersOf(tab.id))} />
                        <p className="mesa-admin__total">Total {formatPrice(tabTotal(ordersOf(tab.id)))}</p>
                        <div className="actions">
                          <button type="button" className="btn" onClick={() => setClosing(tab)}>
                            Encerrar atendimento
                          </button>
                          {!tab.billAck && (
                            <button
                              type="button"
                              className="btn btn--ghost"
                              disabled={busy === tab.id}
                              onClick={() => void run(tab.id, () => ackBill(tab.id), 'Não foi possível silenciar.')}
                            >
                              Estou levando a conta
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </section>
          )}

          {section === 'historico' && (
            <section aria-label="Histórico" className="mesa-admin__section">
              {history.length === 0 ? (
                <p className="muted">Nenhum atendimento encerrado nos últimos 30 dias.</p>
              ) : (
                <ul className="mesa-admin__list">
                  {history.map((tab) => (
                    <li key={tab.id} className="mesa-admin__past" data-testid="history-entry">
                      <span>
                        <strong>{placeOf(tab, 0)}</strong> · {formatDayClock(tab.closedAtMs)} · {formatPrice(tab.totalCents)}
                        {tab.paidWith ? ` · ${PAYMENT_LABEL[tab.paidWith] ?? tab.paidWith}` : ''}
                        {namesOf(tab, sessions, ordersOf(tab.id)) ? ` · ${namesOf(tab, sessions, ordersOf(tab.id))}` : ''}
                      </span>
                      {canReopen(tab, slots, openTables) && (
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy === `reopen-${tab.id}`}
                          onClick={() => {
                            const refund = countsAsRevenue(tab.paidWith) && tab.totalCents > 0 ? ` O lançamento de ${formatPrice(tab.totalCents)} sai do faturamento.` : ''
                            if (!window.confirm(`Reabrir ${placeOf(tab, 0)}?${refund}`)) return
                            void run(`reopen-${tab.id}`, () => reopenTab(tab), 'Não foi possível reabrir.')
                          }}
                        >
                          Reabrir
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
      {detail && detail.group.tab && (
        <Overlay label={`${placeOf(detail.group.tab, positionOf(detail.group.tab))}, detalhes`} onClose={() => setOpenTabId(null)} variant="drawer" panelClass="mesa-detail">
          <h2>{placeOf(detail.group.tab, positionOf(detail.group.tab))}</h2>
          {(() => {
            const tab = detail.group.tab
            const delay = delayOf(tab, ordersOf(tab.id), now)
            const liveRounds = ordersOf(tab.id).filter((order) => order.status === 'enviado' || order.status === 'preparo' || order.status === 'pronto')
            return (
              <>
                {delay && (
                  <p className={`mesa-admin__delay is-${delay.level}`} role="status">
                    {delay.reason} · {delay.minutes} min
                  </p>
                )}
                {tab.billRequested && !tab.billAck && (
                  <p className="mesa-admin__delay is-warn" role="status">
                    Conta pedida{tab.billRequestedAtMs ? ` às ${formatClock(tab.billRequestedAtMs)}` : ''}.
                  </p>
                )}
                <dl className="mesa-detail__info" data-testid="table-info">
                  {codes.get(tab.id) && (
                    <div>
                      <dt>Código da mesa</dt>
                      <dd data-testid="table-code">{codes.get(tab.id)}</dd>
                    </div>
                  )}
                  <div>
                    <dt>Aberta desde</dt>
                    <dd>{formatDayClock(tab.seatedAtMs)}</dd>
                  </div>
                  <div>
                    <dt>Pedidos</dt>
                    <dd>{ordersOf(tab.id).length}</dd>
                  </div>
                  <div>
                    <dt>Total</dt>
                    <dd>
                      {formatPrice(tabTotal(ordersOf(tab.id)) + pendingOrders(ordersOf(tab.id)).reduce((sum, order) => sum + order.totalCents, 0))}
                    </dd>
                  </div>
                </dl>
                {isIdle(tab, ordersOf(tab.id), now) && (
                  <p className="mesa-admin__delay is-warn" role="status">
                    Parada há {Math.floor((now - lastActivityMs(tab, ordersOf(tab.id))) / 3_600_000)} h
                  </p>
                )}
                <ul className="mesa-admin__orders">{tableCard(detail)}</ul>
                <div className="actions mesa-detail__actions">
                  {tab.billRequested && !tab.billAck && (
                    <button type="button" className="btn" disabled={busy === `ack-${tab.id}`} onClick={() => void run(`ack-${tab.id}`, () => ackBill(tab.id), 'Não foi possível registrar.')}>
                      Conta vista
                    </button>
                  )}
                  {liveRounds.length === 0 && (
                    <button type="button" className="btn" onClick={() => setClosing(tab)}>
                      Concluir
                    </button>
                  )}
                  {tab.state === 'mesa' && (
                    <button type="button" className="btn btn--ghost" onClick={() => setMoving(tab)}>
                      Mudar de mesa
                    </button>
                  )}
                  <button type="button" className="btn btn--ghost" onClick={() => setNaming(tab)}>
                    Editar nomes
                  </button>
                  {liveRounds.length > 0 && (
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={busy === `cancel-${tab.id}`}
                      onClick={() => {
                        if (!window.confirm(`Cancelar todos os ${liveRounds.length} pedidos em andamento desta mesa?`)) return
                        void run(
                          `cancel-${tab.id}`,
                          async () => {
                            for (const order of liveRounds) await setTableOrderStatus(order.id, 'cancelado', 'Cancelado pelo atendente.')
                          },
                          'Não foi possível cancelar os pedidos.',
                        )
                      }}
                    >
                      Cancelar todos os pedidos
                    </button>
                  )}
                </div>
              </>
            )
          })()}
        </Overlay>
      )}
      {editing && (
        <EditOrderDialog
          order={editing}
          products={products}
          onClose={() => setEditing(null)}
          onDone={(items, total) =>
            items.length === 0
              ? setTableOrderStatus(editing.id, 'cancelado', 'Pedido ajustado pela equipe.')
              : editTableOrder(editing.id, items, total)
          }
        />
      )}
      {closing && (
        <CloseDialog
          tab={closing}
          orders={ordersOf(closing.id)}
          names={tabNames(closing, sessions, ordersOf(closing.id))}
          onClose={() => setClosing(null)}
          onDone={(paidWith) =>
            closeTab(closing, slots, tabTotal(ordersOf(closing.id)), paidWith, tabNames(closing, sessions, ordersOf(closing.id)))
          }
        />
      )}
      {bulkOpen && stale.length > 0 && (
        <BulkCloseDialog
          tabs={stale}
          totalOf={(tab) => tabTotal(ordersOf(tab.id))}
          namesOf={(tab) => namesOf(tab, sessions, ordersOf(tab.id))}
          onClose={() => setBulkOpen(false)}
          onDone={async (paidWith) => {
            for (const tab of stale) {
              const total = tabTotal(ordersOf(tab.id))
              await closeTab(tab, slots, total, total > 0 ? paidWith : '', tabNames(tab, sessions, ordersOf(tab.id)))
            }
          }}
        />
      )}
      {moving && (
        <MoveDialog
          tab={moving}
          free={freeTables(openTables, slots, tabs)}
          onClose={() => setMoving(null)}
          onDone={(table) => moveTab(moving, slots, table)}
        />
      )}
      {naming && (
        <NamesDialog
          tab={naming}
          sessions={sessions}
          orders={ordersOf(naming.id)}
          onClose={() => setNaming(null)}
          onDone={(names) => saveNames(naming, names)}
          onRemove={(uid) => removeMember(naming, uid)}
        />
      )}
      {refusing && (
        <RefuseDialog
          order={refusing}
          onClose={() => setRefusing(null)}
          onDone={(reason) => setTableOrderStatus(refusing.id, 'recusado', reason)}
        />
      )}
    </Root>
  )
}

export function MesaAdmin() {
  const gate = useAdminGate()
  useEffect(() => {
    applyDocumentTheme(null)
    document.title = 'Painel da mesa | Smash Burger'
  }, [])
  if (gate.status === 'loading') {
    return (
      <p className="muted mesa-admin__loading" role="status">
        Abrindo o painel.
      </p>
    )
  }
  if (gate.status === 'signedOut') return <AdminLogin />
  return <Panel user={gate.user} />
}

/** The table side of the delivery panel: same data, one shared alarm. */
export function MesaDesk(props: DeskProps) {
  return <Panel desk={props} />
}
