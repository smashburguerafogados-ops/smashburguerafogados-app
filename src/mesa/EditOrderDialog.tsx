import { useState } from 'react'
import type { Product } from '../data/catalog'
import { Overlay } from '../components/Overlay'
import { formatPrice } from '../lib/money'
import { editItems, type TableOrder, type TableOrderItem } from './logic'

type EditOrderDialogProps = {
  order: TableOrder
  products: Product[]
  onClose: () => void
  onDone: (items: TableOrderItem[], totalCents: number) => Promise<void>
}

/** The admin fixes a round before it reaches the table: quantities, removing a line, adding something from the cardápio. */
export function EditOrderDialog({ order, products, onClose, onDone }: EditOrderDialogProps) {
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
