import { useEffect, useState } from 'react'
import { clock } from '../lib/clock'

/** The current time, refreshed every few seconds and when the tab comes back. */
export function useNow(everyMs = 10_000): number {
  const [now, setNow] = useState(() => clock.now())
  useEffect(() => {
    const tick = () => setNow(clock.now())
    const timer = setInterval(tick, everyMs)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('focus', tick)
    }
  }, [everyMs])
  return now
}
