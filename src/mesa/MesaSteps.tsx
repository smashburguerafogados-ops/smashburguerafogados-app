import { useState, type FormEvent } from 'react'
import { DELIVERY_URL } from './logic'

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

type FreeTableStepProps = {
  name: string
  table: number
  fromQueue: boolean
  busy: boolean
  error: string
  onTake: () => void
  onJoin: () => void
  onBrowse: () => void
}

/** The QR of a free table: it goes to whoever scanned it, ahead of the queue. */
export function FreeTableStep({ name, table, fromQueue, busy, error, onTake, onJoin, onBrowse }: FreeTableStepProps) {
  return (
    <section className="mesa-step" aria-labelledby="mesa-free-title">
      <p className="eyebrow">Olá, {name}</p>
      <h1 id="mesa-free-title">A Mesa {table} está livre</h1>
      <p className="muted">
        {fromQueue
          ? 'Vocês estavam na fila. Sentem aqui e os pedidos de vocês vêm junto.'
          : 'Pegue a mesa para fazer pedidos. Quem chegar com você entra com o código da mesa.'}
      </p>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="btn" disabled={busy} onClick={onTake}>
        {busy ? 'Aguarde...' : fromQueue ? `Sentar na Mesa ${table}` : `Pegar a Mesa ${table}`}
      </button>
      {!fromQueue && (
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={onJoin}>
          Entrar na mesa de alguém
        </button>
      )}
      <button type="button" className="text-btn" onClick={onBrowse}>
        Agora não, só ver o cardápio
      </button>
    </section>
  )
}

type TakenTableStepProps = {
  name: string
  table: number
  closed: boolean
  called: boolean
  busy: boolean
  error: string
  onJoinName: () => void
  onJoin: () => void
  onCall: () => void
  onBrowse: () => void
}

/** The QR of a table someone else holds (or one not open now): join with their code or call the staff. */
export function TakenTableStep({
  name,
  table,
  closed,
  called,
  busy,
  error,
  onJoinName,
  onJoin,
  onCall,
  onBrowse,
}: TakenTableStepProps) {
  return (
    <section className="mesa-step" aria-labelledby="mesa-taken-title">
      <p className="eyebrow">Olá, {name}</p>
      <h1 id="mesa-taken-title">{closed ? `A Mesa ${table} não está aberta agora` : `A Mesa ${table} está ocupada`}</h1>
      <p className="muted">
        {closed
          ? 'Chame o atendente para indicar uma mesa.'
          : 'Se você está com quem pegou a mesa, entre na conta deles pelo nome do primeiro cliente. Se não, chame o atendente.'}
      </p>
      {called && (
        <p className="mesa-note" role="status">
          Atendente chamado. Já vamos até você.
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!closed && (
        <button type="button" className="btn" disabled={busy} onClick={onJoinName}>
          Entrar na Mesa {table}
        </button>
      )}
      {!closed && (
        <button type="button" className="text-btn" disabled={busy} onClick={onJoin}>
          {`Tenho o código da Mesa ${table}`}
        </button>
      )}
      {!called && (
        <button type="button" className={closed ? 'btn' : 'btn btn--ghost'} disabled={busy} onClick={onCall}>
          {busy ? 'Chamando...' : 'Chamar o atendente'}
        </button>
      )}
      <button type="button" className="text-btn" onClick={onBrowse}>
        Só ver o cardápio
      </button>
    </section>
  )
}

type JoinNameStepProps = {
  table: number
  busy: boolean
  error: string
  onSubmit: (masterName: string) => void
  onUseCode: () => void
  onBack: () => void
}

/**
 * A second person at an occupied table types the name of the first client. Accents and capitals do not
 * matter. The app never shows that name; the rules compare it.
 */
export function JoinNameStep({ table, busy, error, onSubmit, onUseCode, onBack }: JoinNameStepProps) {
  const [name, setName] = useState('')
  const ready = name.trim().length > 0

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !busy) onSubmit(name)
  }

  return (
    <form className="mesa-step" onSubmit={submit} aria-labelledby="mesa-joinname-title">
      <p className="eyebrow">Mesa compartilhada</p>
      <h1 id="mesa-joinname-title">Entrar na Mesa {table}</h1>
      <p className="muted">
        Digite o nome do primeiro cliente que entrou na mesa, igual ao dele. Se não souber, peça o código da mesa ao garçom. A conta é uma só.
      </p>
      <label className="field">
        <span>Nome do cliente da mesa</span>
        <input autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn" disabled={!ready || busy}>
        {busy ? 'Entrando...' : 'Entrar na mesa'}
      </button>
      <button type="button" className="text-btn" disabled={busy} onClick={onUseCode}>
        Tenho o código da mesa
      </button>
      <button type="button" className="btn btn--ghost" onClick={onBack}>
        Voltar
      </button>
    </form>
  )
}

type JoinStepProps = {
  table?: number
  busy: boolean
  error: string
  onSubmit: (table: number, code: string) => void
  onBack: () => void
}

/** Others at the table type its number and the code the host sees. */
export function JoinStep({ table: scanned, busy, error, onSubmit, onBack }: JoinStepProps) {
  const [table, setTable] = useState(scanned ? String(scanned) : '')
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
      <p className="muted">
        {scanned
          ? `Peça para quem pegou a Mesa ${scanned} o código de 4 dígitos. A conta é uma só.`
          : 'Peça o número da mesa e o código de 4 dígitos para quem pegou a mesa. A conta é uma só.'}
      </p>
      {!scanned && (
        <label className="field">
          <span>Número da mesa</span>
          <input inputMode="numeric" value={table} onChange={(event) => setTable(event.target.value.replace(/\D/g, '').slice(0, 2))} />
        </label>
      )}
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

/** Way out to the delivery app for phones that can no longer order at the table. */
export function DeliveryLink() {
  return (
    <p className="mesa-delivery">
      Para acessar o App delivery acesse <a href={DELIVERY_URL}>Smash Burger</a>.
    </p>
  )
}

/** Opened without a fresh scan and without an atendimento: menu only. */
export function ScanNotice({ expired, changed }: { expired: boolean; changed: boolean }) {
  return (
    <div className="mesa-banner" role="status">
      <p>
        {changed
          ? 'O QR Code foi trocado. Escaneie o QR Code novo da mesa para fazer pedidos.'
          : expired
            ? 'Seu acesso de 30 minutos acabou. Para fazer novos pedidos, escaneie de novo o QR Code da mesa.'
            : 'Para fazer pedidos, escaneie o QR Code da mesa.'}
      </p>
      {(changed || expired) && <DeliveryLink />}
    </div>
  )
}
