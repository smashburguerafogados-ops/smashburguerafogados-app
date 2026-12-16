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
import { checkCart, readTableCart, saveTableCart, takeScan } from './cart'
import { closedNotice, currentTabId, forgetLeftTab, readLeftTabs, rememberLeftTab, takenOut, type ExitKind } from './exit'
import { chime, primeChime } from './alerts'
import {
  JoinRefused,
  TableTaken,
  callStaff,
  cancelTableOrder,
  forgetTab,
  joinQueue,
  joinTable,
  joinTableByName,
  leaveQueue,
  placeTableOrder,
  requestBill,
  seatFromQueue,
  startSession,
  takeTable,
  watchMyCall,
  watchOpenTabs,
  watchSalon,
  watchSession,
  watchStatus,
  watchTab,
  watchTabCode,
  watchTabOrders,
  watchTables,
  type SalonStatus,
  type StaffCall,
} from './data'
import {
  needsApproval,
  qrChanged,
  queuePosition,
  scanChoice,
  seatings,
  sessionLeftMs,
  sessionLive,
  tableForNewcomer,
  type Tab,
  type TableOrder,
  type TableSession,
  type TableSlot,
} from './logic'
import { ChoiceStep, FreeTableStep, JoinNameStep, JoinStep, NameStep, ScanNotice, TakenTableStep } from './MesaSteps'
import { ExitPopup, PlacedPopup, SeatedPopup, TableCard, TableCartSheet, TableStatusSheet, type TableView } from './MesaSheets'
import { useNow } from './useNow'
import { useOnline } from './useOnline'

type Step = 'name' | 'scan' | 'join' | 'joinName' | 'menu'
type Feed = 'salon' | 'tables' | 'tabs'
type Sheet = 'cart' | 'status' | 'placed' | null

/** After this long without the server's answer, the phone says the connection is slow. */
export const SEND_SLOW_MS = 12_000

function listNames(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`
}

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

function viewOf(tab: Tab | null, tabs: Tab[], now: number): TableView {
  if (!tab) return { kind: 'none' }
  if (tab.state === 'fechado') return { kind: 'closed', tab }
  if (tab.state === 'fila') return { kind: 'queue', tab, position: Math.max(1, queuePosition(tabs, tab.id, now)) }
  return { kind: 'seated', tab }
}

/** The customer side of the table app, at the root of its own site. */
export function MesaApp() {
  const { uid, failed } = useAnonymousUid()
  const [{ token, table: scanTable }] = useState(takeScan)
  const now = useNow()
  const shop = useShop()
  const online = useOnline()
  const [session, setSession] = useState<TableSession | null>(null)
  const [sessionLoaded, setSessionLoaded] = useState(false)
  const [openTables, setOpenTables] = useState(0)
  const [slots, setSlots] = useState<TableSlot[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [feeds, setFeeds] = useState<Feed[]>([])
  const [status, setStatus] = useState<SalonStatus>({ open: true, qrChangedAtMs: null })
  const [myCall, setMyCall] = useState<StaffCall | null>(null)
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
  const [left, setLeft] = useState<string[]>(readLeftTabs)
  const [exit, setExit] = useState<ExitKind | null>(null)
  const [product, setProduct] = useState<Product | null>(null)
  const [added, setAdded] = useState('')
  const [seatedAt, setSeatedAt] = useState(0)
  const seating = useRef(false)
  const seenOpen = useRef(new Set<string>())
  const selfLeft = useRef(false)
  const lastSession = useRef<TableSession | null>(null)
  const lastTab = useRef<{ id: string; state: string } | null>(null)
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
    const loaded = (feed: Feed) => setFeeds((current) => (current.includes(feed) ? current : [...current, feed]))
    const stops = [
      watchSession(
        uid,
        (next) => {
          setSession(next)
          setSessionLoaded(true)
        },
        () => setSessionLoaded(true),
      ),
      watchSalon(
        (next) => {
          setOpenTables(next)
          loaded('salon')
        },
        () => loaded('salon'),
      ),
      watchTables(
        (next) => {
          setSlots(next)
          loaded('tables')
        },
        () => loaded('tables'),
      ),
      watchOpenTabs(
        (next) => {
          setTabs(next)
          loaded('tabs')
        },
        () => loaded('tabs'),
      ),
      watchStatus(setStatus, () => undefined),
      watchMyCall(uid, setMyCall, () => setMyCall(null)),
    ]
    return () => stops.forEach((stop) => stop())
  }, [uid])

  const tabId = currentTabId(session, left)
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

  useEffect(() => {
    const before = lastTab.current
    lastTab.current = tab ? { id: tab.id, state: tab.state } : null
    if (!tab || !before || before.id !== tab.id) return
    if (before.state === 'fila' && tab.state === 'mesa') {
      setSeatedAt(tab.table)
      chime()
    }
  }, [tab])

  const linkedTabId = session?.tabId ?? ''
  /** Leaves an atendimento: the cart and the open sheets go, and the menu is back to a plain one. An admin reopening it brings the phone back. */
  function leaveTab(id: string, notice: ExitKind | null) {
    setLeft((current) => rememberLeftTab(id, current))
    setLines([])
    setSheet(null)
    setError('')
    if (notice) setExit(notice)
  }

  useEffect(() => {
    if (!tab || tab.id !== tabId) return
    if (tab.state !== 'fechado') {
      seenOpen.current.add(tab.id)
      return
    }
    const notice = closedNotice({ seenOpen: seenOpen.current.has(tab.id), closedAtMs: tab.closedAtMs, now: Date.now(), selfLeft: selfLeft.current })
    selfLeft.current = false
    leaveTab(tab.id, notice ? (tab.table > 0 ? 'closed' : 'queue') : null)
  }, [tab, tabId])

  useEffect(() => {
    if (!linkedTabId || tabId) return
    return watchTab(
      linkedTabId,
      (next) => {
        if (next && next.state !== 'fechado') setLeft((current) => forgetLeftTab(linkedTabId, current))
      },
      () => undefined,
    )
  }, [linkedTabId, tabId])

  useEffect(() => {
    const before = lastSession.current
    lastSession.current = session
    if (!sessionLoaded) return
    const gone = takenOut(before, session, left)
    if (gone) leaveTab(gone, 'removed')
  }, [session, sessionLoaded])

  const view = viewOf(tab, tabs, now)
  const changed = qrChanged(session, status.qrChangedAtMs)
  const live = sessionLive(session, now) && !changed
  const overText = changed
    ? 'O QR Code foi trocado. Escaneie o QR Code novo da mesa para pedir.'
    : 'Seu acesso de 30 minutos acabou. Para pedir mais, escaneie o QR Code de novo.'
  const leftMs = sessionLeftMs(session, now)
  const activeTab = view.kind === 'seated' || view.kind === 'queue' ? view.tab : null
  const newcomerTable = tableForNewcomer(openTables, slots, tabs, now)
  const choice = scanChoice(scanTable, openTables, slots, tabs, tabFor === tabId ? tab : null, uid)
  const feedsReady = feeds.length === 3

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
    if (!scanned || !session || step !== 'name' || !feedsReady) return
    if (tabId && tabFor !== tabId) return
    setStep(choice.kind === 'mine' ? 'menu' : 'scan')
  }, [scanned, session, step, tabId, tabFor, feedsReady, choice.kind])

  async function scan(name: string) {
    if (!uid) return
    primeChime()
    setBusy('scan')
    setError('')
    try {
      const keep = session && tabId ? session : null
      await startSession(uid, name, token, keep)
      setScanned(true)
    } catch (failure) {
      // The code (permission-denied, unavailable...) tells the staff whether it is the rules or the connection.
      const code = String((failure as { code?: unknown } | null)?.code ?? '').replace(/^firestore\//, '')
      console.error('mesa: could not start the session', failure)
      setError(`Não foi possível abrir a mesa. Confira a internet e escaneie o QR Code de novo.${code ? ` (${code})` : ''}`)
    } finally {
      setBusy('')
    }
  }

  async function take() {
    if (!uid) return
    primeChime()
    setBusy('take')
    setError('')
    try {
      if (choice.kind === 'free' && choice.fromQueue && activeTab) {
        await seatFromQueue(activeTab.id, choice.table)
      } else if (choice.kind === 'free') {
        if (tabId) await forgetTab(uid)
        await takeTable(uid, choice.table, session?.name ?? '')
      } else {
        if (tabId) await forgetTab(uid)
        if (newcomerTable !== null) {
          try {
            await takeTable(uid, newcomerTable, session?.name ?? '')
          } catch (failure) {
            if (!(failure instanceof TableTaken)) throw failure
            await joinQueue(uid, session?.name ?? '')
          }
        } else {
          await joinQueue(uid, session?.name ?? '')
        }
      }
      setStep('menu')
    } catch (failure) {
      setError(
        failure instanceof TableTaken && choice.kind === 'free'
          ? `A Mesa ${choice.table} acabou de ser ocupada.`
          : 'Não foi possível separar a mesa. Escaneie o QR Code de novo e tente outra vez.',
      )
    } finally {
      setBusy('')
    }
  }

  async function join(table: number, joinCode: string) {
    if (!uid) return
    primeChime()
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

  async function joinByName(table: number, masterName: string) {
    if (!uid || !session) return
    primeChime()
    setBusy('join')
    setError('')
    try {
      await joinTableByName(uid, table, masterName, session.name)
      setStep('menu')
    } catch (failure) {
      setError(failure instanceof JoinRefused ? failure.message : 'Não foi possível entrar na mesa.')
    } finally {
      setBusy('')
    }
  }

  async function call() {
    if (!session) return
    setBusy('call')
    setError('')
    try {
      await callStaff(session, choice.kind === 'taken' ? choice.table : 0, choice.kind === 'taken' ? 'ocupada' : 'atendente')
    } catch {
      setError('Não foi possível chamar o atendente. Acene para a equipe.')
    } finally {
      setBusy('')
    }
  }

  const blocked = !online
    ? 'Sem internet. Confira a conexão para enviar o pedido.'
    : !shop.online
      ? `Loja fechada. ${shop.notice}`
      : !status.open
        ? 'O pedido na mesa está fechado agora. Chame o atendente.'
        : !activeTab
          ? 'Escaneie o QR Code da mesa e pegue a mesa para pedir.'
          : !live
            ? overText
            : ''

  async function send() {
    if (!session || !activeTab || blocked || busy === 'send') return
    if (catalog) {
      const check = checkCart(lines, catalog.products)
      if (check.removed.length > 0 || check.changed.length > 0) {
        setLines(check.lines)
        setError(
          [
            check.removed.length === 0
              ? ''
              : `${listNames(check.removed)} ${check.removed.length === 1 ? 'esgotou e saiu' : 'esgotaram e saíram'} do carrinho.`,
            check.changed.length === 0 ? '' : `O preço de ${listNames(check.changed)} mudou.`,
            check.lines.length > 0 ? 'Confira e envie de novo.' : '',
          ]
            .filter(Boolean)
            .join(' '),
        )
        return
      }
    }
    setBusy('send')
    setError('')
    const sent = lines
    const slow = window.setTimeout(
      () => setError('A internet está lenta. Deixe o app aberto: o pedido sai assim que a conexão voltar.'),
      SEND_SLOW_MS,
    )
    try {
      await placeTableOrder(session, activeTab, sent).done
      setLines((current) => (current === sent ? [] : current.filter((line) => !sent.includes(line))))
      setError('')
      setSheet('placed')
    } catch {
      setError('Não foi possível enviar o pedido. Se passou de 30 minutos, escaneie o QR Code de novo.')
    } finally {
      window.clearTimeout(slow)
      setBusy('')
    }
  }

  async function leave() {
    if (!uid || !activeTab) return
    setBusy('leave')
    setError('')
    try {
      selfLeft.current = true
      await leaveQueue(uid, activeTab, orders)
      setSheet(null)
    } catch {
      setError('Não foi possível sair da fila. Fale com o atendente.')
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

  if (step === 'scan' && session && (choice.kind === 'free' || choice.kind === 'taken' || choice.kind === 'closed')) {
    return (
      <main className="mesa-shell">
        {choice.kind === 'free' ? (
          <FreeTableStep
            name={session.name}
            table={choice.table}
            fromQueue={choice.fromQueue}
            busy={busy === 'take'}
            error={error}
            onTake={() => void take()}
            onJoin={() => {
              setError('')
              setStep('join')
            }}
            onBrowse={() => setStep('menu')}
          />
        ) : (
          <TakenTableStep
            name={session.name}
            table={choice.table}
            closed={choice.kind === 'closed'}
            called={myCall !== null}
            busy={busy === 'call'}
            error={error}
            onJoinName={() => {
              setError('')
              setStep('joinName')
            }}
            onJoin={() => {
              setError('')
              setStep('join')
            }}
            onCall={() => void call()}
            onBrowse={() => setStep('menu')}
          />
        )}
      </main>
    )
  }

  if (step === 'scan' && session && choice.kind === 'entrance') {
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

  if (step === 'joinName' && choice.kind === 'taken') {
    return (
      <main className="mesa-shell">
        <JoinNameStep
          table={choice.table}
          busy={busy === 'join'}
          error={error}
          onSubmit={(masterName) => void joinByName(choice.table, masterName)}
          onUseCode={() => {
            setError('')
            setStep('join')
          }}
          onBack={() => {
            setError('')
            setStep('scan')
          }}
        />
      </main>
    )
  }

  if (step === 'join') {
    return (
      <main className="mesa-shell">
        <JoinStep
          table={choice.kind === 'taken' ? choice.table : undefined}
          busy={busy === 'join'}
          error={error}
          onSubmit={(table, joinCode) => void join(table, joinCode)}
          onBack={() => {
            setError('')
            setStep('scan')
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

        {status.open === false && (
          <p className="mesa-banner mesa-banner--offline" role="status">
            O pedido pelo celular está fechado agora. Chame o atendente para pedir.
          </p>
        )}
        {!online && (
          <p className="mesa-banner mesa-banner--offline" role="status">
            Sem internet. O cardápio continua aqui; para enviar pedidos, confira a conexão.
          </p>
        )}
        {view.kind === 'none' ? (
          <ScanNotice expired={Boolean(session) && !live} changed={changed} />
        ) : (
          <TableCard view={view} code={code} leftMs={leftMs} live={live} overText={overText} onOpen={() => setSheet('status')} />
        )}
        {view.kind === 'none' && session && live && (
          <button type="button" className="btn mesa-take" onClick={() => setStep('scan')}>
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
      {exit && <ExitPopup kind={exit} onClose={() => setExit(null)} />}
      {seatedAt > 0 && <SeatedPopup table={seatedAt} onClose={() => setSeatedAt(0)} />}
      {sheet === 'status' && (
        <TableStatusSheet
          view={view}
          orders={orders}
          awaiting={activeTab !== null && needsApproval(activeTab, orders)}
          myUid={uid}
          busy={busy}
          error={error}
          onCancel={(orderId) => void cancel(orderId)}
          onBill={() => void bill()}
          onLeave={() => void leave()}
          onClose={() => {
            setError('')
            setSheet(null)
          }}
        />
      )}
    </main>
  )
}
