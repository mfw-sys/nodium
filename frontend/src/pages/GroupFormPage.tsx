import { useState, useEffect, useMemo, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronRight, Settings } from 'lucide-react'
import { Button, Input, Select } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import {
  SnmpCredentialsForm,
  defaultSnmpConfigPayload,
} from '../components/SnmpCredentialsForm'
import { useToast } from '../components/ToastProvider'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  getGroups,
  createGroup,
  updateGroup,
  getGroupSnmpConfig,
  updateGroupSnmpConfig,
} from '../api'
import { collectDescendantGroupIds, isRootGroup } from '../utils/groupTree'
import type { Group, SnmpConfigMasked, SnmpConfigPayload } from '../types'

export default function GroupFormPage({
  onDevicesMutated,
}: {
  onDevicesMutated?: () => void
}) {
  const { id } = useParams<{ id?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const isEdit = Boolean(id)
  const groupId = id ? Number(id) : null
  const initialParentId = searchParams.get('parent_id')
  const returnUrl = getReturnUrl('devices', '/devices')

  const [groups, setGroups] = useState<Group[]>([])
  const [editingGroup, setEditingGroup] = useState<Group | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [name, setName] = useState('')
  const [parentId, setParentId] = useState<string>(initialParentId || '__none__')
  const [nameError, setNameError] = useState('')
  const [snmpOpen, setSnmpOpen] = useState(false)
  const [snmpMasked, setSnmpMasked] = useState<SnmpConfigMasked | null>(null)
  const [snmpInheritedFrom, setSnmpInheritedFrom] = useState<string | null>(null)
  const [snmpConfig, setSnmpConfig] = useState<SnmpConfigPayload>(() => defaultSnmpConfigPayload())

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    const load = async () => {
      try {
        const list = await getGroups()
        if (cancelled) return
        setGroups(list)

        if (isEdit) {
          const found = list.find(g => g.id === groupId)
          if (!found) {
            setLoadError('Group not found.')
            setLoading(false)
            return
          }
          setEditingGroup(found)
          setName(found.name)
          setParentId(found.parent_id != null ? String(found.parent_id) : '__none__')

          try {
            const res = await getGroupSnmpConfig(found.id)
            if (!cancelled) {
              setSnmpMasked(res.config)
              setSnmpInheritedFrom(res.inherited_from)
              setSnmpConfig(defaultSnmpConfigPayload(res.config))
              if (res.config) setSnmpOpen(true)
            }
          } catch {
            // Ignore SNMP load failure
          }
        } else {
          setName('')
          setParentId(initialParentId || '__none__')
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load groups.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [isEdit, groupId, initialParentId])

  const blockedIds = useMemo(
    () => (groupId ? collectDescendantGroupIds(groups, groupId) : new Set<number>()),
    [groups, groupId],
  )

  const parentOptions = useMemo(
    () => [
      { value: '__none__', label: 'None (Top-Level Group)' },
      ...groups
        .filter(g => !blockedIds.has(g.id))
        .map(g => ({
          value: String(g.id),
          label: isRootGroup(g) ? 'root (Default)' : g.full_path || g.name,
        })),
    ],
    [groups, blockedIds],
  )

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    const trimmedName = name.trim()
    if (!trimmedName) {
      setNameError('Group name is required')
      return
    }
    setNameError('')
    setSaving(true)
    setSubmitError(null)

    try {
      const rawParent = parentId && parentId !== '__none__' ? Number(parentId) : null
      const parsedParentId =
        rawParent !== null && Number.isFinite(rawParent) && rawParent > 0 ? rawParent : null

      if (isEdit && groupId) {
        await updateGroup(groupId, { name: trimmedName, parent_id: parsedParentId })
        if (snmpOpen || snmpMasked !== null || snmpConfig.version !== 'none') {
          await updateGroupSnmpConfig(groupId, snmpConfig)
        }
        showToast('Group Updated', 'success', `Group "${trimmedName}" has been updated.`)
      } else {
        const created = await createGroup(trimmedName, parsedParentId)
        if (snmpConfig.version !== 'none') {
          await updateGroupSnmpConfig(created.id, snmpConfig)
        }
        showToast(
          parsedParentId ? 'Subgroup Added' : 'Group Added',
          'success',
          parsedParentId
            ? `Subgroup "${trimmedName}" has been created.`
            : `Group "${trimmedName}" has been created.`,
        )
      }

      onDevicesMutated?.()
      navigate(returnUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save group.'
      setSubmitError(msg)
      showToast(isEdit ? 'Update Failed' : 'Failed to Add Group', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Devices', to: returnUrl },
          { label: isEdit ? `Edit Group${editingGroup ? `: ${editingGroup.name}` : ''}` : initialParentId ? 'Add Subgroup' : 'Add Group' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Devices"
        title={isEdit ? `Edit Group${editingGroup ? `: ${editingGroup.name}` : ''}` : initialParentId ? 'Add Subgroup' : 'Add Group'}
        subtitle={
          isEdit
            ? 'Rename this group, adjust its parent hierarchy, or configure inherited SNMP credentials.'
            : 'Create a top-level group or nest it under an existing group.'
        }
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading group configuration...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Devices
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Save Changes' : 'Save Group'}
          saving={saving}
          error={submitError}
          maxWidth="lg"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <Select
                label={isEdit ? 'Parent Group' : 'Parent Group (Optional)'}
                value={parentId}
                onValueChange={setParentId}
                options={parentOptions}
                description={
                  isEdit
                    ? 'Self and descendant subgroups are excluded to prevent circular hierarchy.'
                    : 'Choose a parent to nest this group inside, or keep as Top-Level.'
                }
                className="h-[40px] box-border w-full min-w-0"
              />
              <Input
                label="Group Name"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. Core Network or Rack A"
                required
                error={nameError}
                className="h-[40px] box-border w-full min-w-0"
              />
            </div>

            <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60">
              <button
                type="button"
                onClick={() => setSnmpOpen(v => !v)}
                className="w-full flex items-center justify-between px-4 py-3 text-left text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Settings className="w-3.5 h-3.5 text-[#30B130]" />
                  SNMP Credentials (Inherited by Child Groups &amp; Devices)
                </span>
                {snmpOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>
              {snmpOpen && (
                <div className="px-4 pb-4 pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E] space-y-2.5">
                  {isEdit && snmpInheritedFrom && snmpConfig.version === 'none' && (
                    <p className="text-[11px] text-[#30B130] dark:text-[#2DD4BF]">
                      Currently inheriting SNMP credentials from: <strong>{snmpInheritedFrom}</strong>
                    </p>
                  )}
                  <SnmpCredentialsForm
                    value={snmpConfig}
                    onChange={setSnmpConfig}
                    maskedExisting={isEdit ? snmpMasked : undefined}
                  />
                </div>
              )}
            </div>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
