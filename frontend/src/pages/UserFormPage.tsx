import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Badge, Button, Checkbox, Input, Select } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import { assignRole, createUser, getGroups, getRoles, getUsers, updateUserAllowedGroups } from '../api'
import type { AuthUser, Group, Role } from '../types'

const USERNAME_REGEX = /^[A-Za-z0-9._-]{3,32}$/

export default function UserFormPage() {
  const { id } = useParams<{ id?: string }>()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { user: currentUser, refreshUser } = useAuth()

  const isEdit = Boolean(id)
  const targetUserId = id ? Number(id) : null
  const returnUrl = getReturnUrl('users', '/users')

  const [username, setUsername] = useState('')
  const [isActive, setIsActive] = useState(true)
  const [usernameError, setUsernameError] = useState<string | null>(null)

  const [targetUser, setTargetUser] = useState<AuthUser | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [selectedRoleId, setSelectedRoleId] = useState<string>('')
  const [overrideGroups, setOverrideGroups] = useState<string[]>([])
  const [useGroupOverride, setUseGroupOverride] = useState(false)

  const [loading, setLoading] = useState(isEdit)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  useEffect(() => {
    if (!isEdit) return
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    Promise.all([getUsers(), getRoles(), getGroups().catch(() => [] as Group[])])
      .then(([userList, roleList, grpList]) => {
        if (cancelled) return
        setRoles(roleList)
        setGroups(grpList)
        const found = userList.find(u => u.id === targetUserId)
        if (!found) {
          setLoadError('User not found.')
          return
        }
        setTargetUser(found)
        if (found.role_id !== null) {
          setSelectedRoleId(String(found.role_id))
        } else if (roleList.length > 0) {
          setSelectedRoleId(String(roleList[0].id))
        }
        const uGroups = found.allowed_groups ?? []
        const roleDefault = roleList.find(r => r.id === found.role_id)?.allowed_groups ?? []
        const differs = JSON.stringify(uGroups) !== JSON.stringify(roleDefault)
        setUseGroupOverride(differs && uGroups.length > 0)
        setOverrideGroups(uGroups)
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load user details.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isEdit, targetUserId])

  const selectedRole = useMemo(
    () => roles.find(r => String(r.id) === selectedRoleId) ?? null,
    [roles, selectedRoleId],
  )

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    if (isEdit) {
      if (!targetUser || !selectedRole) {
        setSubmitError('Please select a role.')
        return
      }
      setSaving(true)
      setSubmitError(null)
      try {
        await assignRole(targetUser.id, selectedRole.id)
        await updateUserAllowedGroups(
          targetUser.id,
          useGroupOverride ? overrideGroups : null,
        )
        showToast(`Assigned role "${selectedRole.name}" to "${targetUser.username}"`, 'success')
        if (targetUser.id === currentUser?.id) {
          await refreshUser()
        }
        navigate(returnUrl)
      } catch (err) {
        const msg =
          err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Failed to assign role'
        setSubmitError(msg)
        showToast(msg, 'error')
      } finally {
        setSaving(false)
      }
      return
    }

    const trimmed = username.trim()
    if (!USERNAME_REGEX.test(trimmed)) {
      const msg =
        "Username must be 3-32 characters using letters, numbers, '.', '_', or '-' (no spaces)."
      setUsernameError(msg)
      return
    }
    setUsernameError(null)
    setSaving(true)
    setSubmitError(null)
    try {
      const created = await createUser({ username: trimmed, is_active: isActive })
      showToast(`User "${created.username}" added`, 'success')
      navigate(returnUrl, {
        state: created.setup_token
          ? { setupTokenInfo: { username: created.username, token: created.setup_token } }
          : undefined,
      })
    } catch (err) {
      const msg =
        err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Failed to create user'
      setSubmitError(msg)
      showToast(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'User Management', to: returnUrl },
          { label: isEdit ? `Assign Role${targetUser ? `: ${targetUser.username}` : ''}` : 'Add User' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Users"
        title={isEdit ? `Assign Role${targetUser ? `: ${targetUser.username}` : ''}` : 'Add User'}
        subtitle={
          isEdit
            ? 'Select a role and review permissions for this user.'
            : 'New users will receive a one-time setup token to configure their login credentials on first sign-in.'
        }
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading user details...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Users
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Assign Role' : 'Add User'}
          saving={saving}
          saveDisabled={isEdit && !selectedRole}
          error={submitError}
          maxWidth="lg"
        >
          {isEdit ? (
            <div className="space-y-5">
              <Select
                label="Role"
                placeholder="Select a role"
                value={selectedRoleId}
                onValueChange={setSelectedRoleId}
                options={roles.map(r => ({
                  value: String(r.id),
                  label: r.name,
                }))}
                className="h-[40px] box-border w-full"
              />

              {selectedRole && (
                <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        {selectedRole.name} —{' '}
                        {selectedRole.permissions.includes('*')
                          ? 'Full Wildcard (*)'
                          : `${selectedRole.permissions.length} permissions`}
                      </div>
                      {selectedRole.description && (
                        <p className="text-xs text-[#697386] dark:text-[#ADBDCC] mt-0.5">
                          {selectedRole.description}
                        </p>
                      )}
                    </div>
                    <Badge tone="neutral" size="sm">
                      {!selectedRole.allowed_groups || selectedRole.allowed_groups.length === 0
                        ? 'Default Scope: All Groups'
                        : `Default Scope: ${selectedRole.allowed_groups.join(', ')}`}
                    </Badge>
                  </div>

                  {selectedRole.name.toLowerCase() !== 'administrator' && groups.length > 0 && (
                    <div className="pt-3 border-t border-[#E3E8EE] dark:border-[#1D3B5E] space-y-2">
                      <Checkbox
                        label="Override Allowed Groups (Optional)"
                        description="Restrict this user to specific device groups without creating a new role."
                        checked={useGroupOverride}
                        onCheckedChange={checked => setUseGroupOverride(checked === true)}
                      />
                      {useGroupOverride && (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {groups.map(g => {
                            const active = overrideGroups.includes(g.name)
                            return (
                              <button
                                key={g.id}
                                type="button"
                                onClick={() =>
                                  setOverrideGroups(prev =>
                                    active ? prev.filter(x => x !== g.name) : [...prev, g.name],
                                  )
                                }
                                className={`px-3 py-1 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                                  active
                                    ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                                    : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] text-[#425466] dark:text-[#ADBDCC]'
                                }`}
                              >
                                {g.name}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <Input
                label="Username"
                placeholder="e.g. operator.noc"
                value={username}
                onChange={e => {
                  setUsername(e.target.value)
                  if (usernameError) setUsernameError(null)
                }}
                error={usernameError ?? undefined}
                description="3-32 characters: letters, numbers, dot (.), underscore (_), or hyphen (-)."
                autoFocus
                required
                className="h-[40px] box-border w-full"
              />

              <Checkbox
                label="Active"
                description="Allow this user to sign in once their credentials are configured."
                checked={isActive}
                onCheckedChange={checked => setIsActive(checked === true)}
              />
            </div>
          )}
        </FormPageLayout>
      )}
    </div>
  )
}
