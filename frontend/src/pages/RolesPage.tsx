import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy, Eye, Loader2, Pencil, Plus, Shield, Trash2, Users } from 'lucide-react'
import { Badge, Button, Dialog, DialogContent } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useListReturnState } from '../hooks/useListReturnState'
import { cloneRole, deleteRole, getPermissionsCatalog, getRoles } from '../api'
import type { Role } from '../types'

export default function RolesPage() {
  useListReturnState('roles')
  const navigate = useNavigate()
  const { can, refreshUser } = useAuth()
  const { showToast } = useToast()
  const canManage = can('roles.manage')

  const [roles, setRoles] = useState<Role[]>([])
  const [totalCatalogPerms, setTotalCatalogPerms] = useState(0)
  const [loading, setLoading] = useState(true)
  const [cloningId, setCloningId] = useState<number | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Role | null>(null)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [rList, cat] = await Promise.all([getRoles(), getPermissionsCatalog()])
      setRoles(rList)
      setTotalCatalogPerms(cat.all_keys.length)
    } catch (err) {
      showToast(
        'Failed to Load Roles',
        'error',
        err instanceof Error ? err.message : 'Unable to fetch roles',
      )
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void load()
  }, [load])

  const handleClone = async (r: Role) => {
    setCloningId(r.id)
    try {
      const cloned = await cloneRole(r.id)
      showToast('Role Cloned', 'success', `Created "${cloned.name}".`)
      navigate(`/roles/${cloned.id}/edit`)
    } catch (err) {
      showToast('Clone Failed', 'error', err instanceof Error ? err.message : 'Unable to clone role')
    } finally {
      setCloningId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try {
      await deleteRole(deleteTarget.id)
      showToast('Role Deleted', 'success', `"${deleteTarget.name}" has been deleted.`)
      setDeleteTarget(null)
      await load()
      await refreshUser()
    } catch (err) {
      showToast('Delete Failed', 'error', err instanceof Error ? err.message : 'Unable to delete role')
    } finally {
      setDeleting(false)
    }
  }

  const systemCount = roles.filter(r => r.is_system).length
  const customCount = roles.length - systemCount
  const totalAssignedUsers = roles.reduce((acc, r) => acc + (r.user_count || 0), 0)

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Users & Roles', to: '/users' },
          { label: 'Roles & Permissions' },
        ]}
        title="Roles & Permissions"
        subtitle="Manage granular 14-module permissions and group-scoped access policies."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => navigate('/users')}>
              <Users className="w-4 h-4 mr-1.5" />
              User Management
            </Button>
            {canManage && (
              <Button variant="primary" size="sm" onClick={() => navigate('/roles/new')}>
                <Plus className="w-4 h-4 mr-1.5" />
                Create Role
              </Button>
            )}
          </div>
        }
      />

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Total Roles</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
            {roles.length}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">System Presets</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#635BFF] tabular-nums">
            {systemCount}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Custom Roles</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
            {customCount}
          </div>
        </div>
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-4">
          <div className="text-xs font-medium text-[#697386] dark:text-[#ADBDCC]">Assigned Users</div>
          <div className="mt-1 text-2xl font-bold font-mono text-[#30B130] tabular-nums">
            {totalAssignedUsers}
          </div>
        </div>
      </div>

      {/* Roles Table */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] overflow-hidden">
        {loading ? (
          <div className="p-10 flex items-center justify-center gap-2 text-sm text-[#697386]">
            <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading roles...
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] text-[11px] uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                  <th className="py-3 px-4 font-semibold">Role</th>
                  <th className="py-3 px-4 font-semibold">Description</th>
                  <th className="py-3 px-4 font-semibold">Permissions</th>
                  <th className="py-3 px-4 font-semibold">Group Scope</th>
                  <th className="py-3 px-4 font-semibold text-right">Users</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
                {roles.map(r => {
                  const isAdminRole = r.name.toLowerCase() === 'administrator' || r.permissions.includes('*')
                  const permCount = r.permissions.length
                  const allowedGroups = r.allowed_groups ?? []
                  const canDelete = !r.is_system && (r.user_count || 0) === 0
                  const deleteTooltip = r.is_system
                    ? 'System preset roles cannot be deleted'
                    : (r.user_count || 0) > 0
                      ? `Reassign ${r.user_count} active user(s) before deleting`
                      : 'Delete Role'
                  return (
                    <tr
                      key={r.id}
                      className="hover:bg-[#F6F9FC]/70 dark:hover:bg-[#112B4A]/60 transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-2">
                          <Shield className={`w-4 h-4 shrink-0 ${isAdminRole ? 'text-[#635BFF]' : 'text-[#697386]'}`} />
                          <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{r.name}</span>
                          <Badge tone={r.is_system ? 'info' : 'neutral'} size="sm">
                            {r.is_system ? 'System' : 'Custom'}
                          </Badge>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#425466] dark:text-[#ADBDCC] max-w-[280px]">
                        <span className="line-clamp-2">{r.description || '—'}</span>
                      </td>
                      <td className="py-3.5 px-4">
                        {isAdminRole ? (
                          <Badge tone="success" size="sm" pill>All Permissions (*)</Badge>
                        ) : (
                          <span className="font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tabular-nums">
                            {permCount} / {totalCatalogPerms || permCount} permissions
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {isAdminRole || allowedGroups.length === 0 ? (
                          <Badge tone="neutral" size="sm">All Groups</Badge>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {allowedGroups.slice(0, 2).map(g => (
                              <Badge key={g} tone="warning" size="sm">{g}</Badge>
                            ))}
                            {allowedGroups.length > 2 && (
                              <Badge tone="neutral" size="sm">+{allowedGroups.length - 2}</Badge>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums">
                        {r.user_count}
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex items-center justify-end gap-1">
                          {canManage && !isAdminRole && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={cloningId === r.id}
                              onClick={() => void handleClone(r)}
                              title="Clone Role"
                            >
                              {cloningId === r.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => navigate(`/roles/${r.id}/edit`)}
                            title={isAdminRole || !canManage ? 'View Role' : 'Edit Role'}
                          >
                            {isAdminRole || !canManage ? (
                              <Eye className="w-3.5 h-3.5" />
                            ) : (
                              <Pencil className="w-3.5 h-3.5" />
                            )}
                          </Button>
                          {canManage && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={!canDelete}
                              onClick={() => setDeleteTarget(r)}
                              title={deleteTooltip}
                              className="!text-[#DF1B41] hover:!bg-[#DF1B41]/10 disabled:opacity-35"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent title="Delete Custom Role" className="max-w-md">
          <div className="space-y-4">
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Are you sure you want to delete the role <strong>{deleteTarget?.name}</strong>?
            </p>
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" disabled={deleting} onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                loading={deleting}
                onClick={() => void handleConfirmDelete()}
                className="!bg-[#DF1B41] hover:!bg-[#C41638]"
              >
                Delete Role
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
