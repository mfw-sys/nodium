import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AlertCircle, Bell, CheckCircle2, Trash2, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Badge } from './arc'
import { useSettings } from '../contexts/SettingsContext'
import {
  clearAllInAppNotifications,
  clearInAppNotification,
  getInAppNotifications,
  markAllInAppNotificationsRead,
  markInAppNotificationRead,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { InAppNotificationCounts, InAppNotificationItem } from '../types'

function formatRelativeTime(iso: string): string {
  try {
    const dt = new Date(iso)
    const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000))
    if (diffSec < 60) return `${diffSec}s ago`
    const diffMin = Math.floor(diffSec / 60)
    if (diffMin < 60) return `${diffMin}m ago`
    const diffHr = Math.floor(diffMin / 60)
    if (diffHr < 24) return `${diffHr}h ago`
    return `${Math.floor(diffHr / 24)}d ago`
  } catch {
    return ''
  }
}

export function NotificationCenter() {
  const navigate = useNavigate()
  const { formatDateTime } = useSettings()
  const reduced = useReducedMotion()
  const containerRef = useRef<HTMLDivElement>(null)

  const [open, setOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'DOWN' | 'RECOVERED'>('DOWN')
  const [items, setItems] = useState<InAppNotificationItem[]>([])
  const [counts, setCounts] = useState<InAppNotificationCounts>({
    down_total: 0,
    down_unread: 0,
    recovered_total: 0,
    recovered_unread: 0,
    total_unread: 0,
  })

  const loadNotifications = useCallback(async () => {
    try {
      const res = await getInAppNotifications(undefined, 100)
      setItems(res.items)
      setCounts(res.counts)
    } catch {
      // silent fetch failure
    }
  }, [])

  useEffect(() => {
    void loadNotifications()
  }, [loadNotifications])

  useEffect(() => {
    const unsub = subscribeSseEvent('in_app_notification', raw => {
      try {
        const evt = JSON.parse(raw) as InAppNotificationItem
        setItems(prev => [evt, ...prev.filter(x => x.id !== evt.id)].slice(0, 100))
        setCounts(prev => {
          const isDown = evt.category === 'DOWN'
          return {
            down_total: prev.down_total + (isDown ? 1 : 0),
            down_unread: prev.down_unread + (isDown ? 1 : 0),
            recovered_total: prev.recovered_total + (!isDown ? 1 : 0),
            recovered_unread: prev.recovered_unread + (!isDown ? 1 : 0),
            total_unread: prev.total_unread + 1,
          }
        })
      } catch {
        void loadNotifications()
      }
    })
    return () => unsub()
  }, [loadNotifications])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const filteredItems = useMemo(
    () => items.filter(i => i.category === activeTab),
    [items, activeTab],
  )

  const handleMarkItemReadAndNavigate = async (item: InAppNotificationItem) => {
    if (!item.is_read) {
      setItems(prev => prev.map(x => (x.id === item.id ? { ...x, is_read: true } : x)))
      setCounts(prev => ({
        ...prev,
        down_unread: item.category === 'DOWN' ? Math.max(0, prev.down_unread - 1) : prev.down_unread,
        recovered_unread:
          item.category === 'RECOVERED' ? Math.max(0, prev.recovered_unread - 1) : prev.recovered_unread,
        total_unread: Math.max(0, prev.total_unread - 1),
      }))
      void markInAppNotificationRead(item.id).catch(() => {})
    }
    setOpen(false)
    navigate(item.target_url || '/devices')
  }

  const handleMarkAllRead = async () => {
    setItems(prev => prev.map(x => (x.category === activeTab ? { ...x, is_read: true } : x)))
    setCounts(prev => {
      const nextDownUnread = activeTab === 'DOWN' ? 0 : prev.down_unread
      const nextRecUnread = activeTab === 'RECOVERED' ? 0 : prev.recovered_unread
      return {
        ...prev,
        down_unread: nextDownUnread,
        recovered_unread: nextRecUnread,
        total_unread: nextDownUnread + nextRecUnread,
      }
    })
    await markAllInAppNotificationsRead(activeTab).catch(() => {})
  }

  const handleClearItem = async (e: React.MouseEvent, item: InAppNotificationItem) => {
    e.stopPropagation()
    setItems(prev => prev.filter(x => x.id !== item.id))
    setCounts(prev => {
      const isDown = item.category === 'DOWN'
      const wasUnread = !item.is_read
      const downUnread = Math.max(0, prev.down_unread - (isDown && wasUnread ? 1 : 0))
      const recUnread = Math.max(0, prev.recovered_unread - (!isDown && wasUnread ? 1 : 0))
      return {
        down_total: Math.max(0, prev.down_total - (isDown ? 1 : 0)),
        down_unread: downUnread,
        recovered_total: Math.max(0, prev.recovered_total - (!isDown ? 1 : 0)),
        recovered_unread: recUnread,
        total_unread: downUnread + recUnread,
      }
    })
    await clearInAppNotification(item.id).catch(() => {})
  }

  const handleClearTab = async () => {
    setItems(prev => prev.filter(x => x.category !== activeTab))
    setCounts(prev => {
      const downTotal = activeTab === 'DOWN' ? 0 : prev.down_total
      const downUnread = activeTab === 'DOWN' ? 0 : prev.down_unread
      const recTotal = activeTab === 'RECOVERED' ? 0 : prev.recovered_total
      const recUnread = activeTab === 'RECOVERED' ? 0 : prev.recovered_unread
      return {
        down_total: downTotal,
        down_unread: downUnread,
        recovered_total: recTotal,
        recovered_unread: recUnread,
        total_unread: downUnread + recUnread,
      }
    })
    await clearAllInAppNotifications(activeTab).catch(() => {})
  }

  const handleClearAllTabs = async () => {
    setItems([])
    setCounts({
      down_total: 0,
      down_unread: 0,
      recovered_total: 0,
      recovered_unread: 0,
      total_unread: 0,
    })
    await clearAllInAppNotifications().catch(() => {})
  }

  const badgeLabel = counts.total_unread > 99 ? '99+' : String(counts.total_unread)
  const activeTabUnread = activeTab === 'DOWN' ? counts.down_unread : counts.recovered_unread
  const totalAll = counts.down_total + counts.recovered_total

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Notification Center"
        title="Notifications"
        className="relative h-[36px] w-[36px] rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] hover:border-[#635BFF] dark:hover:border-[#635BFF] inline-flex items-center justify-center transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#635BFF]"
      >
        <Bell className="w-4 h-4 text-[#0A2540] dark:text-[#F6F9FC]" />
        {counts.total_unread > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#DF1B41] text-white text-[10px] font-mono font-bold leading-none flex items-center justify-center ring-2 ring-white dark:ring-[#0A2540]">
            {badgeLabel}
            {counts.down_unread > 0 && (
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full bg-[#DF1B41] animate-ping opacity-40"
              />
            )}
          </span>
        )}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="Notification Center"
            initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute right-0 top-full mt-2 w-[360px] sm:w-[420px] rounded-[12px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] shadow-[var(--shadow-level-3)] z-50 overflow-hidden"
          >
            {/* Header */}
            <div className="px-4 py-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between gap-2 bg-[#F6F9FC]/70 dark:bg-[#061424]/70">
              <div className="flex items-center gap-2">
                <span className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Notifications
                </span>
                {counts.total_unread > 0 && (
                  <Badge tone="danger" size="sm" pill>
                    {counts.total_unread} unread
                  </Badge>
                )}
              </div>
              <div className="flex items-center gap-2.5 text-xs">
                {activeTabUnread > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleMarkAllRead()}
                    className="font-medium text-[#635BFF] hover:text-[#7A73FF] cursor-pointer transition-colors"
                  >
                    Mark all read
                  </button>
                )}
                {filteredItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearTab()}
                    className="font-medium text-[#697386] dark:text-[#ADBDCC] hover:text-[#DF1B41] cursor-pointer transition-colors inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Segmented Tabs: DOWN & RECOVERED */}
            <div className="grid grid-cols-2 border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540]">
              {(['DOWN', 'RECOVERED'] as const).map(tabKey => {
                const isActive = activeTab === tabKey
                const total = tabKey === 'DOWN' ? counts.down_total : counts.recovered_total
                const dotColor = tabKey === 'DOWN' ? 'bg-[#DF1B41]' : 'bg-[#30B130]'
                return (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setActiveTab(tabKey)}
                    className={`relative py-2.5 px-3 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors ${
                      isActive
                        ? 'text-[#635BFF] dark:text-[#7A73FF]'
                        : 'text-[#697386] dark:text-[#ADBDCC] hover:text-[#0A2540] dark:hover:text-white'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                    <span>{tabKey}</span>
                    <span className="px-1.5 py-0.5 rounded-full bg-[#F6F9FC] dark:bg-[#112B4A] font-mono text-[10px] text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                      {total}
                    </span>
                    {isActive && (
                      <span className="absolute bottom-0 left-3 right-3 h-[2px] rounded-full bg-[#635BFF]" />
                    )}
                  </button>
                )
              })}
            </div>

            {/* Notification List */}
            <div className="max-h-[400px] overflow-y-auto divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
              {filteredItems.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-2">
                  {activeTab === 'DOWN' ? (
                    <>
                      <CheckCircle2 className="w-8 h-8 text-[#30B130]/60 mx-auto" />
                      <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">
                        No active DOWN notifications
                      </div>
                    </>
                  ) : (
                    <>
                      <Bell className="w-8 h-8 text-[#697386]/40 mx-auto" />
                      <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">
                        No RECOVERED notifications
                      </div>
                    </>
                  )}
                </div>
              ) : (
                filteredItems.map(item => (
                  <div
                    key={item.id}
                    onClick={() => void handleMarkItemReadAndNavigate(item)}
                    className={`group px-4 py-3 flex items-start gap-3 cursor-pointer transition-colors ${
                      item.is_read
                        ? 'bg-white dark:bg-[#0A2540] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]/60'
                        : 'bg-[#635BFF]/[0.04] dark:bg-[#635BFF]/[0.08] hover:bg-[#635BFF]/[0.08]'
                    }`}
                  >
                    <div className="pt-0.5 shrink-0 relative">
                      {item.category === 'DOWN' ? (
                        <AlertCircle className="w-4 h-4 text-[#DF1B41]" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-[#30B130]" />
                      )}
                      {!item.is_read && (
                        <span
                          aria-label="Unread"
                          className="absolute -top-0.5 -left-0.5 w-2 h-2 rounded-full bg-[#635BFF] ring-2 ring-white dark:ring-[#0A2540]"
                        />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                          {item.title}
                        </span>
                        <Badge tone="neutral" size="sm">
                          {item.group_name}
                        </Badge>
                      </div>
                      <p className="text-[11.5px] text-[#425466] dark:text-[#ADBDCC] line-clamp-2">
                        {item.message}
                      </p>
                      <div
                        className="text-[10.5px] font-mono text-[#697386] dark:text-[#8898AA] tabular-nums"
                        title={formatDateTime(item.created_at)}
                      >
                        {formatRelativeTime(item.created_at)} · {formatDateTime(item.created_at)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={e => void handleClearItem(e, item)}
                      title="Clear notification"
                      aria-label="Clear notification"
                      className="p-1 rounded text-[#9AA5B4] hover:text-[#DF1B41] hover:bg-[#DF1B41]/10 opacity-70 group-hover:opacity-100 transition-colors cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Footer */}
            <div className="px-4 py-2.5 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/70 flex items-center justify-between text-xs">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  navigate('/incidents')
                }}
                className="font-medium text-[#635BFF] hover:text-[#7A73FF] cursor-pointer transition-colors"
              >
                View Incident Log
              </button>
              {totalAll > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClearAllTabs()}
                  className="font-medium text-[#697386] dark:text-[#ADBDCC] hover:text-[#DF1B41] cursor-pointer transition-colors"
                >
                  Clear All Tabs
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
