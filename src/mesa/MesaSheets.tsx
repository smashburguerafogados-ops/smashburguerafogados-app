import { Overlay } from '../components/Overlay'
import { ProductPhoto } from '../components/ProductPhoto'
import { TrashIcon } from '../components/Marks'
import { cartTotal, type CartLine } from '../lib/menu'
import { formatPrice } from '../lib/money'
import {
  CUSTOMER_STATUS,
  cardStatusText,
  formatClock,
  formatLeft,
  groupByPerson,
  liveOrders,
  pendingOrders,
  tabTotal,
  type Tab,
  type TableOrder,
} from './logic'
import { DeliveryLink } from './MesaSteps'

export type TableView =
  | { kind: 'none' }
  | { kind: 'queue'; tab: Tab; position: number }
  | { kind: 'seated'; tab: Tab }
  | { kind: 'closed'; tab: Tab }

type TableCardProps = {
  view: TableView
  code: string
  leftMs: number
  live: boolean
  /** Why the phone can no longer order, when it can't. */
  overText: string
  onOpen: () => void
}

/** Top of the menu: where the phone sits, the code to share, and how long it can still order. */
export function TableCard({ view, code, leftMs, live, overText, onOpen }: TableCardProps) {
  if (view.kind === 'none') return null
  return (
    <section className="mesa-card" aria-label="Sua mesa">
      {view.kind === 'seated' && (
        <>
          <p className="mesa-card__table">Mesa {view.tab.table}</p>
          {code && (
            <p className="mesa-card__code">
              Código para entrar na mesa: <strong>{code}</strong>
            </p>
          )}
        </>
      )}
      {view.kind === 'queue' && (
        <>
          <p className="mesa-card__table">Fila de espera</p>
          <p className="mesa-card__code">
            Você é o {view.position}º da fila. Pode pedir: quando uma mesa liberar, ela é sua. Avisamos com som e vibração.
          </p>
        </>
      )}
      {view.kind === 'closed' && <p className="mesa-card__table">Atendimento encerrado. Obrigado!</p>}
      {(view.kind === 'seated' || view.kind === 'queue') && (
        <p className={live ? 'mesa-card__time' : 'mesa-card__time is-over'} role="status">
          {live ? `Pedidos liberados por mais ${formatLeft(leftMs)}.` : overText}
        </p>
      )}
      {(view.kind === 'seated' || view.kind === 'queue') && !live && <DeliveryLink />}
      {view.kind === 'closed' && <DeliveryLink />}
      <button type="button" className="btn btn--ghost" onClick={onOpen}>
        Meus pedidos e conta
      </button>
    </section>
  )
}

type CartProps = {
  lines: CartLine[]
  blocked: string
  busy: boolean
  error: string
  onRemove: (key: string) => void
  onSend: () => void
  onClose: () => void
}

export function TableCartSheet({ lines, blocked, busy, error, onRemove, onSend, onClose }: CartProps) {
  const total = cartTotal(lines)
  return (
    <Overlay label="Carrinho" onClose={onClose} back>
      <h2>Carrinho</h2>
      {lines.length === 0 ? (
        <p className="muted">Seu carrinho está vazio.</p>
      ) : (
        <ul className="cart">
          {lines.map((line) => (
            <li key={line.key}>
              {line.image ? <ProductPhoto className="cart__thumb" src={line.image} eager /> : <span className="cart__thumb" aria-hidden="true" />}
              <div className="cart__info">
                <strong className="cart__name">{line.name}</strong>
                <span>
                  {line.qty} × {formatPrice(line.priceCents)}
                </span>
                {line.note && <p>{line.note}</p>}
              </div>
              <div className="cart__side">
                <span className="cart__line-total">{formatPrice(line.priceCents * line.qty)}</span>
                <button type="button" className="mark-btn" aria-label="Remover" onClick={() => onRemove(line.key)}>
                  <TrashIcon />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mesa-note">Sem taxa e sem endereço: o pedido vai para a sua mesa. O pagamento é no final, pedindo a conta.</p>
      <div className="cart__summary" role="group" aria-label="Resumo do pedido">
        <p className="cart__total">
          Total <strong data-testid="mesa-cart-total">{formatPrice(total)}</strong>
        </p>
      </div>
      {blocked && lines.length > 0 && (
        <p className="alert" role="status">
          {blocked}
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn" disabled={lines.length === 0 || Boolean(blocked) || busy} onClick={onSend}>
        {busy ? 'Enviando...' : 'Fazer Pedido'}
        {!busy && <span aria-hidden="true">→</span>}
      </button>
    </Overlay>
  )
}

/** The queue moved: the group's table is ready. */
export function SeatedPopup({ table, onClose }: { table: number; onClose: () => void }) {
  return (
    <Overlay label="Sua mesa está pronta" onClose={onClose} variant="popup">
      <p className="eyebrow">Fila de espera</p>
      <h2>Sua mesa está pronta</h2>
      <p>
        Vá para a <strong>Mesa {table}</strong>. Os pedidos de vocês vão para lá.
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          Indo para a Mesa {table}
        </button>
      </div>
    </Overlay>
  )
}

const EXIT_COPY = {
  closed: {
    label: 'Atendimento encerrado',
    eyebrow: 'Conta encerrada',
    text: 'Obrigado pela visita! Para pedir de novo, escaneie o QR Code da mesa.',
  },
  queue: {
    label: 'Você saiu da fila',
    eyebrow: 'Fila de espera',
    text: 'O atendente tirou você da fila e os pedidos ainda não aceitos foram cancelados. Para pedir de novo, escaneie o QR Code da mesa.',
  },
  removed: {
    label: 'Você saiu da mesa',
    eyebrow: 'Mesa',
    text: 'O atendente tirou você desta mesa. Para pedir de novo, escaneie o QR Code da mesa.',
  },
}

/** Shown once when the atendimento ends for this phone, before the app goes back to a plain menu. */
export function ExitPopup({ kind, onClose }: { kind: 'closed' | 'queue' | 'removed'; onClose: () => void }) {
  const copy = EXIT_COPY[kind]
  return (
    <Overlay label={copy.label} onClose={onClose} variant="popup">
      <p className="eyebrow">{copy.eyebrow}</p>
      <h2>{copy.label}</h2>
      <p>{copy.text}</p>
      <DeliveryLink />
      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          Entendi
        </button>
      </div>
    </Overlay>
  )
}

/** After sending: how paying works. */
export function PlacedPopup({ onClose }: { onClose: () => void }) {
  return (
    <Overlay label="Pedido enviado" onClose={onClose} variant="popup">
      <p className="eyebrow">Pedido enviado</p>
      <h2>Já está com a cozinha</h2>
      <p>
        Para pagar, é só abrir o app e tocar em <strong>“Pedir a conta”</strong>. Avisamos o caixa na hora.
      </p>
      <div className="actions">
        <button type="button" className="btn" onClick={onClose}>
          Entendi
        </button>
      </div>
    </Overlay>
  )
}

const STEPS: Array<[TableOrder['status'], string]> = [
  ['enviado', 'Enviado'],
  ['preparo', 'Em preparo'],
  ['pronto', 'Pronto'],
]

function itemCount(order: TableOrder): string {
  const qty = order.items.reduce((sum, item) => sum + item.qty, 0)
  return `${qty} ${qty === 1 ? 'item' : 'itens'}`
}

type StatusProps = {
  view: TableView
  orders: TableOrder[]
  /** The first order still waits for the admin's approval. */
  awaiting: boolean
  myUid: string
  busy: string
  error: string
  onCancel: (orderId: string) => void
  onBill: () => void
  onLeave: () => void
  onClose: () => void
}

/** The table's orders and the bill. Works after the 30 minutes too. */
export function TableStatusSheet({ view, orders, awaiting, myUid, busy, error, onCancel, onBill, onLeave, onClose }: StatusProps) {
  const tab = view.kind === 'none' ? null : view.tab
  const total = tabTotal(orders)
  const waiting = pendingOrders(orders).reduce((sum, order) => sum + order.totalCents, 0)
  const people = groupByPerson(tab ?? undefined, orders)
  const open = tab !== null && tab.state !== 'fechado'
  const canBill = open && liveOrders(orders).length > 0
  return (
    <Overlay label="Meus pedidos e conta" onClose={onClose} back>
      <h2>{view.kind === 'seated' ? `Mesa ${view.tab.table}` : view.kind === 'queue' ? 'Fila de espera' : 'Meus pedidos'}</h2>
      {view.kind === 'queue' && (
        <p className="mesa-note">Seu pedido fica guardado. A cozinha aceita assim que vocês ganharem uma mesa.</p>
      )}
      {orders.length === 0 ? (
        <p className="muted">Nenhum pedido ainda.</p>
      ) : (
        <>
          <p className="mesa-tabtotal">
            <span>Total da mesa</span>
            <span>
              <strong data-testid="mesa-tab-total">{formatPrice(total > 0 || waiting === 0 ? total : waiting)}</strong>
              {waiting > 0 && <small>{total > 0 ? '+ ' : ''}{formatPrice(waiting)} aguardando aceite</small>}
            </span>
          </p>
          <ul className="mesa-people">
            {people.map((person) => (
              <li key={person.key} className="mesa-person" data-stage={person.stage}>
                <div className="mesa-person__head">
                  <strong>{person.name}</strong>
                  <span className="mesa-person__total">
                    {(person.totalCents > 0 || person.waitingCents === 0) && <span>{formatPrice(person.totalCents)}</span>}
                    <small>
                      {person.waitingCents > 0
                        ? `${person.totalCents > 0 ? '+ ' : ''}${formatPrice(person.waitingCents)} aguardando aceite`
                        : `total de ${person.name}`}
                    </small>
                  </span>
                </div>
                <p className="mesa-person__status" role="status">
                  {cardStatusText(person, awaiting)}
                </p>
                {STEPS.some(([stage]) => stage === person.stage) && (
                  <ol className="mesa-stage" aria-label="Etapa do pedido">
                    {STEPS.map(([stage, label], index) => {
                      const at = STEPS.findIndex(([id]) => id === person.stage)
                      return (
                        <li key={stage} className={index < at ? 'is-done' : index === at ? 'is-current' : ''}>
                          {label}
                        </li>
                      )
                    })}
                  </ol>
                )}
                {person.orders.map((order) => (
                  <section key={order.id} className={`mesa-round is-${order.status}`}>
                    <p className="mesa-round__head">
                      <span>
                        {formatClock(order.createdAtMs)} · {itemCount(order)}
                      </span>
                      <span className={`mesa-chip is-${order.status}`}>
                        {order.pending ? 'Enviando…' : CUSTOMER_STATUS[order.status]}
                        {order.id !== person.endedBy && (order.status === 'recusado' || order.status === 'cancelado') && order.reason ? ` · ${order.reason}` : ''}
                      </span>
                    </p>
                    {order.staffEdited && <p className="muted">Alterado pela equipe.</p>}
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
                    {order.status === 'enviado' && order.customerId === myUid && (
                      <button type="button" className="text-btn" disabled={busy === order.id} onClick={() => onCancel(order.id)}>
                        Cancelar pedido
                      </button>
                    )}
                  </section>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {tab?.billRequested && open && !tab.billAck ? (
        <p className="mesa-note" role="status">
          Conta pedida às {formatClock(tab.billRequestedAtMs)}. Já vamos até você.
        </p>
      ) : tab?.billRequested && open ? (
        <>
          <p className="mesa-note" role="status">
            O atendente já viu seu pedido de conta. Se ninguém veio, chame de novo.
          </p>
          <button type="button" className="btn btn--ghost" disabled={busy === 'bill'} onClick={onBill}>
            {busy === 'bill' ? 'Avisando...' : 'Chamar de novo'}
          </button>
        </>
      ) : (
        canBill && (
          <button type="button" className="btn" disabled={busy === 'bill'} onClick={onBill}>
            {busy === 'bill' ? 'Avisando...' : 'Pedir a conta'}
          </button>
        )
      )}
      {view.kind === 'queue' && view.tab.hostUid === myUid && (
        <button
          type="button"
          className="text-btn"
          disabled={busy === 'leave'}
          onClick={() => {
            if (window.confirm('Sair da fila? Os pedidos ainda não aceitos são cancelados.')) onLeave()
          }}
        >
          {busy === 'leave' ? 'Saindo...' : 'Sair da fila'}
        </button>
      )}
    </Overlay>
  )
}
