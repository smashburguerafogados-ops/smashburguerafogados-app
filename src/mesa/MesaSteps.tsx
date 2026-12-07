import { useState, type FormEvent } from 'react'

type NameStepProps = {
  initial: string
  busy: boolean
  error: string
  onSubmit: (name: string) => void
}

/** First screen after the scan: who is ordering. No login, only a name. */
export function NameStep({ initial, busy, error, onSubmit }: NameStepProps) {
  const [name, setName] = useState(initial)
  const clean = name.trim()

  function submit(event: FormEvent) {
    event.preventDefault()
    if (clean && !busy) onSubmit(clean)
  }

  return (
    <form className="mesa-step" onSubmit={submit} aria-labelledby="mesa-name-title">
      <p className="eyebrow">Pedido na mesa</p>
      <h1 id="mesa-name-title">Bem-vindo ao Smash Burger</h1>
      <p className="muted">Diga seu nome para a gente chamar você na mesa.</p>
      <label className="field">
        <span>Seu nome</span>
        <input
          autoFocus
          autoComplete="given-name"
          maxLength={40}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ex.: Ana"
        />
      </label>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn" disabled={!clean || busy}>
        {busy ? 'Entrando...' : 'Continuar'}
      </button>
    </form>
  )
}

type ChoiceStepProps = {
  name: string
  hasFreeTable: boolean
  busy: boolean
  error: string
  onTake: () => void
  onJoin: () => void
  onBrowse: () => void
}

/** Asks whether to take a table. With no free table, the same button puts the group in the queue. */
export function ChoiceStep({ name, hasFreeTable, busy, error, onTake, onJoin, onBrowse }: ChoiceStepProps) {
  return (
    <section className="mesa-step" aria-labelledby="mesa-choice-title">
      <p className="eyebrow">Olá, {name}</p>
      <h1 id="mesa-choice-title">Quer pegar uma mesa para fazer pedido?</h1>
      {hasFreeTable ? (
        <p className="muted">Vamos separar a próxima mesa livre para você.</p>
      ) : (
        <p className="mesa-note" role="status">
          Todas as mesas estão ocupadas agora. Você pode pedir e fica na fila de espera. A fila anda sozinha, por ordem
          de chegada, quando uma mesa liberar.
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn" disabled={busy} onClick={onTake}>
        {busy ? 'Aguarde...' : hasFreeTable ? 'Pegar uma mesa' : 'Entrar na fila de espera'}
      </button>
      <button type="button" className="btn btn--ghost" disabled={busy} onClick={onJoin}>
        Entrar na mesa de alguém
      </button>
      <button type="button" className="text-btn" onClick={onBrowse}>
        Agora não, só ver o cardápio
      </button>
    </section>
  )
}

type JoinStepProps = {
  busy: boolean
  error: string
  onSubmit: (table: number, code: string) => void
  onBack: () => void
}

/** Others at the table type its number and the code the host sees. */
export function JoinStep({ busy, error, onSubmit, onBack }: JoinStepProps) {
  const [table, setTable] = useState('')
  const [code, setCode] = useState('')
  const number = Number(table)
  const ready = Number.isInteger(number) && number > 0 && /^\d{4}$/.test(code)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !busy) onSubmit(number, code)
  }

  return (
    <form className="mesa-step" onSubmit={submit} aria-labelledby="mesa-join-title">
      <p className="eyebrow">Mesa compartilhada</p>
      <h1 id="mesa-join-title">Entrar na mesa</h1>
      <p className="muted">Peça o número da mesa e o código de 4 dígitos para quem pegou a mesa. A conta é uma só.</p>
      <label className="field">
        <span>Número da mesa</span>
        <input inputMode="numeric" value={table} onChange={(event) => setTable(event.target.value.replace(/\D/g, '').slice(0, 2))} />
      </label>
      <label className="field">
        <span>Código</span>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 4))}
        />
      </label>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn" disabled={!ready || busy}>
        {busy ? 'Entrando...' : 'Entrar na mesa'}
      </button>
      <button type="button" className="btn btn--ghost" onClick={onBack}>
        Voltar
      </button>
    </form>
  )
}

/** Opened without a fresh scan and without an atendimento: menu only. */
export function ScanNotice({ expired }: { expired: boolean }) {
  return (
    <p className="mesa-banner" role="status">
      {expired
        ? 'Seu acesso de 30 minutos acabou. Para fazer novos pedidos, escaneie de novo o QR Code do salão.'
        : 'Para fazer pedidos, escaneie o QR Code do salão.'}
    </p>
  )
}
