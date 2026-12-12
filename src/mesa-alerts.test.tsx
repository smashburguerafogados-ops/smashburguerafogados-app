import { act, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ALARM_EVERY_MS, useAlarm } from './mesa/alerts'
import { QrSheet } from './mesa/QrSheet'

const oscillators = vi.fn()
const release = vi.fn(() => Promise.resolve())

class FakeAudio {
  state = 'running'
  currentTime = 0
  destination = {}
  resume = () => Promise.resolve()
  close = () => Promise.resolve()
  createOscillator = () => {
    oscillators()
    return { type: '', frequency: { value: 0 }, connect: (n: unknown) => n, start: () => undefined, stop: () => undefined }
  }
  createGain = () => ({
    gain: { setValueAtTime: () => undefined, exponentialRampToValueAtTime: () => undefined },
    connect: (n: unknown) => n,
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  oscillators.mockClear()
  release.mockClear()
  vi.stubGlobal('AudioContext', FakeAudio)
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: () => Promise.resolve({ release }) } })
  Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vi.fn() })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('alertas do painel da mesa', () => {
  it('só toca depois de ativar, para ao desativar e volta ao ativar de novo', async () => {
    const { result } = renderHook(() => useAlarm('1 pedido novo'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALARM_EVERY_MS)
    })
    expect(oscillators).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.enable()
    })
    expect(result.current.enabled).toBe(true)
    expect(result.current.awake).toBe(true)
    expect(oscillators).toHaveBeenCalledTimes(3)

    oscillators.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALARM_EVERY_MS)
    })
    expect(oscillators).toHaveBeenCalledTimes(3)

    await act(async () => {
      await result.current.disable()
    })
    expect(result.current.enabled).toBe(false)
    expect(result.current.awake).toBe(false)
    expect(release).toHaveBeenCalledOnce()
    oscillators.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALARM_EVERY_MS * 2)
    })
    expect(oscillators).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.enable()
    })
    expect(result.current.enabled).toBe(true)
    expect(oscillators).toHaveBeenCalled()
  })

  it('fica em silêncio quando não há nada pendente', async () => {
    const { result } = renderHook(() => useAlarm(''))
    await act(async () => {
      await result.current.enable()
    })
    oscillators.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ALARM_EVERY_MS * 3)
    })
    expect(oscillators).not.toHaveBeenCalled()
  })
})

describe('folha de QR Codes', () => {
  it('tem só Gerar QrCodes e a seta de voltar, sem imprimir, copiar nem texto de ajuda', async () => {
    vi.useRealTimers()
    const onClose = vi.fn()
    render(<QrSheet token="abc" openTables={2} origin="https://x.test" busy={false} onNewToken={() => undefined} onClose={onClose} />)
    expect(screen.getByRole('button', { name: 'Gerar QrCodes' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Imprimir/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Copiar/ })).toBeNull()
    expect(screen.queryByText(/Imprima e cole/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Voltar ao painel' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.getAllByTestId('qr-card')).toHaveLength(3)
  })
})
