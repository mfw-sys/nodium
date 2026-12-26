import { useState, useEffect, useCallback, useMemo, type ClipboardEvent, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Activity, Settings } from 'lucide-react'
import { Button, Input, Select, Switch, Textarea } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import {
  SnmpCredentialsForm,
  defaultSnmpConfigPayload,
} from '../components/SnmpCredentialsForm'
import { useToast } from '../components/ToastProvider'
import { useSettings } from '../contexts/SettingsContext'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  getGroups,
  getDevices,
  createDevice,
  updateDevice,
  getGroupSnmpConfig,
  getDeviceSnmpConfig,
  updateDeviceSnmpConfig,
  testDeviceSnmp,
} from '../api'
import { isRootGroup } from '../utils/groupTree'
import type { Device, Group, SnmpConfigMasked, SnmpConfigPayload } from '../types'

interface DeviceFormState {
  group_id: string
  name: string
  ip_address: string
  gateway_ip: string
  timeout_sec: string
  packet_size_bytes: string
  ping_method: 'single' | 'multiple'
  ping_count: string
  ping_delay_ms: string
  notes: string
  latitude: string
  longitude: string
}

function parseCoordinatePairPaste(raw: string): { lat: string; lng: string } | null {
  const trimmed = raw.trim()
  const match = trimmed.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*(?:,|\s+)\s*([+-]?\d+(?:\.\d+)?)\s*$/)
  if (!match) return null
  const lat = Number(match[1])
  const lng = Number(match[2])
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { lat: match[1], lng: match[2] }
}

function validateCoordinateFields(
  latStr: string,
  lngStr: string,
): {
  latError?: string
  lngError?: string
  latitude: number | null
  longitude: number | null
} {
  const latTrim = latStr.trim()
  const lngTrim = lngStr.trim()
  if (!latTrim && !lngTrim) {
    return { latitude: null, longitude: null }
  }
  if (!latTrim) {
    return {
      latError: 'Latitude is required when Longitude is set',
      latitude: null,
      longitude: null,
    }
  }
  if (!lngTrim) {
    return {
      lngError: 'Longitude is required when Latitude is set',
      latitude: null,
      longitude: null,
    }
  }
  const lat = Number(latTrim)
  const lng = Number(lngTrim)
  let latError: string | undefined
  let lngError: string | undefined
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    latError = 'Latitude must be between -90 and 90'
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    lngError = 'Longitude must be between -180 and 180'
  }
  return {
    latError,
    lngError,
    latitude: latError || lngError ? null : lat,
    longitude: latError || lngError ? null : lng,
  }
}

export default function DeviceFormPage({
  onDevicesMutated,
}: {
  onDevicesMutated?: () => void
}) {
  const { id } = useParams<{ id?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { showToast } = useToast()
  const { settings } = useSettings()

  const isEdit = Boolean(id)
  const deviceId = id ? Number(id) : null
  const initialGroupIdParam = searchParams.get('group_id')
  const returnUrl = getReturnUrl('devices', '/devices')

  const [groups, setGroups] = useState<Group[]>([])
  const [editingDevice, setEditingDevice] = useState<Device | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const rootGroup = useMemo(() => groups.find(isRootGroup) ?? null, [groups])

  const buildDefaultForm = useCallback(
    (resolvedRoot: Group | null): DeviceFormState => ({
      group_id: initialGroupIdParam || (resolvedRoot ? String(resolvedRoot.id) : '__root__'),
      name: '',
      ip_address: '',
      gateway_ip: '',
      timeout_sec: String(settings.default_timeout_sec),
      packet_size_bytes: String(settings.default_packet_size_bytes),
      ping_method: settings.default_ping_method,
      ping_count: String(settings.default_ping_count),
      ping_delay_ms: String(settings.default_ping_delay_ms),
      notes: '',
      latitude: '',
      longitude: '',
    }),
    [settings, initialGroupIdParam],
  )

  const [form, setForm] = useState<DeviceFormState>(() => buildDefaultForm(null))
  const [errors, setErrors] = useState<Partial<DeviceFormState>>({})
  const [snmpInherit, setSnmpInherit] = useState(true)
  const [snmpMasked, setSnmpMasked] = useState<SnmpConfigMasked | null>(null)
  const [snmpEffective, setSnmpEffective] = useState<SnmpConfigMasked | null>(null)
  const [snmpSource, setSnmpSource] = useState<'device' | 'group' | 'none'>('none')
  const [snmpSourceName, setSnmpSourceName] = useState<string | null>(null)
  const [snmpConfig, setSnmpConfig] = useState<SnmpConfigPayload>(() => defaultSnmpConfigPayload())
  const [groupSnmpInfo, setGroupSnmpInfo] = useState<string | null>(null)
  const [testingSnmp, setTestingSnmp] = useState(false)
  const [snmpTestMsg, setSnmpTestMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    const load = async () => {
      try {
        const [groupList, deviceList] = await Promise.all([
          getGroups(),
          isEdit ? getDevices() : Promise.resolve([] as Device[]),
        ])
        if (cancelled) return
        setGroups(groupList)
        const resolvedRoot = groupList.find(isRootGroup) ?? null

        if (isEdit) {
          const found = deviceList.find(d => d.id === deviceId)
          if (!found) {
            setLoadError('Device not found.')
            setLoading(false)
            return
          }
          setEditingDevice(found)
          const initialGroupValue = groupList.some(g => g.id === found.group_id)
            ? String(found.group_id)
            : resolvedRoot
              ? String(resolvedRoot.id)
              : String(found.group_id)
          setForm({
            group_id: initialGroupValue,
            name: found.name,
            ip_address: found.ip_address,
            gateway_ip: found.gateway_ip ?? '',
            timeout_sec: String(found.timeout_sec),
            packet_size_bytes: String(found.packet_size_bytes),
            ping_method: found.ping_method,
            ping_count: String(found.ping_count),
            ping_delay_ms: String(found.ping_delay_ms),
            notes: found.notes,
            latitude: found.latitude != null ? String(found.latitude) : '',
            longitude: found.longitude != null ? String(found.longitude) : '',
          })

          try {
            const snmpRes = await getDeviceSnmpConfig(found.id)
            if (!cancelled) {
              setSnmpInherit(snmpRes.snmp_inherit)
              setSnmpMasked(snmpRes.config)
              setSnmpEffective(snmpRes.effective_config)
              setSnmpSource(snmpRes.effective_source)
              setSnmpSourceName(snmpRes.effective_source_name)
              setSnmpConfig(defaultSnmpConfigPayload(snmpRes.config))
            }
          } catch {
            // Keep default SNMP state if fetch fails
          }
        } else {
          setForm(buildDefaultForm(resolvedRoot))
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load device data.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [isEdit, deviceId, buildDefaultForm])

  useEffect(() => {
    if (isEdit || !form.group_id || form.group_id === '__root__') {
      setGroupSnmpInfo(null)
      return
    }
    const gid = Number(form.group_id)
    if (!Number.isFinite(gid) || gid <= 0) return
    let cancelled = false
    getGroupSnmpConfig(gid)
      .then(res => {
        if (cancelled) return
        const eff = res.config || res.inherited_config
        const src = res.config
          ? groups.find(g => g.id === gid)?.full_path || 'Selected Group'
          : res.inherited_from
        if (eff) {
          setGroupSnmpInfo(`Inheriting SNMP v${eff.version} (Port ${eff.port}) from ${src || 'Parent Group'}`)
        } else {
          setGroupSnmpInfo('No group SNMP credentials configured')
        }
      })
      .catch(() => {
        if (!cancelled) setGroupSnmpInfo(null)
      })
    return () => {
      cancelled = true
    }
  }, [isEdit, form.group_id, groups])

  const setField = (key: keyof DeviceFormState) => (val: string) =>
    setForm(f => ({ ...f, [key]: val }))

  const groupSelectOptions = useMemo(() => {
    const opts = groups.map(g => ({
      value: String(g.id),
      label: isRootGroup(g) ? 'root (Default)' : g.full_path || g.name,
    }))
    if (!isEdit && !rootGroup) {
      opts.unshift({ value: '__root__', label: 'root (Default)' })
    }
    return opts
  }, [groups, rootGroup, isEdit])

  const handleCoordinatePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text')
    const parsed = parseCoordinatePairPaste(pasted)
    if (parsed) {
      e.preventDefault()
      setForm(f => ({ ...f, latitude: parsed.lat, longitude: parsed.lng }))
      setErrors(prev => ({ ...prev, latitude: undefined, longitude: undefined }))
    }
  }

  const validate = () => {
    const e: Partial<DeviceFormState> = {}
    if (!form.name.trim()) e.name = 'Device name is required'
    if (!form.ip_address.trim()) e.ip_address = 'IP address or hostname is required'
    const coordCheck = validateCoordinateFields(form.latitude, form.longitude)
    if (coordCheck.latError) e.latitude = coordCheck.latError
    if (coordCheck.lngError) e.longitude = coordCheck.lngError
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const handleTestSnmp = async () => {
    if (!deviceId) return
    setTestingSnmp(true)
    setSnmpTestMsg(null)
    try {
      const res = await testDeviceSnmp(deviceId, {
        snmp_inherit: snmpInherit,
        config: snmpInherit ? null : snmpConfig,
      })
      if (res.ok) {
        const detail = [res.sys_name, res.sys_descr].filter(Boolean).join(' — ') || 'Connected'
        setSnmpTestMsg({ ok: true, text: detail })
        showToast('SNMP Connection OK', 'success', detail)
      } else {
        const errText = res.error || 'SNMP connection failed'
        setSnmpTestMsg({ ok: false, text: errText })
        showToast('SNMP Test Failed', 'error', errText)
      }
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'SNMP test failed'
      setSnmpTestMsg({ ok: false, text: errText })
      showToast('SNMP Test Failed', 'error', errText)
    } finally {
      setTestingSnmp(false)
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return
    if (!validate()) return

    setSaving(true)
    setSubmitError(null)
    try {
      const coordCheck = validateCoordinateFields(form.latitude, form.longitude)
      const trimmedName = form.name.trim()
      const trimmedIp = form.ip_address.trim()

      if (isEdit && deviceId) {
        await updateDevice(deviceId, {
          group_id: Number(form.group_id) || rootGroup?.id,
          name: trimmedName,
          ip_address: trimmedIp,
          gateway_ip: form.gateway_ip.trim(),
          timeout_sec: Number(form.timeout_sec) || 5,
          packet_size_bytes: Number(form.packet_size_bytes) || 32,
          ping_method: form.ping_method,
          ping_count: form.ping_method === 'single' ? 1 : Number(form.ping_count) || 5,
          ping_delay_ms: form.ping_method === 'single' ? 0 : Number(form.ping_delay_ms) || 5,
          notes: form.notes,
          latitude: coordCheck.latitude,
          longitude: coordCheck.longitude,
        })
        await updateDeviceSnmpConfig(deviceId, {
          snmp_inherit: snmpInherit,
          config: snmpInherit ? null : snmpConfig,
        })
        showToast('Device Updated', 'success', `"${trimmedName}" (${trimmedIp}) has been updated.`)
      } else {
        const parsedGroupId =
          form.group_id && form.group_id !== '__root__' ? Number(form.group_id) : undefined
        const targetGroupId =
          parsedGroupId && !Number.isNaN(parsedGroupId) ? parsedGroupId : undefined

        const created = await createDevice({
          group_id: targetGroupId,
          name: trimmedName,
          ip_address: trimmedIp,
          gateway_ip: form.gateway_ip.trim(),
          timeout_sec: Number(form.timeout_sec) || 5,
          packet_size_bytes: Number(form.packet_size_bytes) || 32,
          ping_method: form.ping_method,
          ping_count: form.ping_method === 'single' ? 1 : Number(form.ping_count) || 5,
          ping_delay_ms: form.ping_method === 'single' ? 0 : Number(form.ping_delay_ms) || 5,
          notes: form.notes,
          latitude: coordCheck.latitude,
          longitude: coordCheck.longitude,
        })
        if (!snmpInherit && snmpConfig.version !== 'none' && created?.id) {
          await updateDeviceSnmpConfig(created.id, { snmp_inherit: false, config: snmpConfig })
        }
        showToast(
          'Device Added',
          'success',
          `"${trimmedName}" (${trimmedIp}) has been added to monitoring.`,
        )
      }

      onDevicesMutated?.()
      navigate(returnUrl)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save device.'
      setSubmitError(msg)
      showToast(isEdit ? 'Update Failed' : 'Failed to Add Device', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  const isSingle = form.ping_method === 'single'

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={
          isEdit
            ? [
                { label: 'Devices', to: returnUrl },
                ...(editingDevice
                  ? [{ label: editingDevice.name, to: `/devices/${editingDevice.id}/icmp` }]
                  : []),
                { label: 'Edit Device' },
              ]
            : [{ label: 'Devices', to: returnUrl }, { label: 'Add Device' }]
        }
        backTo={returnUrl}
        backLabel="Back to Devices"
        title={isEdit ? `Edit Device${editingDevice ? `: ${editingDevice.name}` : ''}` : 'Add Device'}
        subtitle={
          isEdit
            ? editingDevice?.ip_address || 'Update ICMP, gateway, coordinates, and SNMP settings.'
            : 'Register a target IP or hostname for ICMP and SNMP monitoring.'
        }
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading device configuration...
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
          saveLabel={isEdit ? 'Save Changes' : 'Add Device'}
          saving={saving}
          error={submitError}
        >
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Left Column: Device Identity & Network */}
            <div className="space-y-4 min-w-0">
              <div className="text-xs font-semibold uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                Device Identity &amp; Network
              </div>

              <Select
                label={isEdit ? 'Group' : 'Group (Optional)'}
                value={form.group_id}
                onValueChange={setField('group_id')}
                placeholder="root (Default)"
                options={groupSelectOptions}
                className="h-[40px] box-border w-full min-w-0"
              />

              <Input
                label="Device Name"
                value={form.name}
                onChange={e => setField('name')(e.target.value)}
                placeholder="e.g. Core Router"
                required
                error={errors.name}
                className="h-[40px] box-border w-full min-w-0"
              />

              <Input
                label="IP Address / Hostname"
                value={form.ip_address}
                onChange={e => setField('ip_address')(e.target.value)}
                placeholder="e.g. 192.168.1.1 or 1.1.1.1"
                required
                error={errors.ip_address}
                className="font-mono h-[40px] box-border w-full min-w-0"
              />

              <Input
                label="IP Gateway (Optional)"
                value={form.gateway_ip}
                onChange={e => setField('gateway_ip')(e.target.value)}
                placeholder="e.g. 192.168.1.1"
                description="Monitored via ICMP & auto-linked in Topology Map"
                className="font-mono h-[40px] box-border w-full min-w-0"
              />

              <div className="space-y-1">
                <div className="grid grid-cols-2 gap-3">
                  <Input
                    label="Latitude (Optional)"
                    value={form.latitude}
                    onChange={e => setField('latitude')(e.target.value)}
                    onPaste={handleCoordinatePaste}
                    placeholder="-6.9932"
                    error={errors.latitude}
                    className="font-mono h-[40px] box-border w-full min-w-0"
                  />
                  <Input
                    label="Longitude (Optional)"
                    value={form.longitude}
                    onChange={e => setField('longitude')(e.target.value)}
                    onPaste={handleCoordinatePaste}
                    placeholder="110.4203"
                    error={errors.longitude}
                    className="font-mono h-[40px] box-border w-full min-w-0"
                  />
                </div>
                <p className="text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                  Paste &ldquo;lat, lng&rdquo; to auto-fill coordinates.
                </p>
              </div>
            </div>

            {/* Right Column: Ping Settings & SNMP */}
            <div className="space-y-4 min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                <Settings className="w-3.5 h-3.5" />
                <span>Ping Settings &amp; SNMP</span>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Timeout (sec)"
                  type="number"
                  value={form.timeout_sec}
                  onChange={e => setField('timeout_sec')(e.target.value)}
                  min={1}
                  className="h-[40px] box-border w-full min-w-0"
                />
                <Input
                  label="Packet Size (Bytes)"
                  type="number"
                  value={form.packet_size_bytes}
                  onChange={e => setField('packet_size_bytes')(e.target.value)}
                  min={8}
                  className="h-[40px] box-border w-full min-w-0"
                />
              </div>

              <Select
                label="Ping Method"
                value={form.ping_method}
                onValueChange={v => setField('ping_method')(v)}
                options={[
                  { value: 'multiple', label: 'Send multiple ping requests' },
                  { value: 'single', label: 'Send one single ping' },
                ]}
                className="h-[40px] box-border w-full min-w-0"
              />

              <div className="grid grid-cols-2 gap-3">
                <Input
                  label="Ping Count"
                  type="number"
                  value={isSingle ? '1' : form.ping_count}
                  onChange={e => setField('ping_count')(e.target.value)}
                  min={1}
                  disabled={isSingle}
                  className="h-[40px] box-border w-full min-w-0"
                />
                <Input
                  label="Ping Delay (ms)"
                  type="number"
                  value={isSingle ? '0' : form.ping_delay_ms}
                  onChange={e => setField('ping_delay_ms')(e.target.value)}
                  min={0}
                  disabled={isSingle}
                  className="h-[40px] box-border w-full min-w-0"
                />
              </div>

              <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                    <Activity className="w-3.5 h-3.5 text-[#30B130]" />
                    SNMP Configuration
                  </div>
                  <Switch
                    checked={snmpInherit}
                    onCheckedChange={setSnmpInherit}
                    label="Inherit Group"
                  />
                </div>
                {snmpInherit ? (
                  <p className="text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                    {isEdit
                      ? snmpSource === 'group' && snmpEffective
                        ? `Inheriting SNMP v${snmpEffective.version} (Port ${snmpEffective.port}) from ${snmpSourceName || 'Parent Group'}`
                        : 'No group SNMP credentials configured'
                      : groupSnmpInfo || 'No group SNMP credentials configured'}
                  </p>
                ) : (
                  <SnmpCredentialsForm
                    value={snmpConfig}
                    onChange={setSnmpConfig}
                    maskedExisting={isEdit ? snmpMasked : undefined}
                  />
                )}
                {isEdit && (
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleTestSnmp}
                      disabled={testingSnmp}
                    >
                      {testingSnmp ? 'Testing SNMP...' : 'Test SNMP Connection'}
                    </Button>
                    {snmpTestMsg && (
                      <span
                        className={`text-xs truncate max-w-[260px] ${
                          snmpTestMsg.ok
                            ? 'text-[#30B130] dark:text-[#2DD4BF]'
                            : 'text-[#DF1B41] dark:text-[#EF4444]'
                        }`}
                        title={snmpTestMsg.text}
                      >
                        {snmpTestMsg.text}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <Textarea
                label={isEdit ? 'Notes' : 'Notes (Optional)'}
                value={form.notes}
                onChange={e => setField('notes')(e.target.value)}
                placeholder="Optional context for NOC or maintenance..."
                rows={3}
              />
            </div>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
