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

async function openOrders(tabs: Array<Record<string, unknown>>, orders: Array<Record<string, unknown>>, openTable?: number) {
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
  if (openTable) await user.click(await screen.findByRole('button', { name: new RegExp(`^Mesa ${openTable}\\b`) }))
  return user
}

/** Tells the Mesas tab which tab holds each table. */
async function seat(...held: Array<[number, string]>) {
  await act(async () => {
    emit('tables', held.map(([number, tabId]) => ({ id: String(number), number, tabId })) as never)
  })
}

const tiles = () => screen.getAllByTestId(/^tile-/)

const tableCards = () => screen.getAllByRole('listitem').filter((item) => item.classList.contains('mesa-table'))

describe('admin Pedidos: one tile per table, details on click', () => {
  it('puts the same name in one section, different names in their own, with the table total on the card', async () => {
    const user = await openOrders(
      [tab('m1', 1), tab('m2', 2)],
      [
        round('a1', 'm1', 'u1', 'Jam', 'pronto', 13100, 0),
        round('a2', 'm1', 'u1', 'jam ', 'preparo', 1000, 21),
        round('b1', 'm1', 'u2', 'Bia', 'enviado', 5000, 24),
        round('c1', 'm2', 'u3', 'Ana', 'preparo', 2800, 5),
      ],
    )
    expect(tiles()).toHaveLength(2)
    expect(tiles()[0]).toHaveTextContent(/^1/)
    await user.click(screen.getByRole('button', { name: /^Mesa 1\b/ }))
    expect(tableCards()).toHaveLength(1)
    const mesa1 = within(screen.getByRole('listitem', { name: 'Mesa 1, pedidos' }))
    expect(mesa1.getAllByRole('region').filter((region) => region.classList.contains('mesa-guest'))).toHaveLength(2)
    const jam = within(screen.getByRole('region', { name: 'Mesa 1, Jam' }))
    expect(jam.getAllByRole('region', { name: /Pedido de Jam/ })).toHaveLength(2)
    expect(jam.getByTestId('person-total')).toHaveTextContent('R$ 141,00')
    expect(mesa1.getByTestId('table-total')).toHaveTextContent('R$ 141,00')
    expect(mesa1.getByText('+ R$ 50,00 aguardando aceite', { selector: '.mesa-table__total small' })).toBeVisible()
    expect(within(screen.getByRole('region', { name: 'Mesa 1, Bia' })).getByTestId('person-total')).toHaveTextContent('R$ 50,00 aguardando aceite')
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    await user.click(screen.getByRole('button', { name: /^Mesa 2\b/ }))
    expect(within(screen.getByRole('listitem', { name: 'Mesa 2, pedidos' })).getByText('1 nome · Ana')).toBeVisible()
  })

  it('keeps the buttons on each round and acts on that round only', async () => {
    const user = await openOrders(
      [tab('m1', 1)],
      [round('a1', 'm1', 'u1', 'Davi', 'enviado', 3200, 0), round('a2', 'm1', 'u1', 'Davi', 'enviado', 1000, 8), round('a3', 'm1', 'u2', 'Eva', 'preparo', 3600, 2)],
      1,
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
    const user = await openOrders(
      [tab('m1', 1), tab('m2', 2, { approved: false })],
      [round('a1', 'm1', 'u1', 'Ana', 'pronto', 2800, 0), round('b1', 'm2', 'u2', 'Caio', 'enviado', 3000, 10)],
    )
    expect(tiles()[0]).toHaveAccessibleName('Mesa 2, Caio, novo atendimento')
    await user.click(tiles()[0])
    const card = tableCards()[0]
    expect(within(card).getByTestId('approval')).toHaveTextContent('Mesa 2')
    expect(within(card).getByTestId('approval')).toHaveTextContent('Caio')
    expect(within(card).getByRole('button', { name: 'Aprovar' })).toBeVisible()
  })

  it('flags two phones that typed the same name', async () => {
    await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'João', 'preparo', 1000, 0), round('a2', 'm1', 'u2', 'JOÃO', 'preparo', 1000, 3)], 1)
    expect(screen.getAllByRole('region').filter((region) => region.classList.contains('mesa-guest'))).toHaveLength(1)
    expect(screen.getByText('2 celulares com este nome')).toBeVisible()
  })

  it('does not list closed tables or ended rounds', async () => {
    await openOrders(
      [tab('m1', 1), tab('m2', 2, { state: 'fechado' })],
      [round('a1', 'm1', 'u1', 'Ana', 'recusado', 1000, 0), round('a2', 'm1', 'u1', 'Ana', 'preparo', 2000, 1), round('b1', 'm2', 'u2', 'Bia', 'preparo', 1000, 2)],
      1,
    )
    expect(tiles()).toHaveLength(1)
    expect(tableCards()).toHaveLength(1)
    expect(screen.getAllByRole('region', { name: /Pedido de Ana/ })).toHaveLength(1)
    expect(screen.queryByText('Bia')).not.toBeInTheDocument()
  })
})

describe('admin Pedidos: blinking and editing', () => {
  it('blinks softly until the order is accepted, and blinks again for an addition', async () => {
    const user = await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Ana', 'enviado', 3000, 0)])
    const mesa1 = () => screen.getByTestId('tile-m1')
    expect(mesa1()).toHaveClass('is-blinking')
    await user.click(mesa1())
    expect(mesa1()).toHaveClass('is-blinking')
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    expect(mesa1()).toHaveClass('is-blinking')
    await act(async () => {
      emit('tableOrders', [round('a1', 'm1', 'u1', 'Ana', 'preparo', 3000, 0)] as never)
    })
    expect(mesa1()).not.toHaveClass('is-blinking')
    await act(async () => {
      emit('tableOrders', [round('a1', 'm1', 'u1', 'Ana', 'preparo', 3000, 0), round('a2', 'm1', 'u1', 'Ana', 'enviado', 1000, 1)] as never)
    })
    expect(mesa1()).toHaveClass('is-blinking')
  })

  it('shows the table number and the guest name on the tile, in a color fixed by the table', async () => {
    await openOrders([tab('m1', 1), tab('m2', 2)], [round('a1', 'm1', 'u1', 'Ana', 'preparo', 3000, 0), round('b1', 'm2', 'u2', 'Caio', 'preparo', 1000, 1)])
    expect(screen.getByTestId('tile-m1')).toHaveTextContent('Ana')
    expect(screen.getByTestId('tile-m2')).toHaveTextContent('Caio')
    const colorOf = (id: string) => (screen.getByTestId(id) as HTMLElement).style.getPropertyValue('--tile')
    expect(colorOf('tile-m1')).not.toBe('')
    expect(colorOf('tile-m1')).not.toBe(colorOf('tile-m2'))
  })

  it('Mesas tab shows only the number and the name on each table, and opens the details on click', async () => {
    const user = await openOrders([tab('m1', 1), tab('m2', 2), tab('m3', 3)], [round('a1', 'm1', 'u1', 'Ana Paula Ferreira', 'preparo', 3000, 0)])
    await seat([1, 'm1'], [3, 'm3'])
    await user.click(await screen.findByRole('button', { name: /^Mesas/ }))
    const mesa1 = screen.getByTestId('table-1')
    expect(mesa1).toHaveTextContent(/^1Ana Paula Ferreira$/)
    expect(within(mesa1).getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByText(/Encerrar atendimento/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Desde/)).not.toBeInTheDocument()
    expect(screen.getByTestId('table-2')).toHaveTextContent(/Livre|Fechada/)
    await user.click(within(mesa1).getByRole('button'))
    expect(screen.getByTestId('table-info')).toHaveTextContent('Aberta desde')
    expect(screen.getByTestId('table-info')).toHaveTextContent('R$ 30,00')
    expect(screen.getByRole('button', { name: 'Pronto' })).toBeVisible()
  })

  it('opens the details as a full-screen panel with a close button', async () => {
    const user = await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Matheus', 'enviado', 14800, 0)], 1)
    const dialog = screen.getByRole('dialog', { name: 'Mesa 1, detalhes' })
    expect(dialog).toHaveClass('drawer__panel--mesa-detail')
    await user.click(within(dialog).getByRole('button', { name: /fechar/i }))
    expect(screen.queryByRole('dialog', { name: 'Mesa 1, detalhes' })).not.toBeInTheDocument()
  })

  it('opens the details of a seated table that has not ordered yet', async () => {
    const user = await openOrders([tab('m5', 5, { ordered: false })], [])
    await seat([5, 'm5'])
    await user.click(await screen.findByRole('button', { name: /^Mesas/ }))
    await user.click(within(screen.getByTestId('table-5')).getByRole('button'))
    expect(screen.getByTestId('table-info')).toHaveTextContent('Pedidos')
    expect(screen.getByRole('button', { name: 'Editar nomes' })).toBeVisible()
  })

  it('the red alarm opens the card of the new atendimento, even from another section', async () => {
    const user = await openOrders(
      [tab('m1', 1), tab('m2', 2, { approved: false })],
      [round('a1', 'm1', 'u1', 'Ana', 'pronto', 2800, 0), round('b1', 'm2', 'u2', 'Caio', 'enviado', 3000, 10)],
    )
    await user.click(await screen.findByRole('button', { name: /^Mesas/ }))
    expect(screen.queryByTestId('approval')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /1 atendimento novo para aprovar/ }))
    expect(within(screen.getByTestId('approval')).getByText('Mesa 2')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Aprovar' })).toBeVisible()
  })

  it('shows the waiting amount as the table total when nothing is accepted yet, not R$ 0,00', async () => {
    await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Matheus', 'enviado', 14800, 0)], 1)
    const total = screen.getByTestId('table-total')
    expect(total).toHaveTextContent('R$ 148,00')
    expect(total.parentElement).toHaveTextContent('R$ 148,00 aguardando aceite')
    expect(total.parentElement).not.toHaveTextContent('R$ 0,00')
  })

  it('lets the admin change an order before it is accepted and saves the new total', async () => {
    const user = await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Ana', 'enviado', 3000, 0)], 1)
    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Mais um Item a1' }))
    expect(screen.getByText('Total do pedido: R$ 60,00')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    await waitFor(() => expect(firebaseMocks.updateDoc).toHaveBeenCalled())
    const [ref, data] = firebaseMocks.updateDoc.mock.calls.at(-1) as [{ path?: string }, Record<string, unknown>]
    expect(String(ref.path ?? ref)).toContain('a1')
    expect(data).toMatchObject({ totalCents: 6000, staffEdited: true })
  })

  it('cancels the order when every item is removed', async () => {
    const user = await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Ana', 'preparo', 3000, 0)], 1)
    await user.click(screen.getByRole('button', { name: 'Editar' }))
    await user.click(screen.getByRole('button', { name: 'Remover Item a1' }))
    await user.click(screen.getByRole('button', { name: 'Cancelar o pedido' }))
    await waitFor(() => expect(firebaseMocks.updateDoc).toHaveBeenCalled())
    expect(firebaseMocks.updateDoc.mock.calls.at(-1)?.[1]).toMatchObject({ status: 'cancelado' })
  })

  it('turns Aceitar into Pronto and Pronto into Concluir, which asks before freeing the table', async () => {
    const user = await openOrders([tab('m1', 1)], [round('a1', 'm1', 'u1', 'Ana', 'enviado', 3000, 0)], 1)
    expect(screen.getByRole('button', { name: 'Aceitar' })).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Pronto' })).toBeNull()
    await act(async () => {
      emit('tableOrders', [round('a1', 'm1', 'u1', 'Ana', 'preparo', 3000, 0)] as never)
    })
    expect(screen.queryByRole('button', { name: 'Aceitar' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Pronto' })).toBeVisible()
    await act(async () => {
      emit('tableOrders', [round('a1', 'm1', 'u1', 'Ana', 'pronto', 3000, 0)] as never)
    })
    expect(screen.queryByRole('button', { name: 'Voltar ao preparo' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
    expect(screen.getByText('Concluir o atendimento e liberar mesa?')).toBeVisible()
  })
})
