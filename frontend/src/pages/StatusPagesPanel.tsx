import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Check,
  Copy,
  ExternalLink,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
} from 'lucide-react'
import {
  deleteStatusLink,
  getStatusLinks,
  rotateStatusLinkToken,
  updateStatusLink,
} from '../api'
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  Switch,
} from '../components/arc'
import { useToast } from '../components/ToastProvider'
import { useSettings } from '../contexts/SettingsContext'
import { useListReturnState } from '../hooks/useListReturnState'
import type { AllowedGroupOption, StatusLinkItem } from '../types'

interface StatusPagesPanelProps {
  initialCreateGroupId?: number | null
  onConsumedInitialGroup?: () => void
}

function maskToken(token: string): string {
  if (token.length <= 12) return token
  return `${token.slice(0, 6)}...${token.slice(-4)}`
}

function buildPublicUrl(token: string): string {
  if (typeof window === 'undefined') return `/status/${token}`
  return `${window.location.origin}/status/${token}`
}

export default function StatusPagesPanel({
  initialCreateGroupId = null,
  onConsumedInitialGroup,
}: StatusPagesPanelProps) {
  const navigate = useNavigate()
  useListReturnState('status_pages')
  const { showToast } = useToast()
  const { formatDateTime } = useSettings()

  const [items, setItems] = useState<StatusLinkItem[]>([])
  const [allowedGroups, setAllowedGroups] = useState<AllowedGroupOption[]>([])
  const [loading, setLoading] = useState(true)
  const [copiedId, setCopiedId] = useState<number | null>(null)

  // Confirm dialogs
  const [rotateTarget, setRotateTarget] = useState<StatusLinkItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<StatusLinkItem | null>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const loadLinks = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getStatusLinks()
      setItems(res.items)
      setAllowedGroups(res.allowed_groups)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load status links', 'error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void loadLinks()
  }, [loadLinks])

  useEffect(() => {
    if (initialCreateGroupId) {
      onConsumedInitialGroup?.()
      navigate(`/status-pages/new?group_id=${initialCreateGroupId}`, { replace: true })
    }
  }, [initialCreateGroupId, onConsumedInitialGroup, navigate])

  const handleCopy = async (link: StatusLinkItem) => {
    const url = buildPublicUrl(link.token)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedId(link.id)
      showToast('Status link copied', 'success')
      window.setTimeout(() => {
        setCopiedId(prev => (prev === link.id ? null : prev))
      }, 2000)
    } catch {
      showToast('Unable to copy to clipboard', 'error')
    }
  }

  const handleToggleActive = async (link: StatusLinkItem, nextActive: boolean) => {
    try {
      const updated = await updateStatusLink(link.id, { is_active: nextActive })
      setItems(prev => prev.map(item => (item.id === link.id ? updated : item)))
      showToast(
        nextActive ? 'Status link enabled' : 'Status link disabled',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update status link', 'error')
    }
  }

  const handleToggleShowIp = async (link: StatusLinkItem, nextShowIp: boolean) => {
    try {
      const updated = await updateStatusLink(link.id, { show_ip_address: nextShowIp })
      setItems(prev => prev.map(item => (item.id === link.id ? updated : item)))
      showToast(
        nextShowIp ? 'IP addresses visible on public link' : 'IP addresses hidden on public link',
        'success'
      )
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update IP visibility', 'error')
    }
  }

  const handleConfirmRotate = async () => {
    if (!rotateTarget) return
    setConfirmBusy(true)
    try {
      const updated = await rotateStatusLinkToken(rotateTarget.id)
      setItems(prev => prev.map(item => (item.id === rotateTarget.id ? updated : item)))
      setRotateTarget(null)
      showToast('Secret token rotated; previous URL is now invalid', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to rotate token', 'error')
    } finally {
      setConfirmBusy(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setConfirmBusy(true)
    try {
      await deleteStatusLink(deleteTarget.id)
      setItems(prev => prev.filter(item => item.id !== deleteTarget.id))
      setDeleteTarget(null)
      showToast('Status link deleted', 'success')
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete status link', 'error')
    } finally {
      setConfirmBusy(false)
    }
  }

  return (
    <div className="w-full max-w-none space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#635BFF]/10 border border-[#635BFF]/20 flex items-center justify-center text-[#635BFF]">
            <Share2 size={20} />
          </div>
          <div>
            <h1 className="font-heading font-bold text-2xl text-[#0A2540] dark:text-[#F6F9FC]">
              Shareable Status Pages
            </h1>
            <p className="text-sm text-[#425466] dark:text-[#ADBDCC]">
              Create read-only public status links scoped to your authorized device groups.
            </p>
          </div>
        </div>

        <Button
          variant="primary"
          size="md"
          disabled={allowedGroups.length === 0}
          onClick={() => navigate('/status-pages/new')}
          className="whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          Create Status Link
        </Button>
      </div>

      {/* Links Table */}
      <div className="rounded-xl bg-white dark:bg-[#0A2540] border border-[#E3E8EE] dark:border-[#1D3B5E] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F9FAFB] dark:bg-[#161E2E] text-xs font-semibold uppercase tracking-wider text-[#425466] dark:text-[#ADBDCC]">
                <th className="py-3 px-4">Group &amp; Title</th>
                <th className="py-3 px-4">Shareable URL</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Show IP</th>
                <th className="py-3 px-4">Expires</th>
                <th className="py-3 px-4">Last Accessed</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E3E8EE] dark:divide-[#1D3B5E] text-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#425466] dark:text-[#ADBDCC]">
                    Loading shareable status links...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center">
                    <div className="flex flex-col items-center gap-2 text-[#425466] dark:text-[#ADBDCC]">
                      <Share2 className="w-8 h-8 opacity-40" />
                      <p className="text-sm font-medium">No shareable status links created yet.</p>
                      <p className="text-xs">
                        Click &ldquo;Create Status Link&rdquo; to generate a secure read-only page.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                items.map(link => {
                  const isExpired = Boolean(
                    link.expires_at && Date.parse(link.expires_at) <= Date.now()
                  )
                  return (
                    <tr
                      key={link.id}
                      className="hover:bg-[#F9FAFB] dark:hover:bg-[#161E2E] transition-colors"
                    >
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                            {link.title || link.group_name}
                          </span>
                          {link.show_map && (
                            <Badge color="teal" size="sm" pill>
                              <MapPin className="w-3 h-3 mr-0.5 inline" />
                              Map
                            </Badge>
                          )}
                        </div>
                        <div className="text-xs text-[#425466] dark:text-[#ADBDCC]">
                          {link.group_path}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <code className="px-2 py-1 rounded-md bg-[#EFF3F7] dark:bg-[#112B4A] text-xs font-mono text-[#4B5563] dark:text-[#D1D5DB]">
                            /status/{maskToken(link.token)}
                          </code>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCopy(link)}
                            aria-label="Copy link"
                            title="Copy public link"
                            className="!px-2 !min-w-0"
                          >
                            {copiedId === link.id ? (
                              <Check className="w-3.5 h-3.5 text-[#30B130]" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </Button>
                          <a
                            href={`/status/${encodeURIComponent(link.token)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Open status page in new tab"
                            title="Open in new tab"
                            className="inline-flex items-center justify-center p-1.5 rounded-md text-[#6B7280] hover:text-[#111827] dark:text-[#9CA3AF] dark:hover:text-[#F9FAFB] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937] transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <Switch
                            aria-label={`Toggle active status for ${link.title || link.group_name}`}
                            checked={link.is_active}
                            onCheckedChange={checked => void handleToggleActive(link, checked)}
                          />
                          {isExpired ? (
                            <Badge tone="danger" size="sm" pill>
                              Expired
                            </Badge>
                          ) : link.is_active ? (
                            <Badge color="teal" size="sm" pill>
                              Active
                            </Badge>
                          ) : (
                            <Badge tone="neutral" size="sm" pill>
                              Disabled
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <Switch
                          aria-label={`Toggle IP visibility for ${link.title || link.group_name}`}
                          checked={link.show_ip_address}
                          onCheckedChange={checked => void handleToggleShowIp(link, checked)}
                        />
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#4B5563] dark:text-[#D1D5DB] whitespace-nowrap tabular-nums">
                        {link.expires_at ? formatDateTime(link.expires_at) : 'Never'}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#425466] dark:text-[#ADBDCC] whitespace-nowrap tabular-nums">
                        {link.last_accessed_at ? formatDateTime(link.last_accessed_at) : 'Never'}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => navigate(`/status-pages/${link.id}/edit`)}
                            title="Edit link"
                            className="!px-2 !min-w-0"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRotateTarget(link)}
                            title="Rotate secret token"
                            className="!px-2 !min-w-0 text-[#D97706] hover:bg-[#D97706]/10"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeleteTarget(link)}
                            title="Delete link"
                            className="!px-2 !min-w-0 text-[#DF1B41] hover:bg-[#DF1B41]/10"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Rotate Token Confirmation */}
      <Dialog
        open={rotateTarget !== null}
        onOpenChange={open => { if (!open && !confirmBusy) setRotateTarget(null) }}
      >
        <DialogContent
          title="Rotate Secret Token"
          description={
            rotateTarget
              ? `Generate a new secret URL for "${rotateTarget.title || rotateTarget.group_name}"? The previous shareable link will stop working immediately.`
              : ''
          }
          className="max-w-md"
        >
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={confirmBusy}
              onClick={() => setRotateTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={confirmBusy}
              onClick={() => void handleConfirmRotate()}
            >
              Rotate Token
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={open => { if (!open && !confirmBusy) setDeleteTarget(null) }}
      >
        <DialogContent
          title="Delete Status Link"
          description={
            deleteTarget
              ? `Permanently delete the shareable status link for "${deleteTarget.title || deleteTarget.group_name}"?`
              : ''
          }
          className="max-w-md"
        >
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={confirmBusy}
              onClick={() => setDeleteTarget(null)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={confirmBusy}
              onClick={() => void handleConfirmDelete()}
            >
              Delete Link
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
