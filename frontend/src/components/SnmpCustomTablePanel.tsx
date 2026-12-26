import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BookmarkPlus,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Info,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react'
import { Badge, Button, Checkbox, Input, Select } from './arc'
import { DeleteConfirmDialog } from './DeleteConfirmDialog'
import { useToast } from './ToastProvider'
import {
  createCustomTableBulk,
  createSnmpTableTemplate,
  deleteSnmpTableTemplate,
  getCustomTableSensorDetail,
  getSnmpTableTemplates,
  updateCustomTableSensor,
  walkDeviceSnmpTable,
} from '../api'
import type {
  CustomTableChannelInput,
  LookupMapEntry,
  PrtgUnit,
  PrtgValueType,
  SnmpSensor,
  SnmpTableTemplate,
  SnmpTableWalkResult,
} from '../types'

const PRTG_UNITS: PrtgUnit[] = [
  'BytesBandwidth',
  'BytesMemory',
  'BytesDisk',
  'Temperature',
  'Percent',
  'TimeResponse',
  'TimeSeconds',
  'TimeHours',
  'Count',
  'CPU',
  'BytesFile',
  'SpeedDisk',
  'SpeedNet',
  'Custom',
  'Lookup',
]

const VALUE_TYPE_OPTIONS: { value: PrtgValueType; label: string }[] = [
  { value: 'abs_uint', label: 'Absolute (unsigned integer)' },
  { value: 'abs_int', label: 'Absolute (signed integer)' },
  { value: 'abs_float', label: 'Absolute (float)' },
  { value: 'delta_counter', label: 'Delta (counter)' },
]

interface ChannelDraft {
  id?: number
  name: string
  column_oid: string
  value_type: PrtgValueType
  unit: PrtgUnit
  custom_unit: string
  lookup_map: LookupMapEntry[]
  upper_warning: string
  upper_error: string
  lower_warning: string
  lower_error: string
  collapsed: boolean
  thresholdsOpen: boolean
}

function makeEmptyChannel(idx: number, partial?: Partial<ChannelDraft>): ChannelDraft {
  return {
    id: partial?.id,
    name: partial?.name ?? (idx === 0 ? 'Channel 1' : `Channel ${idx + 1}`),
    column_oid: partial?.column_oid ?? '',
    value_type: partial?.value_type ?? 'abs_float',
    unit: partial?.unit ?? 'Count',
    custom_unit: partial?.custom_unit ?? '',
    lookup_map: partial?.lookup_map ?? [],
    upper_warning: partial?.upper_warning ?? '',
    upper_error: partial?.upper_error ?? '',
    lower_warning: partial?.lower_warning ?? '',
    lower_error: partial?.lower_error ?? '',
    collapsed: partial?.collapsed ?? false,
    thresholdsOpen: partial?.thresholdsOpen ?? false,
  }
}

function numOrNull(raw: string): number | null {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

function draftToPayload(d: ChannelDraft, idx: number): CustomTableChannelInput {
  return {
    id: d.id,
    name: d.name.trim() || `Channel ${idx + 1}`,
    column_oid: d.column_oid.trim(),
    value_type: d.value_type,
    unit: d.unit,
    custom_unit: d.unit === 'Custom' ? d.custom_unit.trim() : '',
    lookup_map: d.unit === 'Lookup' ? d.lookup_map.filter(m => m.value.trim() !== '') : [],
    upper_warning: d.unit === 'Lookup' ? null : numOrNull(d.upper_warning),
    upper_error: d.unit === 'Lookup' ? null : numOrNull(d.upper_error),
    lower_warning: d.unit === 'Lookup' ? null : numOrNull(d.lower_warning),
    lower_error: d.unit === 'Lookup' ? null : numOrNull(d.lower_error),
  }
}

function payloadToDraft(c: CustomTableChannelInput, collapsed = false): ChannelDraft {
  const hasThresh =
    c.upper_warning != null ||
    c.upper_error != null ||
    c.lower_warning != null ||
    c.lower_error != null
  return {
    id: c.id,
    name: c.name,
    column_oid: c.column_oid,
    value_type: c.value_type,
    unit: c.unit,
    custom_unit: c.custom_unit || '',
    lookup_map: Array.isArray(c.lookup_map) ? c.lookup_map : [],
    upper_warning: c.upper_warning != null ? String(c.upper_warning) : '',
    upper_error: c.upper_error != null ? String(c.upper_error) : '',
    lower_warning: c.lower_warning != null ? String(c.lower_warning) : '',
    lower_error: c.lower_error != null ? String(c.lower_error) : '',
    collapsed,
    thresholdsOpen: hasThresh,
  }
}

interface SnmpCustomTablePanelProps {
  deviceId: number
  open: boolean
  editSensor?: SnmpSensor | null
  onCancel: () => void
  onSaved: () => Promise<void> | void
}

const ROWS_PER_PAGE = 10

export function SnmpCustomTablePanel({
  deviceId,
  open,
  editSensor,
  onCancel,
  onSaved,
}: SnmpCustomTablePanelProps) {
  const { showToast } = useToast()
  const isEdit = Boolean(editSensor)

  // Templates
  const [templates, setTemplates] = useState<SnmpTableTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [saveTplOpen, setSaveTplOpen] = useState(false)
  const [tplName, setTplName] = useState('')
  const [savingTpl, setSavingTpl] = useState(false)
  const [deleteTplTarget, setDeleteTplTarget] = useState<SnmpTableTemplate | null>(null)

  // Table & Walk state
  const [tableOid, setTableOid] = useState('')
  const [namePrefix, setNamePrefix] = useState('')
  const [editSensorName, setEditSensorName] = useState('')
  const [editMatchValue, setEditMatchValue] = useState('')
  const [editRowIndex, setEditRowIndex] = useState('')
  const [pollInterval, setPollInterval] = useState('60')
  const [idColumnOid, setIdColumnOid] = useState('table_index')

  const [walking, setWalking] = useState(false)
  const [walkResult, setWalkResult] = useState<SnmpTableWalkResult | null>(null)
  const [selectedIndices, setSelectedIndices] = useState<Set<string>>(new Set())
  const [rowSearch, setRowSearch] = useState('')
  const [sortCol, setSortCol] = useState<string>('__index__')
  const [sortAsc, setSortAsc] = useState(true)
  const [previewPage, setPreviewPage] = useState(1)

  // Channels
  const [channels, setChannels] = useState<ChannelDraft[]>([makeEmptyChannel(0)])

  const [loadingEdit, setLoadingEdit] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const loadTemplates = useCallback(async () => {
    try {
      const list = await getSnmpTableTemplates()
      setTemplates(list)
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void loadTemplates()
  }, [open, loadTemplates])

  useEffect(() => {
    if (!open || !isEdit || !editSensor) return
    let cancelled = false
    setLoadingEdit(true)
    getCustomTableSensorDetail(editSensor.id)
      .then(detail => {
        if (cancelled) return
        setEditSensorName(detail.name)
        setPollInterval(String(detail.poll_interval_sec || 60))
        setTableOid(detail.table_oid)
        setIdColumnOid(detail.id_column_oid || 'table_index')
        setEditMatchValue(detail.id_match_value || '')
        setEditRowIndex(detail.current_row_index || '')
        if (detail.channels.length > 0) {
          setChannels(detail.channels.map((c, idx) => payloadToDraft(c, idx > 0)))
        }
      })
      .catch(err => {
        if (!cancelled) {
          showToast(
            'Failed to Load Sensor',
            'error',
            err instanceof Error ? err.message : 'Unable to load custom table configuration',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingEdit(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, isEdit, editSensor, showToast])

  const handleLoadTemplate = (tidStr: string) => {
    setSelectedTemplateId(tidStr)
    const tpl = templates.find(t => String(t.id) === tidStr)
    if (!tpl) return
    setTableOid(tpl.table_oid)
    setIdColumnOid(tpl.id_column_oid || 'table_index')
    if (tpl.channels.length > 0) {
      setChannels(tpl.channels.map((c, idx) => payloadToDraft(c, idx > 0)))
    }
    showToast('Template Loaded', 'success', `Loaded "${tpl.name}". Click Walk Table to fetch live rows.`)
  }

  const handleSaveTemplate = async () => {
    if (!tplName.trim() || !tableOid.trim() || channels.length === 0) {
      showToast('Template Incomplete', 'error', 'Enter a template name, Table OID, and at least 1 channel.')
      return
    }
    setSavingTpl(true)
    try {
      const created = await createSnmpTableTemplate({
        name: tplName.trim(),
        table_oid: tableOid.trim(),
        id_column_oid: idColumnOid,
        channels: channels.map((c, i) => draftToPayload(c, i)),
      })
      setTplName('')
      setSaveTplOpen(false)
      await loadTemplates()
      setSelectedTemplateId(String(created.id))
      showToast('Template Saved', 'success', `Template "${created.name}" saved.`)
    } catch (err) {
      showToast('Save Template Failed', 'error', err instanceof Error ? err.message : 'Error')
    } finally {
      setSavingTpl(false)
    }
  }

  const handleConfirmDeleteTemplate = async () => {
    if (!deleteTplTarget) return
    await deleteSnmpTableTemplate(deleteTplTarget.id)
    if (selectedTemplateId === String(deleteTplTarget.id)) {
      setSelectedTemplateId('')
    }
    setDeleteTplTarget(null)
    await loadTemplates()
    showToast('Template Deleted', 'success')
  }

  const handleWalkTable = async () => {
    if (!tableOid.trim()) {
      setFormError('Please enter a Table OID first.')
      return
    }
    setWalking(true)
    setFormError(null)
    try {
      const res = await walkDeviceSnmpTable(deviceId, tableOid.trim())
      setWalkResult(res)
      setSelectedIndices(new Set())
      setPreviewPage(1)
      showToast('Table Walk Complete', 'success', `Discovered ${res.row_count} row(s) and ${res.columns.length} column(s).`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SNMP table walk failed'
      setFormError(msg)
      showToast('Walk Failed', 'error', msg)
    } finally {
      setWalking(false)
    }
  }

  const filteredSortedRows = useMemo(() => {
    if (!walkResult) return []
    const q = rowSearch.trim().toLowerCase()
    const filtered = walkResult.rows.filter(r => {
      if (!q) return true
      if (r.table_index.toLowerCase().includes(q)) return true
      return Object.values(r.cells).some(v => v.toLowerCase().includes(q))
    })
    return [...filtered].sort((a, b) => {
      const av = sortCol === '__index__' ? a.table_index : a.cells[sortCol] ?? ''
      const bv = sortCol === '__index__' ? b.table_index : b.cells[sortCol] ?? ''
      const an = Number(av)
      const bn = Number(bv)
      let cmp = 0
      if (av !== '' && bv !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
        cmp = an - bn
      } else {
        cmp = av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' })
      }
      return sortAsc ? cmp : -cmp
    })
  }, [walkResult, rowSearch, sortCol, sortAsc])

  const totalPreviewPages = Math.max(1, Math.ceil(filteredSortedRows.length / ROWS_PER_PAGE))
  const safePreviewPage = Math.min(previewPage, totalPreviewPages)
  const pagedRows = filteredSortedRows.slice(
    (safePreviewPage - 1) * ROWS_PER_PAGE,
    safePreviewPage * ROWS_PER_PAGE,
  )

  const toggleRow = (idx: string) => {
    setSelectedIndices(prev => {
      const next = new Set(prev)
      if (next.has(idx)) next.delete(idx)
      else next.add(idx)
      return next
    })
  }

  const selectAllFiltered = () => {
    setSelectedIndices(prev => {
      const next = new Set(prev)
      for (const r of filteredSortedRows) next.add(r.table_index)
      return next
    })
  }

  const clearSelection = () => setSelectedIndices(new Set())

  const idColumnOptions = useMemo(() => {
    const opts = [{ value: 'table_index', label: 'table_index (Static Row Index)' }]
    if (walkResult) {
      for (const col of walkResult.columns) {
        const sample = col.sample_values[0] ? ` — e.g. ${col.sample_values[0]}` : ''
        opts.push({ value: col.full_oid, label: `${col.rel_oid}${sample}` })
      }
    } else if (idColumnOid && idColumnOid !== 'table_index') {
      opts.push({ value: idColumnOid, label: idColumnOid })
    }
    return opts
  }, [walkResult, idColumnOid])

  const firstSelectedRow = useMemo(() => {
    if (!walkResult) return null
    for (const r of walkResult.rows) {
      if (selectedIndices.has(r.table_index)) return r
    }
    return walkResult.rows[0] ?? null
  }, [walkResult, selectedIndices])

  const channelColumnOptions = useMemo(() => {
    if (!walkResult) return []
    return walkResult.columns.map(col => {
      const sampleVal = firstSelectedRow?.cells[col.rel_oid] ?? col.sample_values[0] ?? ''
      const sampleLabel = sampleVal ? ` — sample: ${sampleVal}` : ''
      return {
        value: col.full_oid,
        label: `${col.full_oid} (${col.rel_oid}${sampleLabel})`,
      }
    })
  }, [walkResult, firstSelectedRow])

  const updateChannel = (idx: number, patch: Partial<ChannelDraft>) => {
    setChannels(prev => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)))
  }

  const addChannel = () => {
    if (channels.length >= 10) return
    setChannels(prev => [...prev, makeEmptyChannel(prev.length)])
  }

  const removeChannel = (idx: number) => {
    if (channels.length <= 1) return
    setChannels(prev => prev.filter((_, i) => i !== idx))
  }

  const handleSave = async () => {
    setFormError(null)
    if (!tableOid.trim()) {
      setFormError('Table OID is required.')
      return
    }
    if (channels.length === 0) {
      setFormError('At least 1 channel is required.')
      return
    }
    for (let i = 0; i < channels.length; i += 1) {
      const ch = channels[i]
      if (!ch.name.trim() || !ch.column_oid.trim()) {
        setFormError(`Channel #${i + 1} requires both Channel Name and Channel Column OID.`)
        return
      }
    }

    const interval = Math.max(10, Math.min(3600, Number(pollInterval) || 60))
    const chPayloads = channels.map((c, i) => draftToPayload(c, i))

    setSaving(true)
    try {
      if (isEdit && editSensor) {
        await updateCustomTableSensor(editSensor.id, {
          name: editSensorName.trim() || editSensor.name,
          poll_interval_sec: interval,
          table_oid: tableOid.trim(),
          id_column_oid: idColumnOid,
          id_match_value: editMatchValue.trim(),
          current_row_index: editRowIndex.trim(),
          channels: chPayloads,
        })
        showToast('Sensor Updated', 'success', 'Custom table sensor configuration saved.')
      } else {
        if (selectedIndices.size === 0) {
          setFormError('Please select at least one table row.')
          setSaving(false)
          return
        }
        const idColMeta = walkResult?.columns.find(c => c.full_oid === idColumnOid)
        const selectedRowsPayload = (walkResult?.rows ?? [])
          .filter(r => selectedIndices.has(r.table_index))
          .map(r => {
            const idVal =
              idColumnOid === 'table_index'
                ? r.table_index
                : (idColMeta ? r.cells[idColMeta.rel_oid] : '') || r.table_index
            return {
              table_index: r.table_index,
              id_value: idVal,
            }
          })

        const res = await createCustomTableBulk(deviceId, {
          table_oid: tableOid.trim(),
          id_column_oid: idColumnOid,
          name_prefix: namePrefix.trim(),
          poll_interval_sec: interval,
          selected_rows: selectedRowsPayload,
          channels: chPayloads,
          template_id: selectedTemplateId ? Number(selectedTemplateId) : null,
        })
        showToast(
          'Sensors Created',
          'success',
          `Created ${res.count} SNMP Custom Table sensor(s).`,
        )
      }
      await onSaved()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save custom table sensor'
      setFormError(msg)
      showToast('Save Failed', 'error', msg)
    } finally {
      setSaving(false)
    }
  }

  if (loadingEdit) {
    return (
      <div className="py-12 flex items-center justify-center gap-2 text-sm text-[#697386]">
        <Loader2 className="w-4 h-4 animate-spin text-[#635BFF]" />
        Loading custom table sensor...
      </div>
    )
  }

  const activeTemplate = templates.find(t => String(t.id) === selectedTemplateId) ?? null

  return (
    <div className="space-y-6">
      {formError && (
        <div
          role="alert"
          className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 px-4 py-3 text-sm text-[#DF1B41]"
        >
          {formError}
        </div>
      )}

      {/* Template Bar */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] p-4 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3 flex-1 min-w-[260px]">
          <div className="min-w-[240px] flex-1 max-w-sm">
            <Select
              label="Load Template"
              value={selectedTemplateId}
              onValueChange={handleLoadTemplate}
              placeholder="Select a saved table template..."
              options={templates.map(t => ({
                value: String(t.id),
                label: `${t.name} (${t.channels.length} ch)`,
              }))}
              className="h-[40px] box-border w-full"
            />
          </div>
          {activeTemplate && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDeleteTplTarget(activeTemplate)}
              className="text-[#DF1B41] hover:bg-[#DF1B41]/10 h-[40px]"
            >
              <Trash2 className="w-3.5 h-3.5 mr-1" />
              Delete Template
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {saveTplOpen ? (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={tplName}
                onChange={e => setTplName(e.target.value)}
                placeholder="Template name (e.g. FortiGate SD-WAN)"
                className="h-[38px] px-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs"
              />
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={savingTpl}
                onClick={() => void handleSaveTemplate()}
              >
                Save
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setSaveTplOpen(false)}>
                Cancel
              </Button>
            </div>
          ) : (
            <Button type="button" variant="secondary" size="sm" onClick={() => setSaveTplOpen(true)}>
              <BookmarkPlus className="w-3.5 h-3.5 mr-1.5" />
              Save as Template
            </Button>
          )}
        </div>
      </div>

      {/* Section 1: Table OID & Live Table Preview */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4 md:p-5 space-y-4">
        <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#0A2540] dark:text-[#F6F9FC]">
          <Table2 className="w-4 h-4 text-[#635BFF]" />
          <span>1. Table OID &amp; Live Table Preview</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <Input
              label="Table OID"
              value={tableOid}
              onChange={e => setTableOid(e.target.value)}
              placeholder="e.g. 1.3.6.1.4.1.12356.101.4.9.2"
              className="font-mono h-[40px] box-border w-full"
            />
          </div>
          {isEdit ? (
            <div className="md:col-span-3">
              <Input
                label="Sensor Name"
                value={editSensorName}
                onChange={e => setEditSensorName(e.target.value)}
                className="h-[40px] box-border w-full"
              />
            </div>
          ) : (
            <div className="md:col-span-3">
              <Input
                label="Sensor Name Prefix (Optional)"
                value={namePrefix}
                onChange={e => setNamePrefix(e.target.value)}
                placeholder="e.g. SD-WAN SLA"
                className="h-[40px] box-border w-full"
              />
            </div>
          )}
          <div className="md:col-span-2">
            <Input
              label="Poll Interval (s)"
              type="number"
              min={10}
              max={3600}
              value={pollInterval}
              onChange={e => setPollInterval(e.target.value)}
              className="h-[40px] box-border w-full"
            />
          </div>
          <div className="md:col-span-2">
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleWalkTable()}
              disabled={walking}
              className="w-full h-[40px]"
            >
              {walking ? (
                <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
              ) : (
                <Search className="w-4 h-4 mr-1.5" />
              )}
              {walking ? 'Walking...' : 'Walk Table'}
            </Button>
          </div>
        </div>

        {walkResult && (
          <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden space-y-0">
            <div className="px-3.5 py-2.5 bg-[#F6F9FC] dark:bg-[#081D36] border-b border-[#E3E8EE] dark:border-[#1D3B5E] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-[#697386] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={rowSearch}
                    onChange={e => {
                      setRowSearch(e.target.value)
                      setPreviewPage(1)
                    }}
                    placeholder="Search rows..."
                    className="h-8 pl-8 pr-3 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-xs"
                  />
                </div>
                {!isEdit && (
                  <span className="text-xs font-mono text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                    <strong>{selectedIndices.size}</strong> rows selected of {walkResult.row_count}
                  </span>
                )}
              </div>

              {!isEdit && (
                <div className="flex items-center gap-2">
                  <Button type="button" variant="secondary" size="sm" onClick={selectAllFiltered}>
                    Select All (Filtered)
                  </Button>
                  {selectedIndices.size > 0 && (
                    <Button type="button" variant="ghost" size="sm" onClick={clearSelection}>
                      Clear Selection
                    </Button>
                  )}
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F6F9FC] dark:bg-[#061424] border-b border-[#E3E8EE] dark:border-[#1D3B5E] text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                  <tr>
                    {!isEdit && <th className="p-2.5 w-9"></th>}
                    <th
                      onClick={() => {
                        setSortAsc(sortCol === '__index__' ? !sortAsc : true)
                        setSortCol('__index__')
                      }}
                      className="p-2.5 font-mono cursor-pointer hover:text-[#0A2540] dark:hover:text-white whitespace-nowrap"
                    >
                      table_index {sortCol === '__index__' ? (sortAsc ? '↑' : '↓') : ''}
                    </th>
                    {walkResult.columns.map(col => (
                      <th
                        key={col.rel_oid}
                        onClick={() => {
                          setSortAsc(sortCol === col.rel_oid ? !sortAsc : true)
                          setSortCol(col.rel_oid)
                        }}
                        className="p-2.5 font-mono cursor-pointer hover:text-[#0A2540] dark:hover:text-white whitespace-nowrap"
                        title={col.full_oid}
                      >
                        {col.rel_oid} {sortCol === col.rel_oid ? (sortAsc ? '↑' : '↓') : ''}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFF3F7] dark:divide-[#1D3B5E]">
                  {pagedRows.map(row => {
                    const checked = selectedIndices.has(row.table_index)
                    return (
                      <tr
                        key={row.table_index}
                        onClick={() => !isEdit && toggleRow(row.table_index)}
                        className={`${
                          !isEdit ? 'cursor-pointer' : ''
                        } hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]/60 ${
                          checked ? 'bg-[#635BFF]/5' : ''
                        }`}
                      >
                        {!isEdit && (
                          <td className="p-2.5" onClick={e => e.stopPropagation()}>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleRow(row.table_index)}
                            />
                          </td>
                        )}
                        <td className="p-2.5 font-mono font-semibold whitespace-nowrap">
                          {row.table_index}
                        </td>
                        {walkResult.columns.map(col => {
                          const val = row.cells[col.rel_oid] ?? ''
                          const isNum = val !== '' && !Number.isNaN(Number(val))
                          return (
                            <td
                              key={col.rel_oid}
                              className={`p-2.5 max-w-[200px] truncate ${
                                isNum ? 'font-mono tabular-nums' : ''
                              }`}
                              title={val}
                            >
                              {val || '—'}
                            </td>
                          )
                        })}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {totalPreviewPages > 1 && (
              <div className="px-3.5 py-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] flex items-center justify-between text-xs">
                <span className="font-mono text-[#697386]">
                  Page {safePreviewPage} of {totalPreviewPages} ({filteredSortedRows.length} rows)
                </span>
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safePreviewPage <= 1}
                    onClick={() => setPreviewPage(1)}
                    className="h-7 px-2 rounded border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronsLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={safePreviewPage <= 1}
                    onClick={() => setPreviewPage(p => Math.max(1, p - 1))}
                    className="h-7 px-2 rounded border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-2 font-mono">{safePreviewPage}</span>
                  <button
                    type="button"
                    disabled={safePreviewPage >= totalPreviewPages}
                    onClick={() => setPreviewPage(p => Math.min(totalPreviewPages, p + 1))}
                    className="h-7 px-2 rounded border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={safePreviewPage >= totalPreviewPages}
                    onClick={() => setPreviewPage(totalPreviewPages)}
                    className="h-7 px-2 rounded border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronsRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Section 2: Identification Column (Smart Re-Index) */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4 md:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#0A2540] dark:text-[#F6F9FC]">
            <Sparkles className="w-4 h-4 text-[#30B130]" />
            <span>2. Identification Column (Smart Re-Index)</span>
          </div>
          {idColumnOid !== 'table_index' && (
            <Badge color="teal" size="sm" pill>
              Smart Re-Index Enabled
            </Badge>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          <Select
            label="Identification Column"
            value={idColumnOid}
            onValueChange={setIdColumnOid}
            options={idColumnOptions}
            className="h-[40px] box-border w-full"
          />
          {isEdit && (
            <Input
              label="Identifier Match Value"
              value={editMatchValue}
              onChange={e => setEditMatchValue(e.target.value)}
              placeholder="e.g. KK Bethesda"
              className="h-[40px] box-border w-full"
            />
          )}
        </div>

        {idColumnOid !== 'table_index' && (
          <div className="flex items-center gap-2 text-xs text-[#30B130] dark:text-[#38C938]">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>
              Automatically re-locates the row if the device table index shifts after reboot.
            </span>
          </div>
        )}
      </div>

      {/* Section 3: Multi-Channel Configuration */}
      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-4 md:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold uppercase tracking-wider text-[#0A2540] dark:text-[#F6F9FC]">
            3. Multi-Channel Configuration ({channels.length}/10)
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={channels.length >= 10}
            onClick={addChannel}
          >
            <Plus className="w-3.5 h-3.5 mr-1" />
            Add Channel
          </Button>
        </div>

        <div className="space-y-3">
          {channels.map((ch, idx) => (
            <div
              key={idx}
              className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424]/60 overflow-hidden"
            >
              <div
                onClick={() => updateChannel(idx, { collapsed: !ch.collapsed })}
                className="px-4 py-2.5 flex items-center justify-between gap-2 cursor-pointer border-b border-[#E3E8EE]/70 dark:border-[#1D3B5E]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {ch.collapsed ? (
                    <ChevronRight className="w-4 h-4 shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 shrink-0" />
                  )}
                  <span className="text-xs font-bold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                    Channel #{idx + 1}: {ch.name || 'Untitled'}
                  </span>
                  <Badge tone="neutral" size="sm">
                    {ch.unit === 'Custom' && ch.custom_unit ? ch.custom_unit : ch.unit}
                  </Badge>
                </div>
                {channels.length > 1 && (
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      removeChannel(idx)
                    }}
                    className="p-1 text-[#DF1B41] hover:bg-[#DF1B41]/10 rounded cursor-pointer"
                    title="Remove channel"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {!ch.collapsed && (
                <div className="p-4 space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                    <Input
                      label="Channel Name"
                      value={ch.name}
                      onChange={e => updateChannel(idx, { name: e.target.value })}
                      placeholder="e.g. Latency, Jitter, Packet Loss"
                      required
                      className="h-[40px] box-border w-full"
                    />
                    {channelColumnOptions.length > 0 ? (
                      <Select
                        label="Channel Column"
                        value={ch.column_oid}
                        onValueChange={val => updateChannel(idx, { column_oid: val })}
                        placeholder="Select column OID..."
                        options={channelColumnOptions}
                        className="h-[40px] box-border w-full font-mono"
                      />
                    ) : (
                      <Input
                        label="Channel Column OID"
                        value={ch.column_oid}
                        onChange={e => updateChannel(idx, { column_oid: e.target.value })}
                        placeholder="e.g. 1.3.6.1.4.1.12356.101.4.9.2.1.5"
                        className="font-mono h-[40px] box-border w-full"
                      />
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                    <div className="space-y-2">
                      <label className="block text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        Value Type
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {VALUE_TYPE_OPTIONS.map(vt => (
                          <label
                            key={vt.value}
                            className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs cursor-pointer ${
                              ch.value_type === vt.value
                                ? 'border-[#635BFF] bg-[#635BFF]/10 text-[#0A2540] dark:text-white font-semibold'
                                : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] text-[#425466] dark:text-[#ADBDCC]'
                            }`}
                          >
                            <input
                              type="radio"
                              name={`vt-${idx}`}
                              checked={ch.value_type === vt.value}
                              onChange={() => updateChannel(idx, { value_type: vt.value })}
                              className="accent-[#635BFF]"
                            />
                            <span>{vt.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-3">
                      <Select
                        label="Unit"
                        value={ch.unit}
                        onValueChange={val => updateChannel(idx, { unit: val as PrtgUnit })}
                        options={PRTG_UNITS.map(u => ({ value: u, label: u }))}
                        className="h-[40px] box-border w-full"
                      />
                      {ch.unit === 'Custom' && (
                        <Input
                          label="Custom Unit Label"
                          value={ch.custom_unit}
                          onChange={e => updateChannel(idx, { custom_unit: e.target.value })}
                          placeholder="e.g. ms, dBm, pkt/s"
                          className="h-[40px] box-border w-full"
                        />
                      )}
                    </div>
                  </div>

                  {ch.unit === 'Lookup' && (
                    <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] p-3 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                          Lookup Value Mapping
                        </span>
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            updateChannel(idx, {
                              lookup_map: [
                                ...ch.lookup_map,
                                { value: '', label: '', status: 'up' },
                              ],
                            })
                          }
                        >
                          <Plus className="w-3 h-3 mr-1" />
                          Add Mapping
                        </Button>
                      </div>
                      {ch.lookup_map.length === 0 ? (
                        <p className="text-[11px] text-[#697386]">
                          Map raw SNMP values (e.g. 0 → Alive [UP], 1 → Dead [DOWN]).
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {ch.lookup_map.map((m, mIdx) => (
                            <div key={mIdx} className="grid grid-cols-12 gap-2 items-center">
                              <input
                                type="text"
                                placeholder="Raw Value"
                                value={m.value}
                                onChange={e => {
                                  const next = [...ch.lookup_map]
                                  next[mIdx] = { ...next[mIdx], value: e.target.value }
                                  updateChannel(idx, { lookup_map: next })
                                }}
                                className="col-span-3 h-9 px-2.5 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424] text-xs font-mono"
                              />
                              <input
                                type="text"
                                placeholder="Display Label"
                                value={m.label}
                                onChange={e => {
                                  const next = [...ch.lookup_map]
                                  next[mIdx] = { ...next[mIdx], label: e.target.value }
                                  updateChannel(idx, { lookup_map: next })
                                }}
                                className="col-span-5 h-9 px-2.5 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424] text-xs"
                              />
                              <select
                                value={m.status}
                                onChange={e => {
                                  const next = [...ch.lookup_map]
                                  next[mIdx] = {
                                    ...next[mIdx],
                                    status: e.target.value as 'up' | 'warning' | 'down',
                                  }
                                  updateChannel(idx, { lookup_map: next })
                                }}
                                className="col-span-3 h-9 px-2 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424] text-xs font-semibold"
                              >
                                <option value="up">UP</option>
                                <option value="warning">WARNING</option>
                                <option value="down">DOWN</option>
                              </select>
                              <button
                                type="button"
                                onClick={() =>
                                  updateChannel(idx, {
                                    lookup_map: ch.lookup_map.filter((_, i) => i !== mIdx),
                                  })
                                }
                                className="col-span-1 p-1.5 text-[#DF1B41] hover:bg-[#DF1B41]/10 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {ch.unit !== 'Lookup' && (
                    <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540]">
                      <button
                        type="button"
                        onClick={() => updateChannel(idx, { thresholdsOpen: !ch.thresholdsOpen })}
                        className="w-full px-3 py-2 flex items-center justify-between text-xs font-semibold text-[#425466] dark:text-[#ADBDCC] cursor-pointer"
                      >
                        <span>Thresholds (Optional)</span>
                        {ch.thresholdsOpen ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {ch.thresholdsOpen && (
                        <div className="px-3 pb-3 pt-1 border-t border-[#E3E8EE] dark:border-[#1D3B5E] grid grid-cols-2 sm:grid-cols-4 gap-3">
                          <Input
                            label="Upper Error (Down)"
                            type="number"
                            step="any"
                            placeholder="Optional"
                            value={ch.upper_error}
                            onChange={e => updateChannel(idx, { upper_error: e.target.value })}
                            className="h-[40px] box-border"
                          />
                          <Input
                            label="Upper Warning"
                            type="number"
                            step="any"
                            placeholder="Optional"
                            value={ch.upper_warning}
                            onChange={e => updateChannel(idx, { upper_warning: e.target.value })}
                            className="h-[40px] box-border"
                          />
                          <Input
                            label="Lower Warning"
                            type="number"
                            step="any"
                            placeholder="Optional"
                            value={ch.lower_warning}
                            onChange={e => updateChannel(idx, { lower_warning: e.target.value })}
                            className="h-[40px] box-border"
                          />
                          <Input
                            label="Lower Error (Down)"
                            type="number"
                            step="any"
                            placeholder="Optional"
                            value={ch.lower_error}
                            onChange={e => updateChannel(idx, { lower_error: e.target.value })}
                            className="h-[40px] box-border"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Footer Actions */}
      <div className="pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E] flex items-center justify-end gap-3">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" variant="primary" loading={saving} onClick={() => void handleSave()}>
          {isEdit
            ? 'Save Changes'
            : `Create Sensors (${selectedIndices.size})`}
        </Button>
      </div>

      <DeleteConfirmDialog
        open={deleteTplTarget !== null}
        onOpenChange={isOpen => {
          if (!isOpen) setDeleteTplTarget(null)
        }}
        title="Delete Table Template"
        description={
          deleteTplTarget
            ? `Delete template "${deleteTplTarget.name}"? Existing sensors created from this template will not be affected.`
            : ''
        }
        confirmLabel="Delete Template"
        onConfirm={handleConfirmDeleteTemplate}
      />
    </div>
  )
}
