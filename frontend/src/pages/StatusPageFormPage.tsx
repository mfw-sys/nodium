import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Button, Input, Select, Switch } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useToast } from '../components/ToastProvider'
import { getReturnUrl } from '../hooks/useListReturnState'
import { createStatusLink, getStatusLinks, getSyntheticMonitors, getTopologyMap, updateStatusLink } from '../api'
import type { AllowedGroupOption, StatusLinkItem, SyntheticMonitor } from '../types'

type ExpirationPreset = 'never' | '24h' | '7d' | '30d' | 'custom'

const EXPIRATION_OPTIONS: { value: ExpirationPreset; label: string }[] = [
  { value: 'never', label: 'Never Expires' },
  { value: '24h', label: '24 Hours' },
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
  { value: 'custom', label: 'Custom Date' },
]

function computeExpiresAtIso(preset: ExpirationPreset, customDate: string): string | null {
  if (preset === 'never') return null
  if (preset === 'custom') {
    if (!customDate.trim()) return null
    return new Date(`${customDate.trim()}T23:59:59Z`).toISOString().replace(/\.\d{3}Z$/, 'Z')
  }
  const hours = preset === '24h' ? 24 : preset === '7d' ? 24 * 7 : 24 * 30
  return new Date(Date.now() + hours * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export default function StatusPageFormPage() {
  const { id } = useParams<{ id?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const isEdit = Boolean(id)
  const linkId = id ? Number(id) : null
  const initialGroupId = searchParams.get('group_id')
  const returnUrl = getReturnUrl('status_pages', '/status-pages')

  const [allowedGroups, setAllowedGroups] = useState<AllowedGroupOption[]>([])
  const [availableGroups, setAvailableGroups] = useState<string[]>([])
  const [availableMonitors, setAvailableMonitors] = useState<SyntheticMonitor[]>([])
  const [syntheticMonitorIds, setSyntheticMonitorIds] = useState<number[]>([])
  const [editingLink, setEditingLink] = useState<StatusLinkItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [selectedGroupId, setSelectedGroupId] = useState('')
  const [titleInput, setTitleInput] = useState('')
  const [showIpAddress, setShowIpAddress] = useState(false)
  const [showMap, setShowMap] = useState(false)
  const [showSnmp, setShowSnmp] = useState(false)
  const [showTopologyMap, setShowTopologyMap] = useState(false)
  const [topologyGroupFilter, setTopologyGroupFilter] = useState('')
  const [topologyWallboardDefault, setTopologyWallboardDefault] = useState(false)
  const [showWidgets, setShowWidgets] = useState(false)
  const [widgetsWallboardDefault, setWidgetsWallboardDefault] = useState(false)
  const [expirationPreset, setExpirationPreset] = useState<ExpirationPreset>('never')
  const [customDate, setCustomDate] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    Promise.all([
      getStatusLinks(),
      getTopologyMap().catch(() => ({ groups: [] as string[] })),
      getSyntheticMonitors().catch(() => ({ items: [] as SyntheticMonitor[] })),
    ])
      .then(([res, topo, mons]) => {
        if (cancelled) return
        setAllowedGroups(res.allowed_groups)
        setAvailableGroups(topo.groups ?? [])
        setAvailableMonitors(mons.items ?? [])

        if (isEdit) {
          const found = res.items.find(item => item.id === linkId)
          if (!found) {
            setLoadError('Status page link not found.')
            return
          }
          setEditingLink(found)
          setSelectedGroupId(String(found.group_id))
          setTitleInput(found.title ?? '')
          setShowIpAddress(found.show_ip_address)
          setShowMap(Boolean(found.show_map))
          setShowSnmp(Boolean(found.show_snmp))
          setShowTopologyMap(Boolean(found.show_topology_map))
          setTopologyGroupFilter(found.topology_group_filter ?? '')
          setTopologyWallboardDefault(Boolean(found.topology_wallboard_default))
          setShowWidgets(Boolean(found.show_widgets))
          setWidgetsWallboardDefault(Boolean(found.widgets_wallboard_default))
          setSyntheticMonitorIds(Array.isArray(found.synthetic_monitor_ids) ? found.synthetic_monitor_ids : [])
          if (found.expires_at) {
            setExpirationPreset('custom')
            setCustomDate(found.expires_at.slice(0, 10))
          } else {
            setExpirationPreset('never')
            setCustomDate('')
          }
        } else {
          const preselected =
            initialGroupId && res.allowed_groups.some(g => String(g.id) === initialGroupId)
              ? initialGroupId
              : res.allowed_groups[0]
                ? String(res.allowed_groups[0].id)
                : ''
          setSelectedGroupId(preselected)
        }
      })
      .catch(err => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load status page settings.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [isEdit, linkId, initialGroupId])

  const selectedGroupOption = useMemo(
    () => allowedGroups.find(g => String(g.id) === selectedGroupId) ?? null,
    [allowedGroups, selectedGroupId],
  )

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    if (!editingLink && !selectedGroupId) {
      setSubmitError('Please select a target group.')
      return
    }
    if (expirationPreset === 'custom' && !customDate.trim()) {
      setSubmitError('Please choose a custom expiration date.')
      return
    }

    setSaving(true)
    setSubmitError(null)
    try {
      const expiresIso = computeExpiresAtIso(expirationPreset, customDate)
      if (editingLink) {
        await updateStatusLink(editingLink.id, {
          title: titleInput.trim() || null,
          show_ip_address: showIpAddress,
          show_map: showMap,
          show_snmp: showSnmp,
          show_topology_map: showTopologyMap,
          topology_group_filter: topologyGroupFilter,
          topology_wallboard_default: topologyWallboardDefault,
          show_widgets: showWidgets,
          widgets_wallboard_default: widgetsWallboardDefault,
          synthetic_monitor_ids: syntheticMonitorIds,
          expires_at: expiresIso,
        })
        showToast('Status link updated', 'success')
      } else {
        await createStatusLink({
          group_id: Number(selectedGroupId),
          title: titleInput.trim() || null,
          show_ip_address: showIpAddress,
          show_map: showMap,
          show_snmp: showSnmp,
          show_topology_map: showTopologyMap,
          topology_group_filter: topologyGroupFilter,
          topology_wallboard_default: topologyWallboardDefault,
          show_widgets: showWidgets,
          widgets_wallboard_default: widgetsWallboardDefault,
          synthetic_monitor_ids: syntheticMonitorIds,
          expires_at: expiresIso,
        })
        showToast('Shareable status link created', 'success')
      }
      navigate(returnUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save status link'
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
          { label: 'Status Pages', to: returnUrl },
          { label: isEdit ? 'Edit Status Link' : 'Create Status Link' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Status Pages"
        title={isEdit ? 'Edit Shareable Status Link' : 'Create Shareable Status Link'}
        subtitle="Generate or configure a read-only public status page for an authorized group."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading status link configuration...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Status Pages
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Save Changes' : 'Create Link'}
          saving={saving}
          error={submitError}
          maxWidth="lg"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <Select
                label="Target Group"
                value={selectedGroupId}
                onValueChange={setSelectedGroupId}
                disabled={editingLink !== null}
                options={allowedGroups.map(g => ({
                  value: String(g.id),
                  label: g.full_path || g.name,
                }))}
                className="h-[40px] box-border w-full min-w-0"
              />

              <Input
                label="Custom Title (Optional)"
                placeholder={selectedGroupOption?.name || 'e.g. Core Branch Status'}
                value={titleInput}
                onChange={e => setTitleInput(e.target.value)}
                className="h-[40px] box-border w-full min-w-0"
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3.5 bg-[#F6F9FC] dark:bg-[#061424]/60">
                <div>
                  <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Show IP Address
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Keep disabled when sharing externally to hide internal IP addresses.
                  </div>
                </div>
                <Switch
                  aria-label="Show IP Address"
                  checked={showIpAddress}
                  onCheckedChange={setShowIpAddress}
                />
              </div>

              <div className="flex items-center justify-between gap-4 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3.5 bg-[#F6F9FC] dark:bg-[#061424]/60">
                <div>
                  <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Show Realtime Map
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Display a read-only live map for devices with configured coordinates.
                  </div>
                </div>
                <Switch
                  aria-label="Show Realtime Map"
                  checked={showMap}
                  onCheckedChange={setShowMap}
                />
              </div>

              <div className="flex items-center justify-between gap-4 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3.5 bg-[#F6F9FC] dark:bg-[#061424]/60">
                <div>
                  <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Show SNMP Sensors
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Display read-only SNMP Traffic, CPU/RAM, and Custom OID metrics under devices.
                  </div>
                </div>
                <Switch
                  aria-label="Show SNMP Sensors"
                  checked={showSnmp}
                  onCheckedChange={setShowSnmp}
                />
              </div>
            </div>

            <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3.5 bg-[#F6F9FC] dark:bg-[#061424]/60 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Include Topology Map
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Display a read-only schematic IP ↔ Gateway topology map and Wallboard Mode on this public status page.
                  </div>
                </div>
                <Switch
                  aria-label="Include Topology Map"
                  checked={showTopologyMap}
                  onCheckedChange={setShowTopologyMap}
                />
              </div>

              {showTopologyMap && (
                <div className="pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E] space-y-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                      Topology Group Scope
                    </label>
                    <select
                      value={topologyGroupFilter}
                      onChange={e => setTopologyGroupFilter(e.target.value)}
                      className="w-full h-[40px] rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] px-3 py-2 text-xs text-[#0A2540] dark:text-[#F6F9FC]"
                    >
                      <option value="">All Groups</option>
                      {availableGroups.map(r => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                        Default to Wallboard View
                      </div>
                      <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                        Automatically open full-viewport NOC Wallboard mode when visiting this status page.
                      </div>
                    </div>
                    <Switch
                      aria-label="Default to Wallboard View"
                      checked={topologyWallboardDefault}
                      onCheckedChange={setTopologyWallboardDefault}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3.5 bg-[#F6F9FC] dark:bg-[#061424]/60 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Include Custom NOC Widgets
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Display Shared NOC Hardware Health, Traffic, and ICMP Latency charts on this public status page.
                  </div>
                </div>
                <Switch
                  aria-label="Include Custom NOC Widgets"
                  checked={showWidgets}
                  onCheckedChange={setShowWidgets}
                />
              </div>

              {showWidgets && (
                <div className="pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                      Default to Widgets Wallboard
                    </div>
                    <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                      Automatically open full-viewport NOC Widgets Wallboard when visiting this status page.
                    </div>
                  </div>
                  <Switch
                    aria-label="Default to Widgets Wallboard"
                    checked={widgetsWallboardDefault}
                    onCheckedChange={setWidgetsWallboardDefault}
                  />
                </div>
              )}
            </div>

            {availableMonitors.length > 0 && (
              <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#0A2540]/60 px-4 py-3 space-y-2.5">
                <div>
                  <div className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    Synthetic Service Monitors
                  </div>
                  <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                    Select HTTP/HTTPS, TCP, SSL, or DNS monitors to showcase with 24h/7d uptime on this status page.
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {availableMonitors.map(m => {
                    const checked = syntheticMonitorIds.includes(m.id)
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() =>
                          setSyntheticMonitorIds(prev =>
                            checked ? prev.filter(x => x !== m.id) : [...prev, m.id],
                          )
                        }
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                          checked
                            ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                            : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-[#425466] dark:text-[#ADBDCC]'
                        }`}
                      >
                        {m.name} ({m.monitor_type.toUpperCase()})
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <Select
                label="Expiration"
                value={expirationPreset}
                onValueChange={val => setExpirationPreset(val as ExpirationPreset)}
                options={EXPIRATION_OPTIONS}
                className="h-[40px] box-border w-full min-w-0"
              />

              {expirationPreset === 'custom' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    Expiration Date (UTC)
                  </label>
                  <input
                    type="date"
                    value={customDate}
                    min={new Date().toISOString().slice(0, 10)}
                    onChange={e => setCustomDate(e.target.value)}
                    className="w-full h-[40px] rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] px-3 py-2 text-sm text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40"
                    required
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
