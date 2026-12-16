import { useMemo } from 'react'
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
  onClose: () => void
}

/**
 * The sheet to print: one QR per open table, each labelled "Mesa N", plus the
 * entrance QR for whoever has no table yet (next free table or the queue).
 */
export function QrSheet({ token, openTables, origin, onClose }: QrSheetProps) {
  const tables = Array.from({ length: openTables }, (_, index) => index + 1)
  // Any QR opens the app, so a sheet works even before a token was ever saved. A saved token keeps the stuck QRs identical.
  const qrToken = token || 'qr'
  const entrance = scanUrl(origin, qrToken)
  return (
    <section className="qr-sheet" aria-labelledby="qr-sheet-title">
      <div className="qr-sheet__head no-print">
        <p className="eyebrow">Salão</p>
        <h2 id="qr-sheet-title">QR Codes das mesas</h2>
        <div className="actions">
          <button type="button" className="btn btn--ghost qr-sheet__back" aria-label="Voltar ao painel" onClick={onClose}>
            <span aria-hidden="true">←</span>
          </button>
        </div>
        {openTables === 0 && <p className="alert">Nenhuma mesa aberta. Abra as mesas na aba Mesas.</p>}
      </div>
      <ul className="qr-sheet__grid">
          {tables.map((number) => (
            <li key={number} className="qr-card" data-testid="qr-card">
              <strong className="qr-card__title">Mesa {number}</strong>
              <QrImage text={scanUrl(origin, qrToken, number)} label={`QR Code da Mesa ${number}`} />
              <span className="qr-card__hint">Escaneie para pedir</span>
            </li>
          ))}
          <li className="qr-card qr-card--entrance" data-testid="qr-card">
            <strong className="qr-card__title">Entrada</strong>
            <QrImage text={entrance} label="QR Code da entrada" />
            <span className="qr-card__hint">Mesa livre ou fila de espera</span>
          </li>
        </ul>
    </section>
  )
}
