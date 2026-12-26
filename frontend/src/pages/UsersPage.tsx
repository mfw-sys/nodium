import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Laptop,
  LogOut,
  Monitor,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  ShieldPlus,
  Smartphone,
  Trash2,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react'
import {
  deleteUser,
  getActiveSessions,
  getUsers,
  resetUserTotp,
  revokeOtherSessions,
  revokeSession,
  toggleUser,
} from '../api'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DropdownMenu,
  SearchField,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../components/arc'
import { DeleteConfirmDialog } from '../components/DeleteConfirmDialog'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useSettings } from '../contexts/SettingsContext'
import { useListReturnState } from '../hooks/useListReturnState'
import type { ActiveSessionItem, AuthUser } from '../types'

function formatRelativeActivity(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return '-'
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 15) return 'Just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d ago`
}

function renderClientIcon(osName: string, browserName: string) {
  const lowerOs = osName.toLowerCase()
  const lowerBrowser = browserName.toLowerCase()
  if (lowerOs.includes('android') || lowerOs.includes('ios')) {
    return <Smartphone className="w-4 h-4 text-[#425466] dark:text-[#ADBDCC] shrink-0" />
  }
  if (lowerOs.includes('mac') || lowerOs.includes('windows') || lowerOs.includes('linux')) {
    return <Laptop className="w-4 h-4 text-[#425466] dark:text-[#ADBDCC] shrink-0" />
  }
  if (lowerBrowser.includes('curl') || lowerBrowser.includes('python') || lowerBrowser.includes('api')) {
    return <Globe className="w-4 h-4 text-[#425466] dark:text-[#ADBDCC] shrink-0" />
  }
  return <Monitor className="w-4 h-4 text-[#425466] dark:text-[#ADBDCC] shrink-0" />
}

export default function UsersPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()
  useListReturnState('users')

  const { user: currentUser, isSuperAdmin, hasPermission, logout } = useAuth()
  const { formatDateTime } = useSettings()
  const { showToast } = useToast()

  const [activeTab, setActiveTab] = useState<'users' | 'sessions'>('users')
  const [users, setUsers] = useState<AuthUser[]>([])
  const [loading, setLoading] = useState(true)
  const search = searchParams.get('search') ?? ''
  const setSearch = useCallback(
    (val: string) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          if (val) next.set('search', val)
          else next.delete('search')
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )
  const [deleteTarget, setDeleteTarget] = useState<AuthUser | null>(null)
  const [setupTokenInfo, setSetupTokenInfo] = useState<{ username: string; token: string } | null>(
    () => (location.state as { setupTokenInfo?: { username: string; token: string } } | null)?.setupTokenInfo ?? null,
  )

  const [sessions, setSessions] = useState<ActiveSessionItem[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState<ActiveSessionItem | null>(null)
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false)
  const [revokingSession, setRevokingSession] = useState(false)

  const canCreate = hasPermission('users.create')
  const canEdit = hasPermission('users.edit')
  const canDelete = hasPermission('users.delete')
  const canManageRoles = canCreate || canEdit || canDelete

  const loadSessions = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!isSuperAdmin) return
      if (!opts?.silent) setSessionsLoading(true)
      try {
        const list = await getActiveSessions()
        setSessions(list)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load active sessions'
        showToast(msg, 'error')
      } finally {
        setSessionsLoading(false)
      }
    },
    [isSuperAdmin, showToast]
  )

  const loadData = useCallback(async () => {
    try {
      const userList = await getUsers()
      setUsers(userList)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load users'
      showToast(msg, 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadData()
  }, [loadData])

  useEffect(() => {
    if (isSuperAdmin) {
      void loadSessions()
    } else {
      setSessions([])
      if (activeTab === 'sessions') setActiveTab('users')
    }
  }, [isSuperAdmin, activeTab, loadSessions])

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return users
    return users.filter(
      u =>
        u.username.toLowerCase().includes(q) ||
        (u.role_name && u.role_name.toLowerCase().includes(q)),
    )
  }, [users, search])

  const handleToggle = async (target: AuthUser) => {
    try {
      const res = await toggleUser(target.id)
      showToast(
        res.is_active ? `User "${target.username}" activated` : `User "${target.username}" deactivated`,
        res.is_active ? 'success' : 'neutral',
      )
      await loadData()
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update user status', 'error')
    }
  }

  const handleResetTotp = async (target: AuthUser) => {
    try {
      const updated = await resetUserTotp(target.id)
      if (currentUser?.id === target.id) {
        showToast(
          `Authenticator reset for "${target.username}". Please set up your new authenticator.`,
          'neutral',
        )
        await logout()
        return
      }
      showToast(`Authenticator reset for "${target.username}"`, 'success')
      if (updated.setup_token) {
        setSetupTokenInfo({ username: updated.username, token: updated.setup_token })
      }
      await loadData()
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reset authenticator', 'error')
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    try {
      await deleteUser(deleteTarget.id)
      showToast(`User "${deleteTarget.username}" deleted`, 'success')
      await loadData()
      if (isSuperAdmin) {
        await loadSessions({ silent: true })
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete user', 'error')
      throw err
    }
  }

  const handleConfirmRevokeSession = async () => {
    if (!revokeTarget) return
    setRevokingSession(true)
    try {
      const res = await revokeSession(revokeTarget.session_id)
      showToast(`Session for "${res.username}" revoked`, 'success')
      setRevokeTarget(null)
      await loadSessions({ silent: true })
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to revoke session', 'error')
    } finally {
      setRevokingSession(false)
    }
  }

  const handleConfirmRevokeOthers = async () => {
    setRevokingSession(true)
    try {
      const res = await revokeOtherSessions()
      showToast(
        res.revoked_count > 0
          ? `Revoked ${res.revoked_count} other active session(s)`
          : 'No other active sessions to revoke',
        'success'
      )
      setRevokeOthersOpen(false)
      await loadSessions({ silent: true })
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to revoke sessions', 'error')
    } finally {
      setRevokingSession(false)
    }
  }

  const otherSessionCount = sessions.filter(s => !s.is_current).length

  return (
    <div className="w-full max-w-none space-y-6">
      <Tabs
        defaultValue="users"
        value={activeTab}
        onValueChange={val => setActiveTab(val === 'sessions' ? 'sessions' : 'users')}
      >
        {isSuperAdmin && (
          <div className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] pb-3">
            <TabsList>
              <TabsTrigger value="users">
                <span className="inline-flex items-center gap-2">
                  <Users className="w-4 h-4" />
                  User Management
                </span>
              </TabsTrigger>
              <TabsTrigger value="sessions">
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4" />
                  Active Session Manager
                  <Badge tone="neutral" size="sm" pill>
                    {sessions.length}
                  </Badge>
                </span>
              </TabsTrigger>
            </TabsList>
          </div>
        )}

        <TabsContent value="users" className="space-y-6">
          {/* Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
                User Management
              </h1>
              <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-1">
                Manage user accounts, role-based permissions, and authentication credentials (TOTP / Password).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="w-full sm:w-64">
                <SearchField
                  label="Search users"
                  hideLabel
                  placeholder="Search username or role..."
                  value={search}
                  onValueChange={setSearch}
                />
              </div>
              {canManageRoles && (
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => navigate('/roles')}
                  className="whitespace-nowrap border-[#30B130] text-[#30B130] hover:bg-[#30B130]/10 dark:border-[#38C938] dark:text-[#38C938] dark:hover:bg-[#38C938]/10"
                >
                  <ShieldPlus className="w-4 h-4" />
                  Add Roles & Permissions
                </Button>
              )}
              {canCreate && (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => navigate('/users/new')}
                  className="whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Add User
                </Button>
              )}
            </div>
          </div>

          {/* Users Table */}
          <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                <th className="py-3 px-4">Username</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Authentication</th>
                <th className="py-3 px-4">Last Login</th>
                <th className="py-3 px-4">Created At</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                    Loading users...
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center">
                    <div className="flex flex-col items-center gap-2 text-[#425466] dark:text-[#ADBDCC]">
                      <Users className="w-8 h-8 opacity-40" />
                      <p className="text-sm font-medium">
                        {search.trim() ? 'No matching users found.' : 'No users available.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredUsers.map(u => {
                  const isSelf = currentUser?.id === u.id
                  const menuItems: Parameters<typeof DropdownMenu>[0]['items'] = []

                  if (canEdit) {
                    menuItems.push({
                      label: 'Assign Roles & Permission',
                      icon: <Shield className="w-4 h-4" />,
                      onSelect: () => navigate(`/users/${u.id}/edit`),
                    })
                    menuItems.push({
                      label: u.is_active ? 'Deactivate' : 'Activate',
                      icon: u.is_active ? (
                        <UserX className="w-4 h-4" />
                      ) : (
                        <UserCheck className="w-4 h-4" />
                      ),
                      disabled: isSelf,
                      onSelect: () => {
                        void handleToggle(u)
                      },
                    })
                    menuItems.push({
                      label: 'Reset Credentials',
                      icon: <KeyRound className="w-4 h-4" />,
                      onSelect: () => {
                        void handleResetTotp(u)
                      },
                    })
                  }

                  if (canDelete) {
                    menuItems.push({
                      label: 'Delete User',
                      icon: <Trash2 className="w-4 h-4" />,
                      destructive: true,
                      separatorBefore: menuItems.length > 0,
                      disabled: isSelf,
                      onSelect: () => setDeleteTarget(u),
                    })
                  }

                  return (
                    <tr
                      key={u.id}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E]/60 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {u.username}
                          </span>
                          {isSelf && (
                            <Badge tone="info" size="sm">
                              You
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {u.role_name === 'Administrator' ? (
                          <Badge color="teal" size="sm">
                            Administrator
                          </Badge>
                        ) : u.role_name ? (
                          <Badge tone="info" size="sm">
                            {u.role_name}
                          </Badge>
                        ) : (
                          <Badge tone="neutral" size="sm">
                            Unassigned
                          </Badge>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {u.is_active ? (
                          <Badge tone="success" size="sm" dot>
                            Active
                          </Badge>
                        ) : (
                          <Badge tone="neutral" size="sm" dot>
                            Inactive
                          </Badge>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="neutral" size="sm">
                            {u.auth_mode === 'totp' || u.role_name === 'Administrator'
                              ? 'Authenticator (TOTP)'
                              : 'Password'}
                          </Badge>
                          {(u.credentials_configured ?? u.totp_configured) ? (
                            <Badge color="teal" size="sm" icon={<ShieldCheck className="w-3 h-3" />}>
                              Active
                            </Badge>
                          ) : (
                            <Badge tone="warning" size="sm" dot>
                              Pending Setup
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-[#4B5563] dark:text-[#D1D5DB] tabular-nums whitespace-nowrap">
                        {u.last_login_at ? formatDateTime(u.last_login_at) : '-'}
                      </td>
                      <td className="py-3.5 px-4 text-[#425466] dark:text-[#ADBDCC] tabular-nums whitespace-nowrap">
                        {u.created_at ? formatDateTime(u.created_at) : '-'}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {menuItems.length > 0 ? (
                          <div className="inline-flex justify-end">
                            <DropdownMenu
                              ariaLabel={`Actions for ${u.username}`}
                              icon={<MoreHorizontal className="w-4 h-4" />}
                              items={menuItems}
                            />
                          </div>
                        ) : (
                          <span className="text-xs text-[#9CA3AF]">-</span>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* One-Time Setup Token Dialog */}
      <SetupTokenDialog
        info={setupTokenInfo}
        onClose={() => setSetupTokenInfo(null)}
      />

      {/* Delete Confirmation Dialog */}
      <DeleteConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={open => {
          if (!open) setDeleteTarget(null)
        }}
        title="Delete User"
        description={
          deleteTarget
            ? `Permanently delete user "${deleteTarget.username}"? All active sessions for this user will be immediately revoked.`
            : ''
        }
        confirmLabel="Delete User"
        onConfirm={handleConfirmDelete}
      />
        </TabsContent>

        {isSuperAdmin && (
          <TabsContent value="sessions" className="space-y-6">
            {/* Active Session Manager Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
                  Active Session Manager
                </h1>
                <p className="text-sm text-[#425466] dark:text-[#ADBDCC] mt-1">
                  Inspect live authenticated sessions across browsers and revoke compromised or stale access immediately.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadSessions()}
                  loading={sessionsLoading}
                >
                  <RefreshCw className="w-4 h-4" />
                  Refresh
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={sessionsLoading || otherSessionCount === 0}
                  onClick={() => setRevokeOthersOpen(true)}
                >
                  <LogOut className="w-4 h-4" />
                  Revoke All Other Sessions ({otherSessionCount})
                </Button>
              </div>
            </div>

            {/* Sessions Table */}
            <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                      <th className="py-3 px-4">User</th>
                      <th className="py-3 px-4">IP Address</th>
                      <th className="py-3 px-4">Browser / OS</th>
                      <th className="py-3 px-4">Last Activity</th>
                      <th className="py-3 px-4">Expires</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                    {sessionsLoading && sessions.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                          Loading active sessions...
                        </td>
                      </tr>
                    ) : sessions.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                          No active sessions found.
                        </td>
                      </tr>
                    ) : (
                      sessions.map(s => (
                        <tr
                          key={s.session_id}
                          className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors"
                        >
                          <td className="py-3.5 px-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                                {s.username}
                              </span>
                              {s.role_name && (
                                <Badge tone="neutral" size="sm" pill>
                                  {s.role_name}
                                </Badge>
                              )}
                              {s.is_current && (
                                <Badge color="teal" size="sm" pill dot>
                                  Current Session
                                </Badge>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-xs text-[#4B5563] dark:text-[#D1D5DB] tabular-nums whitespace-nowrap">
                            {s.ip_address}
                          </td>
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div
                              className="inline-flex items-center gap-2 text-xs text-[#4B5563] dark:text-[#D1D5DB]"
                              title={s.user_agent || `${s.browser} on ${s.os}`}
                            >
                              {renderClientIcon(s.os, s.browser)}
                              <span>
                                {s.browser} Â· {s.os}
                              </span>
                            </div>
                          </td>
                          <td
                            className="py-3.5 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB] whitespace-nowrap tabular-nums"
                            title={formatDateTime(s.last_activity_at)}
                          >
                            {formatRelativeActivity(s.last_activity_at)}
                          </td>
                          <td className="py-3.5 px-4 text-xs text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap tabular-nums">
                            {formatDateTime(s.expires_at)}
                          </td>
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={s.is_current}
                              onClick={() => setRevokeTarget(s)}
                            >
                              <LogOut className="w-3.5 h-3.5" />
                              Revoke
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Confirm Single Session Revoke */}
            <Dialog
              open={revokeTarget !== null}
              onOpenChange={open => {
                if (!open && !revokingSession) setRevokeTarget(null)
              }}
            >
              <DialogContent
                title="Revoke Active Session"
                description={
                  revokeTarget
                    ? `Immediately terminate the active session for "${revokeTarget.username}" (${revokeTarget.ip_address} Â· ${revokeTarget.browser} on ${revokeTarget.os})? They will be forced to sign in again.`
                    : ''
                }
                className="max-w-md"
              >
                <div className="flex justify-end gap-2 pt-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={revokingSession}
                    onClick={() => setRevokeTarget(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    loading={revokingSession}
                    onClick={() => void handleConfirmRevokeSession()}
                  >
                    Revoke Session
                  </Button>
                </div>
              </DialogContent>
            </Dialog>

            {/* Confirm Revoke All Other Sessions */}
            <Dialog
              open={revokeOthersOpen}
              onOpenChange={open => {
                if (!open && !revokingSession) setRevokeOthersOpen(false)
              }}
            >
              <DialogContent
                title="Revoke All Other Sessions"
                description={`Terminate all ${otherSessionCount} other active session(s) across all users while keeping your current session signed in?`}
                className="max-w-md"
              >
                <div className="flex justify-end gap-2 pt-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={revokingSession}
                    onClick={() => setRevokeOthersOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    loading={revokingSession}
                    onClick={() => void handleConfirmRevokeOthers()}
                  >
                    Revoke All Others
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          </TabsContent>
        )}
      </Tabs>
    </div>
  )
}

function SetupTokenDialog({
  info,
  onClose,
}: {
  info: { username: string; token: string } | null
  onClose: () => void
}) {
  const { showToast } = useToast()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setCopied(false)
  }, [info])

  const handleCopy = async () => {
    if (!info) return
    try {
      await navigator.clipboard.writeText(info.token)
      setCopied(true)
      showToast('Setup token copied', 'success')
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      showToast('Failed to copy setup token', 'error')
    }
  }

  return (
    <Dialog open={info !== null} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        title="One-Time Setup Token"
        description={
          info
            ? `Share this one-time token securely with "${info.username}". It is required for their first-time credential setup and will not be shown again.`
            : ''
        }
      >
        {info && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                Setup Token (Expires in 24h)
              </div>
              <div className="flex items-center justify-between gap-2">
                <code className="text-xs sm:text-sm font-mono break-all text-[#0A2540] dark:text-[#F6F9FC] select-all">
                  {info.token}
                </code>
                <Button type="button" variant="secondary" size="sm" onClick={() => void handleCopy()}>
                  {copied ? <Check className="w-3.5 h-3.5 text-[#16A34A]" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
            </div>

            <div className="flex justify-end">
              <Button type="button" variant="primary" onClick={onClose}>
                Done
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
