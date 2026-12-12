import { useCallback, useEffect, useRef, useState } from 'react'

export const ALARM_EVERY_MS = 3000
const BASE_TITLE = 'Painel da mesa | Smash Burger'

type WakeLock = { release: () => Promise<void> }
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLock> } }

function beep(context: AudioContext) {
  const start = context.currentTime
  for (const [offset, frequency] of [
    [0, 880],
    [0.28, 660],
    [0.56, 880],
  ] as const) {
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = 'square'
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(0.0001, start + offset)
    gain.gain.exponentialRampToValueAtTime(0.35, start + offset + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.22)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start(start + offset)
    oscillator.stop(start + offset + 0.24)
  }
}

let shared: AudioContext | null = null

/** Unlocks sound on a customer's phone. Browsers only allow it during a tap. */
export function primeChime(): void {
  const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Context) return
  try {
    shared ??= new Context()
    void shared.resume().catch(() => undefined)
  } catch {
    shared = null
  }
}

/** One beep and a vibration, for the customer: "your table is ready". Silent if sound was never unlocked. */
export function chime(): void {
  if (shared) {
    void shared.resume().catch(() => undefined)
    beep(shared)
  }
  navigator.vibrate?.([300, 150, 300, 150, 300])
}

export type AlarmState = {
  enabled: boolean
  /** The screen stays on. False where the browser has no wake lock or refused it. */
  awake: boolean
  /** Starts sound, vibration and the screen lock. Browsers only allow it after a tap. */
  enable: () => Promise<void>
  /** Silences the alarm and lets the screen sleep again. The title still blinks. */
  disable: () => Promise<void>
}

/**
 * Rings while `message` is not empty: a beep, a vibration and a blinking tab
 * title every few seconds, until the admin handles what is pending. "Ativar
 * alertas" unlocks the sound and keeps the screen on.
 */
export function useAlarm(message: string): AlarmState {
  const [enabled, setEnabled] = useState(false)
  const [awake, setAwake] = useState(false)
  const audio = useRef<AudioContext | null>(null)
  const lock = useRef<WakeLock | null>(null)
  const ringing = useRef(false)
  ringing.current = message !== ''

  const keepAwake = useCallback(async () => {
    const wake = (navigator as WakeLockNavigator).wakeLock
    if (!wake) {
      setAwake(false)
      return
    }
    if (lock.current) return
    try {
      lock.current = await wake.request('screen')
      setAwake(true)
    } catch {
      lock.current = null
      setAwake(false)
    }
  }, [])

  const enable = useCallback(async () => {
    const Context =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (Context && !audio.current) audio.current = new Context()
    await audio.current?.resume().catch(() => undefined)
    // With something pending the alarm rings right away; the test beep would double it.
    if (!ringing.current && audio.current && audio.current.state !== 'closed') beep(audio.current)
    await keepAwake()
    setEnabled(true)
  }, [keepAwake])

  const disable = useCallback(async () => {
    setEnabled(false)
    setAwake(false)
    const held = lock.current
    lock.current = null
    await held?.release().catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!enabled) return
    function onVisible() {
      if (document.visibilityState !== 'visible') return
      lock.current = null
      void keepAwake()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [enabled, keepAwake])

  useEffect(() => {
    if (!message) {
      document.title = BASE_TITLE
      return
    }
    let flip = false
    function ring() {
      flip = !flip
      document.title = flip ? `(!) ${message}` : BASE_TITLE
      if (!enabled) return
      const context = audio.current
      if (context && context.state !== 'closed') {
        void context.resume().catch(() => undefined)
        beep(context)
      }
      navigator.vibrate?.([250, 120, 250])
    }
    ring()
    const timer = setInterval(ring, ALARM_EVERY_MS)
    return () => {
      clearInterval(timer)
      document.title = BASE_TITLE
    }
  }, [message, enabled])

  useEffect(
    () => () => {
      void lock.current?.release().catch(() => undefined)
      lock.current = null
      void audio.current?.close().catch(() => undefined)
      audio.current = null
    },
    [],
  )

  return { enabled, awake, enable, disable }
}
