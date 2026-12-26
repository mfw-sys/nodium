import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Plus, Trash2 } from 'lucide-react'
import { Button, Switch } from '../components/arc'
import { PageHeader } from '../components/PageHeader'
import { FormPageLayout } from '../components/FormPageLayout'
import { useAuth } from '../contexts/AuthContext'
import { useToast } from '../components/ToastProvider'
import { createWidget, getWidgets, getWidgetsCatalog, updateWidget } from '../api'
import type {
  CustomWidgetItem,
  WidgetCatalogSource,
  WidgetCategory,
  WidgetChartType,
  WidgetMetricCatalog,
  WidgetScope,
  WidgetSourceConfig,
  WidgetTimeRange,
  WidgetWidthSpan,
} from '../types'

const COLOR_PRESETS = ['#635BFF', '#30B130', '#0EA5E9', '#FFBB00', '#DF1B41', '#A259FF']

const LABEL_CLS = 'block text-[13px] font-medium text-[#0A2540] dark:text-slate-200 mb-1.5'
const CONTROL_CLS =
  'w-full min-w-0 box-border h-[40px] px-3 py-0 text-[13.5px] rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-[#0A2540] dark:text-[#F6F9FC] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]'

export default function WidgetFormPage() {
  const { id } = useParams<{ id?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { user, hasPermission } = useAuth()
  const { showToast } = useToast()

  const isEdit = Boolean(id)
  const widgetId = id ? Number(id) : null
  const canManageShared =
    user?.is_system_admin === true ||
    hasPermission('device.actions') ||
    hasPermission('device.edit')

  const requestedScope = searchParams.get('scope')
  const defaultScope: WidgetScope =
    requestedScope === 'personal' ? 'personal' : canManageShared ? 'shared' : 'personal'

  const [editingWidget, setEditingWidget] = useState<CustomWidgetItem | null>(null)
  const [title, setTitle] = useState('')
  const [category, setCategory] = useState<WidgetCategory>('traffic')
  const [scope, setScope] = useState<WidgetScope>(defaultScope)
  const [chartType, setChartType] = useState<WidgetChartType>('area')
  const [timeRange, setTimeRange] = useState<WidgetTimeRange>('24h')
  const [widthSpan, setWidthSpan] = useState<WidgetWidthSpan>('half')
  const [sources, setSources] = useState<WidgetSourceConfig[]>([])
  const [warnThresh, setWarnThresh] = useState('')
  const [critThresh, setCritThresh] = useState('')
  const [showLegend, setShowLegend] = useState(true)

  const [catalog, setCatalog] = useState<WidgetMetricCatalog | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [pickerDeviceId, setPickerDeviceId] = useState<number>(0)
  const [pickerSourceIdx, setPickerSourceIdx] = useState<number>(0)
  const [pickerLabel, setPickerLabel] = useState('')
  const [pickerColor, setPickerColor] = useState(COLOR_PRESETS[0])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const returnUrl = `/widgets?scope=${editingWidget?.scope ?? scope}`

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    const load = async () => {
      try {
        const [cat, sharedRes, personalRes] = await Promise.all([
          getWidgetsCatalog(),
          isEdit ? getWidgets('shared') : Promise.resolve({ items: [] as CustomWidgetItem[] }),
          isEdit ? getWidgets('personal') : Promise.resolve({ items: [] as CustomWidgetItem[] }),
        ])
        if (cancelled) return
        setCatalog(cat)
        if (cat.devices.length > 0) {
          setPickerDeviceId(cat.devices[0].id)
        }

        if (isEdit) {
          const found =
            sharedRes.items.find(w => w.id === widgetId) ??
            personalRes.items.find(w => w.id === widgetId) ??
            null
          if (!found) {
            setLoadError('Widget not found.')
            return
          }
          setEditingWidget(found)
          setTitle(found.title)
          setCategory(found.category)
          setScope(found.scope)
          setChartType(found.chart_type)
          setTimeRange(found.time_range)
          setWidthSpan(found.width_span)
          setSources(found.config.sources ?? [])
          setWarnThresh(
            found.config.warning_threshold != null ? String(found.config.warning_threshold) : '',
          )
          setCritThresh(
            found.config.critical_threshold != null ? String(found.config.critical_threshold) : '',
          )
          setShowLegend(found.config.show_legend !== false)
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : 'Failed to load widget configuration.')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [isEdit, widgetId])

  const availableSourcesForCategory: WidgetCatalogSource[] = useMemo(() => {
    if (!catalog) return []
    const all = catalog.sources[category] ?? []
    if (!pickerDeviceId) return all
    return all.filter(s => s.device_id === pickerDeviceId)
  }, [catalog, category, pickerDeviceId])

  useEffect(() => {
    setPickerSourceIdx(0)
  }, [category, pickerDeviceId])

  const handleAddSource = () => {
    const picked = availableSourcesForCategory[pickerSourceIdx]
    if (!picked) return
    if (sources.length >= 4) {
      setError('Maximum of 4 metric series per widget.')
      return
    }
    setError(null)
    const nextColor = pickerColor || COLOR_PRESETS[sources.length % COLOR_PRESETS.length]
    setSources([
      ...sources,
      {
        device_id: picked.device_id,
        source_type: picked.source_type,
        sensor_id: picked.sensor_id ?? null,
        channel_id: picked.channel_id ?? null,
        sensor_key: picked.sensor_key ?? null,
        port_key: picked.port_key ?? null,
        metric_field: picked.metric_field,
        label: pickerLabel.trim() || picked.label,
        color: nextColor,
      },
    ])
    setPickerLabel('')
    setPickerColor(COLOR_PRESETS[(sources.length + 1) % COLOR_PRESETS.length])
  }

  const handleRemoveSource = (idx: number) => {
    setSources(sources.filter((_, i) => i !== idx))
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (saving) return

    if (!title.trim()) {
      setError('Widget title is required.')
      return
    }
    if (sources.length === 0) {
      setError('Please add at least one metric source.')
      return
    }

    setSaving(true)
    setError(null)
    const configPayload = {
      sources,
      warning_threshold: warnThresh.trim() !== '' ? Number(warnThresh) : null,
      critical_threshold: critThresh.trim() !== '' ? Number(critThresh) : null,
      unit_override: '',
      show_legend: showLegend,
    }

    try {
      if (editingWidget) {
        await updateWidget(editingWidget.id, {
          title: title.trim(),
          category,
          chart_type: chartType,
          time_range: timeRange,
          width_span: widthSpan,
          config: configPayload,
        })
        showToast('Widget Updated', 'success', `"${title.trim()}" has been updated.`)
        navigate(`/widgets?scope=${editingWidget.scope}`)
      } else {
        await createWidget({
          scope,
          title: title.trim(),
          category,
          chart_type: chartType,
          time_range: timeRange,
          width_span: widthSpan,
          config: configPayload,
        })
        showToast('Widget Created', 'success', `"${title.trim()}" has been created.`)
        navigate(`/widgets?scope=${scope}`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save widget'
      setError(msg)
      showToast('Failed to Save Widget', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={[
          { label: 'Widgets', to: returnUrl },
          { label: isEdit ? `Edit${editingWidget ? `: ${editingWidget.title}` : ''}` : 'Create Widget' },
        ]}
        backTo={returnUrl}
        backLabel="Back to Widgets"
        title={isEdit ? `Edit Widget${editingWidget ? `: ${editingWidget.title}` : ''}` : 'Create Custom Widget'}
        subtitle="Build a live telemetry or hardware health chart from your monitored devices."
      />

      {loading ? (
        <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-8 text-sm text-[#697386] dark:text-[#ADBDCC]">
          Loading metric catalog...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 p-6 space-y-3">
          <p className="text-sm font-medium text-[#DF1B41]">{loadError}</p>
          <Button variant="secondary" onClick={() => navigate(returnUrl)}>
            Return to Widgets
          </Button>
        </div>
      ) : (
        <FormPageLayout
          onSubmit={handleSubmit}
          onCancel={() => navigate(returnUrl)}
          saveLabel={isEdit ? 'Save Changes' : 'Create Widget'}
          saving={saving}
          error={error}
        >
          <div className="space-y-5">
            {/* Row 1: Title, Category, Scope */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
              <div className="min-w-0">
                <label htmlFor="widget-title" className={LABEL_CLS}>
                  Widget Title
                </label>
                <input
                  id="widget-title"
                  type="text"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  placeholder="e.g. Core Uplink Traffic"
                  required
                  className={CONTROL_CLS}
                />
              </div>

              <div className="min-w-0">
                <label htmlFor="widget-category" className={LABEL_CLS}>
                  Category
                </label>
                <select
                  id="widget-category"
                  value={category}
                  onChange={e => {
                    const nextCat = e.target.value as WidgetCategory
                    setCategory(nextCat)
                    if (!editingWidget) setSources([])
                  }}
                  className={CONTROL_CLS}
                >
                  <option value="traffic">Traffic</option>
                  <option value="hardware_health">Hardware Health</option>
                  <option value="icmp_latency">ICMP Latency</option>
                  <option value="custom_table">SNMP Custom Table</option>
                  <option value="synthetic_monitor">Synthetic Monitor</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="widget-scope" className={LABEL_CLS}>
                  Scope
                </label>
                <select
                  id="widget-scope"
                  value={scope}
                  disabled={Boolean(editingWidget) || !canManageShared}
                  onChange={e => setScope(e.target.value as WidgetScope)}
                  className={CONTROL_CLS}
                >
                  {canManageShared && <option value="shared">Shared NOC</option>}
                  <option value="personal">My Widgets</option>
                </select>
              </div>
            </div>

            {/* Row 2: Visualization Type, Time Range, Card Width */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
              <div className="min-w-0">
                <label htmlFor="widget-chart-type" className={LABEL_CLS}>
                  Visualization Type
                </label>
                <select
                  id="widget-chart-type"
                  value={chartType}
                  onChange={e => setChartType(e.target.value as WidgetChartType)}
                  className={CONTROL_CLS}
                >
                  <option value="area">Area Chart</option>
                  <option value="line">Line Chart</option>
                  <option value="bar">Bar Chart</option>
                  <option value="gauge_stat">Gauge / Stat Card</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="widget-time-range" className={LABEL_CLS}>
                  Time Range
                </label>
                <select
                  id="widget-time-range"
                  value={timeRange}
                  onChange={e => setTimeRange(e.target.value as WidgetTimeRange)}
                  className={CONTROL_CLS}
                >
                  <option value="1h">1H</option>
                  <option value="6h">6H</option>
                  <option value="24h">24H</option>
                  <option value="7d">7D</option>
                </select>
              </div>

              <div className="min-w-0">
                <label htmlFor="widget-width-span" className={LABEL_CLS}>
                  Card Width
                </label>
                <select
                  id="widget-width-span"
                  value={widthSpan}
                  onChange={e => setWidthSpan(e.target.value as WidgetWidthSpan)}
                  className={CONTROL_CLS}
                >
                  <option value="third">Small (1/3)</option>
                  <option value="half">Medium (1/2)</option>
                  <option value="two_thirds">Large (2/3)</option>
                  <option value="full">Full Width</option>
                </select>
              </div>
            </div>

            {/* Metric Sources Builder */}
            <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#071A2E]/60 p-4 space-y-4">
              <div>
                <h4 className="text-xs font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                  Metric Sources ({sources.length}/4)
                </h4>
                <p className="text-[11px] text-[#697386]">
                  Add up to 4 series for Multi-Interface Traffic Overlay or Hardware Health comparison.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-3 min-w-0">
                  <label className={LABEL_CLS}>Device</label>
                  <select
                    value={pickerDeviceId}
                    onChange={e => setPickerDeviceId(Number(e.target.value))}
                    className={CONTROL_CLS}
                  >
                    <option value={0}>All Devices</option>
                    {(catalog?.devices ?? []).map(d => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-4 min-w-0">
                  <label className={LABEL_CLS}>Sensor / Interface / Port</label>
                  <select
                    value={pickerSourceIdx}
                    onChange={e => setPickerSourceIdx(Number(e.target.value))}
                    className={CONTROL_CLS}
                  >
                    {availableSourcesForCategory.length === 0 ? (
                      <option value={0}>No metrics available for this filter</option>
                    ) : (
                      availableSourcesForCategory.map((s, idx) => (
                        <option
                          key={`${s.device_id}-${s.source_type}-${s.sensor_id ?? s.sensor_key ?? s.port_key ?? idx}-${s.metric_field}`}
                          value={idx}
                        >
                          {s.label}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div className="lg:col-span-3 min-w-0">
                  <label className={LABEL_CLS}>Series Label</label>
                  <input
                    type="text"
                    value={pickerLabel}
                    onChange={e => setPickerLabel(e.target.value)}
                    placeholder="Optional custom label"
                    className={CONTROL_CLS}
                  />
                </div>

                <div className="lg:col-span-2 flex items-center gap-2">
                  <div className="flex items-center gap-1">
                    {COLOR_PRESETS.slice(0, 5).map(c => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setPickerColor(c)}
                        aria-label={`Color ${c}`}
                        className={`w-4 h-4 rounded-full border cursor-pointer ${
                          pickerColor === c ? 'ring-2 ring-[#635BFF] ring-offset-1' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleAddSource}
                    disabled={availableSourcesForCategory.length === 0 || sources.length >= 4}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>

              {sources.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
                  {sources.map((src, idx) => (
                    <div
                      key={`${src.device_id}-${src.source_type}-${idx}`}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: src.color || COLOR_PRESETS[idx % COLOR_PRESETS.length] }}
                        />
                        <span className="font-semibold truncate">{src.label || `Series #${idx + 1}`}</span>
                        <span className="text-[11px] text-[#697386] font-mono shrink-0">
                          {src.source_type}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveSource(idx)}
                        className="p-1 text-[#DF1B41] hover:bg-[#DF1B41]/10 rounded cursor-pointer"
                        aria-label="Remove series"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Optional Threshold Lines & Legend */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <div className="min-w-0">
                <label htmlFor="widget-warn-thresh" className={LABEL_CLS}>
                  Warning Threshold (optional)
                </label>
                <input
                  id="widget-warn-thresh"
                  type="number"
                  step="any"
                  value={warnThresh}
                  onChange={e => setWarnThresh(e.target.value)}
                  placeholder="e.g. 75"
                  className={CONTROL_CLS}
                />
              </div>

              <div className="min-w-0">
                <label htmlFor="widget-crit-thresh" className={LABEL_CLS}>
                  Critical Threshold (optional)
                </label>
                <input
                  id="widget-crit-thresh"
                  type="number"
                  step="any"
                  value={critThresh}
                  onChange={e => setCritThresh(e.target.value)}
                  placeholder="e.g. 90"
                  className={CONTROL_CLS}
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2.5 text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] cursor-pointer">
              <Switch checked={showLegend} onCheckedChange={setShowLegend} />
              <span>Show Series Legend &amp; Current Values</span>
            </label>
          </div>
        </FormPageLayout>
      )}
    </div>
  )
}
