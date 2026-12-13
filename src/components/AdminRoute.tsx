import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { watchCustomers } from '../lib/contacts'
import { watchRevenue, type RevenueEntry } from '../lib/revenue'
import { useTheme } from '../lib/theme'
import type { UserProfile } from '../types'
import { AdminPanel } from './AdminPanel'
import { BroadcastScreen } from './BroadcastScreen'
import { ContactScreen } from './ContactScreen'
import { AddonScreen } from './AddonScreen'
import { BlockScreen } from './BlockScreen'
import { CategoryScreen } from './CategoryScreen'
import { ProductDesk } from './ProductDesk'
import { ProductForm } from './ProductForm'
import { RevenueScreen } from './RevenueScreen'
import { ThemeScreen } from './ThemeScreen'
import { ManagementScreen } from './ManagementScreen'
import { RaffleScreen } from './RaffleScreen'
import { ShopScreen } from './ShopControls'
import { SideMenu } from './SideMenu'
import './desk-tabs.css'

const MesaDesk = lazy(() => import('../mesa/MesaAdmin').then((module) => ({ default: module.MesaDesk })))

type AdminScreen =
  | 'create'
  | 'desk'
  | 'categories'
  | 'addons'
  | 'block'
  | 'shop'
  | 'manage'
  | 'revenue'
  | 'themes'
  | 'contact'
  | 'broadcast'
  | 'raffle'
  | null

type DeskView = 'delivery' | 'mesas'

class MesaBoundary extends Component<{ active: boolean; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return this.props.active ? (
      <p className="alert" role="alert">
        O painel das mesas não abriu. Recarregue a página.
      </p>
    ) : null
  }
}

/** One panel for both kinds of order. The table side stays mounted so its alarm keeps working on the delivery view. */
function AdminDesk() {
  const [view, setView] = useState<DeskView>('delivery')
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [novos, setNovos] = useState(0)
  const [attention, setAttention] = useState(0)
  const tabs: Array<{ id: DeskView; label: string; count: number }> = [
    { id: 'delivery', label: 'Delivery', count: novos },
    { id: 'mesas', label: 'Mesas', count: attention },
  ]
  return (
    <>
      <div className="desk-tabs" role="tablist" aria-label="Pedidos">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            className={tab.count > 0 && view !== tab.id ? 'is-blinking' : undefined}
            onClick={() => setView(tab.id)}
          >
            {tab.label}
            {tab.count > 0 && <span className="desk-tabs__count">{tab.count}</span>}
          </button>
        ))}
      </div>
      <div ref={setSlot} />
      <div hidden={view !== 'delivery'}>
        <AdminPanel onNovos={setNovos} />
      </div>
      <MesaBoundary active={view === 'mesas'}>
        <Suspense fallback={view === 'mesas' ? <p className="muted" role="status">Abrindo as mesas.</p> : null}>
          <MesaDesk slot={slot} active={view === 'mesas'} onAttention={setAttention} onOpen={() => setView('mesas')} />
        </Suspense>
      </MesaBoundary>
    </>
  )
}

function MenuIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7h16M4 12h16M4 17h16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function useTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}

function AdminFrame({
  children,
  onLogout,
  menu,
}: {
  children: ReactNode
  onLogout: () => void
  menu?: ReactNode
}) {
  return (
    <div className="admin">
      <header className="admin__bar">
        <div className="admin__lead">{menu}</div>
        <button type="button" className="btn btn--ghost" onClick={onLogout}>
          Sair
        </button>
      </header>
      <main className="admin__main">{children}</main>
    </div>
  )
}

function useRevenue(enabled: boolean) {
  const [entries, setEntries] = useState<RevenueEntry[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    if (!enabled) return
    setStatus('loading')
    return watchRevenue(
      (next) => {
        setEntries(next)
        setStatus('ready')
      },
      () => setStatus('error'),
    )
  }, [enabled])

  return { entries, status }
}

function useCustomers(enabled: boolean) {
  const [people, setPeople] = useState<UserProfile[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  useEffect(() => {
    if (!enabled) return
    setStatus('loading')
    return watchCustomers(
      (next) => {
        setPeople(next)
        setStatus('ready')
      },
      () => setStatus('error'),
    )
  }, [enabled])

  return { people, status }
}

export function AdminRoute() {
  const { session, logout } = useAuth()
  const [menuOpen, setMenuOpen] = useState(false)
  const [screenName, setScreenName] = useState<AdminScreen>(null)
  function openScreen(next: AdminScreen) {
    setMenuOpen(false)
    setScreenName(next)
  }
  const adminReady = session.status === 'ready' && session.profile.role === 'admin'
  const revenue = useRevenue(adminReady)
  const contacts = useCustomers(adminReady && (screenName === 'contact' || screenName === 'broadcast'))
  const theme = useTheme()
  useTitle('Painel | Smash Burger')

  if (session.status === 'loading' || session.status === 'blocked') {
    return (
      <AdminFrame onLogout={() => void logout()}>
        <h1>Carregando</h1>
        <p className="muted">Abrindo o painel.</p>
      </AdminFrame>
    )
  }

  if (session.status === 'signedOut') {
    return <Navigate to="/" replace />
  }

  if (session.status === 'error') {
    return (
      <AdminFrame onLogout={() => void logout()}>
        <h1>Conta</h1>
        <p>{session.message}</p>
      </AdminFrame>
    )
  }

  if (session.profile.role !== 'admin') {
    return (
      <AdminFrame onLogout={() => void logout()}>
        <p className="eyebrow">Restrito</p>
        <h1>Acesso restrito</h1>
        <p className="muted">Esta área é só da administração.</p>
      </AdminFrame>
    )
  }

  return (
    <AdminFrame
      onLogout={() => void logout()}
      menu={
        <button
          type="button"
          className="menu__burger"
          aria-label="Abrir menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <MenuIcon />
        </button>
      }
    >
      <h1>Painel</h1>
      <AdminDesk />
      {menuOpen && (
        <SideMenu
          onClose={() => setMenuOpen(false)}
          onPanel={() => setMenuOpen(false)}
          onShop={() => openScreen('shop')}
          onManage={() => openScreen('manage')}
          onProducts={() => openScreen('desk')}
          onCategories={() => openScreen('categories')}
          onAddons={() => openScreen('addons')}
          onBlock={() => openScreen('block')}
          onRevenue={() => openScreen('revenue')}
          onThemes={() => openScreen('themes')}
          onContact={() => openScreen('contact')}
          onWhatsapp={() => openScreen('broadcast')}
          onRaffle={() => openScreen('raffle')}
          onCreateProduct={() => openScreen('create')}
        />
      )}
      {screenName === 'create' && <ProductForm onClose={() => setScreenName(null)} onSaved={() => undefined} />}
      {screenName === 'desk' && <ProductDesk onClose={() => setScreenName(null)} />}
      {screenName === 'categories' && <CategoryScreen onClose={() => setScreenName(null)} />}
      {screenName === 'addons' && <AddonScreen onClose={() => setScreenName(null)} />}
      {screenName === 'block' && <BlockScreen onClose={() => setScreenName(null)} />}
      {screenName === 'shop' && <ShopScreen onClose={() => setScreenName(null)} />}
      {screenName === 'manage' && <ManagementScreen onClose={() => setScreenName(null)} />}
      {screenName === 'revenue' && (
        <RevenueScreen entries={revenue.entries} status={revenue.status} onClose={() => setScreenName(null)} />
      )}
      {screenName === 'themes' && <ThemeScreen applied={theme} onClose={() => setScreenName(null)} />}
      {screenName === 'contact' && (
        <ContactScreen people={contacts.people} status={contacts.status} onClose={() => setScreenName(null)} />
      )}
      {screenName === 'broadcast' && (
        <BroadcastScreen people={contacts.people} status={contacts.status} onClose={() => setScreenName(null)} />
      )}
      {screenName === 'raffle' && <RaffleScreen onClose={() => setScreenName(null)} />}
    </AdminFrame>
  )
}
