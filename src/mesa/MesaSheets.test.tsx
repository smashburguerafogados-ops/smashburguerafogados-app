import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TableStatusSheet, type TableView } from './MesaSheets'
import type { Tab, TableOrder } from './logic'

const T0 = Date.UTC(2026, 11, 7, 22, 45)

const tab: Tab = {
  id: 'm',
  hostUid: 'jam',
  table: 1,
  state: 'mesa',
  openedAtMs: T0,
  seatedAtMs: T0,
  ordered: true,
  billRequested: false,
  billRequestedAtMs: null,
  billAck: false,
  totalCents: 0,
  closedAtMs: null,
  paidWith: '',
  names: [],
  approved: true,
  removed: [],
  nameOverrides: {},
  attendant: '',
  clientName: '',
}
const view: TableView = { kind: 'seated', tab }

function order(id: string, customerId: string, name: string, status: TableOrder['status'], cents: number, minute: number, extra: Partial<TableOrder> = {}): TableOrder {
  return {
    id,
    tabId: 'm',
    customerId,
    customerName: name,
    items: [{ productId: id, name: `Item ${id}`, priceCents: cents, qty: 1, note: '' }],
    totalCents: cents,
    status,
    reason: '',
    createdAtMs: T0 + minute * 60_000,
    ...extra,
  }
}

function open(orders: TableOrder[], props: { awaiting?: boolean; myUid?: string; onCancel?: (id: string) => void } = {}) {
  render(
    <TableStatusSheet
      view={view}
      orders={orders}
      awaiting={props.awaiting ?? false}
      myUid={props.myUid ?? 'jam'}
      busy=""
      error=""
      onCancel={props.onCancel ?? (() => {})}
      onBill={() => {}}
      onLeave={() => {}}
      onClose={() => {}}
    />,
  )
}

const cards = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('mesa-person'))

describe('table status sheet: one card per name', () => {
  it('joins the rounds of the same name in one card, with that person total and the table total', () => {
    open([order('1', 'jam', 'Jam', 'pronto', 13100, 0), order('2', 'jam', 'jam ', 'preparo', 1000, 21), order('3', 'bia', 'Bia', 'enviado', 5000, 24)])
    const [jam, bia] = cards()
    expect(cards()).toHaveLength(2)
    expect(within(jam).getByText('Jam')).toBeVisible()
    expect(within(jam).getByText('R$ 141,00')).toBeVisible()
    expect(within(jam).getByText(/Item 1/)).toBeVisible()
    expect(within(jam).getByText(/Item 2/)).toBeVisible()
    expect(within(bia).getByText('Bia')).toBeVisible()
    expect(within(bia).getByText('R$ 50,00 aguardando aceite')).toBeVisible()
    expect(screen.getByTestId('mesa-tab-total')).toHaveTextContent('R$ 141,00')
    expect(screen.getByText('+ R$ 50,00 aguardando aceite', { selector: '.mesa-tabtotal small' })).toBeVisible()
  })

  it('colors the card and writes the text of the stage', () => {
    open([order('1', 'a', 'Ana', 'enviado', 100, 0), order('2', 'b', 'Beto', 'preparo', 100, 1), order('3', 'c', 'Caio', 'pronto', 100, 2), order('4', 'd', 'Davi', 'recusado', 100, 3, { reason: 'Acabou o pão' }), order('5', 'e', 'Eva', 'cancelado', 100, 4)])
    const [ana, beto, caio, davi, eva] = cards()
    expect([ana, beto, caio, davi, eva].map((card) => card.dataset.stage)).toEqual(['enviado', 'preparo', 'pronto', 'recusado', 'cancelado'])
    expect(within(ana).getAllByRole('status')[0]).toHaveTextContent('Enviado')
    expect(within(beto).getAllByRole('status')[0]).toHaveTextContent('Aceito, em preparo')
    expect(within(caio).getAllByRole('status')[0]).toHaveTextContent('Pronto, indo para a mesa')
    expect(within(davi).getAllByRole('status')[0]).toHaveTextContent('Recusado · Acabou o pão')
    expect(within(eva).getAllByRole('status')[0]).toHaveTextContent('Cancelado')
    expect(within(beto).getByRole('list', { name: 'Etapa do pedido' }).querySelector('.is-current')).toHaveTextContent('Em preparo')
    expect(within(davi).queryByRole('list', { name: 'Etapa do pedido' })).not.toBeInTheDocument()
    expect(screen.getAllByText('Recusado · Acabou o pão')).toHaveLength(1)
  })

  it('says the first order is waiting for the attendant', () => {
    open([order('1', 'jam', 'Jam', 'enviado', 2800, 0)], { awaiting: true })
    expect(screen.getByText('Enviado, aguardando o atendente aprovar')).toBeVisible()
  })

  it('shows Enviando while the server has not confirmed the round', () => {
    open([order('1', 'jam', 'Jam', 'enviado', 2800, 0, { pending: true })])
    expect(cards()[0].querySelector('.mesa-person__status')).toHaveTextContent('Enviando…')
  })

  it('offers Cancelar pedido only on this phone sent rounds', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    open([order('1', 'jam', 'Jam', 'enviado', 100, 0), order('2', 'jam', 'Jam', 'preparo', 100, 1), order('3', 'bia', 'Jam', 'enviado', 100, 2)], { onCancel })
    expect(cards()).toHaveLength(1)
    const buttons = screen.getAllByRole('button', { name: 'Cancelar pedido' })
    expect(buttons).toHaveLength(1)
    await user.click(buttons[0])
    expect(onCancel).toHaveBeenCalledWith('1')
  })

  it('takes the stage of the least advanced round and keeps ended rounds out of the total', () => {
    open([order('1', 'jam', 'Jam', 'pronto', 1000, 0), order('2', 'jam', 'Jam', 'enviado', 400, 1), order('3', 'jam', 'Jam', 'recusado', 900, 2)])
    const [jam] = cards()
    expect(jam.dataset.stage).toBe('enviado')
    expect(within(jam).getByText('R$ 10,00', { selector: '.mesa-person__total span' })).toBeVisible()
    expect(screen.getByTestId('mesa-tab-total')).toHaveTextContent('R$ 10,00')
  })

  it('shows the empty state without a total strip', () => {
    open([])
    expect(screen.getByText('Nenhum pedido ainda.')).toBeVisible()
    expect(screen.queryByTestId('mesa-tab-total')).not.toBeInTheDocument()
  })
})
