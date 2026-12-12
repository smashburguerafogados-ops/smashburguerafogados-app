import { initializeApp } from 'firebase/app'
import { browserLocalPersistence, connectAuthEmulator, initializeAuth, setPersistence } from 'firebase/auth'
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore'

/**
 * The table app's Firebase. The build swaps src/lib/firebase.ts for this file,
 * so the shared menu, shop and theme readers talk to this app too. Its own app
 * name keeps the anonymous table login apart from the delivery login.
 */
function required(name: keyof ImportMetaEnv): string {
  const value = import.meta.env[name]
  if (!value) {
    throw new Error(`Variável ausente: ${name}`)
  }
  return value
}

const firebaseConfig = {
  apiKey: required('VITE_FIREBASE_API_KEY'),
  authDomain: required('VITE_FIREBASE_AUTH_DOMAIN'),
  databaseURL: required('VITE_FIREBASE_DATABASE_URL'),
  projectId: required('VITE_FIREBASE_PROJECT_ID'),
  storageBucket: required('VITE_FIREBASE_STORAGE_BUCKET'),
  messagingSenderId: required('VITE_FIREBASE_MESSAGING_SENDER_ID'),
  appId: required('VITE_FIREBASE_APP_ID'),
}

export const app = initializeApp(firebaseConfig, 'mesa')
export const auth = initializeAuth(app, { persistence: browserLocalPersistence })
auth.languageCode = 'pt-BR'

export const db = getFirestore(app)

/** Local development only: VITE_MESA_EMULATOR=1 points the app at the Firebase emulators. */
if (import.meta.env.VITE_MESA_EMULATOR === '1') {
  connectAuthEmulator(auth, `http://127.0.0.1:${import.meta.env.VITE_MESA_AUTH_PORT || 9099}`, { disableWarnings: true })
  connectFirestoreEmulator(db, '127.0.0.1', Number(import.meta.env.VITE_MESA_FIRESTORE_PORT) || 8080)
}

export const authReady = setPersistence(auth, browserLocalPersistence)
