import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { activeListeners, emit } from './test/mocks'
import { adminProfile, makeOrder, renderApp, signInAs } from './test/render'

vi.mock('./mesa/MesaAdmin', async () => await vi.importActual('./mesa/MesaAdmin'))

async function openDesk() {
  signInAs(adminProfile)
  renderApp('/admin')
  await screen.findByRole('heading', { name: 'Painel' })
  await waitFor(() => expect(activeListeners('tableConfig/salon')).toHaveLength(1))
}

describe('unified admin desk', () => {
  it('opens on delivery, with a Delivery | Mesas selector and the table side already listening', async () => {
    await openDesk()
    const selector = screen.getByRole('tablist', { name: 'Pedidos' })
    expect(within(selector).getByRole('tab', { name: 'Delivery' })).toHaveAttribute('aria-selected', 'true')
    expect(within(selector).getByRole('tab', { name: 'Mesas' })).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByRole('searchbox', { name: 'Buscar pedido' })).toBeVisible()
    expect(screen.queryByRole('navigation', { name: 'Seções' })).not.toBeInTheDocument()
    expect(activeListeners('tabs').length).toBeGreaterThan(0)
    expect(activeListeners('orders')).toHaveLength(1)
  })

  it('switches to the table view and back without dropping either side', async () => {
    const user = userEvent.setup()
    await openDesk()
    await user.click(screen.getByRole('tab', { name: 'Mesas' }))
    expect(await screen.findByRole('navigation', { name: 'Seções' })).toBeVisible()
    expect(screen.getByRole('searchbox', { name: 'Buscar pedido', hidden: true })).not.toBeVisible()
    expect(screen.getByRole('button', { name: 'QR do salão' })).toBeVisible()
    expect(activeListeners('orders')).toHaveLength(1)

    await user.click(screen.getByRole('tab', { name: 'Delivery' }))
    expect(screen.getByRole('searchbox', { name: 'Buscar pedido' })).toBeVisible()
    expect(screen.getByRole('navigation', { name: 'Seções', hidden: true })).not.toBeVisible()
    expect(screen.queryByRole('button', { name: 'QR do salão' })).not.toBeInTheDocument()
    expect(activeListeners('orders')).toHaveLength(1)
  })

  it('counts new delivery orders on Delivery and table calls on Mesas, and shows the alarm on both views', async () => {
    const user = userEvent.setup()
    await openDesk()
    await act(async () => {
      emit('orders', [makeOrder({ id: 'pedido-00001', status: 'novo' }), makeOrder({ id: 'pedido-00002', status: 'novo' })])
      emit('tableCalls', [{ id: 'u1', table: 4, name: 'Ana', reason: 'atendente' }])
    })
    expect(screen.getByRole('tab', { name: 'Delivery 2' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Mesas 1' })).toBeInTheDocument()
    expect(screen.getByText('1 chamado')).toBeVisible()
    expect(screen.getByRole('list', { name: 'Chamados' })).toBeVisible()

    await user.click(screen.getByRole('tab', { name: 'Mesas 1' }))
    expect(screen.getByText('1 chamado')).toBeVisible()
    await user.click(screen.getByRole('tab', { name: 'Delivery 2' }))
    expect(screen.getByRole('list', { name: 'Chamados' })).toBeVisible()
  })

  it('does not ring for new delivery orders: only table items feed the alarm text', async () => {
    await openDesk()
    await act(async () => {
      emit('orders', [makeOrder({ id: 'pedido-00001', status: 'novo' })])
    })
    expect(screen.queryByText(/pedido novo/)).not.toBeInTheDocument()
    expect(screen.queryByText(/chamado/)).not.toBeInTheDocument()
  })
})

describe('desk tabs blink on activity in the other view', () => {
  it('blinks Mesas while you are on Delivery and Delivery while you are on Mesas, and stops once you open it', async () => {
    const user = userEvent.setup()
    await openDesk()
    await act(async () => {
      emit('orders', [makeOrder({ id: 'pedido-00001', status: 'novo' })])
      emit('tableCalls', [{ id: 'u1', table: 4, name: 'Ana', reason: 'atendente' }])
    })
    expect(screen.getByRole('tab', { name: 'Mesas 1' })).toHaveClass('is-blinking')
    expect(screen.getByRole('tab', { name: 'Delivery 1' })).not.toHaveClass('is-blinking')

    await user.click(screen.getByRole('tab', { name: 'Mesas 1' }))
    expect(screen.getByRole('tab', { name: 'Mesas 1' })).not.toHaveClass('is-blinking')
    expect(screen.getByRole('tab', { name: 'Delivery 1' })).toHaveClass('is-blinking')
  })
})
