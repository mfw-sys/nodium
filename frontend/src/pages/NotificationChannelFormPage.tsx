import { type FormEvent, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  CheckCircle2,
  Loader2,
  Mail,
  Plus,
  Send,
  Shield,
  Trash2,
  Webhook,
  XCircle,
} from 'lucide-react'
import { Badge, Button, Checkbox, Switch } from '../components/arc'
import { FormPageLayout } from '../components/FormPageLayout'
import { PageHeader } from '../components/PageHeader'
import { useToast } from '../components/ToastProvider'
import {
  createNotificationChannel,
  getGroups,
  getNotificationChannel,
  testNotificationChannelDraft,
  updateNotificationChannel,
} from '../api'
import type {
  Group,
  NotificationChannelType,
  NotificationEventType,
  NotificationTestResult,
  SmtpChannelConfig,
  WebhookChannelConfig,
  WebhookHeaderItem,
} from '../types'

const CONTROL_CLS =
  'w-full h-[40px] box-border px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-sm text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40 focus:border-[#635BFF]'
const LABEL_CLS = 'block text-xs font-semibold text-[#425466] dark:text-[#ADBDCC] mb-1.5'

const ALL_EVENTS: { value: NotificationEventType; label: string }[] = [
  { value: 'DOWN', label: 'Device Down' },
  { value: 'WARNING', label: 'Device Warning' },
  { value: 'RECOVERED', label: 'Recovered' },
  { value: 'GATEWAY_DOWN', label: 'Gateway Down' },
  { value: 'SNMP_ALERT', label: 'SNMP Alert' },
  { value: 'SERVICE_DOWN', label: 'Service Down' },
  { value: 'SERVICE_RECOVERED', label: 'Service Recovered' },
  { value: 'SSL_EXPIRING', label: 'SSL Expiring' },
]

const TEMPLATE_VARIABLES = [
  '{{device_name}}',
  '{{ip_address}}',
  '{{gateway_ip}}',
  '{{group_name}}',
  '{{status}}',
  '{{event_type}}',
  '{{sensor_name}}',
  '{{metric_value}}',
  '{{outage_cause}}',
  '{{mtr_summary}}',
  '{{timestamp}}',
  '{{device_url}}',
]

const WEBHOOK_PRESETS: Record<
  'generic_json' | 'whatsapp_rest' | 'slack' | 'discord',
  { label: string; template: string }
> = {
  generic_json: {
    label: 'Generic JSON',
    template: JSON.stringify(
      {
        event: '{{event_type}}',
        status: '{{status}}',
        device_name: '{{device_name}}',
        ip_address: '{{ip_address}}',
        gateway_ip: '{{gateway_ip}}',
        group_name: '{{group_name}}',
        sensor_name: '{{sensor_name}}',
        metric_value: '{{metric_value}}',
        outage_cause: '{{outage_cause}}',
        mtr_summary: '{{mtr_summary}}',
        timestamp: '{{timestamp}}',
        device_url: '{{device_url}}',
      },
      null,
      2,
    ),
  },
  whatsapp_rest: {
    label: 'WhatsApp Gateway REST',
    template: JSON.stringify(
      {
        phone: '6281234567890',
        message:
          '*[nodium] {{event_type}}*\nTarget: {{device_name}} ({{ip_address}})\nStatus: {{status}}\nGroup: {{group_name}}\nCause: {{outage_cause}}\nTime: {{timestamp}}',
      },
      null,
      2,
    ),
  },
  slack: {
    label: 'Slack',
    template: JSON.stringify(
      {
        text: '*[nodium] {{event_type}}*: `{{device_name}}` ({{ip_address}}) is *{{status}}*\n• Group: {{group_name}}\n• Metric: {{metric_value}}\n• Cause: {{outage_cause}}\n• Time: {{timestamp}}',
      },
      null,
      2,
    ),
  },
  discord: {
    label: 'Discord',
    template: JSON.stringify(
      {
        content:
          '**[nodium] {{event_type}}** — **{{device_name}}** (`{{ip_address}}`) is **{{status}}**\nGroup: {{group_name}} | Metric: {{metric_value}}\nCause: {{outage_cause}}\nMTR: {{mtr_summary}}',
      },
      null,
      2,
    ),
  },
}

const DEFAULT_SMTP_SUBJECT = '[nodium] {{event_type}}: {{device_name}} ({{status}})'
const DEFAULT_SMTP_BODY =
  'Event: {{event_type}}\nStatus: {{status}}\nTarget: {{device_name}} ({{ip_address}})\nGroup: {{group_name}}\nGateway: {{gateway_ip}}\nSensor: {{sensor_name}}\nMetric: {{metric_value}}\nCause: {{outage_cause}}\nMTR Summary: {{mtr_summary}}\nTimestamp: {{timestamp}}\nURL: {{device_url}}\n'

export default function NotificationChannelFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = Boolean(id)
  const channelId = id ? Number(id) : null
  const navigate = useNavigate()
  const { showToast } = useToast()

  const [loading, setLoading] = useState(isEdit)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<NotificationTestResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [groups, setGroups] = useState<Group[]>([])
  const [name, setName] = useState('')
  const [channelType, setChannelType] = useState<NotificationChannelType>('webhook')
  const [isEnabled, setIsEnabled] = useState(true)
  const [groupFilters, setGroupFilters] = useState<string[]>([])
  const [eventTypes, setEventTypes] = useState<NotificationEventType[]>(ALL_EVENTS.map(e => e.value))
  const [cooldownSec, setCooldownSec] = useState('300')

  // Webhook fields
  const [whUrl, setWhUrl] = useState('')
  const [whMethod, setWhMethod] = useState<'POST' | 'PUT'>('POST')
  const [whAuthType, setWhAuthType] = useState<'none' | 'bearer' | 'basic'>('none')
  const [whAuthUser, setWhAuthUser] = useState('')
  const [whAuthToken, setWhAuthToken] = useState('')
  const [whHeaders, setWhHeaders] = useState<WebhookHeaderItem[]>([])
  const [whBodyTemplate, setWhBodyTemplate] = useState(WEBHOOK_PRESETS.generic_json.template)
  const [whPreset, setWhPreset] = useState<WebhookChannelConfig['preset']>('generic_json')
  const [whSigningSecret, setWhSigningSecret] = useState('')
  const [whTimeoutSec, setWhTimeoutSec] = useState('10')

  // SMTP fields
  const [smtpHost, setSmtpHost] = useState('')
  const [smtpPort, setSmtpPort] = useState('587')
  const [smtpSecurity, setSmtpSecurity] = useState<'starttls' | 'ssl' | 'none'>('starttls')
  const [smtpUser, setSmtpUser] = useState('')
  const [smtpPassword, setSmtpPassword] = useState('')
  const [smtpFromAddr, setSmtpFromAddr] = useState('')
  const [smtpFromName, setSmtpFromName] = useState('nodium Alerts')
  const [smtpRecipients, setSmtpRecipients] = useState('')
  const [smtpSubject, setSmtpSubject] = useState(DEFAULT_SMTP_SUBJECT)
  const [smtpBody, setSmtpBody] = useState(DEFAULT_SMTP_BODY)

  const whTemplateRef = useRef<HTMLTextAreaElement | null>(null)
  const smtpBodyRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    let cancelled = false
    const init = async () => {
      try {
        const gList = await getGroups()
        if (!cancelled) setGroups(gList)
      } catch {
        // ignore group fetch errors
      }
      if (!isEdit || !channelId) return
      setLoading(true)
      try {
        const ch = await getNotificationChannel(channelId)
        if (cancelled) return
        setName(ch.name)
        setChannelType(ch.channel_type)
        setIsEnabled(ch.is_enabled)
        setGroupFilters(ch.group_filters)
        setEventTypes(ch.event_types)
        setCooldownSec(String(ch.cooldown_sec))

        if (ch.channel_type === 'webhook') {
          const cfg = ch.config as Partial<WebhookChannelConfig>
          setWhUrl(cfg.url ?? '')
          setWhMethod(cfg.method === 'PUT' ? 'PUT' : 'POST')
          setWhAuthType(cfg.auth_type ?? 'none')
          setWhAuthUser(cfg.auth_username ?? '')
          setWhAuthToken(cfg.auth_token ?? '')
          setWhHeaders(Array.isArray(cfg.headers) ? cfg.headers : [])
          setWhBodyTemplate(cfg.body_template || WEBHOOK_PRESETS.generic_json.template)
          setWhPreset(cfg.preset ?? 'custom')
          setWhSigningSecret(cfg.signing_secret ?? '')
          setWhTimeoutSec(String(cfg.timeout_sec ?? 10))
        } else {
          const cfg = ch.config as Partial<SmtpChannelConfig>
          setSmtpHost(cfg.host ?? '')
          setSmtpPort(String(cfg.port ?? 587))
          setSmtpSecurity(cfg.security ?? 'starttls')
          setSmtpUser(cfg.username ?? '')
          setSmtpPassword(cfg.password ?? '')
          setSmtpFromAddr(cfg.from_address ?? '')
          setSmtpFromName(cfg.from_name ?? 'nodium Alerts')
          setSmtpRecipients(Array.isArray(cfg.to_addresses) ? cfg.to_addresses.join(', ') : '')
          setSmtpSubject(cfg.subject_template || DEFAULT_SMTP_SUBJECT)
          setSmtpBody(cfg.body_template || DEFAULT_SMTP_BODY)
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load notification channel')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void init()
    return () => {
      cancelled = true
    }
  }, [isEdit, channelId])

  const insertVariable = (token: string) => {
    if (channelType === 'webhook') {
      const el = whTemplateRef.current
      if (!el) {
        setWhBodyTemplate(prev => prev + token)
        return
      }
      const start = el.selectionStart ?? whBodyTemplate.length
      const end = el.selectionEnd ?? whBodyTemplate.length
      const next = whBodyTemplate.slice(0, start) + token + whBodyTemplate.slice(end)
      setWhBodyTemplate(next)
      window.requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(start + token.length, start + token.length)
      })
    } else {
      const el = smtpBodyRef.current
      if (!el) {
        setSmtpBody(prev => prev + token)
        return
      }
      const start = el.selectionStart ?? smtpBody.length
      const end = el.selectionEnd ?? smtpBody.length
      const next = smtpBody.slice(0, start) + token + smtpBody.slice(end)
      setSmtpBody(next)
      window.requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(start + token.length, start + token.length)
      })
    }
  }

  const buildCurrentConfig = (): Record<string, unknown> => {
    if (channelType === 'webhook') {
      return {
        url: whUrl.trim(),
        method: whMethod,
        auth_type: whAuthType,
        auth_username: whAuthUser.trim(),
        auth_token: whAuthToken,
        headers: whHeaders.filter(h => h.key.trim() !== ''),
        body_template: whBodyTemplate,
        preset: whPreset,
        signing_secret: whSigningSecret,
        timeout_sec: Math.max(2, Math.min(60, Number(whTimeoutSec) || 10)),
      }
    }
    return {
      host: smtpHost.trim(),
      port: Math.max(1, Math.min(65535, Number(smtpPort) || 587)),
      security: smtpSecurity,
      username: smtpUser.trim(),
      password: smtpPassword,
      from_address: smtpFromAddr.trim(),
      from_name: smtpFromName.trim(),
      to_addresses: smtpRecipients
        .split(',')
        .map(s => s.trim())
        .filter(Boolean),
      subject_template: smtpSubject,
      body_template: smtpBody,
    }
  }

  const handleSendTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      const res = await testNotificationChannelDraft({
        name: name.trim() || 'Test Channel',
        channel_type: channelType,
        config: buildCurrentConfig(),
        channel_id: channelId,
      })
      setTestResult(res)
    } catch (err) {
      setTestResult({
        ok: false,
        channel_name: name.trim() || 'Test Channel',
        http_status: null,
        latency_ms: null,
        response_body: '',
        error: err instanceof Error ? err.message : 'Test request failed',
      })
    } finally {
      setTesting(false)
    }
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setError(null)
    if (!name.trim()) {
      setError('Channel Name is required.')
      return
    }
    if (channelType === 'webhook' && !whUrl.trim()) {
      setError('Webhook URL is required.')
      return
    }
    if (channelType === 'smtp' && (!smtpHost.trim() || !smtpFromAddr.trim() || !smtpRecipients.trim())) {
      setError('SMTP Host, From Address, and at least one Recipient are required.')
      return
    }
    if (eventTypes.length === 0) {
      setError('Select at least one Event Type.')
      return
    }

    setSaving(true)
    try {
      const payload = {
        name: name.trim(),
        channel_type: channelType,
        is_enabled: isEnabled,
        config: buildCurrentConfig(),
        group_filters: groupFilters,
        event_types: eventTypes,
        cooldown_sec: Math.max(0, Number(cooldownSec) || 0),
      }
      if (isEdit && channelId) {
        await updateNotificationChannel(channelId, payload)
        showToast('Channel Updated', 'success', `${name.trim()} has been saved.`)
      } else {
        await createNotificationChannel(payload)
        showToast('Channel Created', 'success', `${name.trim()} is ready for alert routing.`)
      }
      navigate('/notifications/channels')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save notification channel')
    } finally {
      setSaving(false)
    }
  }

  const toggleGroup = (gName: string) => {
    setGroupFilters(prev =>
      prev.includes(gName) ? prev.filter(x => x !== gName) : [...prev, gName],
    )
  }

  const toggleEvent = (evt: NotificationEventType) => {
    setEventTypes(prev => (prev.includes(evt) ? prev.filter(x => x !== evt) : [...prev, evt]))
  }

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumbs={[
          { label: 'Notifications', to: '/notifications/channels' },
          { label: 'Channels', to: '/notifications/channels' },
          { label: isEdit ? 'Edit Channel' : 'Create Channel' },
        ]}
        backTo="/notifications/channels"
        backLabel="Back to Channels"
        title={isEdit ? `Edit Channel${name ? `: ${name}` : ''}` : 'Create Notification Channel'}
        subtitle="Configure custom HTTP webhook payloads or SMTP email alerts with per-group routing."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 flex items-center gap-2 text-sm text-[#697386]">
          <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" /> Loading channel...
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate('/notifications/channels')}
          saveLabel={isEdit ? 'Save Changes' : 'Create Channel'}
          saving={saving}
          error={error}
          footerExtra={
            <Button
              type="button"
              variant="secondary"
              disabled={testing || saving}
              onClick={() => void handleSendTest()}
            >
              {testing ? (
                <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
              ) : (
                <Send className="w-4 h-4 mr-1.5" />
              )}
              Send Test
            </Button>
          }
        >
          {/* Basic Identity & Type */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
            <div>
              <label htmlFor="notif-name" className={LABEL_CLS}>
                Channel Name
              </label>
              <input
                id="notif-name"
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="e.g. NOC Slack Alerts"
                required
                className={CONTROL_CLS}
              />
            </div>

            <div>
              <span className={LABEL_CLS}>Channel Type</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setChannelType('webhook')}
                  className={`h-[40px] px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    channelType === 'webhook'
                      ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                      : 'border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC]'
                  }`}
                >
                  <Webhook className="w-4 h-4" />
                  HTTP Webhook
                </button>
                <button
                  type="button"
                  onClick={() => setChannelType('smtp')}
                  className={`h-[40px] px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    channelType === 'smtp'
                      ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                      : 'border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC]'
                  }`}
                >
                  <Mail className="w-4 h-4" />
                  SMTP Email
                </button>
              </div>
            </div>

            <div className="flex flex-col justify-center pt-5">
              <Switch
                checked={isEnabled}
                onCheckedChange={setIsEnabled}
                label={isEnabled ? 'Channel Enabled' : 'Channel Disabled'}
              />
            </div>
          </div>

          {/* Webhook Configuration */}
          {channelType === 'webhook' ? (
            <div className="space-y-5 pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Webhook Configuration
                </h3>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-[#697386] dark:text-[#ADBDCC] mr-1">Quick Presets:</span>
                  {(Object.keys(WEBHOOK_PRESETS) as (keyof typeof WEBHOOK_PRESETS)[]).map(key => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setWhPreset(key)
                        setWhBodyTemplate(WEBHOOK_PRESETS[key].template)
                      }}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer transition-colors ${
                        whPreset === key
                          ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                          : 'border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC] hover:border-[#635BFF]/50'
                      }`}
                    >
                      {WEBHOOK_PRESETS[key].label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                <div className="md:col-span-2">
                  <label htmlFor="wh-method" className={LABEL_CLS}>Method</label>
                  <select
                    id="wh-method"
                    value={whMethod}
                    onChange={e => setWhMethod(e.target.value as 'POST' | 'PUT')}
                    className={CONTROL_CLS}
                  >
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                  </select>
                </div>
                <div className="md:col-span-8">
                  <label htmlFor="wh-url" className={LABEL_CLS}>Webhook URL</label>
                  <input
                    id="wh-url"
                    type="url"
                    value={whUrl}
                    onChange={e => setWhUrl(e.target.value)}
                    placeholder="https://hooks.slack.com/services/..."
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
                <div className="md:col-span-2">
                  <label htmlFor="wh-timeout" className={LABEL_CLS}>Timeout (sec)</label>
                  <input
                    id="wh-timeout"
                    type="number"
                    min={2}
                    max={60}
                    value={whTimeoutSec}
                    onChange={e => setWhTimeoutSec(e.target.value)}
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                <div>
                  <label htmlFor="wh-auth" className={LABEL_CLS}>Authentication</label>
                  <select
                    id="wh-auth"
                    value={whAuthType}
                    onChange={e => setWhAuthType(e.target.value as 'none' | 'bearer' | 'basic')}
                    className={CONTROL_CLS}
                  >
                    <option value="none">None</option>
                    <option value="bearer">Bearer Token</option>
                    <option value="basic">Basic Auth</option>
                  </select>
                </div>
                {whAuthType === 'basic' && (
                  <div>
                    <label htmlFor="wh-user" className={LABEL_CLS}>Auth Username</label>
                    <input
                      id="wh-user"
                      type="text"
                      value={whAuthUser}
                      onChange={e => setWhAuthUser(e.target.value)}
                      className={CONTROL_CLS}
                    />
                  </div>
                )}
                {whAuthType !== 'none' && (
                  <div>
                    <label htmlFor="wh-token" className={LABEL_CLS}>
                      {whAuthType === 'bearer' ? 'Bearer Token' : 'Password / Token'}
                    </label>
                    <input
                      id="wh-token"
                      type="password"
                      value={whAuthToken}
                      onChange={e => setWhAuthToken(e.target.value)}
                      placeholder={isEdit ? 'Leave unchanged or enter new secret' : 'Enter token'}
                      className={`${CONTROL_CLS} font-mono`}
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="wh-hmac" className={LABEL_CLS}>
                    <span className="inline-flex items-center gap-1">
                      <Shield className="w-3.5 h-3.5 text-[#635BFF]" />
                      HMAC Signing Secret (Optional)
                    </span>
                  </label>
                  <input
                    id="wh-hmac"
                    type="password"
                    value={whSigningSecret}
                    onChange={e => setWhSigningSecret(e.target.value)}
                    placeholder="Sends X-Nodium-Signature: sha256=..."
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
              </div>

              {/* Custom Headers */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className={LABEL_CLS}>Custom HTTP Headers</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      setWhHeaders(prev => [...prev, { key: '', value: '', is_secret: false }])
                    }
                  >
                    <Plus className="w-3.5 h-3.5 mr-1" />
                    Add Header
                  </Button>
                </div>
                {whHeaders.map((h, idx) => (
                  <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <input
                      type="text"
                      value={h.key}
                      onChange={e =>
                        setWhHeaders(prev =>
                          prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                        )
                      }
                      placeholder="Header-Name"
                      className={`${CONTROL_CLS} sm:col-span-4 font-mono`}
                    />
                    <input
                      type={h.is_secret ? 'password' : 'text'}
                      value={h.value}
                      onChange={e =>
                        setWhHeaders(prev =>
                          prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
                        )
                      }
                      placeholder="Header value"
                      className={`${CONTROL_CLS} sm:col-span-5 font-mono`}
                    />
                    <div className="sm:col-span-2 flex items-center">
                      <Checkbox
                        checked={h.is_secret}
                        onCheckedChange={checked =>
                          setWhHeaders(prev =>
                            prev.map((item, i) => (i === idx ? { ...item, is_secret: Boolean(checked) } : item)),
                          )
                        }
                        label="Secret"
                      />
                    </div>
                    <div className="sm:col-span-1 flex justify-end">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => setWhHeaders(prev => prev.filter((_, i) => i !== idx))}
                        className="!text-[#DF1B41]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* JSON Body Template */}
              <div className="space-y-2">
                <label htmlFor="wh-body" className={LABEL_CLS}>
                  JSON Body Template
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {TEMPLATE_VARIABLES.map(v => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => insertVariable(v)}
                      className="px-2 py-0.5 rounded bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px] font-mono text-[#635BFF] hover:border-[#635BFF] cursor-pointer"
                    >
                      {v}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={whTemplateRef}
                  id="wh-body"
                  rows={10}
                  value={whBodyTemplate}
                  onChange={e => setWhBodyTemplate(e.target.value)}
                  className="w-full p-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs font-mono text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40"
                />
              </div>
            </div>
          ) : (
            /* SMTP Configuration */
            <div className="space-y-5 pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
              <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                SMTP Server Configuration
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                <div>
                  <label htmlFor="smtp-host" className={LABEL_CLS}>SMTP Host</label>
                  <input
                    id="smtp-host"
                    type="text"
                    value={smtpHost}
                    onChange={e => setSmtpHost(e.target.value)}
                    placeholder="smtp.example.com"
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
                <div>
                  <label htmlFor="smtp-port" className={LABEL_CLS}>Port</label>
                  <input
                    id="smtp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={smtpPort}
                    onChange={e => setSmtpPort(e.target.value)}
                    className={`${CONTROL_CLS} font-mono`}
                  />
                </div>
                <div>
                  <label htmlFor="smtp-sec" className={LABEL_CLS}>Encryption</label>
                  <select
                    id="smtp-sec"
                    value={smtpSecurity}
                    onChange={e => setSmtpSecurity(e.target.value as 'starttls' | 'ssl' | 'none')}
                    className={CONTROL_CLS}
                  >
                    <option value="starttls">STARTTLS (Port 587)</option>
                    <option value="ssl">SSL / TLS (Port 465)</option>
                    <option value="none">None (Plain)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <div>
                  <label htmlFor="smtp-user" className={LABEL_CLS}>SMTP Username</label>
                  <input
                    id="smtp-user"
                    type="text"
                    value={smtpUser}
                    onChange={e => setSmtpUser(e.target.value)}
                    className={CONTROL_CLS}
                  />
                </div>
                <div>
                  <label htmlFor="smtp-pass" className={LABEL_CLS}>SMTP Password</label>
                  <input
                    id="smtp-pass"
                    type="password"
                    value={smtpPassword}
                    onChange={e => setSmtpPassword(e.target.value)}
                    placeholder={isEdit ? 'Leave unchanged or enter new password' : 'Enter password'}
                    className={CONTROL_CLS}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
                <div>
                  <label htmlFor="smtp-from" className={LABEL_CLS}>From Address</label>
                  <input
                    id="smtp-from"
                    type="email"
                    value={smtpFromAddr}
                    onChange={e => setSmtpFromAddr(e.target.value)}
                    placeholder="alerts@example.com"
                    className={CONTROL_CLS}
                  />
                </div>
                <div>
                  <label htmlFor="smtp-from-name" className={LABEL_CLS}>From Name</label>
                  <input
                    id="smtp-from-name"
                    type="text"
                    value={smtpFromName}
                    onChange={e => setSmtpFromName(e.target.value)}
                    className={CONTROL_CLS}
                  />
                </div>
                <div>
                  <label htmlFor="smtp-to" className={LABEL_CLS}>Recipients (comma-separated)</label>
                  <input
                    id="smtp-to"
                    type="text"
                    value={smtpRecipients}
                    onChange={e => setSmtpRecipients(e.target.value)}
                    placeholder="noc@example.com, oncall@example.com"
                    className={CONTROL_CLS}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="smtp-subject" className={LABEL_CLS}>Subject Template</label>
                <input
                  id="smtp-subject"
                  type="text"
                  value={smtpSubject}
                  onChange={e => setSmtpSubject(e.target.value)}
                  className={`${CONTROL_CLS} font-mono`}
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="smtp-body" className={LABEL_CLS}>Email Body Template</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {TEMPLATE_VARIABLES.map(v => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => insertVariable(v)}
                      className="px-2 py-0.5 rounded bg-[#F6F9FC] dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px] font-mono text-[#635BFF] hover:border-[#635BFF] cursor-pointer"
                    >
                      {v}
                    </button>
                  ))}
                </div>
                <textarea
                  ref={smtpBodyRef}
                  id="smtp-body"
                  rows={8}
                  value={smtpBody}
                  onChange={e => setSmtpBody(e.target.value)}
                  className="w-full p-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#081D36] text-xs font-mono text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/40"
                />
              </div>
            </div>
          )}

          {/* Routing & Anti-Flapping */}
          <div className="space-y-4 pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
            <h3 className="text-sm font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC]">
              Routing &amp; Anti-Flapping
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <div>
                <label htmlFor="notif-cooldown" className={LABEL_CLS}>
                  Cooldown (seconds)
                </label>
                <input
                  id="notif-cooldown"
                  type="number"
                  min={0}
                  max={86400}
                  value={cooldownSec}
                  onChange={e => setCooldownSec(e.target.value)}
                  className={`${CONTROL_CLS} font-mono`}
                />
                <p className="text-[11px] text-[#697386] dark:text-[#ADBDCC] mt-1">
                  Suppresses duplicate alerts for the same target &amp; event within this window (Recovery always sends).
                </p>
              </div>

              <div className="md:col-span-2">
                <span className={LABEL_CLS}>
                  Group Filter (leave all unchecked for All Groups)
                </span>
                <div className="flex flex-wrap gap-2">
                  {groups.map(g => {
                    const selected = groupFilters.includes(g.name)
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => toggleGroup(g.name)}
                        className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                          selected
                            ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#635BFF]'
                            : 'border-[#E3E8EE] dark:border-[#1D3B5E] text-[#425466] dark:text-[#ADBDCC]'
                        }`}
                      >
                        {g.name}
                      </button>
                    )
                  })}
                  {groups.length === 0 && (
                    <span className="text-xs text-[#697386]">No groups available — applies to all devices.</span>
                  )}
                </div>
              </div>
            </div>

            <div>
              <span className={LABEL_CLS}>Event Types</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {ALL_EVENTS.map(ev => (
                  <Checkbox
                    key={ev.value}
                    checked={eventTypes.includes(ev.value)}
                    onCheckedChange={() => toggleEvent(ev.value)}
                    label={ev.label}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Inline Test Result Box */}
          {testResult && (
            <div
              className={`rounded-xl border p-4 space-y-2 ${
                testResult.ok
                  ? 'border-[#30B130]/35 bg-[#30B130]/8'
                  : 'border-[#DF1B41]/35 bg-[#DF1B41]/8'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-[#30B130]" />
                  ) : (
                    <XCircle className="w-4 h-4 text-[#DF1B41]" />
                  )}
                  <span className={testResult.ok ? 'text-[#238823] dark:text-[#4ADE80]' : 'text-[#DF1B41]'}>
                    {testResult.ok ? 'Test Delivery Succeeded' : 'Test Delivery Failed'}
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono text-xs">
                  {testResult.http_status != null && (
                    <Badge tone={testResult.ok ? 'success' : 'danger'} size="sm">
                      HTTP {testResult.http_status}
                    </Badge>
                  )}
                  {testResult.latency_ms != null && (
                    <span className="text-[#697386] dark:text-[#ADBDCC]">{testResult.latency_ms} ms</span>
                  )}
                </div>
              </div>
              {testResult.error && (
                <div className="text-xs font-mono text-[#DF1B41]">{testResult.error}</div>
              )}
              {testResult.response_body && (
                <pre className="text-[11px] font-mono bg-white/80 dark:bg-[#081D36] border border-[#E3E8EE] dark:border-[#1D3B5E] rounded-lg p-2.5 overflow-x-auto max-h-40 text-[#0A2540] dark:text-[#F6F9FC]">
                  {testResult.response_body}
                </pre>
              )}
            </div>
          )}
        </FormPageLayout>
      )}
    </div>
  )
}
