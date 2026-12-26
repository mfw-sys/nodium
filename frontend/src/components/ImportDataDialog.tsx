import { useRef, useState, type DragEvent } from 'react'
import { AlertTriangle, FileJson, Upload, X } from 'lucide-react'
import { ActionButton, Badge, Button, Dialog, DialogContent, Select } from './arc'
import { useToast } from './ToastProvider'
import { importData } from '../api'
import type { ExportBackupPayload, ImportBackupMode, ImportBackupResponse } from '../types'

interface ImportDataDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onImported: (result: ImportBackupResponse) => Promise<void> | void
}

interface ParsedFileInfo {
  fileName: string
  fileSize: number
  payload: ExportBackupPayload
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function validateBackupJson(raw: unknown): ExportBackupPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid JSON structure: root must be a JSON object.')
  }
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.groups) || !Array.isArray(obj.devices)) {
    throw new Error('Invalid backup schema: expected "groups" and "devices" arrays.')
  }

  for (let i = 0; i < obj.groups.length; i += 1) {
    const g = obj.groups[i]
    if (!g || typeof g !== 'object' || !Array.isArray((g as Record<string, unknown>).path)) {
      throw new Error(`Invalid group entry at index ${i}: missing "path" array.`)
    }
    const cleaned = ((g as Record<string, unknown>).path as unknown[])
      .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    if (cleaned.length === 0) {
      throw new Error(`Invalid group entry at index ${i}: "path" cannot be empty.`)
    }
  }

  for (let i = 0; i < obj.devices.length; i += 1) {
    const d = obj.devices[i] as Record<string, unknown> | null
    if (!d || typeof d !== 'object') {
      throw new Error(`Invalid device entry at index ${i}.`)
    }
    if (typeof d.name !== 'string' || !d.name.trim()) {
      throw new Error(`Invalid device entry at index ${i}: "name" is required.`)
    }
    if (typeof d.ip_address !== 'string' || !d.ip_address.trim()) {
      throw new Error(`Invalid device "${d.name}": "ip_address" is required.`)
    }
  }

  return obj as unknown as ExportBackupPayload
}

export function ImportDataDialog({ open, onOpenChange, onImported }: ImportDataDialogProps) {
  const { showToast } = useToast()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [mode, setMode] = useState<ImportBackupMode>('merge')
  const [parsed, setParsed] = useState<ParsedFileInfo | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)

  const resetState = () => {
    setDragging(false)
    setParsed(null)
    setParseError(null)
    setMode('merge')
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleClose = (next: boolean) => {
    onOpenChange(next)
    if (!next) {
      resetState()
    }
  }

  const processFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.json') && file.type !== 'application/json') {
      setParsed(null)
      setParseError('Only .json backup files exported from nodium are supported.')
      return
    }
    try {
      const text = await file.text()
      const jsonVal = JSON.parse(text) as unknown
      const validated = validateBackupJson(jsonVal)
      setParsed({
        fileName: file.name,
        fileSize: file.size,
        payload: validated,
      })
      setParseError(null)
    } catch (e: unknown) {
      setParsed(null)
      setParseError(e instanceof Error ? e.message : 'Unable to parse JSON file.')
    }
  }

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) {
      void processFile(file)
    }
  }

  const handleSubmit = async () => {
    if (!parsed) throw new Error('Please select a valid JSON backup file.')
    const res = await importData(mode, parsed.payload)
    showToast(
      'Import Complete',
      'success',
      `Added ${res.groups_created} group(s) and ${res.devices_created} device(s) (${res.devices_skipped} skipped).`,
    )
    resetState()
    onOpenChange(false)
    await onImported(res)
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        title="Import Groups & Devices"
        description="Restore or merge nested groups and device configurations from a nodium JSON backup."
      >
        <div className="space-y-4">
          {/* File Dropzone or Preview */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={e => {
              const file = e.target.files?.[0]
              if (file) void processFile(file)
            }}
          />

          {!parsed ? (
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  fileInputRef.current?.click()
                }
              }}
              onDragOver={e => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={e => {
                e.preventDefault()
                setDragging(false)
              }}
              onDrop={handleDrop}
              className={`rounded-xl border-2 border-dashed p-6 text-center cursor-pointer transition-colors ${
                dragging
                  ? 'border-[#30B130] dark:border-[#38C938] bg-[#F0FDFA] dark:bg-[rgba(20,184,166,0.14)]'
                  : 'border-[#D1D5DB] dark:border-[#374151] bg-white dark:bg-[#0A2540] hover:border-[#30B130] dark:hover:border-[#38C938]'
              }`}
            >
              <div className="w-10 h-10 rounded-xl mx-auto mb-2.5 flex items-center justify-center bg-white dark:bg-[#161E2E] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#30B130] dark:text-[#38C938]">
                <Upload className="w-5 h-5" />
              </div>
              <div className="font-heading font-semibold text-sm text-[#0A2540] dark:text-[#F6F9FC]">
                Drag &amp; drop a <code className="font-mono">.json</code> backup file here
              </div>
              <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-1">
                or click to browse from your computer
              </p>
            </div>
          ) : (
            <div className="rounded-xl p-4 bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-white dark:bg-[#161E2E] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#30B130] dark:text-[#38C938]">
                  <FileJson className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">
                    {parsed.fileName}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-1.5">
                    <span className="text-xs text-[#425466] dark:text-[#ADBDCC] tabular-nums">
                      {formatBytes(parsed.fileSize)}
                    </span>
                    <Badge tone="neutral" size="sm" pill>
                      {parsed.payload.groups.length} Groups
                    </Badge>
                    <Badge tone="neutral" size="sm" pill>
                      {parsed.payload.devices.length} Devices
                    </Badge>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setParsed(null)
                  setParseError(null)
                  if (fileInputRef.current) fileInputRef.current.value = ''
                }}
                aria-label="Remove selected file"
                className="p-1.5 rounded-lg text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-[#F9FAFB] hover:bg-[#E5E7EB]/60 dark:hover:bg-[#1F2937] transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {parseError && (
            <div className="rounded-lg px-3.5 py-2.5 bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#FECACA] dark:border-[#EF4444]/30 text-xs font-medium text-[#DF1B41] dark:text-red-400">
              {parseError}
            </div>
          )}

          {/* Import Mode */}
          <Select
            label="Import Mode"
            value={mode}
            onValueChange={v => setMode(v as ImportBackupMode)}
            options={[
              { value: 'merge', label: 'Merge with existing data (Recommended)' },
              { value: 'replace', label: 'Replace all existing data' },
            ]}
            description={
              mode === 'merge'
                ? 'Adds missing nested groups and skips duplicate devices cleanly.'
                : 'Clears all current non-root groups, devices, and ping history first.'
            }
          />

          {/* Replace Warning Banner */}
          {mode === 'replace' && (
            <div className="flex items-start gap-3 p-3.5 rounded-xl bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#DF1B41]/40">
              <AlertTriangle className="w-4 h-4 text-[#DF1B41] dark:text-[#EF4444] shrink-0 mt-0.5" />
              <p className="text-xs text-[#991B1B] dark:text-[#FCA5A5] leading-relaxed">
                <strong>Destructive Action:</strong> Replace mode permanently deletes all existing devices, non-root groups, and ping logs before restoring from this backup file. The default <code className="font-mono">root</code> group will be preserved.
              </p>
            </div>
          )}

          <hr className="section-divider" />

          <div className="flex items-center justify-end gap-3">
            <Button variant="ghost" onClick={() => handleClose(false)}>
              Cancel
            </Button>
            <ActionButton
              label="Import Data"
              pendingLabel="Importing..."
              successLabel="Imported!"
              variant={mode === 'replace' ? 'danger' : 'primary'}
              disabled={!parsed}
              onAction={handleSubmit}
              onActionError={err => {
                showToast(
                  'Import Failed',
                  'error',
                  err instanceof Error ? err.message : 'Unable to import backup data.',
                )
              }}
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
