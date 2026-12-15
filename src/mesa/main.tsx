import { StrictMode, lazy, Suspense, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ThemeBackdrop, ThemeDecor, ThemeFrame } from '../components/ThemeMark'
import { applyDocumentTheme, useTheme } from '../lib/theme'
import { MesaApp } from './MesaApp'
import '../index.css'
import '../menu.css'
import '../typography.css'
import './mesa.css'

const MesaStaff = lazy(() => import('./MesaStaff').then((module) => ({ default: module.MesaStaff })))
const MesaAdmin = lazy(() => import('./MesaAdmin').then((module) => ({ default: module.MesaAdmin })))

/** The customer side wears the delivery theme. The admin panel does not. */
function CustomerTheme({ children }: { children: ReactNode }) {
  const theme = useTheme()
  useEffect(() => {
    applyDocumentTheme(theme)
  }, [theme])
  return (
    <>
      <ThemeBackdrop theme={theme} />
      <ThemeDecor theme={theme} />
      {children}
    </>
  )
}

function MesaRoutes() {
  return (
    <BrowserRouter>
      <Routes>
        <Route
          path="/"
          element={
            <ThemeFrame>
              <CustomerTheme>
                <MesaApp />
              </CustomerTheme>
            </ThemeFrame>
          }
        />
        <Route
          path="/admin"
          element={
            <Suspense fallback={<p className="muted mesa-admin__loading" role="status">Abrindo o painel.</p>}>
              <MesaAdmin />
            </Suspense>
          }
        />
        <Route
          path="/atendente"
          element={
            <Suspense fallback={<p className="muted mesa-admin__loading" role="status">Abrindo.</p>}>
              <MesaStaff />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

const root = document.getElementById('root')
if (!root) {
  throw new Error('Elemento #root ausente')
}

createRoot(root).render(
  <StrictMode>
    <MesaRoutes />
  </StrictMode>,
)
