import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { writeBatch } from 'firebase/firestore'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { tabMembers } from './mesa/logic'
import { parseTab } from './mesa/shared'
import { activeListeners, emit, emitDoc, firebaseMocks } from './test/mocks'
import { adminProfile, renderApp, signInAs } from './test/render'

vi.mock('./mesa/MesaAdmin', async () => await vi.importActual('./mesa/MesaAdmin'))

const T0 = Date.now()
const TOKEN = 'a'.repeat(32)

async function openPanel() {
  const user = userEvent.setup()
  signInAs(adminProfile)
  renderApp('/admin')
  await screen.findByRole('heading', { name: 'Painel' })
  await waitFor(() => expect(activeListeners('tabs').length).toBeGreaterThan(0))
  await user.click(screen.getByRole('tab', { name: /Mesas/ }))
  await user.click(await screen.findByRole('button', { name: /^Mesas/ }))
  return user
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('admin: card com o atendente', () => {
  it('mostra o atendente no card da mesa e nos detalhes, e o nome do cliente que ele digitou', async () => {
    const user = await openPanel()
    await act(async () => {
      emitDoc('tableConfig/salon', { openTables: 2 })
      emit('tabs', [{ id: 'm1', hostUid: 'staff-1', table: 1, state: 'mesa', openedAt: T0, seatedAt: T0, ordered: false, clientName: 'Marcos', attendant: 'Carlos' }] as never)
      emit('tables', [{ id: '1', number: 1, tabId: 'm1' }] as never)
    })
    const card = within(await screen.findByTestId('table-1'))
    expect(card.getByText('Marcos')).toBeVisible()
    expect(card.getByText('Atend.: Carlos')).toBeVisible()
    await user.click(card.getByRole('button', { name: /^Mesa 1, Marcos/ }))
    expect(await screen.findByTestId('table-attendant')).toHaveTextContent('Carlos')
  })

  it('não mostra linha de atendente quando o cliente sentou sozinho', async () => {
    await openPanel()
    await act(async () => {
      emitDoc('tableConfig/salon', { openTables: 2 })
      emit('tabs', [{ id: 'm1', hostUid: 'cliente', table: 1, state: 'mesa', openedAt: T0, seatedAt: T0, ordered: true }] as never)
      emit('tables', [{ id: '1', number: 1, tabId: 'm1' }] as never)
      emit('tableOrders', [{ id: 'o1', tabId: 'm1', customerId: 'cliente', customerName: 'Ana', items: [], totalCents: 1000, status: 'preparo', createdAtMs: T0 }] as never)
    })
    expect(within(await screen.findByTestId('table-1')).queryByText(/Atend\./)).toBeNull()
  })
})

describe('admin: funcionários', () => {
  async function openStaffSheet() {
    const user = await openPanel()
    await act(async () => {
      emitDoc('tableConfig/staffAccess', { token: TOKEN })
      emit('staffSessions', [
        { id: 'u1', name: 'Carlos', token: TOKEN, startedAt: T0 },
        { id: 'u2', name: 'Marina', token: TOKEN, startedAt: T0 + 1 },
        { id: 'u3', name: 'Antigo', token: 'b'.repeat(32), startedAt: T0 - 1 },
      ] as never)
    })
    await user.click(screen.getByRole('button', { name: 'Funcionários' }))
    return user
  }

  it('mostra o QR do funcionário e só quem está conectado com o QR atual', async () => {
    await openStaffSheet()
    expect(screen.getByRole('heading', { name: 'Funcionários' })).toBeVisible()
    expect(screen.getByRole('img', { name: 'QR Code do funcionário' })).toBeVisible()
    const sessions = screen.getAllByTestId('staff-session')
    expect(sessions.map((entry) => entry.textContent)).toEqual([expect.stringContaining('Carlos'), expect.stringContaining('Marina')])
    expect(screen.queryByText('Antigo')).toBeNull()
  })

  it('encerra o acesso de um funcionário apagando a sessão dele', async () => {
    const user = await openStaffSheet()
    await user.click(within(screen.getAllByTestId('staff-session')[0]).getByRole('button', { name: 'Encerrar acesso' }))
    await waitFor(() => expect(firebaseMocks.deleteDoc).toHaveBeenCalled())
    expect((firebaseMocks.deleteDoc.mock.calls.at(-1) as [{ path: string }])[0].path).toBe('staffSessions/u1')
  })

  it('encerra o acesso de todos de uma vez', async () => {
    const user = await openStaffSheet()
    await user.click(screen.getByRole('button', { name: 'Encerrar acesso de todos' }))
    await waitFor(() => expect(vi.mocked(writeBatch)).toHaveBeenCalled())
    const batch = vi.mocked(writeBatch).mock.results.at(-1)!.value as { delete: ReturnType<typeof vi.fn>; commit: ReturnType<typeof vi.fn> }
    expect(batch.delete.mock.calls.map(([ref]) => (ref as { path: string }).path)).toEqual(['staffSessions/u1', 'staffSessions/u2'])
    expect(batch.commit).toHaveBeenCalled()
  })

  it('gera um QR novo depois de confirmar, o que derruba os acessos', async () => {
    const user = await openStaffSheet()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await user.click(screen.getByRole('button', { name: 'Gerar novo QR' }))
    await waitFor(() => expect(firebaseMocks.setDoc).toHaveBeenCalled())
    const [ref, data] = firebaseMocks.setDoc.mock.calls.at(-1) as [{ path: string }, { token: string }]
    expect(ref.path).toBe('tableConfig/staffAccess')
    expect(data.token.length).toBeGreaterThanOrEqual(16)
    expect(data.token).not.toBe(TOKEN)
  })

  it('não gera o QR novo se o admin desistir', async () => {
    const user = await openStaffSheet()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await user.click(screen.getByRole('button', { name: 'Gerar novo QR' }))
    expect(firebaseMocks.setDoc).not.toHaveBeenCalled()
  })
})

describe('atendimento sentado pelo funcionário', () => {
  it('guarda o atendente e o nome do cliente, e o nome vale antes de qualquer pedido', () => {
    const tab = parseTab('t1', { hostUid: 'staff-1', table: 3, state: 'mesa', attendant: 'Carlos', clientName: 'Marcos' })
    expect(tab.attendant).toBe('Carlos')
    expect(tab.clientName).toBe('Marcos')
    expect(tabMembers(tab, [], [])).toEqual([{ uid: 'staff-1', name: 'Marcos' }])
  })

  it('um atendimento sem funcionário continua sem atendente nem nome', () => {
    const tab = parseTab('t2', { hostUid: 'cliente', table: 1, state: 'mesa' })
    expect(tab.attendant).toBe('')
    expect(tab.clientName).toBe('')
    expect(tabMembers(tab, [], [])).toEqual([])
  })
})
