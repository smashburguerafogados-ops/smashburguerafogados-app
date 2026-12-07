import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth'
import { doc, getDoc } from 'firebase/firestore'
import { Overlay } from '../components/Overlay'
import { mapAuthError } from '../lib/errors'
import { formatPrice } from '../lib/money'
import { applyDocumentTheme } from '../lib/theme'
import { auth, authReady, db } from './firebase'
import { seatFromQueue, watchSalon, watchTables, type StaffCall } from './data'
import {
  ADMIN_WINDOW_MS,
  ackBill,
  approveFirstOrder,
  clearCall,
  closeTab,
  expireTab,
  removeFromQueue,
  saveAccessToken,
  saveOpenTables,
  setOrdered,
  setTableOrderStatus,
  watchAccessToken,
  watchCalls,
  watchOrdersSince,
  watchSessionsSince,
  watchTabsSince,
} from './adminData'
import { useAlarm } from './alerts'
import {
  ADMIN_STATUS,
  PAYMENT_LABEL,
  bySlot,
  formatClock,
  formatDayClock,
  housekeeping,
  liveOrders,
  makeToken,
  needsApproval,
  pendingBills,
  pendingOrders,
  queue,
  tabNames,
  tabTotal,
  tableFree,
  byId,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'
import { QrSheet } from './QrSheet'
import { useNow } from './useNow'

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

function placeOf(tab: Tab | undefined, position: number): string {
  if (!tab) return 'Atendimento'
  if (tab.state === 'mesa' || (tab.state === 'fechado' && tab.table > 0)) return `Mesa ${tab.table}`
  return position > 0 ? `Fila · ${position}º` : 'Fila'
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
  const counted = orders.filter((order) => order.status === 'preparo' || order.status === 'pronto')
  const waiting = pendingOrders(orders).length
  const total = tabTotal(orders)

  async function finish() {
    setBusy(true)
    setError('')
    try {
      await onDone(paidWith)
      onClose()
    } catch {
      setError('Não foi possível encerrar o atendimento.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Overlay label={`Encerrar ${placeOf(tab, 0)}`} onClose={onClose} variant="popup">
      <p className="eyebrow">Encerrar atendimento</p>
      <h2>{placeOf(tab, 0)}</h2>
      {names.length > 0 && <p className="muted">{names.join(', ')}</p>}
      {counted.length === 0 ? (
        <p className="muted">Nenhum pedido aceito. Encerrar libera a mesa sem lançar valor.</p>
      ) : (
        <ul className="order-items">
          {counted.flatMap((order) =>
            order.items.map((item, index) => (
              <li key={`${order.id}-${index}`}>
                <span>
                  {item.qty}× {item.name}
                  {order.customerName && <em data-testid="close-item-author"> · {order.customerName}</em>}
                </span>
                <span>{formatPrice(item.priceCents * item.qty)}</span>
              </li>
            )),
          )}
        </ul>
      )}
      <p className="cart__total">
        Total da mesa <strong data-testid="admin-close-total">{formatPrice(total)}</strong>
      </p>
      {total > 0 && (
        <fieldset className="pay">
          <legend>Pagamento</legend>
          <div className="pay__options">
            {Object.entries(PAYMENT_LABEL).map(([id, label]) => (
              <label key={id} className={paidWith === id ? 'pay__option is-active' : 'pay__option'}>
                <input type="radio" name="paidWith" value={id} checked={paidWith === id} onChange={() => setPaidWith(id)} />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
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
          {busy ? 'Encerrando...' : total > 0 ? `Encerrar e lançar ${formatPrice(total)}` : 'Encerrar e liberar a mesa'}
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

type PanelProps = { user: User }

function Panel({ user }: PanelProps) {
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
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [calls, setCalls] = useState<StaffCall[]>([])
  const [qrOpen, setQrOpen] = useState(false)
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
    ]
    return () => stops.forEach((stop) => stop())
  }, [since])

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
  const firstOrders = new Set([...approvals.values()].map((order) => order.id))
  const regularOrders = newOrders.length - firstOrders.size
  const alarmText = [
    approvals.size > 0 ? `${approvals.size} ${approvals.size === 1 ? 'atendimento novo para aprovar' : 'atendimentos novos para aprovar'}` : '',
    regularOrders > 0 ? `${regularOrders} ${regularOrders === 1 ? 'pedido novo' : 'pedidos novos'}` : '',
    bills.length > 0 ? `${bills.length} ${bills.length === 1 ? 'conta pedida' : 'contas pedidas'}` : '',
    calls.length > 0 ? `${calls.length} ${calls.length === 1 ? 'chamado' : 'chamados'}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const alarm = useAlarm(alarmText)
  const kitchen = liveOrders(orders)
    .filter((order) => tabMap.get(order.tabId)?.state !== 'fechado')
    .sort((a, b) => Number(firstOrders.has(b.id)) - Number(firstOrders.has(a.id)))
  const history = tabs
    .filter((tab) => tab.state === 'fechado' && (tab.totalCents > 0 || ordersOf(tab.id).length > 0))
    .sort((a, b) => (b.closedAtMs ?? 0) - (a.closedAtMs ?? 0))
  const slotMap = bySlot(slots)
  const highest = Math.max(openTables, ...openTabs.filter((tab) => tab.state === 'mesa').map((tab) => tab.table), 0)
  const tableNumbers = Array.from({ length: highest }, (_, index) => index + 1)
  const shownTables = draftTables ?? openTables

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

  function orderCard(order: TableOrder) {
    const tab = tabMap.get(order.tabId)
    const seated = tab?.state === 'mesa'
    const first = firstOrders.has(order.id)
    const held = !first && order.status === 'enviado' && tab !== undefined && approvals.has(tab.id)
    return (
      <li key={order.id} className={`mesa-admin__order is-${order.status}${first ? ' is-approval' : ''}`}>
        {first && (
          <div className="mesa-admin__approve" data-testid="approval">
            <span className="eyebrow">Novo atendimento · aprovar</span>
            <strong>{placeOf(tab, positionOf(tab))}</strong>
            <span className="mesa-admin__approve-name">{order.customerName}</span>
          </div>
        )}
        <div className="mesa-admin__order-head">
          {!first && <strong>{placeOf(tab, positionOf(tab))}</strong>}
          <span>
            {first ? 'Primeiro pedido' : order.customerName} · {formatClock(order.createdAtMs)}
          </span>
          <span className="mesa-admin__badge">{first ? 'Aprovar' : ADMIN_STATUS[order.status]}</span>
        </div>
        <ul className="order-items">
          {order.items.map((item, index) => (
            <li key={`${item.productId}-${index}`}>
              <span>
                {item.qty}× {item.name}
                {item.note && <em> · Obs.: {item.note}</em>}
              </span>
              <span>{formatPrice(item.priceCents * item.qty)}</span>
            </li>
          ))}
        </ul>
        <p className="mesa-admin__total">Total {formatPrice(order.totalCents)}</p>
        <div className="actions">
          {order.status === 'enviado' && (
            <>
              {first ? (
                <button
                  type="button"
                  className="btn"
                  disabled={!seated || busy === order.id}
                  onClick={() => void run(order.id, () => approveFirstOrder(order.tabId, order.id), 'Não foi possível aprovar.')}
                >
                  {seated ? 'Aprovar' : 'Aguardando mesa'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={!seated || held || busy === order.id}
                  onClick={() => void run(order.id, () => setTableOrderStatus(order.id, 'preparo'), 'Não foi possível aceitar.')}
                >
                  {held ? 'Aprove o primeiro pedido' : seated ? 'Aceitar' : 'Aguardando mesa'}
                </button>
              )}
              <button type="button" className="btn btn--ghost" onClick={() => setRefusing(order)}>
                Recusar
              </button>
            </>
          )}
          {order.status === 'preparo' && (
            <button
              type="button"
              className="btn"
              disabled={busy === order.id}
              onClick={() => void run(order.id, () => setTableOrderStatus(order.id, 'pronto'), 'Não foi possível marcar pronto.')}
            >
              Pronto
            </button>
          )}
          {order.status === 'pronto' && <p className="muted">Indo para a mesa.</p>}
          {(order.status === 'preparo' || order.status === 'pronto') && (
            <button type="button" className="btn btn--ghost" onClick={() => setRefusing(order)}>
              Cancelar
            </button>
          )}
        </div>
      </li>
    )
  }

  return (
    <main className="mesa-admin">
      <header className="mesa-admin__bar no-print">
        <h1>Painel da mesa</h1>
        <button
          type="button"
          className="text-btn mesa-admin__signout"
          aria-label={`Sair (${user.email})`}
          onClick={() => void signOut(auth)}
        >
          Sair
        </button>
        <div className="mesa-admin__alerts">
          <button
            type="button"
            className={alarm.enabled ? 'btn btn--ghost' : 'btn'}
            onClick={() => void alarm.enable()}
            aria-pressed={alarm.enabled}
          >
            {alarm.enabled ? 'Alertas ativos' : 'Ativar alertas'}
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            aria-haspopup="dialog"
            onClick={() => setQrOpen(true)}
          >
            QR do salão
          </button>
          {!alarm.enabled && <p className="mesa-admin__alerts-hint">Liga som, vibração e tela acesa.</p>}
        </div>
      </header>
      {alarmText && (
        <p className="mesa-admin__alarm no-print" role="alert">
          {alarmText}
        </p>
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
      {qrOpen ? (
        <QrSheet
          token={token}
          openTables={openTables}
          origin={window.location.origin}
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
              <ul className="mesa-admin__grid">
                {tableNumbers.map((number) => {
                  const slot = slotMap.get(number)
                  const tab = slot?.tabId ? tabMap.get(slot.tabId) : undefined
                  const free = tableFree(slot, tabMap)
                  const closedNow = number > openTables
                  const tabOrders = tab ? ordersOf(tab.id) : []
                  return (
                    <li key={number} className={free ? 'mesa-admin__table is-free' : 'mesa-admin__table'}>
                      <strong>Mesa {number}</strong>
                      {free || !tab ? (
                        <span className="muted">{closedNow ? 'Fechada' : 'Livre'}</span>
                      ) : (
                        <>
                          <span>{namesOf(tab, sessions, ordersOf(tab.id)) || 'Ocupada'}</span>
                          <span className="muted">
                            Desde {formatClock(tab.seatedAtMs)} · {tabOrders.length} {tabOrders.length === 1 ? 'pedido' : 'pedidos'} ·{' '}
                            {formatPrice(tabTotal(tabOrders))}
                          </span>
                          {tab.billRequested && <span className="mesa-admin__badge">Conta pedida</span>}
                          <button type="button" className="btn btn--ghost" onClick={() => setClosing(tab)}>
                            Encerrar atendimento
                          </button>
                        </>
                      )}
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
              {kitchen.length === 0 ? <p className="muted">Nenhum pedido em aberto.</p> : <ul className="mesa-admin__orders">{kitchen.map(orderCard)}</ul>}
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
                    <li key={tab.id}>
                      <strong>{placeOf(tab, 0)}</strong> · {formatDayClock(tab.closedAtMs)} · {formatPrice(tab.totalCents)}
                      {tab.paidWith ? ` · ${PAYMENT_LABEL[tab.paidWith] ?? tab.paidWith}` : ''}
                      {namesOf(tab, sessions, ordersOf(tab.id)) ? ` · ${namesOf(tab, sessions, ordersOf(tab.id))}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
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
      {refusing && (
        <RefuseDialog
          order={refusing}
          onClose={() => setRefusing(null)}
          onDone={(reason) => setTableOrderStatus(refusing.id, 'recusado', reason)}
        />
      )}
    </main>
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
