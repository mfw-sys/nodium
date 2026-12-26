import { useEffect, useRef, useState, useCallback } from 'react'
import { API_STATUS_EVENT, notifyAuthExpired, verifyServerReachability } from './api'
import type { SnmpDiscoverySseEvent, SSEPingUpdate } from './types'

export type SSEStatus = 'connecting' | 'connected' | 'disconnected'
export type SseEventName =
  | 'ping_update'
  | 'snmp_update'
  | 'vlan_update'
  | 'incident_update'
  | 'snmp_discovery'
  | 'topology_update'
  | 'optical_update'
  | 'hardware_update'
  | 'bgp_vpn_update'
  | 'gateway_update'
  | 'monitor_update'
  | 'mtr_update'
  | 'in_app_notification'

const sseListeners = new Map<SseEventName, Set<(rawData: string) => void>>()

export function subscribeSseEvent(
  eventName: SseEventName,
  handler: (rawData: string) => void,
): () => void {
  let set = sseListeners.get(eventName)
  if (!set) {
    set = new Set()
    sseListeners.set(eventName, set)
  }
  set.add(handler)
  return () => {
    set?.delete(handler)
  }
}

function emitSseEvent(eventName: SseEventName, rawData: string) {
  const set = sseListeners.get(eventName)
  if (!set) return
  for (const fn of set) {
    try {
      fn(rawData)
    } catch {
      // Ignore subscriber handler errors
    }
  }
}

interface UseSSEReturn {
  status: SSEStatus
  isServerOnline: boolean
  lastUpdate: SSEPingUpdate | null
}

export function useSSE(
  onUpdate: (data: SSEPingUpdate) => void,
  onReconnect?: () => void,
  onIncidentUpdate?: () => void,
  onSnmpDiscovery?: (data: SnmpDiscoverySseEvent) => void,
): UseSSEReturn {
  const [status, setStatus] = useState<SSEStatus>('connecting')
  const [isServerOnline, setIsServerOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  )
  const [lastUpdate, setLastUpdate] = useState<SSEPingUpdate | null>(null)

  const esRef = useRef<EventSource | null>(null)
  const retryTimerRef = useRef<number | null>(null)
  const startTimerRef = useRef<number | null>(null)
  const reconnectAttemptRef = useRef(0)
  const wasOfflineRef = useRef(false)
  const disposedRef = useRef(false)

  const onUpdateRef = useRef(onUpdate)
  const onReconnectRef = useRef(onReconnect)
  const onIncidentUpdateRef = useRef(onIncidentUpdate)
  const onSnmpDiscoveryRef = useRef(onSnmpDiscovery)

  useEffect(() => {
    onUpdateRef.current = onUpdate
  }, [onUpdate])

  useEffect(() => {
    onReconnectRef.current = onReconnect
  }, [onReconnect])

  useEffect(() => {
    onIncidentUpdateRef.current = onIncidentUpdate
  }, [onIncidentUpdate])

  useEffect(() => {
    onSnmpDiscoveryRef.current = onSnmpDiscovery
  }, [onSnmpDiscovery])

  const clearRetryTimer = useCallback(() => {
    if (startTimerRef.current !== null) {
      window.clearTimeout(startTimerRef.current)
      startTimerRef.current = null
    }
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  const closeSource = useCallback(() => {
    if (esRef.current) {
      esRef.current.close()
      esRef.current = null
    }
  }, [])

  const markOnline = useCallback(() => {
    if (disposedRef.current) return
    const recovered = wasOfflineRef.current
    wasOfflineRef.current = false
    reconnectAttemptRef.current = 0
    setStatus('connected')
    setIsServerOnline(true)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<boolean>(API_STATUS_EVENT, { detail: true }))
    }
    if (recovered) {
      onReconnectRef.current?.()
    }
  }, [])

  const connectRef = useRef<() => void>(() => {})

  const scheduleReconnect = useCallback(() => {
    if (disposedRef.current) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) return
    if (retryTimerRef.current !== null) return

    const attempt = reconnectAttemptRef.current
    const delayMs = Math.min(1500 * Math.pow(1.5, attempt), 5000)
    reconnectAttemptRef.current = attempt + 1

    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null
      if (!disposedRef.current) {
        connectRef.current()
      }
    }, delayMs)
  }, [])

  const connect = useCallback(() => {
    if (disposedRef.current) return
    clearRetryTimer()
    closeSource()

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      wasOfflineRef.current = true
      setStatus('disconnected')
      setIsServerOnline(false)
      return
    }

    const es = new EventSource('/api/events')
    esRef.current = es

    es.onopen = () => {
      markOnline()
    }

    es.addEventListener('connected', () => {
      markOnline()
    })

    es.addEventListener('ping_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('ping_update', e.data)
      try {
        const data: SSEPingUpdate = JSON.parse(e.data)
        setLastUpdate(data)
        onUpdateRef.current(data)
      } catch {
        // Ignore malformed SSE payload
      }
    })

    es.addEventListener('incident_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('incident_update', e.data)
      onIncidentUpdateRef.current?.()
    })

    es.addEventListener('snmp_discovery', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('snmp_discovery', e.data)
      try {
        const data: SnmpDiscoverySseEvent = JSON.parse(e.data)
        onSnmpDiscoveryRef.current?.(data)
      } catch {
        // Ignore malformed SSE payload
      }
    })

    es.addEventListener('snmp_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('snmp_update', e.data)
    })

    es.addEventListener('vlan_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('vlan_update', e.data)
    })

    es.addEventListener('topology_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('topology_update', e.data)
    })

    es.addEventListener('optical_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('optical_update', e.data)
    })

    es.addEventListener('monitor_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('monitor_update', e.data)
    })

    es.addEventListener('mtr_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('mtr_update', e.data)
    })

    es.addEventListener('in_app_notification', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('in_app_notification', e.data)
    })

    es.addEventListener('hardware_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('hardware_update', e.data)
    })

    es.addEventListener('bgp_vpn_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('bgp_vpn_update', e.data)
    })

    es.addEventListener('gateway_update', (e: MessageEvent) => {
      markOnline()
      emitSseEvent('gateway_update', e.data)
    })

    es.onerror = () => {
      closeSource()
      if (disposedRef.current) return
      if (typeof navigator === 'undefined' || navigator.onLine) {
        void fetch('/api/auth/me', {
          credentials: 'include',
          headers: { 'X-Background-Poll': '1' },
        })
          .then(res => {
            if (res.status === 401 && !disposedRef.current) {
              notifyAuthExpired()
              return
            }
            if (!disposedRef.current) {
              if (res.status === 502 || res.status === 503 || res.status === 504) {
                void verifyServerReachability(5000).then(reachable => {
                  if (!disposedRef.current && !reachable) {
                    wasOfflineRef.current = true
                    setStatus('disconnected')
                    setIsServerOnline(false)
                  }
                })
              }
              scheduleReconnect()
            }
          })
          .catch(() => {
            if (!disposedRef.current) {
              void verifyServerReachability(5000).then(reachable => {
                if (!disposedRef.current && !reachable) {
                  wasOfflineRef.current = true
                  setStatus('disconnected')
                  setIsServerOnline(false)
                }
              })
              scheduleReconnect()
            }
          })
        return
      }
      wasOfflineRef.current = true
      setStatus('disconnected')
      setIsServerOnline(false)
      scheduleReconnect()
    }
  }, [clearRetryTimer, closeSource, markOnline, scheduleReconnect])

  useEffect(() => {
    connectRef.current = connect
  }, [connect])

  useEffect(() => {
    disposedRef.current = false
    startTimerRef.current = window.setTimeout(() => {
      startTimerRef.current = null
      if (!disposedRef.current) {
        connect()
      }
    }, 0)

    const handleOffline = () => {
      clearRetryTimer()
      closeSource()
      wasOfflineRef.current = true
      setStatus('disconnected')
      setIsServerOnline(false)
    }

    const handleOnline = () => {
      reconnectAttemptRef.current = 0
      clearRetryTimer()
      connect()
    }

    const handleApiStatus = (event: Event) => {
      const custom = event as CustomEvent<boolean>
      if (custom.detail) {
        setIsServerOnline(true)
        if (!esRef.current) {
          reconnectAttemptRef.current = 0
          clearRetryTimer()
          connect()
        }
      } else {
        wasOfflineRef.current = true
        setIsServerOnline(false)
      }
    }

    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    window.addEventListener(API_STATUS_EVENT, handleApiStatus)

    return () => {
      disposedRef.current = true
      clearRetryTimer()
      closeSource()
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener(API_STATUS_EVENT, handleApiStatus)
    }
  }, [clearRetryTimer, closeSource, connect])

  return { status, isServerOnline, lastUpdate }
}
