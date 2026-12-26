import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { AlertTriangle, RotateCcw, Save, Upload } from 'lucide-react'
import { Badge, Button, Input } from './arc'
import { DeleteConfirmDialog } from './DeleteConfirmDialog'
import { useToast } from './ToastProvider'
import { resolveBrandingFooter, resolveBrandingTitle, useBranding } from '../contexts/BrandingContext'
import { resetBrandingAssets, updateBranding } from '../api'
import type { BrandingSlot } from '../types'

const MAX_SVG_BYTES = 512 * 1024

interface SlotMeta {
  slot: BrandingSlot
  label: string
  hint: string
  darkBg: boolean
  isSquare: boolean
}

const LOGO_SLOTS: SlotMeta[] = [
  {
    slot: 'logo_light',
    label: 'Web Logo (Light Mode)',
    hint: 'SVG only · Max 512 KB · Rendered at 32px height (max 160px width)',
    darkBg: false,
    isSquare: false,
  },
  {
    slot: 'logo_dark',
    label: 'Web Logo (Dark Mode)',
    hint: 'SVG only · Max 512 KB · Rendered at 32px height (max 160px width)',
    darkBg: true,
    isSquare: false,
  },
  {
    slot: 'collapsed_logo_light',
    label: 'Collapsed Sidebar Logo (Light Mode)',
    hint: 'SVG only · Max 512 KB · Rendered at 32×32 px',
    darkBg: false,
    isSquare: true,
  },
  {
    slot: 'collapsed_logo_dark',
    label: 'Collapsed Sidebar Logo (Dark Mode)',
    hint: 'SVG only · Max 512 KB · Rendered at 32×32 px',
    darkBg: true,
    isSquare: true,
  },
]

const FAVICON_SLOT: SlotMeta = {
  slot: 'favicon',
  label: 'Browser Favicon (SVG)',
  hint: 'SVG only · Max 512 KB · Rendered at 32×32 px',
  darkBg: false,
  isSquare: true,
}

const ALL_SLOTS: SlotMeta[] = [...LOGO_SLOTS, FAVICON_SLOT]

export default function WebIdentitySection({ canEdit }: { canEdit: boolean }) {
  const { branding, refreshBranding } = useBranding()
  const { showToast } = useToast()

  const [siteName, setSiteName] = useState(branding.site_name || 'nodium')
  const [pageTitle, setPageTitle] = useState(branding.page_title || '')
  const [footerText, setFooterText] = useState(branding.footer_text || '')
  const [selectedFiles, setSelectedFiles] = useState<Partial<Record<BrandingSlot, File>>>({})
  const [previewUrls, setPreviewUrls] = useState<Partial<Record<BrandingSlot, string>>>({})
  const previewUrlsRef = useRef<Partial<Record<BrandingSlot, string>>>({})
  const fileInputRefs = useRef<Partial<Record<BrandingSlot, HTMLInputElement | null>>>({})

  const [saving, setSaving] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)

  useEffect(() => {
    setSiteName(branding.site_name || 'nodium')
    setPageTitle(branding.page_title || '')
    setFooterText(branding.footer_text || '')
  }, [branding.site_name, branding.page_title, branding.footer_text])

  useEffect(() => {
    previewUrlsRef.current = previewUrls
  }, [previewUrls])

  useEffect(() => {
    return () => {
      Object.values(previewUrlsRef.current).forEach(url => {
        if (url) URL.revokeObjectURL(url)
      })
    }
  }, [])

  const slotFilled = useMemo(() => {
    const map: Record<BrandingSlot, boolean> = {
      logo_light: Boolean(selectedFiles.logo_light || branding.assets.logo_light),
      logo_dark: Boolean(selectedFiles.logo_dark || branding.assets.logo_dark),
      collapsed_logo_light: Boolean(
        selectedFiles.collapsed_logo_light || branding.assets.collapsed_logo_light,
      ),
      collapsed_logo_dark: Boolean(
        selectedFiles.collapsed_logo_dark || branding.assets.collapsed_logo_dark,
      ),
      favicon: Boolean(selectedFiles.favicon || branding.assets.favicon),
    }
    return map
  }, [selectedFiles, branding.assets])

  const completedCount = useMemo(
    () => ALL_SLOTS.filter(s => slotFilled[s.slot]).length,
    [slotFilled],
  )
  const missingSlots = useMemo(
    () => ALL_SLOTS.filter(s => !slotFilled[s.slot]),
    [slotFilled],
  )
  const isPartial = completedCount > 0 && completedCount < 5
  const hasAnySelected = Object.keys(selectedFiles).length > 0

  const handleFileChange = (meta: SlotMeta, e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    if (!file.name.toLowerCase().endsWith('.svg')) {
      showToast('Invalid File Format', 'error', `${meta.label} must be an .svg file.`)
      return
    }
    if (file.size > MAX_SVG_BYTES) {
      showToast('File Too Large', 'error', `${meta.label} exceeds the 512 KB limit.`)
      return
    }

    const oldUrl = previewUrls[meta.slot]
    if (oldUrl) URL.revokeObjectURL(oldUrl)
    const nextUrl = URL.createObjectURL(file)

    setSelectedFiles(prev => ({ ...prev, [meta.slot]: file }))
    setPreviewUrls(prev => ({ ...prev, [meta.slot]: nextUrl }))
  }

  const clearLocalSelections = () => {
    Object.values(previewUrls).forEach(url => {
      if (url) URL.revokeObjectURL(url)
    })
    setSelectedFiles({})
    setPreviewUrls({})
  }

  const handleSave = async () => {
    if (!canEdit || isPartial || saving) return
    setSaving(true)
    try {
      const fd = new FormData()
      fd.append('site_name', siteName.trim() || 'nodium')
      fd.append('page_title', pageTitle.trim())
      fd.append('footer_text', footerText.trim())
      for (const s of ALL_SLOTS) {
        const f = selectedFiles[s.slot]
        if (f) fd.append(s.slot, f)
      }
      await updateBranding(fd)
      clearLocalSelections()
      await refreshBranding()
      showToast(
        'Web Identity Saved',
        'success',
        'Brand name, browser title, footer text, and assets have been updated.',
      )
    } catch (err) {
      showToast(
        'Save Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to save web identity settings.',
      )
    } finally {
      setSaving(false)
    }
  }

  const handleResetClick = () => {
    if (branding.has_custom_assets) {
      setResetOpen(true)
    } else {
      clearLocalSelections()
      showToast('Selection Cleared', 'neutral', 'Pending SVG selections have been cleared.')
    }
  }

  const handleConfirmReset = async () => {
    await resetBrandingAssets()
    clearLocalSelections()
    await refreshBranding()
    showToast('Logos Reset', 'success', 'All custom SVG logos have been reset to default text mode.')
  }

  const effectiveSiteName = siteName.trim() || 'nodium'
  const effectiveTitle = resolveBrandingTitle(effectiveSiteName, pageTitle)
  const effectiveFooter = resolveBrandingFooter(effectiveSiteName, footerText)

  const renderSlotCard = (meta: SlotMeta) => {
    const previewSrc = previewUrls[meta.slot] || branding.assets[meta.slot]
    const isMissingRequired = isPartial && !slotFilled[meta.slot]
    const isPendingNew = Boolean(selectedFiles[meta.slot])

    return (
      <div
        key={meta.slot}
        className={`rounded-xl border p-4 space-y-3 bg-white dark:bg-[#0D2137] transition-colors ${
          isMissingRequired
            ? 'border-[#FFBB00] dark:border-[#FFBB00]'
            : 'border-[#E3E8EE] dark:border-[#1D3B5E]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
            {meta.label}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {isMissingRequired && (
              <Badge tone="warning" size="sm">
                Required
              </Badge>
            )}
            {isPendingNew && (
              <Badge color="teal" size="sm">
                Ready
              </Badge>
            )}
          </div>
        </div>

        {/* Theme-matched live preview */}
        {meta.slot === 'favicon' ? (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 px-3 py-2 rounded-t-lg border border-b-0 border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] min-w-[180px] max-w-[240px]">
              {previewSrc ? (
                <img
                  src={previewSrc}
                  alt="Favicon tab preview"
                  className="w-[24px] h-[24px] object-contain shrink-0"
                />
              ) : (
                <span className="w-[24px] h-[24px] rounded bg-[#111827] text-white text-[10px] font-medium flex items-center justify-center shrink-0">
                  {effectiveSiteName.slice(0, 1).toLowerCase()}
                </span>
              )}
              <span
                className="text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC] truncate"
                title={effectiveTitle}
              >
                {effectiveTitle}
              </span>
            </div>
            <div className="w-12 h-12 rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] flex items-center justify-center shrink-0">
              {previewSrc ? (
                <img
                  src={previewSrc}
                  alt="Favicon 32x32 preview"
                  className="w-[32px] h-[32px] object-contain"
                />
              ) : (
                <span className="text-[11px] font-medium text-[#697386]">32×32</span>
              )}
            </div>
          </div>
        ) : (
          <div
            className={`h-16 rounded-lg border flex items-center justify-center px-4 ${
              meta.darkBg
                ? 'bg-[#111827] border-[#1F2937]'
                : 'bg-[#FFFFFF] border-[#E3E8EE]'
            }`}
          >
            {previewSrc ? (
              <img
                src={previewSrc}
                alt={meta.label}
                className={
                  meta.isSquare
                    ? 'w-[32px] h-[32px] object-contain'
                    : 'h-[32px] max-w-[160px] w-auto object-contain'
                }
              />
            ) : meta.isSquare ? (
              <span
                className={`font-['Sora','Inter',sans-serif] font-medium text-[11px] truncate max-w-[56px] ${
                  meta.darkBg ? 'text-[#FFFFFF]' : 'text-[#111827]'
                }`}
              >
                {effectiveSiteName}
              </span>
            ) : (
              <span
                className={`font-['Sora','Inter',sans-serif] font-medium text-[20px] leading-none tracking-[-0.02em] ${
                  meta.darkBg ? 'text-[#FFFFFF]' : 'text-[#111827]'
                }`}
              >
                {effectiveSiteName}
              </span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-[#697386] dark:text-[#ADBDCC]">{meta.hint}</span>
          <input
            ref={el => {
              fileInputRefs.current[meta.slot] = el
            }}
            type="file"
            accept=".svg,image/svg+xml"
            className="hidden"
            disabled={!canEdit}
            onChange={e => handleFileChange(meta, e)}
          />
          {canEdit && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => fileInputRefs.current[meta.slot]?.click()}
            >
              <Upload className="w-3.5 h-3.5 mr-1.5" />
              {previewSrc ? 'Replace SVG' : 'Upload SVG'}
            </Button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="card p-6 space-y-5">
      <div>
        <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
          Web Identity
        </h2>
        <p className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-0.5">
          Customize your application name, browser tab title, footer text, light/dark SVG logos, collapsed sidebar icons, and favicon.
        </p>
      </div>

      <div className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          <Input
            label="Brand / Site Name"
            value={siteName}
            onChange={e => setSiteName(e.target.value)}
            maxLength={60}
            placeholder="nodium"
            disabled={!canEdit}
            description="Fallback brand text when no custom SVG logo is uploaded."
            className="h-[40px] box-border w-full"
          />
          <Input
            label="Browser Tab Title"
            value={pageTitle}
            onChange={e => setPageTitle(e.target.value)}
            maxLength={120}
            placeholder={`${effectiveSiteName} — Network Monitoring`}
            disabled={!canEdit}
            description="Displayed in the browser tab title across the application. Leave blank to use default."
            className="h-[40px] box-border w-full"
          />
        </div>

        <div className="space-y-2">
          <Input
            label="Footer Text"
            value={footerText}
            onChange={e => setFooterText(e.target.value)}
            maxLength={200}
            placeholder={`© {year} - ${effectiveSiteName}™`}
            disabled={!canEdit}
            description="Displayed in the centered app footer, login screen, and public status page. Supports {year} placeholder."
            className="h-[40px] box-border w-full"
          />
          <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] px-3 py-2 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#697386] dark:text-[#8898AA]">
              Footer Preview
            </span>
            <span className="text-xs text-[#0A2540] dark:text-[#F6F9FC] truncate">
              {effectiveFooter}
            </span>
          </div>
        </div>
      </div>

      {isPartial && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[#FFBB00]/50 bg-[#FFBB00]/10 px-4 py-3 text-xs text-[#9A6700] dark:text-[#FFBB00]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Incomplete Web Identity Assets ({completedCount} / 5 uploaded):</strong> Once you
            upload any custom SVG, all 5 SVG slots must be uploaded before saving. Missing:{' '}
            <span className="font-semibold">{missingSlots.map(m => m.label).join(', ')}</span>.
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
        {LOGO_SLOTS.map(renderSlotCard)}
      </div>

      <div>{renderSlotCard(FAVICON_SLOT)}</div>

      {canEdit && (
        <div className="pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E] flex flex-wrap items-center justify-between gap-3">
          <div>
            {(branding.has_custom_assets || hasAnySelected) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={handleResetClick}
                className="text-[#DF1B41] hover:bg-[#DF1B41]/10"
              >
                <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                Reset Logos to Default
              </Button>
            )}
          </div>
          <Button
            type="button"
            variant="primary"
            disabled={isPartial || saving}
            loading={saving}
            onClick={() => void handleSave()}
          >
            <Save className="w-4 h-4 mr-1.5" />
            Save Web Identity
          </Button>
        </div>
      )}

      <DeleteConfirmDialog
        open={resetOpen}
        onOpenChange={setResetOpen}
        title="Reset Logos to Default"
        description="Remove all 5 custom SVG branding assets and revert to default text branding?"
        confirmLabel="Reset Logos"
        onConfirm={handleConfirmReset}
      />
    </div>
  )
}
