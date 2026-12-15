import { QrImage } from './QrSheet'
import { staffUrl } from './logic'
import type { StaffSessionRow } from './adminData'

type StaffAccessSheetProps = {
  token: string
  sessions: StaffSessionRow[]
  origin: string
  busy: boolean
  onNewToken: () => void
  onEnd: (uid: string) => void
  onEndAll: () => void
  onClose: () => void
}

/**
 * The admin's side of the employees' access: one QR that any number of employees scan, who is in now,
 * and the way to end one or all. An ended employee scans again and types the name again.
 */
export function StaffAccessSheet({ token, sessions, origin, busy, onNewToken, onEnd, onEndAll, onClose }: StaffAccessSheetProps) {
  const live = sessions.filter((session) => token !== '' && session.token === token)
  return (
    <section className="qr-sheet mesa-staff-access" aria-labelledby="staff-access-title">
      <div className="qr-sheet__head">
        <p className="eyebrow">Salão</p>
        <h2 id="staff-access-title">Funcionários</h2>
        <p className="muted">
          Um QR só para todos. Quem escaneia digita o nome e passa a ver as mesas abertas, sentar clientes, lançar pedidos e receber a conta.
        </p>
        <div className="actions">
          <button
            type="button"
            className={token ? 'btn btn--ghost' : 'btn'}
            disabled={busy}
            onClick={() => {
              if (token && !window.confirm('Gerar um novo QR? Todos os funcionários conectados perdem o acesso e precisam escanear o novo.')) return
              onNewToken()
            }}
          >
            {token ? 'Gerar novo QR' : 'Gerar QR do funcionário'}
          </button>
          <button type="button" className="btn btn--ghost qr-sheet__back" aria-label="Voltar ao painel" onClick={onClose}>
            <span aria-hidden="true">←</span>
          </button>
        </div>
      </div>
      {token && (
        <>
          <div className="qr-card mesa-staff-access__qr" data-testid="staff-qr">
            <strong className="qr-card__title">QR do funcionário</strong>
            <QrImage text={staffUrl(origin, token)} label="QR Code do funcionário" />
            <span className="qr-card__hint">Guarde no caixa. Quem tem este QR entra como funcionário.</span>
          </div>
          <h3>Conectados agora</h3>
          {live.length === 0 ? (
            <p className="muted">Nenhum funcionário conectado.</p>
          ) : (
            <ul className="mesa-staff-access__list">
              {live.map((session) => (
                <li key={session.uid} data-testid="staff-session">
                  <strong>{session.name}</strong>
                  <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => onEnd(session.uid)}>
                    Encerrar acesso
                  </button>
                </li>
              ))}
            </ul>
          )}
          {live.length > 1 && (
            <button type="button" className="btn btn--ghost" disabled={busy} onClick={onEndAll}>
              Encerrar acesso de todos
            </button>
          )}
          <p className="muted">Quem tem o acesso encerrado precisa escanear o QR de novo e digitar o nome.</p>
        </>
      )}
    </section>
  )
}
