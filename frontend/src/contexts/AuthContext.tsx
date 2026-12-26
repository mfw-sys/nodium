import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AUTH_EXPIRED_EVENT, authLogout, authMe } from '../api'
import { useToast } from '../components/ToastProvider'
import type { AuthUser } from '../types'

interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  isSuperAdmin: boolean
  can: (perm: string) => boolean
  canAny: (perms: string[]) => boolean
  hasPermission: (perm: string) => boolean
  allowedGroups: string[]
  setAuthenticatedUser: (user: AuthUser) => void
  logout: () => Promise<void>
  refreshUser: () => Promise<void>
}

const IDLE_TIMEOUT_MS = 30 * 60 * 1000 // 30 minutes
const ACTIVITY_THROTTLE_MS = 5 * 1000 // 5 seconds
const KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes
const IDLE_CHECK_INTERVAL_MS = 15 * 1000 // 15 seconds
const LAST_ACTIVITY_KEY = 'pinger_last_activity'

function readLastActivity(): number | null {
  try {
    const raw = localStorage.getItem(LAST_ACTIVITY_KEY)
    if (!raw) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  } catch {
    return null
  }
}

function writeLastActivity(ts: number) {
  try {
    localStorage.setItem(LAST_ACTIVITY_KEY, String(ts))
  } catch {
    // Ignore storage write errors
  }
}

function clearLastActivity() {
  try {
    localStorage.removeItem(LAST_ACTIVITY_KEY)
  } catch {
    // Ignore storage remove errors
  }
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  isSuperAdmin: false,
  can: () => false,
  canAny: () => false,
  hasPermission: () => false,
  allowedGroups: [],
  setAuthenticatedUser: () => {},
  logout: async () => {},
  refreshUser: async () => {},
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const { showToast } = useToast()
  const [user, setUser] = useState<AuthUser | null>(null)
  const [loading, setLoading] = useState(true)
  const userRef = useRef<AuthUser | null>(null)
  const lastActivityRef = useRef<number>(Date.now())
  const lastThrottleRef = useRef<number>(0)
  const lastKeepAliveRef = useRef<number>(Date.now())
  const idleLoggingOutRef = useRef<boolean>(false)

  useEffect(() => {
    userRef.current = user
  }, [user])

  const refreshUser = useCallback(async () => {
    try {
      const me = await authMe()
      setUser(me)
      const now = Date.now()
      lastActivityRef.current = now
      lastKeepAliveRef.current = now
      writeLastActivity(now)
    } catch {
      setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshUser()
  }, [refreshUser])

  useEffect(() => {
    const handleExpired = () => {
      if (userRef.current) {
        userRef.current = null
        setUser(null)
        clearLastActivity()
        showToast('Session expired. Please sign in again.', 'error')
      }
    }
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpired)
    return () => window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpired)
  }, [showToast])

  const setAuthenticatedUser = useCallback((nextUser: AuthUser) => {
    const now = Date.now()
    idleLoggingOutRef.current = false
    lastActivityRef.current = now
    lastThrottleRef.current = now
    lastKeepAliveRef.current = now
    writeLastActivity(now)
    userRef.current = nextUser
    setUser(nextUser)
    setLoading(false)
  }, [])

  const logout = useCallback(async () => {
    clearLastActivity()
    try {
      await authLogout()
    } catch {
      // Proceed clearing local auth state even if server is unreachable
    }
    userRef.current = null
    setUser(null)
  }, [])

  // 30-minute idle auto-logout (multi-tab + wake-from-sleep + 5m keep-alive)
  useEffect(() => {
    if (!user) return

    const nowInit = Date.now()
    const stored = readLastActivity()
    if (stored && nowInit - stored >= IDLE_TIMEOUT_MS) {
      idleLoggingOutRef.current = true
      clearLastActivity()
      userRef.current = null
      setUser(null)
      void authLogout().catch(() => {})
      showToast(
        'Session Expired',
        'neutral',
        'You have been signed out automatically after 30 minutes of inactivity.',
      )
      return
    }

    lastActivityRef.current = stored ?? nowInit
    if (!stored) writeLastActivity(nowInit)
    lastKeepAliveRef.current = nowInit
    idleLoggingOutRef.current = false

    const performIdleLogout = () => {
      if (idleLoggingOutRef.current || !userRef.current) return
      idleLoggingOutRef.current = true
      clearLastActivity()
      userRef.current = null
      setUser(null)
      void authLogout().catch(() => {})
      showToast(
        'Session Expired',
        'neutral',
        'You have been signed out automatically after 30 minutes of inactivity.',
      )
    }

    const checkIdle = () => {
      const latest = Math.max(lastActivityRef.current, readLastActivity() ?? 0)
      if (latest > 0 && Date.now() - latest >= IDLE_TIMEOUT_MS) {
        performIdleLogout()
      }
    }

    const recordActivity = () => {
      if (!userRef.current || idleLoggingOutRef.current) return
      const now = Date.now()
      if (now - lastActivityRef.current >= IDLE_TIMEOUT_MS) {
        performIdleLogout()
        return
      }
      if (now - lastThrottleRef.current < ACTIVITY_THROTTLE_MS) return
      lastThrottleRef.current = now
      lastActivityRef.current = now
      writeLastActivity(now)

      if (now - lastKeepAliveRef.current >= KEEPALIVE_INTERVAL_MS) {
        lastKeepAliveRef.current = now
        void authMe().catch(() => {})
      }
    }

    const handleStorage = (e: StorageEvent) => {
      if (e.key !== LAST_ACTIVITY_KEY) return
      if (e.newValue === null) {
        // Another tab signed out
        if (userRef.current) {
          userRef.current = null
          setUser(null)
        }
        return
      }
      const parsed = Number(e.newValue)
      if (Number.isFinite(parsed) && parsed > lastActivityRef.current) {
        lastActivityRef.current = parsed
      }
    }

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkIdle()
      }
    }

    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'scroll',
      'touchstart',
      'click',
    ]
    for (const evt of events) {
      window.addEventListener(evt, recordActivity, { passive: true })
    }
    window.addEventListener('storage', handleStorage)
    window.addEventListener('focus', handleVisibilityOrFocus)
    document.addEventListener('visibilitychange', handleVisibilityOrFocus)

    const timer = window.setInterval(checkIdle, IDLE_CHECK_INTERVAL_MS)

    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, recordActivity)
      }
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('focus', handleVisibilityOrFocus)
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus)
      window.clearInterval(timer)
    }
  }, [user, showToast])

  const isSuperAdmin = useMemo(() => {
    if (!user) return false
    if (user.is_super_admin === true || user.is_system_admin === true) return true
    if (Array.isArray(user.permissions) && user.permissions.includes('*')) return true
    const roleNorm = (user.role_name || '').trim().toLowerCase()
    return ['administrator', 'admin', 'super admin', 'superadmin'].includes(roleNorm)
  }, [user])

  const can = useCallback(
    (perm: string) => {
      if (!user) return false
      if (isSuperAdmin) return true
      const perms = Array.isArray(user.permissions) ? user.permissions : []
      if (perms.includes('*') || perms.includes(perm)) return true
      return false
    },
    [user, isSuperAdmin],
  )

  const canAny = useCallback(
    (perms: string[]) => {
      if (isSuperAdmin) return true
      return perms.some(p => can(p))
    },
    [isSuperAdmin, can],
  )

  const allowedGroups = useMemo(() => (isSuperAdmin ? [] : (user?.allowed_groups ?? [])), [user, isSuperAdmin])

  const value = useMemo(
    () => ({
      user,
      loading,
      isSuperAdmin,
      can,
      canAny,
      hasPermission: can,
      allowedGroups,
      setAuthenticatedUser,
      logout,
      refreshUser,
    }),
    [user, loading, isSuperAdmin, can, canAny, allowedGroups, setAuthenticatedUser, logout, refreshUser],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export const useAuth = () => useContext(AuthContext)
