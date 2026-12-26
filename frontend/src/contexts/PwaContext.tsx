import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import {
  API_STATUS_EVENT,
  getPushVapidPublicKey,
  subscribeWebPush,
  testWebPush,
  unsubscribeWebPush,
  verifyServerReachability,
} from '../api'

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

interface PwaContextValue {
  isOffline: boolean
  retryingReachability: boolean
  retryReachability: () => Promise<boolean>
  lastSnapshotAt: string | null
  canInstall: boolean
  isStandalone: boolean
  isIosSafari: boolean
  promptInstall: () => Promise<boolean>
  pushSupported: boolean
  pushPermission: NotificationPermission | 'unsupported'
  pushEnabled: boolean
  pushBusy: boolean
  enablePush: () => Promise<{ ok: boolean; message: string }>
  disablePush: () => Promise<{ ok: boolean; message: string }>
  sendTestPush: () => Promise<{ ok: boolean; message: string }>
}

const PwaContext = createContext<PwaContextValue | null>(null)

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const buffer = new ArrayBuffer(rawData.length)
  const outputArray = new Uint8Array(buffer)
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return ''
  const bytes = new Uint8Array(buf)
  let binary = ''
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function PwaProvider({ children }: { children: ReactNode }) {
  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [apiOffline, setApiOffline] = useState(false)
  const [retryingReachability, setRetryingReachability] = useState(false)
  const [lastSnapshotAt, setLastSnapshotAt] = useState<string | null>(() => {
    try {
      return localStorage.getItem('pinger_last_snapshot_at')
    } catch {
      return null
    }
  })

  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null)
  const [isStandalone, setIsStandalone] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const mq = window.matchMedia?.('(display-mode: standalone)').matches
    const iosStandalone = Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone)
    return Boolean(mq || iosStandalone)
  })

  const pushSupported =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window

  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    pushSupported ? Notification.permission : 'unsupported',
  )
  const [pushEnabled, setPushEnabled] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)

  const isIosSafari = useMemo(() => {
    if (typeof navigator === 'undefined') return false
    const ua = navigator.userAgent || ''
    const isIos = /iPad|iPhone|iPod/.test(ua)
    const isWebkit = /WebKit/.test(ua)
    const isOtherBrowser = /CriOS|FxiOS|OPiOS|EdgiOS/.test(ua)
    return isIos && isWebkit && !isOtherBrowser
  }, [])

  useEffect(() => {
    const onOnline = () => {
      setBrowserOnline(true)
      void verifyServerReachability(5000).then((reachable) => {
        setApiOffline(!reachable)
      })
    }
    const onOffline = () => {
      setBrowserOnline(false)
      try {
        setLastSnapshotAt(localStorage.getItem('pinger_last_snapshot_at'))
      } catch {
        // Ignore
      }
    }
    const onApiStatus = (event: Event) => {
      const custom = event as CustomEvent<boolean>
      setApiOffline(!custom.detail)
      try {
        setLastSnapshotAt(localStorage.getItem('pinger_last_snapshot_at'))
      } catch {
        // Ignore
      }
    }
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault()
      setDeferredPrompt(event as BeforeInstallPromptEvent)
    }
    const onAppInstalled = () => {
      setDeferredPrompt(null)
      setIsStandalone(true)
    }

    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    window.addEventListener(API_STATUS_EVENT, onApiStatus)
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.addEventListener('appinstalled', onAppInstalled)

    return () => {
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener(API_STATUS_EVENT, onApiStatus)
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      window.removeEventListener('appinstalled', onAppInstalled)
    }
  }, [])

  const isOffline = !browserOnline || apiOffline

  const retryReachability = useCallback(async () => {
    setRetryingReachability(true)
    try {
      const online = typeof navigator === 'undefined' ? true : navigator.onLine
      setBrowserOnline(online)
      if (!online) {
        setApiOffline(true)
        return false
      }
      const reachable = await verifyServerReachability(5000)
      setApiOffline(!reachable)
      return reachable
    } finally {
      setRetryingReachability(false)
    }
  }, [])

  useEffect(() => {
    if (!isOffline) return

    const probeIfVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return
      }
      void verifyServerReachability(5000).then((reachable) => {
        if (reachable) {
          setBrowserOnline(true)
          setApiOffline(false)
        }
      })
    }

    const timer = window.setInterval(probeIfVisible, 5000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        probeIfVisible()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [isOffline])

  useEffect(() => {
    if (!pushSupported) return
    let active = true
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (active) {
          setPushEnabled(Boolean(sub))
          setPushPermission(Notification.permission)
        }
      })
      .catch(() => {
        // Ignore SW readiness errors
      })
    return () => {
      active = false
    }
  }, [pushSupported])

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return false
    await deferredPrompt.prompt()
    const choice = await deferredPrompt.userChoice
    setDeferredPrompt(null)
    return choice.outcome === 'accepted'
  }, [deferredPrompt])

  const enablePush = useCallback(async () => {
    if (!pushSupported) {
      return { ok: false, message: 'Web Push is not supported by this browser.' }
    }
    setPushBusy(true)
    try {
      const permission = await Notification.requestPermission()
      setPushPermission(permission)
      if (permission !== 'granted') {
        return { ok: false, message: 'Notification permission was denied.' }
      }

      const vapid = await getPushVapidPublicKey()
      if (!vapid.enabled || !vapid.public_key) {
        return { ok: false, message: 'VAPID public key is not configured on the server.' }
      }

      const reg = await navigator.serviceWorker.ready
      let sub = await reg.pushManager.getSubscription()
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapid.public_key),
        })
      }

      const p256dh = arrayBufferToBase64Url(sub.getKey('p256dh'))
      const auth = arrayBufferToBase64Url(sub.getKey('auth'))
      if (!p256dh || !auth) {
        return { ok: false, message: 'Failed to read browser push encryption keys.' }
      }

      await subscribeWebPush({
        endpoint: sub.endpoint,
        keys: { p256dh, auth },
        user_agent: navigator.userAgent,
      })

      setPushEnabled(true)
      return { ok: true, message: 'Lock-screen push alerts enabled for this device.' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to enable push alerts.'
      return { ok: false, message: msg }
    } finally {
      setPushBusy(false)
    }
  }, [pushSupported])

  const disablePush = useCallback(async () => {
    if (!pushSupported) {
      return { ok: false, message: 'Web Push is not supported by this browser.' }
    }
    setPushBusy(true)
    try {
      const reg = await navigator.serviceWorker.ready
      const sub = await reg.pushManager.getSubscription()
      if (sub) {
        await unsubscribeWebPush(sub.endpoint).catch(() => undefined)
        await sub.unsubscribe().catch(() => undefined)
      }
      setPushEnabled(false)
      return { ok: true, message: 'Lock-screen push alerts disabled for this device.' }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to disable push alerts.'
      return { ok: false, message: msg }
    } finally {
      setPushBusy(false)
    }
  }, [pushSupported])

  const sendTestPush = useCallback(async () => {
    setPushBusy(true)
    try {
      const res = await testWebPush()
      if (res.sent > 0) {
        return {
          ok: true,
          message: `Test alert delivered to ${res.sent} registered device(s).`,
        }
      }
      return {
        ok: false,
        message: 'No active push subscriptions received the test alert.',
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to send test alert.'
      return { ok: false, message: msg }
    } finally {
      setPushBusy(false)
    }
  }, [])

  const value: PwaContextValue = {
    isOffline,
    retryingReachability,
    retryReachability,
    lastSnapshotAt,
    canInstall: Boolean(deferredPrompt) && !isStandalone,
    isStandalone,
    isIosSafari,
    promptInstall,
    pushSupported,
    pushPermission,
    pushEnabled,
    pushBusy,
    enablePush,
    disablePush,
    sendTestPush,
  }

  return <PwaContext.Provider value={value}>{children}</PwaContext.Provider>
}

export function usePwa(): PwaContextValue {
  const ctx = useContext(PwaContext)
  if (!ctx) {
    throw new Error('usePwa must be used within PwaProvider')
  }
  return ctx
}
