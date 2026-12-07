import { useEffect, useMemo, useRef, useState } from 'react'
import { onAuthStateChanged, signInAnonymously } from 'firebase/auth'
import type { Catalog, Product } from '../data/catalog'
import { CategoryChips } from '../components/CategoryChips'
import { ProductDialog, descriptionItems } from '../components/ProductDialog'
import { ProductPhoto } from '../components/ProductPhoto'
import { ThemeAccent } from '../components/ThemeAccent'
import {
  addCartLine,
  cartCount,
  cartLineFor,
  cartTotal,
  filterProducts,
  groupBySection,
  removeCartLine,
  sortCategories,
  sortProductsByCategory,
  type CartLine,
} from '../lib/menu'
import { formatPrice, toCents } from '../lib/money'
import { watchRemoteCatalog } from '../lib/remoteCatalog'
import { useSectionSpy } from '../lib/sectionSpy'
import { useShop } from '../lib/shop'
import { auth, authReady } from './firebase'
import { readTableCart, saveTableCart, takeScanToken } from './cart'
import {
  JoinRefused,
  TableTaken,
  cancelTableOrder,
  forgetTab,
  joinQueue,
  joinTable,
  placeTableOrder,
  requestBill,
  seatFromQueue,
  startSession,
  takeTable,
  watchOpenTabs,
  watchSalon,
  watchSession,
  watchTab,
  watchTabCode,
  watchTabOrders,
  watchTables,
} from './data'
import {
  queuePosition,
  seatings,
  sessionLeftMs,
  sessionLive,
  tableForNewcomer,
  tableLost,
  unusedExpired,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'
import { ChoiceStep, JoinStep, NameStep, ScanNotice } from './MesaSteps'
import { PlacedPopup, TableCard, TableCartSheet, TableStatusSheet, type TableView } from './MesaSheets'
import { useNow } from './useNow'

type Step = 'name' | 'choose' | 'join' | 'menu'
type Sheet = 'cart' | 'status' | 'placed' | null

function useAnonymousUid(): { uid: string; failed: boolean } {
  const [uid, setUid] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let stop = () => {}
    authReady
      .catch(() => undefined)
      .then(() => {
        if (!active) return
        stop = onAuthStateChanged(auth, (user) => {
          if (user) {
            setUid(user.uid)
            return
          }
          signInAnonymously(auth).catch(() => setFailed(true))
        })
      })
    return () => {
      active = false
      stop()
    }
  }, [])
  return { uid, failed }
}

function viewOf(tab: Tab | null, tabs: Tab[], slots: TableSlot[], now: number): TableView {
  if (!tab) return { kind: 'none' }
  if (tab.state === 'fechado') return { kind: 'closed', tab }
  if (tab.state === 'fila') return { kind: 'queue', tab, position: Math.max(1, queuePosition(tabs, tab.id, now)) }
  if (!tab.ordered && (unusedExpired(tab, now) || tableLost(tab, slots, now))) return { kind: 'lost', tab }
  return { kind: 'seated', tab }
}

/** The customer side of the table app, at the root of its own site. */
export function MesaApp() {
  const { uid, failed } = useAnonymousUid()
  const [token] = useState(takeScanToken)
  const now = useNow()
  const shop = useShop()
  const [session, setSession] = useState<TableSession | null>(null)
  const [sessionLoaded, setSessionLoaded] = useState(false)
  const [openTables, setOpenTables] = useState(0)
  const [slots, setSlots] = useState<TableSlot[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [tab, setTab] = useState<Tab | null>(null)
  const [tabFor, setTabFor] = useState('')
  const [code, setCode] = useState('')
  const [orders, setOrders] = useState<TableOrder[]>([])
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [catalogError, setCatalogError] = useState(false)
  const [scanned, setScanned] = useState(false)
  const [step, setStep] = useState<Step>(token ? 'name' : 'menu')
  const [sheet, setSheet] = useState<Sheet>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [lines, setLines] = useState<CartLine[]>(readTableCart)
  const [product, setProduct] = useState<Product | null>(null)
  const [added, setAdded] = useState('')
  const seating = useRef(false)
  const chipsRow = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    document.title = 'Mesa | Smash Burger'
  }, [])

  useEffect(() => saveTableCart(lines), [lines])

  useEffect(
    () =>
      watchRemoteCatalog(
        (next) => {
          setCatalog(next)
          setCatalogError(false)
        },
        () => setCatalogError(true),
      ),
    [],
  )

  useEffect(() => {
    if (!uid) return
    const stops = [
      watchSession(
        uid,
        (next) => {
          setSession(next)
          setSessionLoaded(true)
        },
        () => setSessionLoaded(true),
      ),
      watchSalon(setOpenTables, () => undefined),
      watchTables(setSlots, () => undefined),
      watchOpenTabs(setTabs, () => undefined),
    ]
    return () => stops.forEach((stop) => stop())
  }, [uid])

  const tabId = session?.tabId ?? ''
  useEffect(() => {
    if (!tabId) {
      setTab(null)
      setCode('')
      setOrders([])
      return
    }
    const stops = [
      watchTab(
        tabId,
        (next) => {
          setTab(next)
          setTabFor(tabId)
        },
        () => {
          setTab(null)
          setTabFor(tabId)
        },
      ),
      watchTabCode(tabId, setCode, () => setCode('')),
      watchTabOrders(tabId, setOrders, () => undefined),
    ]
    return () => stops.forEach((stop) => stop())
  }, [tabId])

  const view = viewOf(tab, tabs, slots, now)
  const live = sessionLive(session, now)
  const leftMs = sessionLeftMs(session, now)
  const activeTab = view.kind === 'seated' || view.kind === 'queue' ? view.tab : null
  const newcomerTable = tableForNewcomer(openTables, slots, tabs, now)

  useEffect(() => {
    if (!activeTab || activeTab.state !== 'fila' || activeTab.hostUid !== uid || seating.current) return
    const mine = seatings(openTables, slots, tabs, now).find((entry) => entry.tab.id === activeTab.id)
    if (!mine) return
    seating.current = true
    seatFromQueue(activeTab.id, mine.table)
      .catch(() => undefined)
      .finally(() => {
        seating.current = false
      })
  }, [activeTab, uid, openTables, slots, tabs, now])

  useEffect(() => {
    if (!scanned || !session || step !== 'name') return
    if (session.tabId && tabFor !== session.tabId) return
    setStep(activeTab ? 'menu' : 'choose')
  }, [scanned, session, step, tabFor, activeTab])

  async function scan(name: string) {
    if (!uid) return
    setBusy('scan')
    setError('')
    try {
      const keep = session && view.kind !== 'closed' && view.kind !== 'lost' ? session : null
      await startSession(uid, name, token, keep)
      setScanned(true)
    } catch {
      setError('Não foi possível validar o QR Code. Escaneie de novo o QR Code do salão.')
    } finally {
      setBusy('')
    }
  }

  async function take() {
    if (!uid) return
    setBusy('take')
    setError('')
    try {
      if (session?.tabId) await forgetTab(uid)
      if (newcomerTable !== null) {
        try {
          await takeTable(uid, newcomerTable)
        } catch (failure) {
          if (!(failure instanceof TableTaken)) throw failure
          await joinQueue(uid)
        }
      } else {
        await joinQueue(uid)
      }
      setStep('menu')
    } catch {
      setError('Não foi possível separar a mesa. Escaneie o QR Code de novo e tente outra vez.')
    } finally {
      setBusy('')
    }
  }

  async function join(table: number, joinCode: string) {
    if (!uid) return
    setBusy('join')
    setError('')
    try {
      await joinTable(uid, table, joinCode)
      setStep('menu')
    } catch (failure) {
      setError(failure instanceof JoinRefused ? failure.message : 'Não foi possível entrar na mesa.')
    } finally {
      setBusy('')
    }
  }

  const blocked = !shop.online
    ? `Loja fechada. ${shop.notice}`
    : !activeTab
      ? 'Escaneie o QR Code do salão e pegue uma mesa para pedir.'
      : !live
        ? 'Seu acesso de 30 minutos acabou. Escaneie o QR Code de novo para pedir.'
        : ''

  async function send() {
    if (!session || !activeTab || blocked) return
    setBusy('send')
    setError('')
    try {
      await placeTableOrder(session, activeTab, lines)
      setLines([])
      setSheet('placed')
    } catch {
      setError('Não foi possível enviar o pedido. Se passou de 30 minutos, escaneie o QR Code de novo.')
    } finally {
      setBusy('')
    }
  }

  async function cancel(orderId: string) {
    setBusy(orderId)
    setError('')
    try {
      await cancelTableOrder(orderId)
    } catch {
      setError('A cozinha já aceitou esse pedido. Fale com o atendente.')
    } finally {
      setBusy('')
    }
  }

  async function bill() {
    if (!tab) return
    setBusy('bill')
    setError('')
    try {
      await requestBill(tab.id)
    } catch {
      setError('Não foi possível pedir a conta. Chame o atendente.')
    } finally {
      setBusy('')
    }
  }

  function addProduct(item: Product, note: string, extraIds: string[], qty: number) {
    if (!item.available) return
    const line = cartLineFor(item, note, extraIds)
    setLines((current) => addCartLine(current, line, qty))
    setAdded(line.name)
    setProduct(null)
  }

  const categories = useMemo(() => (catalog ? sortCategories(catalog.categories) : []), [catalog])
  const visible = catalog ? sortProductsByCategory(filterProducts(catalog.products, '', ''), categories) : []
  const sections = groupBySection(visible, categories)
  const available = new Set(sections.map((section) => section.id))
  const spy = useSectionSpy(
    chipsRow,
    `${catalog ? 'menu' : 'wait'}|${sections.map((section) => `${section.id}:${section.products.length}`).join(',')}`,
  )
  const count = cartCount(lines)

  if (failed) {
    return (
      <main className="mesa-shell">
        <p className="alert" role="alert">
          Não foi possível abrir o app. Confira a internet e escaneie o QR Code de novo.
        </p>
      </main>
    )
  }

  if (token && step === 'name') {
    return (
      <main className="mesa-shell">
        {uid && sessionLoaded ? (
          <NameStep initial={session?.name ?? ''} busy={busy === 'scan'} error={error} onSubmit={(name) => void scan(name)} />
        ) : (
          <p className="menu-loading" role="status">
            <span className="menu-loading__spin" aria-hidden="true" />
            Abrindo a mesa.
          </p>
        )}
      </main>
    )
  }

  if (step === 'choose' && session) {
    return (
      <main className="mesa-shell">
        <ChoiceStep
          name={session.name}
          hasFreeTable={newcomerTable !== null}
          busy={busy === 'take'}
          error={error}
          onTake={() => void take()}
          onJoin={() => {
            setError('')
            setStep('join')
          }}
          onBrowse={() => setStep('menu')}
        />
      </main>
    )
  }

  if (step === 'join') {
    return (
      <main className="mesa-shell">
        <JoinStep
          busy={busy === 'join'}
          error={error}
          onSubmit={(table, joinCode) => void join(table, joinCode)}
          onBack={() => {
            setError('')
            setStep('choose')
          }}
        />
      </main>
    )
  }

  return (
    <main className="menu mesa">
      {added && (
        <section className="added" aria-label="Item adicionado">
          <p className="added__text" role="status">
            <span className="added__label">Adicionado:</span> {added}
          </p>
          <div className="added__actions">
            <button
              type="button"
              className="btn"
              onClick={() => {
                setAdded('')
                setSheet('cart')
              }}
            >
              Ir ao carrinho
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setAdded('')}>
              Continuar no cardápio
            </button>
          </div>
        </section>
      )}
      <div className="menu__content">
        <ThemeAccent place="garland" />
        <header className="menu__top">
          <span className="menu__logo">
            <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" draggable={false} />
            <ThemeAccent place="logo" />
          </span>
          <div className="menu__brand">
            <p className="menu__wordmark">
              <span>Smash</span> <span className="menu__wordmark-gold">Burger</span>
            </p>
            <i className="menu__rule" aria-hidden="true">
              <ThemeAccent place="rule" />
            </i>
            {session?.name ? <h1 className="menu__title">{session.name.split(/\s+/)[0]}</h1> : null}
          </div>
        </header>

        {shop.ready && !shop.online ? (
          <p className="menu__closed" role="status" aria-label={`Loja fechada. ${shop.notice}`}>
            <span className="menu__closed-dot" aria-hidden="true" />
            <span className="menu__closed-text" aria-hidden="true">
              <strong>Fechado</strong>
              <span>{shop.notice}</span>
            </span>
          </p>
        ) : null}

        {view.kind === 'none' ? (
          <ScanNotice expired={Boolean(session) && !live} />
        ) : (
          <TableCard view={view} code={code} leftMs={leftMs} live={live} onOpen={() => setSheet('status')} />
        )}
        {view.kind === 'none' && session && live && (
          <button type="button" className="btn mesa-take" onClick={() => setStep('choose')}>
            Pegar uma mesa
          </button>
        )}

        {catalogError && (
          <p className="alert" role="alert">
            Não foi possível carregar o cardápio.
          </p>
        )}
        {!catalog && !catalogError && (
          <p className="menu-loading" role="status" aria-busy="true">
            <span className="menu-loading__spin" aria-hidden="true" />
            Carregando o cardápio.
          </p>
        )}

        {catalog && (
          <>
            <CategoryChips rowRef={chipsRow} categories={categories} available={available} active={spy.active} onPick={spy.goTo} />
            {sections.map((section, sectionIndex) => {
              const headingId = `section-${section.id || 'outros'}`
              const before = sections.slice(0, sectionIndex).reduce((sum, entry) => sum + entry.products.length, 0)
              return (
                <section
                  key={section.id || 'outros'}
                  className="section"
                  data-section={section.id}
                  aria-labelledby={section.name ? headingId : undefined}
                >
                  {section.name && (
                    <h2 id={headingId} className="section__title">
                      {section.name}
                    </h2>
                  )}
                  <ul className="items">
                    {section.products.map((item, itemIndex) => (
                      <li key={item.id}>
                        <ThemeAccent place="card" index={before + itemIndex} />
                        <button type="button" className={item.available ? 'item' : 'item item--sold'} onClick={() => setProduct(item)}>
                          <ProductPhoto src={item.image} />
                          <span className="item__copy">
                            <span className="item__name">{item.name}</span>
                            <span className="item__price">{formatPrice(toCents(item.price))}</span>
                            {item.description.trim() && (
                              <span className="item__desc">{descriptionItems(item.description).join(', ')}</span>
                            )}
                            {!item.available && <span className="item__tag">Esgotado</span>}
                          </span>
                          {item.available && (
                            <span className="mark-btn item__add" aria-hidden="true">
                              <svg viewBox="0 0 24 24">
                                <path d="M12 6v12M6 12h12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                              </svg>
                            </span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          </>
        )}
        <i className="menu__end" data-menu-end aria-hidden="true" />
      </div>

      <nav className="mesa-bar" aria-label="Pedido">
        {activeTab || orders.length > 0 ? (
          <button type="button" className="btn btn--ghost" onClick={() => setSheet('status')}>
            Pedidos e conta
          </button>
        ) : null}
        <button
          type="button"
          className="btn"
          aria-label={`Abrir carrinho, ${count} ${count === 1 ? 'item' : 'itens'}`}
          onClick={() => setSheet('cart')}
        >
          Carrinho · {formatPrice(cartTotal(lines))}
        </button>
      </nav>

      {product && (
        <ProductDialog
          key={product.id}
          product={product}
          onClose={() => setProduct(null)}
          onAdd={(note, extraIds, qty) => addProduct(product, note, extraIds, qty)}
        />
      )}
      {sheet === 'cart' && (
        <TableCartSheet
          lines={lines}
          blocked={blocked}
          busy={busy === 'send'}
          error={error}
          onRemove={(key) => setLines((current) => removeCartLine(current, key))}
          onSend={() => void send()}
          onClose={() => {
            setError('')
            setSheet(null)
          }}
        />
      )}
      {sheet === 'placed' && <PlacedPopup onClose={() => setSheet(null)} />}
      {sheet === 'status' && (
        <TableStatusSheet
          view={view}
          orders={orders}
          myUid={uid}
          busy={busy}
          error={error}
          onCancel={(orderId) => void cancel(orderId)}
          onBill={() => void bill()}
          onClose={() => {
            setError('')
            setSheet(null)
          }}
        />
      )}
    </main>
  )
}
