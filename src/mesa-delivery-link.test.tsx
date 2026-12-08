import { act, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import viteConfig from '../vite.config.ts?raw'
import readmeText from '../README.md?raw'
import { MesaApp } from './mesa/MesaApp'
import { DELIVERY_URL } from './mesa/logic'
import { clock } from './lib/clock'
import { activeListeners, authState, emitDoc } from './test/mocks'

vi.mock('./mesa/firebase', () => ({ db: {}, auth: {}, authReady: Promise.resolve() }))

const old = () => clock.now() - 31 * 60_000
const session = (tabId: string, startedAt = clock.now()) => ({ name: 'Ana', token: 'tok', startedAt, tabId, joinCode: '' })
const tab = (state: string, extra: Record<string, unknown> = {}) => ({ hostUid: 'u1', table: 1, state, openedAt: clock.now() - 600_000, seatedAt: clock.now() - 590_000, ordered: true, approved: true, ...extra })

async function openAs(sess: Record<string, unknown>, tabData: Record<string, unknown> | null) {
  authState.user = { uid: 'u1' }
  render(<MesaApp />)
  await waitFor(() => expect(activeListeners('tableSessions/u1')).toHaveLength(1))
  await act(async () => {
    emitDoc('tableSessions/u1', sess)
  })
  if (tabData && sess.tabId) {
    await waitFor(() => expect(activeListeners(`tabs/${sess.tabId}`)).toHaveLength(1))
    await act(async () => {
      emitDoc(`tabs/${sess.tabId}`, tabData)
    })
  }
}

function expectDeliveryLink(scope: HTMLElement) {
  expect(scope).toHaveTextContent('Para acessar o App delivery acesse Smash Burger.')
  const link = within(scope).getByRole('link', { name: 'Smash Burger' })
  expect(link).toHaveAttribute('href', DELIVERY_URL)
  expect(link.getAttribute('href')).not.toMatch(/[?&][tm]=/)
}

describe('link to the delivery app', () => {
  it('follows the expired-access message on the plain menu', async () => {
    await openAs(session('', old()), null)
    const notice = await screen.findByText(/Seu acesso de 30 minutos acabou/)
    expect(notice).toHaveTextContent('Para fazer novos pedidos, escaneie de novo o QR Code da mesa.')
    expectDeliveryLink(notice.closest('[role="status"]') as HTMLElement)
  })

  it('follows the expired-access message on the table card', async () => {
    await openAs(session('t1', old()), tab('mesa'))
    const card = await screen.findByRole('region', { name: 'Sua mesa' })
    expect(card).toHaveTextContent('Seu acesso de 30 minutos acabou')
    expectDeliveryLink(card)
  })

  it('is not shown while the phone can still order', async () => {
    await openAs(session('t1'), tab('mesa'))
    const card = await screen.findByRole('region', { name: 'Sua mesa' })
    expect(within(card).queryByRole('link')).not.toBeInTheDocument()
  })

  it.each([
    ['Atendimento encerrado', 'mesa', () => emitDoc('tabs/t1', tab('fechado', { closedAt: clock.now() }))],
    ['Você saiu da fila', 'fila', () => emitDoc('tabs/t1', tab('fechado', { table: 0, closedAt: clock.now() }))],
    ['Você saiu da mesa', 'mesa', () => emitDoc('tableSessions/u1', null)],
  ])('is in the "%s" popup', async (label, state, leave) => {
    await openAs(session('t1'), tab(state, state === 'fila' ? { table: 0 } : {}))
    await act(async () => {
      leave()
    })
    const popup = await screen.findByRole('dialog', { name: label })
    expectDeliveryLink(popup)
  })

  it('is the public Pages address of this repo, with no scan parameters', () => {
    const base = /base:\s*'([^']+)'/.exec(viteConfig)?.[1]
    const readme = /https:\/\/[a-z0-9-]+\.github\.io\/[a-z0-9-]+\//.exec(readmeText)?.[0]
    expect(base).toBe('/smashburguerafogados-app/')
    expect(DELIVERY_URL).toBe(readme)
    expect(new URL(DELIVERY_URL).pathname).toBe(base)
    expect(new URL(DELIVERY_URL).search).toBe('')
    expect(new URL(DELIVERY_URL).hostname).toBe('smashburguerafogados-ops.github.io')
  })
})
