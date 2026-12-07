import { useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { scanUrl } from './logic'

/** Square SVG of the address, dark modules on white, for screen and paper. */
export function QrImage({ text, label }: { text: string; label: string }) {
  const svg = useMemo(() => {
    const code = qrcode(0, 'M')
    code.addData(text)
    code.make()
    return code.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
  }, [text])
  return <span className="qr-card__code" role="img" aria-label={label} dangerouslySetInnerHTML={{ __html: svg }} />
}

type QrSheetProps = {
  token: string
  openTables: number
  origin: string
  busy: boolean
  onNewToken: () => void
  onClose: () => void
}

/**
 * The sheet to print: one QR per open table, each labelled "Mesa N", plus the
 * entrance QR for whoever has no table yet (next free table or the queue).
 */
export function QrSheet({ token, openTables, origin, busy, onNewToken, onClose }: QrSheetProps) {
  const [copied, setCopied] = useState(false)
  const tables = Array.from({ length: openTables }, (_, index) => index + 1)
  const entrance = token ? scanUrl(origin, token) : ''
  return (
    <section className="qr-sheet" aria-labelledby="qr-sheet-title">
      <div className="qr-sheet__head no-print">
        <p className="eyebrow">Salão</p>
        <h2 id="qr-sheet-title">QR Codes das mesas</h2>
        {token ? (
          <p className="muted">
            Imprima e cole cada QR na sua mesa. Quem escaneia pega a mesa se estiver livre, ou volta para a sua. O QR da
            entrada dá a próxima mesa livre ou a fila.
          </p>
        ) : (
          <p className="muted">Gere o QR Code para imprimir a folha.</p>
        )}
        <div className="actions">
          {token && (
            <button type="button" className="btn" onClick={() => window.print()}>
              Imprimir
            </button>
          )}
          {token && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                void navigator.clipboard?.writeText(entrance).then(() => setCopied(true))
              }}
            >
              {copied ? 'Copiado' : 'Copiar endereço da entrada'}
            </button>
          )}
          <button
            type="button"
            className={token ? 'btn btn--ghost' : 'btn'}
            disabled={busy}
            onClick={() => {
              if (
                token &&
                !window.confirm('Gerar novos QR Codes? Os impressos param de funcionar e quem está no salão precisa escanear o novo.')
              )
                return
              onNewToken()
            }}
          >
            {token ? 'Gerar novos QR Codes' : 'Gerar QR Code'}
          </button>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Voltar ao painel
          </button>
        </div>
        {token && openTables === 0 && <p className="alert">Nenhuma mesa aberta. Abra as mesas na aba Mesas.</p>}
      </div>
      {token && (
        <ul className="qr-sheet__grid">
          {tables.map((number) => (
            <li key={number} className="qr-card" data-testid="qr-card">
              <strong className="qr-card__title">Mesa {number}</strong>
              <QrImage text={scanUrl(origin, token, number)} label={`QR Code da Mesa ${number}`} />
              <span className="qr-card__hint">Escaneie para pedir</span>
            </li>
          ))}
          <li className="qr-card qr-card--entrance" data-testid="qr-card">
            <strong className="qr-card__title">Entrada</strong>
            <QrImage text={entrance} label="QR Code da entrada" />
            <span className="qr-card__hint">Mesa livre ou fila de espera</span>
          </li>
        </ul>
      )}
    </section>
  )
}
