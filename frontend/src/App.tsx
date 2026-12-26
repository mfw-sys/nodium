import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { motion } from 'motion/react'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BellRing,
  Database,
  Download,
  Globe,
  HardDrive,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Server,
  Settings as SettingsIcon,
  Share2,
  Shield,
  Sun,
  Users,
  WifiOff,
} from 'lucide-react'
import { NodiumLogo } from './components/NodiumLogo'
import AuthPage from './pages/AuthPage'
import AuditLogPanel from './pages/AuditLogPanel'
import DashboardPage from './pages/DashboardPage'
import DeviceDetailPage from './pages/DeviceDetailPage'
import DeviceFormPage from './pages/DeviceFormPage'
import DevicePage from './pages/DevicePage'
import GroupFormPage from './pages/GroupFormPage'
import IncidentLogPage from './pages/IncidentLogPage'
import InterfaceDetailPage from './pages/InterfaceDetailPage'
import MapsPage from './pages/MapsPage'
import MonitorDetailPage from './pages/MonitorDetailPage'
import MonitorFormPage from './pages/MonitorFormPage'
import MonitorsPage from './pages/MonitorsPage'
import NotificationChannelFormPage from './pages/NotificationChannelFormPage'
import NotificationChannelsPage from './pages/NotificationChannelsPage'
import NotificationLogsPage from './pages/NotificationLogsPage'
import PublicStatusPage from './pages/PublicStatusPage'
import RackViewPage from './pages/RackViewPage'
import RoleFormPage from './pages/RoleFormPage'
import RolesPage from './pages/RolesPage'
import ServerHealthPanel from './pages/ServerHealthPanel'
import SettingsPage from './pages/SettingsPage'
import SnmpSensorFormPage from './pages/SnmpSensorFormPage'
import StatusPageFormPage from './pages/StatusPageFormPage'
import StatusPagesPanel from './pages/StatusPagesPanel'
import SystemMaintenancePanel from './pages/SystemMaintenancePanel'
import TopologyLinkFormPage from './pages/TopologyLinkFormPage'
import TopologyLogsPage from './pages/TopologyLogsPage'
import TopologyNodeFormPage from './pages/TopologyNodeFormPage'
import TopologyPage from './pages/TopologyPage'
import UserFormPage from './pages/UserFormPage'
import UsersPage from './pages/UsersPage'
import WidgetFormPage from './pages/WidgetFormPage'
import WidgetsPage from './pages/WidgetsPage'
import { ProtectedRoute } from './components/ProtectedRoute'
import { NotificationCenter } from './components/NotificationCenter'
import { ToastProvider, useToast } from './components/ToastProvider'
import { AuthProvider, useAuth } from './contexts/AuthContext'
import { BrandingProvider, useBranding } from './contexts/BrandingContext'
import { SettingsProvider, useSettings } from './contexts/SettingsContext'
import { ThemeProvider, useTheme } from './contexts/ThemeContext'
import { Button, Dialog, DialogContent, Switch, UserMenu } from './components/arc'
import { getDevices, getIncidents } from './api'
import { PwaProvider, usePwa } from './contexts/PwaContext'
import { useSSE } from './useSSE'
import type { SnmpDiscoverySseEvent, SSEPingUpdate } from './types'

type Page = 'dashboard' | 'device' | 'services' | 'maps' | 'rack-view' | 'topology' | 'widgets' | 'incidents' | 'status-pages' | 'notifications' | 'users' | 'roles' | 'server-health' | 'system-maintenance' | 'audit-log' | 'settings'

interface TrackedDevice {
  status: string
  name: string
  ip: string
}

const SIDEBAR_HIDDEN_KEY = 'pinger_sidebar_hidden'

function Sidebar({
  activePage,
  setActivePage,
  hidden,
  onHide,
  ongoingIncidentCount = 0,
}: {
  activePage: Page
  setActivePage: (p: Page) => void
  hidden: boolean
  onHide: () => void
  ongoingIncidentCount?: number
}) {
  const { user, isSuperAdmin, can } = useAuth()
  const canAccessStatusPages = isSuperAdmin || can('status_pages.view') || (user?.allowed_status_groups?.length ?? 0) > 0

  const navItems: { key: Page; label: string; icon: ReactNode; badge?: number }[] = [
    ...(can('dashboard.view')
      ? [{ key: 'dashboard' as const, label: 'Dashboard', icon: <LayoutDashboard className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('devices.view')
      ? [{ key: 'device' as const, label: 'Device', icon: <Server className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('monitors.view')
      ? [{ key: 'services' as const, label: 'Services', icon: <Globe className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('topology.view') || can('maps.view')
      ? [{ key: 'maps' as const, label: 'Maps', icon: <MapPin className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('racks.view')
      ? [{ key: 'rack-view' as const, label: 'Rack View', icon: <HardDrive className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('topology.view')
      ? [{ key: 'topology' as const, label: 'Topology', icon: <Network className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('widgets.view')
      ? [{ key: 'widgets' as const, label: 'Widgets', icon: <BarChart3 className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('alerts.view')
      ? [
          {
            key: 'incidents' as const,
            label: 'Incident Log',
            icon: <AlertTriangle className="w-[18px] h-[18px]" />,
            badge: ongoingIncidentCount > 0 ? ongoingIncidentCount : undefined,
          },
        ]
      : []),
    ...(canAccessStatusPages
      ? [{ key: 'status-pages' as const, label: 'Status Pages', icon: <Share2 className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('notifications.view')
      ? [{ key: 'notifications' as const, label: 'Notifications', icon: <BellRing className="w-[18px] h-[18px]" /> }]
      : []),
  ]

  const adminNavItems: { key: Page; label: string; icon: ReactNode }[] = [
    ...(can('users.view')
      ? [{ key: 'users' as const, label: 'User Management', icon: <Users className="w-[18px] h-[18px]" /> }]
      : []),
    ...(can('roles.view')
      ? [{ key: 'roles' as const, label: 'Roles', icon: <Shield className="w-[18px] h-[18px]" /> }]
      : []),
    ...(isSuperAdmin
      ? [
          { key: 'server-health' as const, label: 'Server Health', icon: <Activity className="w-[18px] h-[18px]" /> },
          { key: 'system-maintenance' as const, label: 'System Maintenance', icon: <Database className="w-[18px] h-[18px]" /> },
        ]
      : []),
    ...(can('audit.view')
      ? [{ key: 'audit-log' as const, label: 'Audit Log', icon: <ScrollText className="w-[18px] h-[18px]" /> }]
      : []),
  ]

  return (
    <aside
      aria-hidden={hidden}
      className={`hidden md:flex flex-col h-screen sticky top-0 shrink-0 bg-[#F6F9FC] dark:bg-[#0A2540] text-[#0A2540] dark:text-[#F6F9FC] transition-all duration-250 ease-out overflow-hidden ${
        hidden
          ? 'w-0 border-r-0 opacity-0 pointer-events-none'
          : 'w-[280px] border-r border-[#E3E8EE] dark:border-[#1D3B5E] opacity-100'
      }`}
    >
      <div className="w-[280px] flex flex-col h-full">
        {/* Brand Header + Hide Toggle */}
        <div className="h-16 px-4 border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between gap-2 shrink-0">
          <NodiumLogo variant="horizontal" size="sm" />
          <Button
            variant="ghost"
            size="sm"
            onClick={onHide}
            aria-label="Hide Sidebar"
            title="Hide Sidebar (Ctrl+B)"
            tabIndex={hidden ? -1 : undefined}
            className="!px-2 !min-w-0 shrink-0 !bg-transparent !border-[#E3E8EE] dark:!border-[#1D3B5E] hover:!bg-white dark:hover:!bg-[#112B4A]"
          >
            <PanelLeftClose className="w-4 h-4 text-[#697386] dark:text-[#ADBDCC]" />
          </Button>
        </div>

        {/* Nav */}
        <nav className="flex-1 py-4 px-3 flex flex-col gap-1 overflow-y-auto">
          {navItems.map(item => {
            const isActive = activePage === item.key
            return (
              <motion.button
                key={item.key}
                type="button"
                tabIndex={hidden ? -1 : undefined}
                onClick={() => setActivePage(item.key)}
                className={`relative flex items-center gap-3 px-3.5 py-2.5 rounded-[6px] text-sm font-medium text-left transition-colors w-full cursor-pointer ${
                  isActive
                    ? 'border-l-2 border-[#635BFF] dark:border-[#7A73FF] bg-[#635BFF]/[0.06] text-[#635BFF] dark:text-[#7A73FF] font-semibold'
                    : 'border-l-2 border-transparent text-[#425466] dark:text-[#ADBDCC] hover:bg-white dark:hover:bg-[#112B4A] hover:text-[#0A2540] dark:hover:text-[#F6F9FC]'
                }`}
                whileHover={{ x: 2 }}
                whileTap={{ scale: 0.98 }}
              >
                <div className="flex items-center justify-center">{item.icon}</div>
                <span className="truncate">{item.label}</span>
                {item.badge !== undefined && (
                  <span className="ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums bg-[#DF1B41] text-white">
                    {item.badge}
                  </span>
                )}
              </motion.button>
            )
          })}

          {adminNavItems.length > 0 && (
            <>
              <div className="text-[12px] font-semibold uppercase tracking-[0.05em] text-[#697386] dark:text-[#7B8DA3] px-3 pt-4 pb-1.5">
                ADMINISTRATOR
              </div>
              {adminNavItems.map(item => {
                const isActive = activePage === item.key
                return (
                  <motion.button
                    key={item.key}
                    type="button"
                    tabIndex={hidden ? -1 : undefined}
                    onClick={() => setActivePage(item.key)}
                    className={`relative flex items-center gap-3 px-3.5 py-2.5 rounded-[6px] text-sm font-medium text-left transition-colors w-full cursor-pointer ${
                      isActive
                        ? 'border-l-2 border-[#635BFF] dark:border-[#7A73FF] bg-[#635BFF]/[0.06] text-[#635BFF] dark:text-[#7A73FF] font-semibold'
                        : 'border-l-2 border-transparent text-[#425466] dark:text-[#ADBDCC] hover:bg-white dark:hover:bg-[#112B4A] hover:text-[#0A2540] dark:hover:text-[#F6F9FC]'
                    }`}
                    whileHover={{ x: 2 }}
                    whileTap={{ scale: 0.98 }}
                  >
                    <div className="flex items-center justify-center">{item.icon}</div>
                    <span>{item.label}</span>
                  </motion.button>
                )
              })}
            </>
          )}
        </nav>
      </div>
    </aside>
  )
}

function OfflineBanner({ onRetry }: { onRetry?: () => void }) {
  const { isOffline, lastSnapshotAt, retryingReachability, retryReachability } = usePwa()
  if (!isOffline) return null

  const snapshotLabel = (() => {
    if (!lastSnapshotAt) return null
    try {
      const dt = new Date(lastSnapshotAt)
      if (Number.isNaN(dt.getTime())) return null
      return new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(dt)
    } catch {
      return null
    }
  })()

  const handleRetry = async () => {
    const ok = await retryReachability()
    if (ok) {
      onRetry?.()
    }
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="w-full px-4 py-2 bg-[#FFBB00]/15 dark:bg-[#FFBB00]/15 border-b border-[#FFBB00]/35 text-[#7A5200] dark:text-[#FFD666] flex flex-wrap items-center justify-between gap-2 text-xs font-medium shrink-0"
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="w-3.5 h-3.5 shrink-0 text-[#B47800] dark:text-[#FFBB00]" />
        <span className="truncate">Offline Mode — Viewing cached read-only snapshot</span>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {snapshotLabel && (
          <span className="px-2 py-0.5 rounded-full bg-[#FFBB00]/20 text-[11px] font-mono tabular-nums">
            Snapshot: {snapshotLabel}
          </span>
        )}
        <button
          type="button"
          disabled={retryingReachability}
          onClick={() => void handleRetry()}
          className="px-2.5 py-1 rounded-md bg-[#0A2540] dark:bg-[#635BFF] text-white text-[11px] font-semibold hover:opacity-90 disabled:opacity-60 transition-opacity cursor-pointer"
        >
          {retryingReachability ? 'Checking...' : 'Retry Now'}
        </button>
      </div>
    </div>
  )
}

function BottomNav({
  activePage,
  setActivePage,
  ongoingIncidentCount = 0,
  onOpenLogout,
}: {
  activePage: Page
  setActivePage: (p: Page) => void
  ongoingIncidentCount?: number
  onOpenLogout: () => void
}) {
  const { user, hasPermission } = useAuth()
  const { isDark, toggleTheme } = useTheme()
  const { showToast } = useToast()
  const {
    isOffline,
    canInstall,
    isStandalone,
    isIosSafari,
    promptInstall,
    pushSupported,
    pushEnabled,
    pushBusy,
    enablePush,
    disablePush,
  } = usePwa()
  const [moreOpen, setMoreOpen] = useState(false)

  const isSuperAdmin = user?.is_system_admin === true
  const canAccessStatusPages = isSuperAdmin || (user?.allowed_status_groups?.length ?? 0) > 0
  const canViewDevices = hasPermission('device.view')
  const canViewMaps = hasPermission('maps.view')
  const canViewSettings = hasPermission('settings.view')

  const primaryTabs: { key: Page; label: string; icon: ReactNode; badge?: number }[] = [
    { key: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard className="w-5 h-5" /> },
    ...(canViewDevices
      ? [
          { key: 'device' as const, label: 'Devices', icon: <Server className="w-5 h-5" /> },
          { key: 'rack-view' as const, label: 'Rack', icon: <HardDrive className="w-5 h-5" /> },
          {
            key: 'incidents' as const,
            label: 'Incidents',
            icon: <AlertTriangle className="w-5 h-5" />,
            badge: ongoingIncidentCount > 0 ? ongoingIncidentCount : undefined,
          },
        ]
      : []),
  ]

  const secondaryItems: { key: Page; label: string; icon: ReactNode }[] = [
    ...(canViewDevices
      ? [{ key: 'topology' as const, label: 'Topology', icon: <Network className="w-4 h-4" /> }]
      : []),
    ...(canViewDevices
      ? [{ key: 'widgets' as const, label: 'Widgets', icon: <BarChart3 className="w-4 h-4" /> }]
      : []),
    ...(canViewMaps
      ? [{ key: 'maps' as const, label: 'Maps', icon: <MapPin className="w-4 h-4" /> }]
      : []),
    ...(canAccessStatusPages
      ? [{ key: 'status-pages' as const, label: 'Status Pages', icon: <Share2 className="w-4 h-4" /> }]
      : []),
    ...(canViewSettings
      ? [{ key: 'settings' as const, label: 'Settings', icon: <SettingsIcon className="w-4 h-4" /> }]
      : []),
    ...(hasPermission('users.view')
      ? [{ key: 'users' as const, label: 'User Management', icon: <Users className="w-4 h-4" /> }]
      : []),
    ...(isSuperAdmin
      ? [
          { key: 'server-health' as const, label: 'Server Health', icon: <Activity className="w-4 h-4" /> },
          { key: 'system-maintenance' as const, label: 'System Maintenance', icon: <Database className="w-4 h-4" /> },
          { key: 'audit-log' as const, label: 'Audit Log', icon: <ScrollText className="w-4 h-4" /> },
        ]
      : []),
  ]

  const isSecondaryActive = secondaryItems.some(item => item.key === activePage)

  const handleTogglePush = async (checked: boolean) => {
    const res = checked ? await enablePush() : await disablePush()
    showToast(
      res.ok ? (checked ? 'Push Alerts Enabled' : 'Push Alerts Disabled') : 'Push Alert Error',
      res.ok ? 'success' : 'error',
      res.message,
    )
  }

  return (
    <>
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-[64px] pb-[env(safe-area-inset-bottom)] flex items-stretch bg-white/95 dark:bg-[#0A2540]/95 backdrop-blur-md border-t border-[#E3E8EE] dark:border-[#1D3B5E]"
      >
        {primaryTabs.map(item => {
          const isActive = activePage === item.key
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActivePage(item.key)}
              className={`relative flex-1 flex flex-col items-center justify-center gap-1 min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
                isActive
                  ? 'text-[#635BFF] dark:text-[#7A73FF]'
                  : 'text-[#697386] dark:text-[#ADBDCC]'
              }`}
            >
              <div className="relative">
                {item.icon}
                {item.badge !== undefined && (
                  <span className="absolute -top-1.5 -right-2.5 px-1 min-w-[16px] h-4 rounded-full text-[9px] font-bold leading-4 text-center tabular-nums bg-[#DF1B41] text-white">
                    {item.badge > 99 ? '99+' : item.badge}
                  </span>
                )}
              </div>
              <span className="truncate max-w-full px-1">{item.label}</span>
            </button>
          )
        })}

        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          className={`relative flex-1 flex flex-col items-center justify-center gap-1 min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
            isSecondaryActive || moreOpen
              ? 'text-[#635BFF] dark:text-[#7A73FF]'
              : 'text-[#697386] dark:text-[#ADBDCC]'
          }`}
        >
          <Menu className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent
          title="Navigation & Tools"
          description={`${user?.username ?? 'User'} · ${user?.role_name ?? 'Operator'}`}
          className="!fixed !inset-x-0 !bottom-0 !top-auto !m-0 !w-full !max-w-none !rounded-b-none !rounded-t-2xl !max-h-[85vh]"
        >
          <div className="space-y-4">
            {secondaryItems.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {secondaryItems.map(item => {
                  const isActive = activePage === item.key
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => {
                        setActivePage(item.key)
                        setMoreOpen(false)
                      }}
                      className={`flex items-center gap-2.5 px-3 py-3 min-h-[44px] rounded-xl border text-left text-xs font-semibold transition-colors cursor-pointer ${
                        isActive
                          ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF] dark:border-[#7A73FF] dark:text-[#7A73FF]'
                          : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-[#0A2540] dark:text-[#F6F9FC]'
                      }`}
                    >
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </button>
                  )
                })}
              </div>
            )}

            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E]">
              <div className="flex items-center justify-between px-3.5 py-3 min-h-[44px]">
                <div className="flex items-center gap-2.5 text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                  <BellRing className="w-4 h-4 text-[#635BFF]" />
                  <span>Lock-Screen Push Alerts</span>
                </div>
                <Switch
                  checked={pushEnabled}
                  onCheckedChange={handleTogglePush}
                  disabled={!pushSupported || pushBusy || isOffline}
                  aria-label="Toggle Push Alerts"
                />
              </div>

              <button
                type="button"
                onClick={toggleTheme}
                className="w-full flex items-center justify-between px-3.5 py-3 min-h-[44px] text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] cursor-pointer"
              >
                <span className="flex items-center gap-2.5">
                  {isDark ? (
                    <Sun className="w-4 h-4 text-[#FFBB00]" />
                  ) : (
                    <Moon className="w-4 h-4 text-[#0A2540]" />
                  )}
                  <span>{isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
                </span>
              </button>

              {canInstall && (
                <button
                  type="button"
                  onClick={() => {
                    void promptInstall().then(accepted => {
                      if (accepted) setMoreOpen(false)
                    })
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-3 min-h-[44px] text-xs font-semibold text-[#635BFF] dark:text-[#7A73FF] cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>Install App</span>
                </button>
              )}

              {!canInstall && !isStandalone && isIosSafari && (
                <div className="px-3.5 py-2.5 text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                  iOS Tip: Tap <strong>Share → Add to Home Screen</strong> to install nodium.
                </div>
              )}
            </div>

            <Button
              type="button"
              variant="danger"
              className="w-full min-h-[44px] justify-center gap-2"
              onClick={() => {
                setMoreOpen(false)
                onOpenLogout()
              }}
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function TopBar({
  activePage,
  sidebarHidden,
  onShowSidebar,
  username,
  roleName,
  canViewSettings,
  onNavigateSettings,
  onLogout,
}: {
  activePage: Page
  sidebarHidden: boolean
  onShowSidebar: () => void
  username: string
  roleName: string
  canViewSettings: boolean
  onNavigateSettings: () => void
  onLogout: () => void
}) {
  const { canInstall, promptInstall } = usePwa()
  const titles: Record<Page, string> = {
    dashboard: 'Dashboard',
    device: 'Device Management',
    services: 'Service Monitoring',
    maps: 'Maps',
    'rack-view': 'Rack View',
    topology: 'Topology',
    widgets: 'Widgets',
    incidents: 'Incident Log',
    'status-pages': 'Status Pages',
    notifications: 'Notifications',
    users: 'User Management',
    roles: 'Roles & Permissions',
    'server-health': 'Server Health',
    'system-maintenance': 'System Maintenance',
    'audit-log': 'Audit Log',
    settings: 'Settings',
  }
  return (
    <header className="sticky top-0 z-30 flex items-center justify-between px-4 md:px-6 h-16 bg-white/95 dark:bg-[#0A2540]/95 backdrop-blur-sm border-b border-[#E3E8EE] dark:border-[#1D3B5E] shrink-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <div className="flex items-center md:hidden">
          <NodiumLogo variant="horizontal" size="sm" />
        </div>
        {sidebarHidden && (
          <div className="hidden md:flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={onShowSidebar}
              aria-label="Show Sidebar"
              title="Show Sidebar (Ctrl+B)"
              className="!px-2 !min-w-0"
            >
              <PanelLeftOpen className="w-4 h-4 text-[#0A2540] dark:text-[#F6F9FC]" />
            </Button>
            <NodiumLogo variant="icon" size="sm" />
            <span className="text-xs text-[#E3E8EE] dark:text-[#1D3B5E]">/</span>
          </div>
        )}
        <span className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC] truncate">
          {titles[activePage]}
        </span>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {canInstall && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void promptInstall()}
            className="gap-1.5 !h-9"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Install App</span>
          </Button>
        )}
        <NotificationCenter />
        <UserMenu
          username={username}
          roleName={roleName}
          canViewSettings={canViewSettings}
          isSettingsActive={activePage === 'settings'}
          onNavigateSettings={onNavigateSettings}
          onLogout={onLogout}
        />
      </div>
    </header>
  )
}

const PAGE_ROUTES: Record<Page, string> = {
  dashboard: '/dashboard',
  device: '/devices',
  services: '/monitors',
  maps: '/maps',
  'rack-view': '/rack-view',
  topology: '/topology',
  widgets: '/widgets',
  incidents: '/incidents',
  'status-pages': '/status-pages',
  notifications: '/notifications/channels',
  users: '/users',
  roles: '/roles',
  'server-health': '/server-health',
  'system-maintenance': '/system-maintenance',
  'audit-log': '/audit-log',
  settings: '/settings',
}

function getActivePageFromPath(pathname: string): Page {
  if (pathname.startsWith('/devices') || pathname.startsWith('/groups')) return 'device'
  if (pathname.startsWith('/monitors')) return 'services'
  if (pathname.startsWith('/maps')) return 'maps'
  if (pathname.startsWith('/rack-view')) return 'rack-view'
  if (pathname.startsWith('/topology')) return 'topology'
  if (pathname.startsWith('/widgets')) return 'widgets'
  if (pathname.startsWith('/incidents')) return 'incidents'
  if (pathname.startsWith('/status-pages')) return 'status-pages'
  if (pathname.startsWith('/notifications')) return 'notifications'
  if (pathname.startsWith('/users')) return 'users'
  if (pathname.startsWith('/roles')) return 'roles'
  if (pathname.startsWith('/server-health')) return 'server-health'
  if (pathname.startsWith('/system-maintenance')) return 'system-maintenance'
  if (pathname.startsWith('/audit-log')) return 'audit-log'
  if (pathname.startsWith('/settings')) return 'settings'
  return 'dashboard'
}

function AppShell() {
  const { user, isSuperAdmin, can, canAny, hasPermission, logout } = useAuth()
  const { resolvedFooter } = useBranding()
  const { showToast } = useToast()
  const { settings } = useSettings()
  const location = useLocation()
  const navigate = useNavigate()

  const activePage = getActivePageFromPath(location.pathname)
  const setActivePage = useCallback(
    (p: Page) => {
      navigate(PAGE_ROUTES[p])
    },
    [navigate],
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    try {
      const toRemove: string[] = []
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i)
        if (key && /^(dwdm|prtg)/i.test(key)) {
          toRemove.push(key)
        }
      }
      for (const k of toRemove) {
        window.localStorage.removeItem(k)
      }
      if (document.cookie) {
        for (const pair of document.cookie.split(';')) {
          const eqIdx = pair.indexOf('=')
          const name = (eqIdx >= 0 ? pair.slice(0, eqIdx) : pair).trim()
          if (name && /^(dwdm|prtg)/i.test(name)) {
            document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`
          }
        }
      }
    } catch {
      // ignore storage cleanup errors
    }
  }, [])
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [initialShareGroupId, setInitialShareGroupId] = useState<number | null>(null)
  const [focusedMapDeviceId, setFocusedMapDeviceId] = useState<number | null>(null)
  const canAccessStatusPages =
    isSuperAdmin || can('status_pages.view') || (user?.allowed_status_groups?.length ?? 0) > 0
  const canViewMaps = can('maps.view') || can('topology.view')

  const handleFocusDeviceOnMap = useCallback(
    (deviceId: number) => {
      setFocusedMapDeviceId(deviceId)
      navigate('/maps')
    },
    [navigate],
  )
  const [sseTick, setSseTick] = useState(0)
  const [incidentTick, setIncidentTick] = useState(0)
  const [ongoingIncidentCount, setOngoingIncidentCount] = useState(0)
  const [lastSseUpdate, setLastSseUpdate] = useState<SSEPingUpdate | null>(null)
  const [sidebarHidden, setSidebarHidden] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_HIDDEN_KEY) === 'true'
    } catch {
      return false
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_HIDDEN_KEY, String(sidebarHidden))
    } catch {
      // Ignore storage write errors
    }
  }, [sidebarHidden])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return
      if (e.key.toLowerCase() !== 'b') return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      setSidebarHidden(prev => !prev)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const toastAlertsEnabledRef = useRef(settings.toast_ping_alerts)
  useEffect(() => {
    toastAlertsEnabledRef.current = settings.toast_ping_alerts
  }, [settings.toast_ping_alerts])

  // Tracks per-device status across pages for anti-spam transition notifications
  const statusMapRef = useRef<Map<number, TrackedDevice>>(new Map())

  const canViewDevices = hasPermission('device.view')
  const syncDeviceRegistry = useCallback(async () => {
    if (!canViewDevices) {
      statusMapRef.current = new Map()
      return
    }
    try {
      const devices = await getDevices()
      const next = new Map<number, TrackedDevice>()
      for (const d of devices) {
        const existing = statusMapRef.current.get(d.id)
        next.set(d.id, {
          status: existing ? existing.status : d.last_status,
          name: d.name,
          ip: d.ip_address,
        })
      }
      statusMapRef.current = next
    } catch {
      // Initial sync failure handled silently; page views surface errors as needed
    }
  }, [canViewDevices])

  // Initial load populates status map without firing any transition toasts
  useEffect(() => {
    syncDeviceRegistry()
  }, [syncDeviceRegistry])

  const handleSSEUpdate = useCallback((update: SSEPingUpdate) => {
    setLastSseUpdate(update)
    setSseTick(t => t + 1)

    const tracked = statusMapRef.current.get(update.device_id)
    if (!tracked) {
      void syncDeviceRegistry()
      return
    }

    const prevStatus = tracked.status
    const nextStatus = update.status
    if (prevStatus === nextStatus) {
      return
    }

    tracked.status = nextStatus

    if (!toastAlertsEnabledRef.current) {
      return
    }

    if (nextStatus === 'DOWN') {
      showToast(
        `Ping Down: ${tracked.name}`,
        'error',
        `${tracked.ip} is unreachable (100% packet loss).`,
      )
    } else if ((prevStatus === 'DOWN' || prevStatus === 'WARN') && nextStatus === 'UP') {
      showToast(
        `Ping Up: ${tracked.name}`,
        'success',
        `${tracked.ip} is back online (${update.avg_ms.toFixed(1)} ms).`,
      )
    }
  }, [showToast, syncDeviceRegistry])

  const handleSSEReconnect = useCallback(() => {
    void syncDeviceRegistry()
    setSseTick(t => t + 1)
    setIncidentTick(t => t + 1)
  }, [syncDeviceRegistry])

  const handleIncidentSSE = useCallback(() => {
    setIncidentTick(t => t + 1)
  }, [])

  const handleSnmpDiscoverySSE = useCallback(
    (ev: SnmpDiscoverySseEvent) => {
      if (!ev.added_sensors || ev.added_sensors.length === 0) return
      const names = ev.added_sensors.map(s => s.name).join(', ')
      showToast(
        'Interface Auto-Discovered',
        'neutral',
        `Auto-discovered ${ev.added_sensors.length} new UP interface(s) on ${ev.device_name}: ${names}`,
      )
      setSseTick(t => t + 1)
    },
    [showToast],
  )

  const { isServerOnline } = useSSE(
    handleSSEUpdate,
    handleSSEReconnect,
    handleIncidentSSE,
    handleSnmpDiscoverySSE,
  )

  useEffect(() => {
    if (!canViewDevices) {
      setOngoingIncidentCount(0)
      return
    }
    let cancelled = false
    void getIncidents({ page: 1, page_size: 1, status: 'ongoing', range: 'all' })
      .then(res => {
        if (!cancelled) setOngoingIncidentCount(res.summary.ongoing_count)
      })
      .catch(() => {
        // Silent badge refresh failure
      })
    return () => {
      cancelled = true
    }
  }, [canViewDevices, incidentTick])

  return (
    <div className="flex min-h-screen w-full bg-white dark:bg-[#061424] text-[#0A2540] dark:text-[#F6F9FC]">
      <Sidebar
        activePage={activePage}
        setActivePage={setActivePage}
        hidden={sidebarHidden}
        onHide={() => setSidebarHidden(true)}
        ongoingIncidentCount={ongoingIncidentCount}
      />
      <div className="flex-1 flex flex-col min-w-0 min-h-screen w-full max-w-none">
        <TopBar
          activePage={activePage}
          sidebarHidden={sidebarHidden}
          onShowSidebar={() => setSidebarHidden(false)}
          username={user?.username ?? 'admin'}
          roleName={user?.role_name ?? 'Administrator'}
          canViewSettings={hasPermission('settings.view')}
          onNavigateSettings={() => setActivePage('settings')}
          onLogout={() => setLogoutOpen(true)}
        />
        <OfflineBanner onRetry={handleSSEReconnect} />
        <main className="flex-1 w-full max-w-none overflow-x-hidden overflow-y-auto px-4 py-4 md:px-6 md:py-5 pb-24 md:pb-8">
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route
              path="/dashboard"
              element={
                <DashboardPage
                  sseTick={sseTick}
                  lastSseUpdate={lastSseUpdate}
                  onShareGroup={
                    canAccessStatusPages
                      ? groupId => {
                          setInitialShareGroupId(groupId)
                          navigate(`/status-pages/new?group_id=${groupId}`)
                        }
                      : undefined
                  }
                />
              }
            />

            {/* Devices, Groups, Interfaces & SNMP Sensors */}
            <Route
              path="/devices"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <DevicePage
                    sseTick={sseTick}
                    onDevicesMutated={syncDeviceRegistry}
                    lastSseUpdate={lastSseUpdate}
                    onFocusDeviceOnMap={canViewMaps ? handleFocusDeviceOnMap : undefined}
                  />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/new"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.add_device') || hasPermission('device.edit')}
                >
                  <DeviceFormPage onDevicesMutated={syncDeviceRegistry} />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id/edit"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.actions') || hasPermission('device.edit')}
                >
                  <DeviceFormPage onDevicesMutated={syncDeviceRegistry} />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id/interfaces/:sensorId"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <InterfaceDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id/snmp/new"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.actions') || hasPermission('device.edit')}
                >
                  <SnmpSensorFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id/snmp/:sensorId/edit"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.actions') || hasPermission('device.edit')}
                >
                  <SnmpSensorFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id/:tab"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <DeviceDetailPage
                    onPingTriggered={syncDeviceRegistry}
                    onSnmpChanged={syncDeviceRegistry}
                    lastSseUpdate={lastSseUpdate}
                  />
                </ProtectedRoute>
              }
            />
            <Route
              path="/devices/:id"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <DeviceDetailPage
                    onPingTriggered={syncDeviceRegistry}
                    onSnmpChanged={syncDeviceRegistry}
                    lastSseUpdate={lastSseUpdate}
                  />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/new"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.add_group') || hasPermission('device.edit')}
                >
                  <GroupFormPage onDevicesMutated={syncDeviceRegistry} />
                </ProtectedRoute>
              }
            />
            <Route
              path="/groups/:id/edit"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.actions') || hasPermission('device.edit')}
                >
                  <GroupFormPage onDevicesMutated={syncDeviceRegistry} />
                </ProtectedRoute>
              }
            />

            {/* Maps & Rack View */}
            <Route
              path="/maps"
              element={
                <ProtectedRoute allowed={canViewMaps}>
                  <MapsPage
                    lastSseUpdate={lastSseUpdate}
                    sseConnected={isServerOnline}
                    focusDeviceId={focusedMapDeviceId}
                    onFocusHandled={() => setFocusedMapDeviceId(null)}
                  />
                </ProtectedRoute>
              }
            />
            <Route
              path="/rack-view"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <RackViewPage
                    lastSseUpdate={lastSseUpdate}
                    onNavigateToDevices={() => navigate('/devices')}
                  />
                </ProtectedRoute>
              }
            />

            {/* Topology */}
            <Route
              path="/topology"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <TopologyPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/topology/nodes/new"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.edit') || hasPermission('device.actions')}
                >
                  <TopologyNodeFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/topology/nodes/:id/edit"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.edit') || hasPermission('device.actions')}
                >
                  <TopologyNodeFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/topology/links/new"
              element={
                <ProtectedRoute
                  allowed={isSuperAdmin || hasPermission('device.edit') || hasPermission('device.actions')}
                >
                  <TopologyLinkFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/topology/logs"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <TopologyLogsPage />
                </ProtectedRoute>
              }
            />

            {/* Widgets */}
            <Route
              path="/widgets"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <WidgetsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/widgets/new"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <WidgetFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/widgets/:id/edit"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <WidgetFormPage />
                </ProtectedRoute>
              }
            />

            {/* Incidents */}
            <Route
              path="/incidents"
              element={
                <ProtectedRoute allowed={canViewDevices}>
                  <IncidentLogPage incidentTick={incidentTick} lastSseUpdate={lastSseUpdate} />
                </ProtectedRoute>
              }
            />

            {/* Status Pages */}
            <Route
              path="/status-pages"
              element={
                <ProtectedRoute allowed={canAccessStatusPages}>
                  <StatusPagesPanel
                    initialCreateGroupId={initialShareGroupId}
                    onConsumedInitialGroup={() => setInitialShareGroupId(null)}
                  />
                </ProtectedRoute>
              }
            />
            <Route
              path="/status-pages/new"
              element={
                <ProtectedRoute allowed={canAccessStatusPages}>
                  <StatusPageFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/status-pages/:id/edit"
              element={
                <ProtectedRoute allowed={canAccessStatusPages}>
                  <StatusPageFormPage />
                </ProtectedRoute>
              }
            />

            {/* Users, Roles & Admin */}
            <Route
              path="/users"
              element={
                <ProtectedRoute allowed={hasPermission('users.view')}>
                  <UsersPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/users/new"
              element={
                <ProtectedRoute allowed={isSuperAdmin || hasPermission('users.create')}>
                  <UserFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/users/:id/edit"
              element={
                <ProtectedRoute allowed={isSuperAdmin || hasPermission('users.edit')}>
                  <UserFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/roles"
              element={
                <ProtectedRoute allowed={can('roles.view')}>
                  <RolesPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/roles/new"
              element={
                <ProtectedRoute allowed={can('roles.manage')}>
                  <RoleFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/roles/:id/edit"
              element={
                <ProtectedRoute allowed={can('roles.view')}>
                  <RoleFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/server-health"
              element={
                <ProtectedRoute allowed={isSuperAdmin}>
                  <ServerHealthPanel />
                </ProtectedRoute>
              }
            />
            <Route
              path="/system-maintenance"
              element={
                <ProtectedRoute allowed={isSuperAdmin}>
                  <SystemMaintenancePanel />
                </ProtectedRoute>
              }
            />
            <Route
              path="/audit-log"
              element={
                <ProtectedRoute allowed={can('audit.view')}>
                  <AuditLogPanel />
                </ProtectedRoute>
              }
            />
            <Route
              path="/monitors"
              element={
                <ProtectedRoute allowed={can('monitors.view')}>
                  <MonitorsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/monitors/new"
              element={
                <ProtectedRoute allowed={can('monitors.create')}>
                  <MonitorFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/monitors/:id"
              element={
                <ProtectedRoute allowed={can('monitors.view')}>
                  <MonitorDetailPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/monitors/:id/edit"
              element={
                <ProtectedRoute allowed={can('monitors.edit')}>
                  <MonitorFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications/channels"
              element={
                <ProtectedRoute allowed={can('notifications.view')}>
                  <NotificationChannelsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications/channels/new"
              element={
                <ProtectedRoute allowed={can('notifications.manage')}>
                  <NotificationChannelFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications/channels/:id/edit"
              element={
                <ProtectedRoute allowed={can('notifications.manage')}>
                  <NotificationChannelFormPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/notifications/logs"
              element={
                <ProtectedRoute allowed={can('notifications.logs.view')}>
                  <NotificationLogsPage />
                </ProtectedRoute>
              }
            />
            <Route
              path="/settings"
              element={
                <ProtectedRoute allowed={canAny(['settings.view', 'branding.manage', 'notifications.view'])}>
                  <SettingsPage />
                </ProtectedRoute>
              }
            />
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </main>
        <footer className="w-full mt-auto py-3.5 px-6 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-white/80 dark:bg-[#0A2540]/80 text-center text-[12px] text-[#697386] dark:text-[#8898AA]">
          {resolvedFooter}
        </footer>
      </div>
      <BottomNav
        activePage={activePage}
        setActivePage={setActivePage}
        ongoingIncidentCount={ongoingIncidentCount}
        onOpenLogout={() => setLogoutOpen(true)}
      />
      <LogoutConfirmDialog
        open={logoutOpen}
        onOpenChange={setLogoutOpen}
        username={user?.username ?? 'admin'}
        onConfirm={async () => {
          await logout()
          showToast('Signed Out', 'neutral', 'You have been signed out safely.')
        }}
      />
    </div>
  )
}

function LogoutConfirmDialog({
  open,
  onOpenChange,
  username,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  username: string
  onConfirm: () => Promise<void>
}) {
  const [signingOut, setSigningOut] = useState(false)

  const handleConfirm = async () => {
    if (signingOut) return
    setSigningOut(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!signingOut) onOpenChange(next) }}>
      <DialogContent
        title="Sign Out"
        description={`Are you sure you want to sign out from "${username}"? You will need your authenticator app to sign back in.`}
      >
        <div className="space-y-5">
          <hr className="section-divider" />
          <div className="flex items-center justify-end gap-3">
            <Button
              type="button"
              variant="ghost"
              disabled={signingOut}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={signingOut}
              onClick={() => void handleConfirm()}
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function AuthGate() {
  const { user, loading } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen w-full bg-[#F6F9FC] dark:bg-[#061424] text-[#0A2540] dark:text-[#F6F9FC] flex flex-col items-center justify-center gap-4 px-4">
        <NodiumLogo variant="horizontal" size="md" />
        <p className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
          Verifying session...
        </p>
      </div>
    )
  }

  if (!user) {
    return <AuthPage />
  }

  return (
    <SettingsProvider key={user.id}>
      <AppShell />
    </SettingsProvider>
  )
}

export default function App() {
  const publicStatusMatch =
    typeof window !== 'undefined'
      ? window.location.pathname.match(/^\/status\/([^/]+)\/?$/)
      : null
  const publicToken = publicStatusMatch ? decodeURIComponent(publicStatusMatch[1]) : null

  return (
    <BrowserRouter>
      <ThemeProvider>
        <BrandingProvider>
          <PwaProvider>
            {publicToken ? (
              <PublicStatusPage token={publicToken} />
            ) : (
              <ToastProvider>
                <AuthProvider>
                  <AuthGate />
                </AuthProvider>
              </ToastProvider>
            )}
          </PwaProvider>
        </BrandingProvider>
      </ThemeProvider>
    </BrowserRouter>
  )
}
