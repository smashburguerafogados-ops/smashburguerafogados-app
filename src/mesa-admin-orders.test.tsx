import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { activeListeners, emit, firebaseMocks } from './test/mocks'
import { adminProfile, renderApp, signInAs } from './test/render'

vi.mock('./mesa/MesaAdmin', async () => await vi.importActual('./mesa/MesaAdmin'))

const T0 = Date.now()
const line = (id: string, priceCents: number, qty = 1) => ({ productId: id, name: `Item ${id}`, priceCents, qty, note: '' })
const tab = (id: string, table: number, extra: Record<string, unknown> = {}) => ({ id, hostUid: `${id}-host`, table, state: 'mesa', openedAt: T0, seatedAt: T0, ordered: true, approved: true, ...extra })
const round = (id: string, tabId: string, customerId: string, customerName: string, status: string, priceCents: number, minute: number) => ({
  id,
  tabId,
  customerId,
  customerName,
  items: [line(id, priceCents)],
  totalCents: priceCents,
  status,
  createdAtMs: T0 + minute * 60_000,
})

async function openOrders(tabs: Array<Record<string, unknown>>, orders: Array<Record<string, unknown>>) {
  const user = userEvent.setup()
  signInAs(adminProfile)
  renderApp('/admin')
  await screen.findByRole('heading', { name: 'Painel' })
  await waitFor(() => expect(activeListeners('tabs').length).toBeGreaterThan(0))
  await act(async () => {
    emit('tabs', tabs as never)
    emit('tableOrders', orders as never)
  })
  await user.click(screen.getByRole('tab', { name: /Mesas/ }))
  await user.click(await screen.findByRole('button', { name: /Pedidos/ }))
  return user
}

const tableCards = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('mesa-table'))

describe('admin Pedidos: one card per table', () => {
  it('puts the same name in one section, different names in their own, with the table total on the card', async () => {
    await openOrders(
      [tab('m1', 1), tab('m2', 2)],
      [
        round('a1', 'm1', 'u1', 'Jam', 'pronto', 13100, 0),
        round('a2', 'm1', 'u1', 'jam ', 'preparo', 1000, 21),
        round('b1', 'm1', 'u2', 'Bia', 'enviado', 5000, 24),
        round('c1', 'm2', 'u3', 'Ana', 'preparo', 2800, 5),
      ],
    )
    const cards = tableCards()
    expect(cards).toHaveLength(2)
    const mesa1 = within(screen.getByRole('listitem', { name: 'Mesa 1, pedidos' }))
    expect(mesa1.getAllByRole('region').filter((region) => region.classList.contains('mesa-guest'))).toHaveLength(2)
    const jam = within(screen.getByRole('region', { name: 'Mesa 1, Jam' }))
    expect(jam.getAllByRole('region', { name: /Pedido de Jam/ })).toHaveLength(2)
    expect(jam.getByTestId('person-total')).toHaveTextContent('R$ 141,00')
    expect(mesa1.getByTestId('table-total')).toHaveTextContent('R$ 141,00')
    expect(mesa1.getByText('+ R$ 50,00 aguardando aceite', { selector: '.mesa-table__total small' })).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Mesa 1, Bia' })).getByTestId('person-total')).toHaveTextContent('R$ 50,00 aguardando aceite')
    expect(within(screen.getByRole('listitem', { name: 'Mesa 2, pedidos' })).getByText('1 nome · Ana')).toBeVisible()
  })

  it('keeps the buttons on each round and acts on that round only', async () => {
    const user = await openOrders(
      [tab('m1', 1)],
      [round('a1', 'm1', 'u1', 'Davi', 'enviado', 3200, 0), round('a2', 'm1', 'u1', 'Davi', 'enviado', 1000, 8), round('a3', 'm1', 'u2', 'Eva', 'preparo', 3600, 2)],
    )
    const davi = within(screen.getByRole('region', { name: 'Mesa 1, Davi' }))
    expect(davi.getAllByRole('button', { name: 'Aceitar' })).toHaveLength(2)
    expect(davi.getAllByRole('button', { name: 'Recusar' })).toHaveLength(2)
    expect(within(screen.getByRole('region', { name: 'Mesa 1, Eva' })).getByRole('button', { name: 'Pronto' })).toBeVisible()
    const second = within(davi.getAllByRole('region', { name: /Pedido de Davi/ })[1])
    await user.click(second.getByRole('button', { name: 'Aceitar' }))
    await waitFor(() => expect(firebaseMocks.updateDoc).toHaveBeenCalled())
    const [ref, data] = firebaseMocks.updateDoc.mock.calls.at(-1) as [{ path?: string }, Record<string, unknown>]
    expect(String(ref.path ?? ref)).toContain('a2')
    expect(data).toMatchObject({ status: 'preparo' })
  })

  it('shows the approval block on the table of a new atendimento and lists it first', async () => {
    await openOrders(
      [tab('m1', 1), tab('m2', 2, { approved: false })],
      [round('a1', 'm1', 'u1', 'Ana', 'pronto', 2800, 0), round('b1', 'm2', 'u2', 'Caio', 'enviado', 3000, 10)],
    )
    const cards = tableCards()
    expect(within(cards[0]).getByTestId('approval')).toHaveTextContent('Mesa 2')
    expect(within(cards[0]).getByTestId('approval')).toHaveTextContent('Caio')
    expect(within(cards[0]).getByRole('button', { name: 'Aprovar' })).toBeVisible()
    expect(within(cards[1]).queryByTestId('approval')).not.toBeInTheDocument()
  })

  it('flags two phones that typed the same name', async () => {
    await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'João', 'preparo', 1000, 0), round('a2', 'm1', 'u2', 'JOÃO', 'preparo', 1000, 3)])
    expect(screen.getAllByRole('region').filter((region) => region.classList.contains('mesa-guest'))).toHaveLength(1)
    expect(screen.getByText('2 celulares com este nome')).toBeVisible()
  })

  it('does not list closed tables or ended rounds', async () => {
    await openOrders(
      [tab('m1', 1), tab('m2', 2, { state: 'fechado' })],
      [round('a1', 'm1', 'u1', 'Ana', 'recusado', 1000, 0), round('a2', 'm1', 'u1', 'Ana', 'preparo', 2000, 1), round('b1', 'm2', 'u2', 'Bia', 'preparo', 1000, 2)],
    )
    expect(tableCards()).toHaveLength(1)
    expect(screen.getAllByRole('region', { name: /Pedido de Ana/ })).toHaveLength(1)
    expect(screen.queryByText('Bia')).not.toBeInTheDocument()
  })
})
