import { Overlay } from '../components/Overlay'
import { ProductPhoto } from '../components/ProductPhoto'
import { TrashIcon } from '../components/Marks'
import { cartTotal, type CartLine } from '../lib/menu'
import { formatPrice } from '../lib/money'
import {
  CUSTOMER_STATUS,
  formatClock,
  formatLeft,
  liveOrders,
  tabTotal,
  type Tab,
  type TableOrder,
} from './logic'

export type TableView =
  | { kind: 'none' }
  | { kind: 'queue'; tab: Tab; position: number }
  | { kind: 'seated'; tab: Tab }
  | { kind: 'closed'; tab: Tab }
  | { kind: 'lost'; tab: Tab }

type TableCardProps = {
  view: TableView
  code: string
  leftMs: number
  live: boolean
  onOpen: () => void
}

/** Top of the menu: where the phone sits, the code to share, and how long it can still order. */
export function TableCard({ view, code, leftMs, live, onOpen }: TableCardProps) {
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
            Você é o {view.position}º da fila. Pode pedir: quando uma mesa liberar, ela é sua.
          </p>
        </>
      )}
      {view.kind === 'closed' && <p className="mesa-card__table">Atendimento encerrado. Obrigado!</p>}
      {view.kind === 'lost' && (
        <p className="mesa-card__code">
          Sua mesa foi liberada porque nenhum pedido foi feito em 30 minutos. Escaneie o QR Code de novo para pegar outra.
        </p>
      )}
      {(view.kind === 'seated' || view.kind === 'queue') && (
        <p className={live ? 'mesa-card__time' : 'mesa-card__time is-over'} role="status">
          {live
            ? `Pedidos liberados por mais ${formatLeft(leftMs)}.`
            : 'Seu acesso de 30 minutos acabou. Para pedir mais, escaneie o QR Code de novo.'}
        </p>
      )}
      {view.kind !== 'lost' && (
        <button type="button" className="btn btn--ghost" onClick={onOpen}>
          Meus pedidos e conta
        </button>
      )}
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

type StatusProps = {
  view: TableView
  orders: TableOrder[]
  myUid: string
  busy: string
  error: string
  onCancel: (orderId: string) => void
  onBill: () => void
  onClose: () => void
}

/** The table's orders and the bill. Works after the 30 minutes too. */
export function TableStatusSheet({ view, orders, myUid, busy, error, onCancel, onBill, onClose }: StatusProps) {
  const tab = view.kind === 'none' ? null : view.tab
  const total = tabTotal(orders)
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
        <ul className="mesa-orders">
          {orders.map((order) => (
            <li key={order.id} className={`mesa-order is-${order.status}`}>
              <div className="mesa-order__head">
                <strong>{order.customerName}</strong>
                <span>{formatClock(order.createdAtMs)}</span>
              </div>
              <p className="mesa-order__status" role="status">
                {CUSTOMER_STATUS[order.status]}
                {order.status === 'recusado' && order.reason ? ` · ${order.reason}` : ''}
              </p>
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
                <button
                  type="button"
                  className="text-btn"
                  disabled={busy === order.id}
                  onClick={() => onCancel(order.id)}
                >
                  Cancelar pedido
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="cart__total">
        Total da mesa <strong data-testid="mesa-tab-total">{formatPrice(total)}</strong>
      </p>
      {orders.some((order) => order.status === 'enviado') && (
        <p className="muted">Pedidos enviados entram no total quando a cozinha aceita.</p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {tab?.billRequested && open ? (
        <p className="mesa-note" role="status">
          Conta pedida às {formatClock(tab.billRequestedAtMs)}. Já vamos até você.
        </p>
      ) : (
        canBill && (
          <button type="button" className="btn" disabled={busy === 'bill'} onClick={onBill}>
            {busy === 'bill' ? 'Avisando...' : 'Pedir a conta'}
          </button>
        )
      )}
    </Overlay>
  )
}
