import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { TakenTableStep } from './mesa/MesaSteps'

function setup(over: Partial<Parameters<typeof TakenTableStep>[0]> = {}) {
  const props = {
    name: 'Ana',
    table: 3,
    closed: false,
    called: false,
    busy: false,
    freeTable: null,
    lineFirst: false,
    seating: false,
    error: '',
    onSeat: vi.fn(),
    onJoin: vi.fn(),
    onCall: vi.fn(),
    onBrowse: vi.fn(),
    ...over,
  }
  render(<TakenTableStep {...props} />)
  return props
}

describe('mesa ocupada', () => {
  it('oferece a mesa livre quando existe', async () => {
    const props = setup({ freeTable: 5 })
    await userEvent.click(screen.getByRole('button', { name: 'Sentar na Mesa 5 (livre)' }))
    expect(props.onSeat).toHaveBeenCalledOnce()
  })

  it('não oferece mesa quando não há livre', () => {
    setup()
    expect(screen.queryByRole('button', { name: /Sentar na Mesa/ })).toBeNull()
  })

  it('avisa que a fila vem primeiro quando há mesa livre mas gente esperando', () => {
    setup({ lineFirst: true })
    expect(screen.getByText(/gente na fila antes de você/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sentar na Mesa/ })).toBeNull()
  })
})
