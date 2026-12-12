import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { JoinStep, TakenTableStep } from './mesa/MesaSteps'

function setup(over: Partial<Parameters<typeof TakenTableStep>[0]> = {}) {
  const props = {
    name: 'Ana',
    table: 1,
    closed: false,
    called: false,
    busy: false,
    error: '',
    onJoin: vi.fn(),
    onCall: vi.fn(),
    onBrowse: vi.fn(),
    ...over,
  }
  render(<TakenTableStep {...props} />)
  return props
}

describe('mesa ocupada', () => {
  it('avisa que a mesa escaneada está ocupada e pede o código dela, sem oferecer outra mesa', async () => {
    const props = setup()
    expect(screen.getByRole('heading', { name: 'A Mesa 1 está ocupada' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sentar na Mesa/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Entrar com o código da Mesa 1' }))
    expect(props.onJoin).toHaveBeenCalledOnce()
  })

  it('pede só o código quando o QR de uma mesa foi escaneado', () => {
    render(<JoinStep table={1} busy={false} error="" onSubmit={vi.fn()} onBack={vi.fn()} />)
    expect(screen.queryByLabelText('Número da mesa')).toBeNull()
    expect(screen.getByLabelText('Código')).toBeInTheDocument()
    expect(screen.getByText(/Mesa 1 o código de 4 dígitos/)).toBeInTheDocument()
  })
})
