import { type FormEvent, useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { Button, Checkbox, Switch } from '../components/arc'
import { FormPageLayout } from '../components/FormPageLayout'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import { getReturnUrl } from '../hooks/useListReturnState'
import {
  createSyntheticMonitor,
  getDevices,
  getGroups,
  getSyntheticMonitor,
  updateSyntheticMonitor,
} from '../api'
import type { Device, Group, SyntheticMonitorType } from '../types'

const CONTROL_CLS =
  'w-full h-[40px] box-border px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-sm text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40 focus:border-[#635BFF]'
const LABEL_CLS = 'block text-xs font-semibold text-[#425466] dark:text-[#ADBDCC] mb-1.5'

export default function MonitorFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = Boolean(id)
  const monitorId = id ? Number(id) : null
  const [searchParams] = useSearchParams()
  const prefillDeviceId = searchParams.get('device_id')
  const location = useLocation()
  const navigate = useNavigate()
  const { showToast } = useToast()

  const fallbackReturn = (location.state as { from?: string } | null)?.from || (
    prefillDeviceId ? `/devices/${prefillDeviceId}/services` : getReturnUrl('monitors', '/monitors')
  )

  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [devices, setDevices] = useState<Device[]>([])
  const [groups, setGroups] = useState<Group[]>([])

  // Left column
  const [name, setName] = useState('')
  const [monitorType, setMonitorType] = useState<SyntheticMonitorType>('http')
  const [target, setTarget] = useState('')
  const [deviceId, setDeviceId] = useState<string>(prefillDeviceId ?? '')
  const [groupName, setGroupName] = useState('Default')
  const [intervalSec, setIntervalSec] = useState('60')
  const [consecFails, setConsecFails] = useState('2')
  const [isActive, setIsActive] = useState(true)

  // HTTP config
  const [httpMethod, setHttpMethod] = useState<'GET' | 'HEAD' | 'POST'>('GET')
  const [httpHeaders, setHttpHeaders] = useState<{ key: string; value: string }[]>([])
  const [httpBody, setHttpBody] = useState('')
  const [httpExpectedStatus, setHttpExpectedStatus] = useState('200-299')
  const [httpKeywordExpect, setHttpKeywordExpect] = useState('')
  const [httpKeywordAbsent, setHttpKeywordAbsent] = useState('')
  const [httpJsonKey, setHttpJsonKey] = useState('')
  const [httpJsonVal, setHttpJsonVal] = useState('')
  const [httpFollowRedirects, setHttpFollowRedirects] = useState(true)
  const [httpIgnoreTls, setHttpIgnoreTls] = useState(false)
  const [httpCheckSsl, setHttpCheckSsl] = useState(true)
  const [httpTimeout, setHttpTimeout] = useState('10')

  // TCP config
  const [tcpPort, setTcpPort] = useState('443')
  const [tcpTimeout, setTcpTimeout] = useState('5')

  // SSL config
  const [sslPort, setSslPort] = useState('443')
  const [sslSni, setSslSni] = useState('')
  const [sslWarnDays, setSslWarnDays] = useState('30')
  const [sslCritDays, setSslCritDays] = useState('7')
  const [sslTimeout, setSslTimeout] = useState('10')

  // DNS config
  const [dnsRecordType, setDnsRecordType] = useState('A')
  const [dnsNameserver, setDnsNameserver] = useState('')
  const [dnsExpected, setDnsExpected] = useState('')
  const [dnsTimeout, setDnsTimeout] = useState('5')

  useEffect(() => {
    let cancelled = false
    const init = async () => {
      try {
        const [dList, gList] = await Promise.all([getDevices(), getGroups()])
        if (!cancelled) {
          setDevices(dList)
          setGroups(gList)
          if (prefillDeviceId) {
            const dev = dList.find(d => d.id === Number(prefillDeviceId))
            if (dev?.group_name) setGroupName(dev.group_name)
          }
        }
      } catch {
        // ignore
      }
      if (!isEdit || !monitorId) return
      setLoading(true)
      try {
        const m = await getSyntheticMonitor(monitorId)
        if (cancelled) return
        setName(m.name)
        setMonitorType(m.monitor_type)
        setTarget(m.target)
        setDeviceId(m.device_id != null ? String(m.device_id) : '')
        setGroupName(m.group_name || 'Default')
        setIntervalSec(String(m.interval_sec))
        setConsecFails(String(m.consecutive_failures_threshold))
        setIsActive(m.is_active)
        const cfg = m.config || {}
        if (m.monitor_type === 'http') {
          setHttpMethod((String(cfg.method || 'GET').toUpperCase() as 'GET' | 'HEAD' | 'POST') || 'GET')
          setHttpHeaders(Array.isArray(cfg.headers) ? (cfg.headers as { key: string; value: string }[]) : [])
          setHttpBody(String(cfg.request_body || ''))
          setHttpExpectedStatus(String(cfg.expected_status || '200-299'))
          setHttpKeywordExpect(String(cfg.keyword_expect || ''))
          setHttpKeywordAbsent(String(cfg.keyword_absent || ''))
          setHttpJsonKey(String(cfg.json_key_path || ''))
          setHttpJsonVal(String(cfg.json_expected_value || ''))
          setHttpFollowRedirects(cfg.follow_redirects !== false)
          setHttpIgnoreTls(Boolean(cfg.ignore_tls_errors))
          setHttpCheckSsl(cfg.check_ssl !== false)
          setHttpTimeout(String(cfg.timeout_sec ?? 10))
          setSslWarnDays(String(cfg.ssl_warn_days ?? 30))
          setSslCritDays(String(cfg.ssl_crit_days ?? 7))
        } else if (m.monitor_type === 'tcp') {
          setTcpPort(String(cfg.port ?? 443))
          setTcpTimeout(String(cfg.timeout_sec ?? 5))
        } else if (m.monitor_type === 'ssl') {
          setSslPort(String(cfg.port ?? 443))
          setSslSni(String(cfg.sni_host || ''))
          setSslWarnDays(String(cfg.warn_days ?? 30))
          setSslCritDays(String(cfg.crit_days ?? 7))
          setSslTimeout(String(cfg.timeout_sec ?? 10))
        } else if (m.monitor_type === 'dns') {
          setDnsRecordType(String(cfg.record_type || 'A'))
          setDnsNameserver(String(cfg.nameserver || ''))
          setDnsExpected(String(cfg.expected_answer || ''))
          setDnsTimeout(String(cfg.timeout_sec ?? 5))
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load monitor')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void init()
    return () => {
      cancelled = true
    }
  }, [isEdit, monitorId, prefillDeviceId])

  const handleDeviceChange = (val: string) => {
    setDeviceId(val)
    if (val) {
      const dev = devices.find(d => d.id === Number(val))
      if (dev?.group_name) setGroupName(dev.group_name)
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)
    if (!name.trim() || !target.trim()) {
      setError('Monitor Name and Target are required.')
      return
    }
    let config: Record<string, unknown> = {}
    if (monitorType === 'http') {
      config = {
        method: httpMethod,
        headers: httpHeaders.filter(h => h.key.trim() !== ''),
        request_body: httpBody,
        expected_status: httpExpectedStatus.trim() || '200-299',
        keyword_expect: httpKeywordExpect.trim(),
        keyword_absent: httpKeywordAbsent.trim(),
        json_key_path: httpJsonKey.trim(),
        json_expected_value: httpJsonVal.trim(),
        follow_redirects: httpFollowRedirects,
        ignore_tls_errors: httpIgnoreTls,
        check_ssl: httpCheckSsl,
        ssl_warn_days: Number(sslWarnDays) || 30,
        ssl_crit_days: Number(sslCritDays) || 7,
        timeout_sec: Number(httpTimeout) || 10,
      }
    } else if (monitorType === 'tcp') {
      config = {
        port: Number(tcpPort) || 80,
        timeout_sec: Number(tcpTimeout) || 5,
      }
    } else if (monitorType === 'ssl') {
      config = {
        port: Number(sslPort) || 443,
        sni_host: sslSni.trim(),
        warn_days: Number(sslWarnDays) || 30,
        crit_days: Number(sslCritDays) || 7,
        timeout_sec: Number(sslTimeout) || 10,
      }
    } else {
      config = {
        record_type: dnsRecordType,
        nameserver: dnsNameserver.trim(),
        expected_answer: dnsExpected.trim(),
        timeout_sec: Number(dnsTimeout) || 5,
      }
    }

    setSaving(true)
    try {
      const payload = {
        name: name.trim(),
        monitor_type: monitorType,
        device_id: deviceId ? Number(deviceId) : null,
        group_name: groupName.trim() || 'Default',
        target: target.trim(),
        config,
        interval_sec: Number(intervalSec) || 60,
        consecutive_failures_threshold: Number(consecFails) || 2,
        is_active: isActive,
      }
      if (isEdit && monitorId) {
        await updateSyntheticMonitor(monitorId, payload)
        showToast('Monitor Updated', 'success', `${name.trim()} saved.`)
      } else {
        await createSyntheticMonitor(payload)
        showToast('Monitor Created', 'success', `${name.trim()} created and scheduled.`)
      }
      navigate(fallbackReturn)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save monitor')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Services', to: '/monitors' },
          { label: isEdit ? 'Edit Monitor' : 'Add Monitor' },
        ]}
        backTo={fallbackReturn}
        backLabel="Back"
        title={isEdit ? `Edit Monitor${name ? `: ${name}` : ''}` : 'Create Synthetic Monitor'}
        subtitle="Configure HTTP/HTTPS, TCP port, TLS/SSL expiry, or DNS synthetic checks."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 flex items-center gap-2 text-sm text-[#697386]">
          <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading monitor...
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(fallbackReturn)}
          saveLabel={isEdit ? 'Save Changes' : 'Create Monitor'}
          saving={saving}
          error={error}
        >
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            {/* Left Column: Identity & Schedule */}
            <div className="space-y-4">
              <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                General &amp; Target
              </h3>
              <div>
                <label htmlFor="mon-name" className={LABEL_CLS}>Monitor Name</label>
                <input
                  id="mon-name"
                  type="text"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="e.g. Core API Health"
                  required
                  className={CONTROL_CLS}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div>
                  <label htmlFor="mon-type" className={LABEL_CLS}>Monitor Type</label>
                  <select
                    id="mon-type"
                    value={monitorType}
                    onChange={e => setMonitorType(e.target.value as SyntheticMonitorType)}
                    className={CONTROL_CLS}
                  >
                    <option value="http">HTTP / HTTPS</option>
                    <option value="tcp">TCP Port</option>
                    <option value="ssl">SSL / TLS Expiry</option>
                    <option value="dns">DNS Lookup</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="mon-interval" className={LABEL_CLS}>Check Interval</label>
                  <select
                    id="mon-interval"
                    value={intervalSec}
                    onChange={e => setIntervalSec(e.target.value)}
                    className={CONTROL_CLS}
                  >
                    <option value="30">Every 30 seconds</option>
                    <option value="60">Every 1 minute</option>
                    <option value="300">Every 5 minutes</option>
                    <option value="21600">Every 6 hours</option>
                    <option value="43200">Every 12 hours</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="mon-target" className={LABEL_CLS}>
                  {monitorType === 'http'
                    ? 'Endpoint URL'
                    : monitorType === 'dns'
                      ? 'Domain / Hostname'
                      : 'Host / IP Address'}
                </label>
                <input
                  id="mon-target"
                  type="text"
                  value={target}
                  onChange={e => setTarget(e.target.value)}
                  placeholder={
                    monitorType === 'http'
                      ? 'https://api.example.com/health'
                      : monitorType === 'dns'
                        ? 'example.com'
                        : '10.10.1.1'
                  }
                  required
                  className={`${CONTROL_CLS} font-mono`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div>
                  <label htmlFor="mon-device" className={LABEL_CLS}>Link to Device (Optional)</label>
                  <select
                    id="mon-device"
                    value={deviceId}
                    onChange={e => handleDeviceChange(e.target.value)}
                    className={CONTROL_CLS}
                  >
                    <option value="">None (Standalone Service)</option>
                    {devices.map(d => (
                      <option key={d.id} value={String(d.id)}>
                        {d.name} ({d.ip_address})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="mon-group" className={LABEL_CLS}>Group</label>
                  <select
                    id="mon-group"
                    value={groupName}
                    onChange={e => setGroupName(e.target.value)}
                    className={CONTROL_CLS}
                  >
                    <option value="Default">Default</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.name}>{g.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                <div>
                  <label htmlFor="mon-fails" className={LABEL_CLS}>Consecutive Failures Before Alert</label>
                  <input
                    id="mon-fails"
                    type="number"
                    min={1}
                    max={20}
                    value={consecFails}
                    onChange={e => setConsecFails(e.target.value)}
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
                <div className="pt-5">
                  <Switch
                    checked={isActive}
                    onCheckedChange={setIsActive}
                    label={isActive ? 'Monitor Active' : 'Monitor Paused'}
                  />
                </div>
              </div>
            </div>

            {/* Right Column: Type-Specific Parameters */}
            <div className="space-y-4">
              <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                {monitorType === 'http'
                  ? 'HTTP / HTTPS Probe Options'
                  : monitorType === 'tcp'
                    ? 'TCP Port Options'
                    : monitorType === 'ssl'
                      ? 'SSL / TLS Certificate Options'
                      : 'DNS Lookup Options'}
              </h3>

              {monitorType === 'http' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
                    <div>
                      <label htmlFor="http-method" className={LABEL_CLS}>Method</label>
                      <select
                        id="http-method"
                        value={httpMethod}
                        onChange={e => setHttpMethod(e.target.value as 'GET' | 'HEAD' | 'POST')}
                        className={CONTROL_CLS}
                      >
                        <option value="GET">GET</option>
                        <option value="HEAD">HEAD</option>
                        <option value="POST">POST</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="http-status" className={LABEL_CLS}>Expected Status</label>
                      <input
                        id="http-status"
                        type="text"
                        value={httpExpectedStatus}
                        onChange={e => setHttpExpectedStatus(e.target.value)}
                        placeholder="200-299"
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="http-timeout" className={LABEL_CLS}>Timeout (sec)</label>
                      <input
                        id="http-timeout"
                        type="number"
                        min={1}
                        max={60}
                        value={httpTimeout}
                        onChange={e => setHttpTimeout(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div>
                      <label htmlFor="http-kw-exp" className={LABEL_CLS}>Keyword Must Exist (Optional)</label>
                      <input
                        id="http-kw-exp"
                        type="text"
                        value={httpKeywordExpect}
                        onChange={e => setHttpKeywordExpect(e.target.value)}
                        placeholder="e.g. healthy"
                        className={CONTROL_CLS}
                      />
                    </div>
                    <div>
                      <label htmlFor="http-kw-abs" className={LABEL_CLS}>Keyword Must Be Absent (Optional)</label>
                      <input
                        id="http-kw-abs"
                        type="text"
                        value={httpKeywordAbsent}
                        onChange={e => setHttpKeywordAbsent(e.target.value)}
                        placeholder="e.g. Maintenance"
                        className={CONTROL_CLS}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div>
                      <label htmlFor="http-json-key" className={LABEL_CLS}>JSON Key Path (Optional)</label>
                      <input
                        id="http-json-key"
                        type="text"
                        value={httpJsonKey}
                        onChange={e => setHttpJsonKey(e.target.value)}
                        placeholder="e.g. status"
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="http-json-val" className={LABEL_CLS}>Expected JSON Value</label>
                      <input
                        id="http-json-val"
                        type="text"
                        value={httpJsonVal}
                        onChange={e => setHttpJsonVal(e.target.value)}
                        placeholder="e.g. ok"
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                  </div>

                  {httpMethod === 'POST' && (
                    <div>
                      <label htmlFor="http-body" className={LABEL_CLS}>POST Request Body</label>
                      <textarea
                        id="http-body"
                        rows={3}
                        value={httpBody}
                        onChange={e => setHttpBody(e.target.value)}
                        className="w-full p-2.5 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs font-mono"
                      />
                    </div>
                  )}

                  {/* Custom Headers */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className={LABEL_CLS}>Request Headers</span>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setHttpHeaders(prev => [...prev, { key: '', value: '' }])}
                      >
                        <Plus className="w-3.5 h-3.5 mr-1" />
                        Add Header
                      </Button>
                    </div>
                    {httpHeaders.map((h, idx) => (
                      <div key={idx} className="grid grid-cols-11 gap-2 items-center">
                        <input
                          type="text"
                          value={h.key}
                          onChange={e =>
                            setHttpHeaders(prev =>
                              prev.map((x, i) => (i === idx ? { ...x, key: e.target.value } : x)),
                            )
                          }
                          placeholder="Header"
                          className={`${CONTROL_CLS} col-span-5 font-mono`}
                        />
                        <input
                          type="text"
                          value={h.value}
                          onChange={e =>
                            setHttpHeaders(prev =>
                              prev.map((x, i) => (i === idx ? { ...x, value: e.target.value } : x)),
                            )
                          }
                          placeholder="Value"
                          className={`${CONTROL_CLS} col-span-5 font-mono`}
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setHttpHeaders(prev => prev.filter((_, i) => i !== idx))}
                          className="!text-[#DF1B41] col-span-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-4 pt-1">
                    <Checkbox
                      checked={httpFollowRedirects}
                      onCheckedChange={v => setHttpFollowRedirects(Boolean(v))}
                      label="Follow Redirects"
                    />
                    <Checkbox
                      checked={httpIgnoreTls}
                      onCheckedChange={v => setHttpIgnoreTls(Boolean(v))}
                      label="Ignore TLS Errors"
                    />
                    <Checkbox
                      checked={httpCheckSsl}
                      onCheckedChange={v => setHttpCheckSsl(Boolean(v))}
                      label="Check SSL Expiry (HTTPS)"
                    />
                  </div>
                </div>
              )}

              {monitorType === 'tcp' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                  <div>
                    <label htmlFor="tcp-port" className={LABEL_CLS}>TCP Port</label>
                    <input
                      id="tcp-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={tcpPort}
                      onChange={e => setTcpPort(e.target.value)}
                      className={`${CONTROL_CLS} font-mono`}
                    />
                  </div>
                  <div>
                    <label htmlFor="tcp-timeout" className={LABEL_CLS}>Timeout (sec)</label>
                    <input
                      id="tcp-timeout"
                      type="number"
                      min={1}
                      max={60}
                      value={tcpTimeout}
                      onChange={e => setTcpTimeout(e.target.value)}
                      className={`${CONTROL_CLS} font-mono`}
                    />
                  </div>
                </div>
              )}

              {monitorType === 'ssl' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                    <div>
                      <label htmlFor="ssl-port" className={LABEL_CLS}>TLS Port</label>
                      <input
                        id="ssl-port"
                        type="number"
                        min={1}
                        max={65535}
                        value={sslPort}
                        onChange={e => setSslPort(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="ssl-sni" className={LABEL_CLS}>SNI Hostname (Optional)</label>
                      <input
                        id="ssl-sni"
                        type="text"
                        value={sslSni}
                        onChange={e => setSslSni(e.target.value)}
                        placeholder="Defaults to target host"
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
                    <div>
                      <label htmlFor="ssl-warn" className={LABEL_CLS}>Warning Days</label>
                      <input
                        id="ssl-warn"
                        type="number"
                        min={1}
                        max={365}
                        value={sslWarnDays}
                        onChange={e => setSslWarnDays(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="ssl-crit" className={LABEL_CLS}>Critical Days</label>
                      <input
                        id="ssl-crit"
                        type="number"
                        min={0}
                        max={365}
                        value={sslCritDays}
                        onChange={e => setSslCritDays(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="ssl-timeout" className={LABEL_CLS}>Timeout (sec)</label>
                      <input
                        id="ssl-timeout"
                        type="number"
                        min={1}
                        max={60}
                        value={sslTimeout}
                        onChange={e => setSslTimeout(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                  </div>
                </div>
              )}

              {monitorType === 'dns' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-start">
                    <div>
                      <label htmlFor="dns-rtype" className={LABEL_CLS}>Record Type</label>
                      <select
                        id="dns-rtype"
                        value={dnsRecordType}
                        onChange={e => setDnsRecordType(e.target.value)}
                        className={CONTROL_CLS}
                      >
                        <option value="A">A</option>
                        <option value="AAAA">AAAA</option>
                        <option value="CNAME">CNAME</option>
                        <option value="MX">MX</option>
                        <option value="TXT">TXT</option>
                        <option value="NS">NS</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="dns-ns" className={LABEL_CLS}>Nameserver (Optional)</label>
                      <input
                        id="dns-ns"
                        type="text"
                        value={dnsNameserver}
                        onChange={e => setDnsNameserver(e.target.value)}
                        placeholder="e.g. 8.8.8.8"
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                    <div>
                      <label htmlFor="dns-timeout" className={LABEL_CLS}>Timeout (sec)</label>
                      <input
                        id="dns-timeout"
                        type="number"
                        min={1}
                        max={30}
                        value={dnsTimeout}
                        onChange={e => setDnsTimeout(e.target.value)}
                        className={`${CONTROL_CLS} font-mono`}
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="dns-exp" className={LABEL_CLS}>Expected Answer Substring (Optional)</label>
                    <input
                      id="dns-exp"
                      type="text"
                      value={dnsExpected}
                      onChange={e => setDnsExpected(e.target.value)}
                      placeholder="e.g. 10.10.1.1"
                      className={`${CONTROL_CLS} font-mono`}
                    />
                  </div>
                </div>
              )}
            </div>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
