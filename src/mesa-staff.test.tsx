import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MesaStaff } from './mesa/MesaStaff'
import * as staff from './mesa/staffData'
import { activeListeners, authState, emit, emitDoc, firebaseMocks } from './test/mocks'
import { emitSeedCatalog } from './test/render'

vi.mock('./mesa/firebase', () => ({ auth: {}, authReady: Promise.resolve(), db: {} }))
vi.mock('./mesa/staffData', async () => {
  const actual = await vi.importActual<typeof import('./mesa/staffData')>('./mesa/staffData')
  return {
    ...actual,
    startStaffSession: vi.fn(async () => undefined),
    leaveStaffSession: vi.fn(async () => undefined),
    seatClient: vi.fn(async () => 'tab-new'),
    placeStaffOrder: vi.fn(async () => undefined),
    staffCancelOrder: vi.fn(async () => undefined),
    staffEditOrder: vi.fn(async () => undefined),
    staffCloseTab: vi.fn(async () => undefined),
  }
})

const UID = 'staff-1'
const T0 = Date.now()
const tab = (id: string, table: number, extra: Record<string, unknown> = {}) => ({
  id,
  hostUid: UID,
  table,
  state: 'mesa',
  openedAt: T0,
  seatedAt: T0,
  ordered: true,
  clientName: 'Marcos',
  attendant: 'Carlos',
  ...extra,
})
const round = (id: string, tabId: string, status: string, priceCents: number, extra: Record<string, unknown> = {}) => ({
  id,
  tabId,
  customerId: UID,
  customerName: 'Marcos',
  items: [{ productId: 'smash-casa', name: 'Smash da casa', priceCents, qty: 1, note: '' }],
  totalCents: priceCents,
  status,
  createdAtMs: T0,
  ...extra,
})

function enter(url = '/atendente') {
  window.history.pushState({}, '', url)
  authState.user = { uid: UID }
  return render(<MesaStaff />)
}

/** The phone has no staff session yet: the server answers that the document does not exist. */
async function withoutSession() {
  await waitFor(() => expect(activeListeners(`staffSessions/${UID}`).length).toBeGreaterThan(0))
  await act(async () => {
    emitDoc(`staffSessions/${UID}`, null)
  })
}

/** The employee is in: session, salon with 3 open tables, and what the test puts on them. */
async function work(tabs: Array<Record<string, unknown>> = [], orders: Array<Record<string, unknown>> = [], slots: Array<[number, string]> = []) {
  const user = userEvent.setup()
  enter()
  await waitFor(() => expect(activeListeners(`staffSessions/${UID}`).length).toBeGreaterThan(0))
  await act(async () => {
    emitDoc(`staffSessions/${UID}`, { name: 'Carlos', token: 'tok', startedAt: T0 })
  })
  await waitFor(() => expect(activeListeners('tabs').length).toBeGreaterThan(0))
  await act(async () => {
    emitDoc('tableConfig/salon', { openTables: 3 })
    emit('tables', slots.map(([number, tabId]) => ({ id: String(number), number, tabId })) as never)
    emit('tabs', tabs as never)
    emit('tableOrders', orders as never)
    emit('tabCodes', [{ id: 'tab-1', code: '4821' }] as never)
    emitSeedCatalog()
  })
  return user
}

beforeEach(() => {
  vi.mocked(staff.seatClient).mockClear()
  vi.mocked(staff.placeStaffOrder).mockClear()
  vi.mocked(staff.staffCancelOrder).mockClear()
  vi.mocked(staff.staffCloseTab).mockClear()
  vi.mocked(staff.startStaffSession).mockClear()
})

describe('funcionário: entrada pelo QR', () => {
  it('sem QR nem sessão, pede para escanear o QR do funcionário', async () => {
    enter()
    await withoutSession()
    expect(await screen.findByRole('heading', { name: 'Escaneie o QR do funcionário' })).toBeVisible()
    expect(screen.queryByText(/Olá,/)).toBeNull()
  })

  it('ao escanear pede o nome e entra com o token do QR, tirando o token do endereço', async () => {
    const user = userEvent.setup()
    enter('/atendente?s=token-do-qr')
    expect(window.location.search).toBe('')
    await withoutSession()
    await user.type(await screen.findByLabelText('Seu nome'), 'Carlos')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(staff.startStaffSession).toHaveBeenCalledWith(UID, 'Carlos', 'token-do-qr')
    await act(async () => {
      emitDoc(`staffSessions/${UID}`, { name: 'Carlos', token: 'token-do-qr', startedAt: T0 })
    })
    expect(await screen.findByRole('heading', { name: 'Olá, Carlos' })).toBeVisible()
  })

  it('mostra que o acesso foi encerrado quando o administrador apaga a sessão', async () => {
    await work()
    expect(screen.getByRole('heading', { name: 'Olá, Carlos' })).toBeVisible()
    await act(async () => {
      emitDoc(`staffSessions/${UID}`, null)
    })
    expect(await screen.findByRole('heading', { name: 'Acesso encerrado' })).toBeVisible()
    expect(screen.getByText(/Escaneie o QR do funcionário de novo/)).toBeVisible()
  })

  it('mostra que o acesso foi encerrado quando o QR muda e as leituras passam a falhar', async () => {
    await work()
    await act(async () => {
      activeListeners('tabs')[0].error?.(new Error('permission-denied'))
    })
    expect(await screen.findByRole('heading', { name: 'Acesso encerrado' })).toBeVisible()
  })
})

describe('funcionário: mesas', () => {
  it('mostra as mesas como o admin: número, nome e atendente; mesa livre convida a sentar', async () => {
    await work([tab('tab-1', 1)], [], [[1, 'tab-1']])
    const occupied = within(screen.getByTestId('table-1'))
    expect(occupied.getByText('Marcos')).toBeVisible()
    expect(occupied.getByText('Atend.: Carlos')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Mesa 2, livre, sentar cliente' })).toBeVisible()
  })

  it('senta o cliente numa mesa livre e abre o cardápio dele', async () => {
    const user = await work([tab('tab-1', 1)], [], [[1, 'tab-1']])
    await user.click(screen.getByRole('button', { name: 'Mesa 2, livre, sentar cliente' }))
    await user.type(screen.getByLabelText('Nome'), 'Luísa')
    await user.click(screen.getByRole('button', { name: 'Sentar e abrir o cardápio' }))
    expect(staff.seatClient).toHaveBeenCalledWith(expect.objectContaining({ uid: UID, name: 'Carlos' }), 'Luísa', 2)
    await act(async () => {
      emit('tabs', [tab('tab-1', 1), tab('tab-new', 2, { clientName: 'Luísa', ordered: false })] as never)
    })
    expect(await screen.findByRole('heading', { name: 'Cardápio · Luísa' })).toBeVisible()
  })

  it('envia os itens escolhidos como um pedido do cliente', async () => {
    const user = await work([tab('tab-1', 1, { ordered: false })], [], [[1, 'tab-1']])
    await user.click(screen.getByRole('button', { name: /^Mesa 1, Marcos/ }))
    await user.click(screen.getByRole('button', { name: 'Adicionar itens' }))
    expect(screen.getByRole('button', { name: 'Escolha os itens' })).toBeDisabled()
    const plus = (await screen.findAllByRole('button', { name: /^Mais um / }))[0]
    await user.click(plus)
    await user.click(plus)
    await user.click(screen.getByRole('button', { name: /^Enviar pedido \(2 itens/ }))
    await waitFor(() => expect(staff.placeStaffOrder).toHaveBeenCalled())
    const [who, sent, lines] = vi.mocked(staff.placeStaffOrder).mock.calls[0]
    expect(who).toMatchObject({ uid: UID, name: 'Carlos' })
    expect(sent.id).toBe('tab-1')
    expect(lines).toHaveLength(1)
    expect(lines[0].qty).toBe(2)
  })
})

describe('funcionário: detalhes da mesa', () => {
  async function details(orders: Array<Record<string, unknown>>) {
    const user = await work([tab('tab-1', 1)], orders, [[1, 'tab-1']])
    await user.click(screen.getByRole('button', { name: /^Mesa 1, Marcos/ }))
    return user
  }

  it('mostra atendente, código da mesa, pedidos e o total com o que aguarda aceite', async () => {
    await details([round('a1', 'tab-1', 'preparo', 5600), round('a2', 'tab-1', 'enviado', 2200)])
    expect(screen.getByRole('heading', { name: /Mesa 1 · Marcos/ })).toBeVisible()
    const info = within(screen.getByTestId('staff-table-info'))
    expect(info.getByText('Carlos')).toBeVisible()
    expect(screen.getByTestId('staff-table-code')).toHaveTextContent('4821')
    expect(screen.getAllByTestId('staff-order')).toHaveLength(2)
    expect(screen.getByTestId('staff-total')).toHaveTextContent('R$ 78,00')
  })

  it('não tem botão de aceitar nem de pronto: isso é do admin', async () => {
    await details([round('a1', 'tab-1', 'enviado', 2200)])
    expect(screen.queryByRole('button', { name: 'Aceitar' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Pronto' })).toBeNull()
  })

  it('cancela um pedido depois de confirmar', async () => {
    const user = await details([round('a1', 'tab-1', 'preparo', 2200)])
    await user.click(screen.getByRole('button', { name: 'Cancelar pedido' }))
    expect(staff.staffCancelOrder).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('staff-confirm-yes'))
    await waitFor(() => expect(staff.staffCancelOrder).toHaveBeenCalledWith('a1'))
  })

  it('pede a conta e o botão passa a mostrar que já foi pedida', async () => {
    const user = await details([round('a1', 'tab-1', 'preparo', 2200)])
    await user.click(screen.getByRole('button', { name: 'Pedir a conta' }))
    await user.click(screen.getByTestId('staff-confirm-yes'))
    await waitFor(() => expect(firebaseMocks.updateDoc).toHaveBeenCalled())
    const [ref, data] = firebaseMocks.updateDoc.mock.calls.at(-1) as [{ path: string }, Record<string, unknown>]
    expect(ref.path).toBe('tabs/tab-1')
    expect(data).toMatchObject({ billRequested: true, billAck: false })
  })

  it('recebe a conta: exige a forma de pagamento, lança o total aceito e libera a mesa', async () => {
    const user = await details([round('a1', 'tab-1', 'pronto', 5600), round('a2', 'tab-1', 'cancelado', 900)])
    await user.click(screen.getByRole('button', { name: 'Receber e fechar conta' }))
    expect(screen.getByTestId('staff-close-total')).toHaveTextContent('R$ 56,00')
    expect(screen.queryByRole('radio', { name: 'Cortesia' })).toBeNull()
    expect(screen.queryByRole('radio', { name: 'Não pago' })).toBeNull()
    const confirm = screen.getByRole('button', { name: 'Confirmar pagamento e liberar mesa' })
    expect(confirm).toBeDisabled()
    await user.click(screen.getByRole('radio', { name: 'Pix' }))
    await user.click(confirm)
    await waitFor(() => expect(staff.staffCloseTab).toHaveBeenCalled())
    const [closed, , total, paidWith, names] = vi.mocked(staff.staffCloseTab).mock.calls[0]
    expect(closed.id).toBe('tab-1')
    expect(total).toBe(5600)
    expect(paidWith).toBe('pix')
    expect(names).toEqual(['Marcos'])
  })

  it('não deixa fechar a conta enquanto há pedido que o admin ainda não aceitou', async () => {
    const user = await details([round('a1', 'tab-1', 'pronto', 5600), round('a2', 'tab-1', 'enviado', 2200)])
    await user.click(screen.getByRole('button', { name: 'Receber e fechar conta' }))
    expect(screen.getByText(/1 pedido novo que o admin ainda não aceitou/)).toBeVisible()
    await user.click(screen.getByRole('radio', { name: 'Dinheiro' }))
    expect(screen.getByRole('button', { name: 'Confirmar pagamento e liberar mesa' })).toBeDisabled()
  })
})
