import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { MesaApp } from './mesa/MesaApp'
import { closedNotice, currentTabId, rememberLeftTab, takenOut, readLeftTabs, EXIT_NOTICE_MS } from './mesa/exit'
import { readTableCart, saveTableCart } from './mesa/cart'
import { activeListeners, authState, emitDoc, firebaseMocks } from './test/mocks'

vi.mock('./mesa/firebase', () => ({ db: {}, auth: {}, authReady: Promise.resolve() }))

const NOW = Date.now()
const LINE = { key: 'smash', productId: 'smash', name: 'Smash', image: '', priceCents: 2800, note: '', qty: 1 }
const session = (tabId: string) => ({ name: 'Ana', token: 'tok', startedAt: NOW, tabId, joinCode: '' })
const tab = (state: string, extra: Record<string, unknown> = {}) => ({ hostUid: 'u1', table: 1, state, openedAt: NOW - 600_000, seatedAt: NOW - 590_000, ordered: true, approved: true, ...extra })

async function openAs(tabId: string, tabData: Record<string, unknown> | null) {
  authState.user = { uid: 'u1' }
  saveTableCart([LINE])
  const view = render(<MesaApp />)
  await waitFor(() => expect(activeListeners('tableSessions/u1')).toHaveLength(1))
  await act(async () => {
    emitDoc('tableSessions/u1', session(tabId))
  })
  if (tabData) {
    await waitFor(() => expect(activeListeners(`tabs/${tabId}`)).toHaveLength(1))
    await act(async () => {
      emitDoc(`tabs/${tabId}`, tabData)
    })
  }
  return view
}

const tableCard = () => screen.queryByRole('region', { name: 'Sua mesa' })

describe('leaving the table when the account closes', () => {
  it('announces the end once, clears the table cart, and drops the table card', async () => {
    const user = userEvent.setup()
    await openAs('t1', tab('mesa'))
    await waitFor(() => expect(tableCard()).toBeInTheDocument())
    expect(readTableCart()).toHaveLength(1)

    await act(async () => {
      emitDoc('tabs/t1', tab('fechado', { closedAt: NOW }))
    })
    const popup = await screen.findByRole('dialog', { name: 'Atendimento encerrado' })
    expect(within(popup).getByText(/escaneie o QR Code da mesa/)).toBeVisible()
    expect(tableCard()).not.toBeInTheDocument()
    expect(screen.queryByText('Atendimento encerrado. Obrigado!')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Pedidos e conta/ })).not.toBeInTheDocument()
    expect(readTableCart()).toEqual([])
    expect(readLeftTabs()).toEqual(['t1'])
    expect(firebaseMocks.updateDoc).not.toHaveBeenCalled()

    await user.click(within(popup).getByRole('button', { name: 'Entendi' }))
    expect(screen.queryByRole('dialog', { name: 'Atendimento encerrado' })).not.toBeInTheDocument()
    expect(tableCard()).not.toBeInTheDocument()
  })

  it('does not bring the old table back when the app opens again with the same stale link', async () => {
    const first = await openAs('t1', tab('mesa'))
    await act(async () => {
      emitDoc('tabs/t1', tab('fechado', { closedAt: NOW }))
    })
    await screen.findByRole('dialog', { name: 'Atendimento encerrado' })
    first.unmount()
    await openAs('t1', null)
    await waitFor(() => expect(activeListeners('tableSessions/u1')).toHaveLength(1))
    expect(screen.queryByRole('dialog', { name: 'Atendimento encerrado' })).not.toBeInTheDocument()
    expect(tableCard()).not.toBeInTheDocument()
  })

  it('leaves silently when it opens on an account closed long ago', async () => {
    await openAs('t9', tab('fechado', { closedAt: NOW - EXIT_NOTICE_MS - 60_000 }))
    await waitFor(() => expect(readLeftTabs()).toEqual(['t9']))
    expect(screen.queryByRole('dialog', { name: 'Atendimento encerrado' })).not.toBeInTheDocument()
    expect(tableCard()).not.toBeInTheDocument()
    expect(readTableCart()).toEqual([])
  })

  it('says the attendant took the phone out of the queue, when the atendimento never had a table', async () => {
    await openAs('t1', tab('fila', { table: 0 }))
    await act(async () => {
      emitDoc('tabs/t1', tab('fechado', { table: 0, closedAt: NOW }))
    })
    expect(await screen.findByRole('dialog', { name: 'Você saiu da fila' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'Atendimento encerrado' })).not.toBeInTheDocument()
    expect(readTableCart()).toEqual([])
  })

  it('tells the phone when the attendant takes it off the table', async () => {
    await openAs('t1', tab('mesa'))
    await waitFor(() => expect(tableCard()).toBeInTheDocument())
    await act(async () => {
      emitDoc('tableSessions/u1', null)
    })
    expect(await screen.findByRole('dialog', { name: 'Você saiu da mesa' })).toBeVisible()
    expect(tableCard()).not.toBeInTheDocument()
    expect(readTableCart()).toEqual([])
    expect(readLeftTabs()).toEqual(['t1'])
  })

  it('brings the phone back when the admin reopens the atendimento', async () => {
    await openAs('t1', tab('mesa'))
    await act(async () => {
      emitDoc('tabs/t1', tab('fechado', { closedAt: NOW }))
    })
    await screen.findByRole('dialog', { name: 'Atendimento encerrado' })
    expect(tableCard()).not.toBeInTheDocument()
    await waitFor(() => expect(activeListeners('tabs/t1').length).toBeGreaterThan(0))
    await act(async () => {
      emitDoc('tabs/t1', tab('mesa'))
    })
    await waitFor(() => expect(readLeftTabs()).toEqual([]))
    await act(async () => {
      emitDoc('tabs/t1', tab('mesa'))
    })
    await waitFor(() => expect(tableCard()).toBeInTheDocument())
  })

  it('lets the phone start over on the next scan', async () => {
    await openAs('t1', tab('mesa'))
    await act(async () => {
      emitDoc('tabs/t1', tab('fechado', { closedAt: NOW }))
    })
    await screen.findByRole('dialog', { name: 'Atendimento encerrado' })
    await act(async () => {
      emitDoc('tableSessions/u1', session('t2'))
    })
    await waitFor(() => expect(activeListeners('tabs/t2')).toHaveLength(1))
    await act(async () => {
      emitDoc('tabs/t2', tab('mesa', { table: 2 }))
    })
    await waitFor(() => expect(tableCard()).toBeInTheDocument())
    expect(within(tableCard() as HTMLElement).getByText('Mesa 2')).toBeVisible()
  })
})

describe('exit rules', () => {
  it('ignores a link to an atendimento the phone already left', () => {
    expect(currentTabId({ tabId: 't1' }, [])).toBe('t1')
    expect(currentTabId({ tabId: 't1' }, ['t1'])).toBe('')
    expect(currentTabId(null, ['t1'])).toBe('')
    expect(rememberLeftTab('t1', [])).toEqual(['t1'])
    expect(rememberLeftTab('t1', ['t1'])).toEqual(['t1'])
    expect(rememberLeftTab('', ['t1'])).toEqual(['t1'])
    const many = Array.from({ length: 25 }, (_, i) => `t${i}`).reduce<string[]>((list, id) => rememberLeftTab(id, list), [])
    expect(many).toHaveLength(20)
    expect(many.at(-1)).toBe('t24')
  })

  it('announces the end when it was seen, or just happened, but never for a queue the phone left', () => {
    const base = { seenOpen: false, closedAtMs: null, now: 1_000_000, selfLeft: false }
    expect(closedNotice({ ...base, seenOpen: true })).toBe(true)
    expect(closedNotice({ ...base, closedAtMs: 1_000_000 - 1000 })).toBe(true)
    expect(closedNotice({ ...base, closedAtMs: 1_000_000 - EXIT_NOTICE_MS - 1 })).toBe(false)
    expect(closedNotice(base)).toBe(false)
    expect(closedNotice({ ...base, seenOpen: true, selfLeft: true })).toBe(false)
  })

  it('detects the admin taking the phone out only while it held an atendimento', () => {
    expect(takenOut({ tabId: 't1' }, null, [])).toBe('t1')
    expect(takenOut({ tabId: 't1' }, { tabId: '' }, [])).toBe('')
    expect(takenOut({ tabId: '' }, null, [])).toBe('')
    expect(takenOut(null, null, [])).toBe('')
    expect(takenOut({ tabId: 't1' }, null, ['t1'])).toBe('')
  })
})
