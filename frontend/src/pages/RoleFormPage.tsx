import { type FormEvent, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Lock, Loader2, Search } from 'lucide-react'
import { Badge, Button, Checkbox } from '../components/arc'
import { FormPageLayout } from '../components/FormPageLayout'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  createRole,
  getGroups,
  getPermissionsCatalog,
  getRole,
  updateRole,
} from '../api'
import type { Group, PermissionsCatalogResponse } from '../types'

const CONTROL_CLS =
  'w-full h-[40px] box-border px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-sm text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40 focus:border-[#635BFF]'
const LABEL_CLS = 'block text-xs font-semibold text-[#425466] dark:text-[#ADBDCC] mb-1.5'

export default function RoleFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = Boolean(id)
  const roleId = id ? Number(id) : null
  const navigate = useNavigate()
  const { can, refreshUser } = useAuth()
  const { showToast } = useToast()
  const returnUrl = getReturnUrl('roles', '/roles')

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [catalog, setCatalog] = useState<PermissionsCatalogResponse | null>(null)
  const [groups, setGroups] = useState<Group[]>([])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selectedPerms, setSelectedPerms] = useState<string[]>([])
  const [restrictGroups, setRestrictGroups] = useState(false)
  const [allowedGroups, setAllowedGroups] = useState<string[]>([])
  const [permSearch, setPermSearch] = useState('')
  const [isAdminLocked, setIsAdminLocked] = useState(false)

  useEffect(() => {
    let cancelled = false
    const init = async () => {
      setLoading(true)
      try {
        const [cat, gList, roleData] = await Promise.all([
          getPermissionsCatalog(),
          getGroups().catch(() => [] as Group[]),
          isEdit && roleId ? getRole(roleId) : Promise.resolve(null),
        ])
        if (cancelled) return
        setCatalog(cat)
        setGroups(gList)
        if (roleData) {
          setName(roleData.name)
          setDescription(roleData.description ?? '')
          const adminLock =
            roleData.name.toLowerCase() === 'administrator' || roleData.permissions.includes('*')
          setIsAdminLocked(adminLock)
          setSelectedPerms(adminLock ? cat.all_keys : roleData.permissions)
          const ag = roleData.allowed_groups ?? []
          setRestrictGroups(ag.length > 0)
          setAllowedGroups(ag)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load role configuration')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void init()
    return () => {
      cancelled = true
    }
  }, [isEdit, roleId])

  const readOnly = isAdminLocked || !can('roles.manage')

  const filteredModules = useMemo(() => {
    if (!catalog) return []
    const q = permSearch.trim().toLowerCase()
    if (!q) return catalog.modules
    return catalog.modules
      .map(mod => ({
        ...mod,
        permissions: mod.permissions.filter(
          p =>
            mod.label.toLowerCase().includes(q) ||
            p.label.toLowerCase().includes(q) ||
            p.key.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q),
        ),
      }))
      .filter(mod => mod.permissions.length > 0)
  }, [catalog, permSearch])

  const togglePerm = (moduleId: string, key: string, category: 'view' | 'operate' | 'manage') => {
    if (readOnly || !catalog) return
    setSelectedPerms(prev => {
      const has = prev.includes(key)
      if (has) {
        return prev.filter(k => k !== key)
      }
      const next = new Set(prev)
      next.add(key)
      // Smart Auto-Check Dependency: checking operate/manage auto-checks the module's view permission(s)
      if (category !== 'view') {
        const mod = catalog.modules.find(m => m.id === moduleId)
        if (mod) {
          for (const p of mod.permissions) {
            if (p.category === 'view') {
              next.add(p.key)
            }
          }
        }
      }
      return Array.from(next)
    })
  }

  const toggleModuleAll = (moduleId: string, select: boolean) => {
    if (readOnly || !catalog) return
    const mod = catalog.modules.find(m => m.id === moduleId)
    if (!mod) return
    const keys = mod.permissions.map(p => p.key)
    setSelectedPerms(prev => {
      const next = new Set(prev)
      for (const k of keys) {
        if (select) next.add(k)
        else next.delete(k)
      }
      return Array.from(next)
    })
  }

  const setModuleViewOnly = (moduleId: string) => {
    if (readOnly || !catalog) return
    const mod = catalog.modules.find(m => m.id === moduleId)
    if (!mod) return
    setSelectedPerms(prev => {
      const next = new Set(prev)
      for (const p of mod.permissions) {
        if (p.category === 'view') next.add(p.key)
        else next.delete(p.key)
      }
      return Array.from(next)
    })
  }

  const applyPreset = (presetKey: string) => {
    if (readOnly || !catalog) return
    if (presetKey === 'clear') {
      setSelectedPerms([])
      return
    }
    const list = catalog.presets[presetKey] ?? []
    setSelectedPerms([...list])
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (readOnly) return
    setError(null)
    if (!name.trim()) {
      setError('Role Name is required.')
      return
    }
    if (restrictGroups && allowedGroups.length === 0) {
      setError('Select at least one group or switch to All Groups (Unrestricted).')
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        permissions: selectedPerms,
        allowed_groups: restrictGroups ? allowedGroups : [],
      }
      if (isEdit && roleId) {
        await updateRole(roleId, payload)
        showToast('Role Updated', 'success', `"${name.trim()}" saved.`)
      } else {
        await createRole(payload)
        showToast('Role Created', 'success', `"${name.trim()}" created.`)
      }
      await refreshUser()
      navigate(returnUrl)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save role')
    } finally {
      setSaving(false)
    }
  }

  const totalKeys = catalog?.all_keys.length ?? 0

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Roles & Permissions', to: returnUrl },
          { label: isEdit ? (isAdminLocked ? `View: ${name}` : `Edit: ${name}`) : 'Create Role' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Roles"
        title={isEdit ? (isAdminLocked ? `System Role: ${name}` : `Edit Role: ${name}`) : 'Create Custom Role'}
        subtitle="Configure module-level permissions and group-scoped access boundaries."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 flex items-center gap-2 text-sm text-[#697386]">
          <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading permission catalog...
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Save Role' : 'Create Role'}
          saving={saving}
          hideSubmitButton={readOnly}
          cancelLabel={readOnly ? 'Back' : 'Cancel'}
          error={error}
        >
          {isAdminLocked && (
            <div className="rounded-xl border border-[#635BFF]/30 bg-[#635BFF]/8 px-4 py-3 text-xs text-[#0A2540] dark:text-[#F6F9FC] flex items-center gap-2.5">
              <Lock className="w-4 h-4 text-[#635BFF] shrink-0" />
              <span>
                The built-in <strong>Administrator</strong> role carries wildcard (<code>*</code>) access across all 14 modules and all device groups. It is locked to prevent accidental lockout.
              </span>
            </div>
          )}

          {/* Card 1: Role Identity & Group Scope */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <div className="space-y-4">
              <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Role Identity
              </h3>
              <div>
                <label htmlFor="role-name" className={LABEL_CLS}>Role Name</label>
                <input
                  id="role-name"
                  type="text"
                  value={name}
                  disabled={readOnly}
                  onChange={e => setName(e.target.value)}
                  placeholder="e.g. Regional NOC Operator"
                  required
                  className={CONTROL_CLS}
                />
              </div>
              <div>
                <label htmlFor="role-desc" className={LABEL_CLS}>Description</label>
                <input
                  id="role-desc"
                  type="text"
                  value={description}
                  disabled={readOnly}
                  onChange={e => setDescription(e.target.value)}
                  placeholder="Short summary of this role's responsibilities"
                  className={CONTROL_CLS}
                />
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Allowed Groups (Group-Scoped Access)
              </h3>
              <div className="inline-flex items-center gap-1 rounded-lg p-1 bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => setRestrictGroups(false)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                    !restrictGroups
                      ? 'bg-[#635BFF] text-white'
                      : 'text-[#425466] dark:text-[#ADBDCC]'
                  }`}
                >
                  All Groups (Unrestricted)
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  onClick={() => setRestrictGroups(true)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer ${
                    restrictGroups
                      ? 'bg-[#635BFF] text-white'
                      : 'text-[#425466] dark:text-[#ADBDCC]'
                  }`}
                >
                  Restrict to Specific Groups
                </button>
              </div>
              <p className="text-xs text-[#697386] dark:text-[#ADBDCC]">
                Users with this role will only see and manage Devices, Monitors, Topology, and Alerts inside the selected groups.
              </p>

              {restrictGroups && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {groups.map(g => {
                    const checked = allowedGroups.includes(g.name)
                    return (
                      <button
                        key={g.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          setAllowedGroups(prev =>
                            checked ? prev.filter(x => x !== g.name) : [...prev, g.name],
                          )
                        }
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                          checked
                            ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                            : 'border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC]'
                        }`}
                      >
                        {g.name}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Card 2: 14-Module Permission Matrix */}
          <div className="space-y-4 pt-5 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search className="w-3.5 h-3.5 text-[#697386] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={permSearch}
                  onChange={e => setPermSearch(e.target.value)}
                  placeholder="Search permissions..."
                  className="w-full h-[38px] pl-8 pr-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs text-[#0A2540] dark:text-[#F6F9FC]"
                />
              </div>

              {!readOnly && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-[#697386] mr-1">Presets:</span>
                  <Button type="button" variant="secondary" size="sm" onClick={() => applyPreset('read_only')}>
                    Read-Only
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => applyPreset('operator')}>
                    NOC Operator
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => applyPreset('engineer')}>
                    NOC Engineer
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => applyPreset('full')}>
                    Select All
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => applyPreset('clear')}>
                    Clear All
                  </Button>
                </div>
              )}

              <div className="font-mono text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                Selected: {selectedPerms.length} / {totalKeys} permissions
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredModules.map(mod => {
                const modChecked = mod.permissions.filter(p => selectedPerms.includes(p.key)).length
                return (
                  <div
                    key={mod.id}
                    className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC]/60 dark:bg-[#081D36] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                          {mod.label}
                        </h4>
                        <Badge tone="neutral" size="sm">
                          {modChecked}/{mod.permissions.length}
                        </Badge>
                      </div>
                      {!readOnly && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setModuleViewOnly(mod.id)}
                            className="px-2 py-0.5 rounded text-[11px] font-medium text-[#697386] hover:text-[#0A2540] dark:hover:text-white cursor-pointer"
                          >
                            View Only
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              toggleModuleAll(mod.id, modChecked < mod.permissions.length)
                            }
                            className="px-2 py-0.5 rounded text-[11px] font-semibold text-[#635BFF] hover:bg-[#635BFF]/10 cursor-pointer"
                          >
                            {modChecked === mod.permissions.length ? 'Clear' : 'Select All'}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="space-y-2.5">
                      {mod.permissions.map(p => {
                        const checked = selectedPerms.includes(p.key)
                        const catTone =
                          p.category === 'view'
                            ? 'neutral'
                            : p.category === 'operate'
                              ? 'info'
                              : 'warning'
                        const catLabel =
                          p.category === 'view'
                            ? 'View'
                            : p.category === 'operate'
                              ? 'Operate'
                              : 'Manage'
                        return (
                          <div
                            key={p.key}
                            onClick={() => togglePerm(mod.id, p.key, p.category)}
                            className={`flex items-start gap-3 p-2 rounded-lg transition-colors ${
                              readOnly ? '' : 'hover:bg-white dark:hover:bg-[#0D2137] cursor-pointer'
                            }`}
                          >
                            <Checkbox
                              checked={checked}
                              disabled={readOnly}
                              onCheckedChange={() => togglePerm(mod.id, p.key, p.category)}
                            />
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                                  {p.label}
                                </span>
                                <Badge tone={catTone} size="sm">{catLabel}</Badge>
                                <span className="text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC]">
                                  {p.key}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                                {p.description}
                              </p>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
