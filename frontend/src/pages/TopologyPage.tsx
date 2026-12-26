import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  Edit3,
  ExternalLink,
  GitBranch,
  History,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Moon,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { Badge, Button, Select } from '../components/arc'
import { NodiumLogo } from '../components/NodiumLogo'
import { useToast } from '../components/ToastProvider'
import { TopologySchematicCanvas } from '../components/TopologySchematicCanvas'
import { useAuth } from '../contexts/AuthContext'
import { useTheme } from '../contexts/ThemeContext'
import { useListReturnState } from '../hooks/useListReturnState'
import {
  deleteSchematicTopologyLink,
  deleteTopologyNode,
  getTopologyMap,
  saveTopologyPositions,
  syncTopologyNow,
} from '../api'
import { subscribeSseEvent } from '../useSSE'
import type {
  TopologyMapPayload,
  TopologySchematicLink,
  TopologySchematicNode,
  TopologyState,
} from '../types'

const WALLBOARD_THEME_KEY = 'pinger_wallboard_theme'

function StateBadge({ state }: { state: TopologyState }) {
  if (state === 'up') {
    return (
      <Badge tone="success" size="sm" pill>
        UP
      </Badge>
    )
  }
  if (state === 'degraded') {
    return (
      <Badge tone="warning" size="sm" pill>
        DEGRADED
      </Badge>
    )
  }
  if (state === 'down') {
    return (
      <Badge tone="danger" size="sm" pill>
        DOWN
      </Badge>
    )
  }
  return (
    <Badge tone="neutral" size="sm" pill>
      UNKNOWN
    </Badge>
  )
}

export default function TopologyPage() {
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  useListReturnState('topology')

  const { hasPermission } = useAuth()
  const { showToast } = useToast()
  const { isDark } = useTheme()

  const canEdit = hasPermission('device.edit')
  const canActions = hasPermission('device.actions')

  const [payload, setPayload] = useState<TopologyMapPayload | null>(null)
  const selectedGroup = searchParams.get('group') ?? ''
  const setSelectedGroup = useCallback(
    (val: string) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          if (val) next.set('group', val)
          else next.delete('group')
          return next
        },
        { replace: true },
      )
    },
    [setSearchParams],
  )
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [editLayout, setEditLayout] = useState(false)
  const [fitTrigger, setFitTrigger] = useState(0)

  const [selectedNode, setSelectedNode] = useState<TopologySchematicNode | null>(null)
  const [selectedLink, setSelectedLink] = useState<TopologySchematicLink | null>(null)

  const [wallboard, setWallboard] = useState(false)
  const [wallboardDark, setWallboardDark] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(WALLBOARD_THEME_KEY) === 'dark'
    } catch {
      return true
    }
  })
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString('en-GB', { hour12: false }),
  )

  useEffect(() => {
    if (!wallboard) return
    const t = window.setInterval(() => {
      setClockText(new Date().toLocaleTimeString('en-GB', { hour12: false }))
    }, 1000)
    return () => window.clearInterval(t)
  }, [wallboard])

  const loadMap = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      try {
        const res = await getTopologyMap(selectedGroup)
        setPayload(res)
        setSelectedNode(prev =>
          prev ? res.nodes.find(n => n.node_key === prev.node_key) ?? null : null,
        )
        setSelectedLink(prev =>
          prev ? res.links.find(l => l.link_key === prev.link_key) ?? null : null,
        )
      } catch (err) {
        if (!silent) {
          showToast(
            'Failed to Load Topology',
            'error',
            err instanceof Error ? err.message : 'Unable to fetch topology map',
          )
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [selectedGroup, showToast],
  )

  useEffect(() => {
    void loadMap(false)
  }, [loadMap])

  useEffect(() => {
    const refresh = () => void loadMap(true)
    const u1 = subscribeSseEvent('topology_update', refresh)
    const u2 = subscribeSseEvent('gateway_update', refresh)
    const u3 = subscribeSseEvent('ping_update', refresh)
    return () => {
      u1()
      u2()
      u3()
    }
  }, [loadMap])

  const handleSyncNow = async () => {
    setSyncing(true)
    try {
      await syncTopologyNow()
      await loadMap(true)
      showToast('Topology Synced', 'success', 'Gateway & endpoint ICMP checks completed.')
    } catch (err) {
      showToast(
        'Sync Failed',
        'error',
        err instanceof Error ? err.message : 'Unable to poll gateways',
      )
    } finally {
      setSyncing(false)
    }
  }

  const handleAutoLayout = async () => {
    if (!payload || payload.nodes.length === 0) return
    const gateways = payload.nodes.filter(n => n.kind === 'gateway' || n.is_gateway)
    const endpoints = payload.nodes.filter(n => !gateways.includes(n))

    const positions: { node_key: string; pos_x: number; pos_y: number }[] = []
    gateways.forEach((g, idx) => {
      positions.push({ node_key: g.node_key, pos_x: 180 + idx * 320, pos_y: 140 })
    })

    const childrenByGw = new Map<string, TopologySchematicNode[]>()
    for (const l of payload.links) {
      if (l.kind === 'auto_gateway') {
        const child = endpoints.find(e => e.node_key === l.source_key)
        if (child) {
          const arr = childrenByGw.get(l.target_key) ?? []
          arr.push(child)
          childrenByGw.set(l.target_key, arr)
        }
      }
    }

    const placed = new Set<string>()
    childrenByGw.forEach((children, gwKey) => {
      const gwPos = positions.find(p => p.node_key === gwKey)
      const baseX = gwPos ? gwPos.pos_x : 300
      const baseY = (gwPos ? gwPos.pos_y : 140) + 190
      const cols = Math.min(3, Math.max(1, children.length))
      children.forEach((child, i) => {
        placed.add(child.node_key)
        const col = i % cols
        const row = Math.floor(i / cols)
        const offsetX = (col - (cols - 1) / 2) * 230
        positions.push({
          node_key: child.node_key,
          pos_x: Math.round((baseX + offsetX) / 20) * 20,
          pos_y: Math.round((baseY + row * 120) / 20) * 20,
        })
      })
    })

    const unplaced = endpoints.filter(e => !placed.has(e.node_key))
    unplaced.forEach((node, i) => {
      positions.push({
        node_key: node.node_key,
        pos_x: 160 + (i % 4) * 240,
        pos_y: 460 + Math.floor(i / 4) * 120,
      })
    })

    await saveTopologyPositions(positions)
    await loadMap(true)
    setFitTrigger(t => t + 1)
    showToast('Layout Arranged', 'success', 'Hierarchical schematic layout saved.')
  }

  const handleSavePositions = async (positions: { node_key: string; pos_x: number; pos_y: number }[]) => {
    try {
      await saveTopologyPositions(positions)
    } catch {
      // ignore transient drag save errors
    }
  }

  const handleDeleteNode = async (node: TopologySchematicNode) => {
    if (!node.manual_id) return
    await deleteTopologyNode(node.manual_id)
    setSelectedNode(null)
    await loadMap(true)
    showToast('Node Deleted', 'neutral', `${node.label} removed from topology.`)
  }

  const handleDeleteLink = async (link: TopologySchematicLink) => {
    if (!link.custom_link_id) return
    await deleteSchematicTopologyLink(link.custom_link_id)
    setSelectedLink(null)
    await loadMap(true)
    showToast('Link Removed', 'neutral', 'Custom topology link deleted.')
  }

  const toggleWallboardTheme = () => {
    setWallboardDark(prev => {
      const next = !prev
      try {
        window.localStorage.setItem(WALLBOARD_THEME_KEY, next ? 'dark' : 'light')
      } catch {
        // ignore
      }
      return next
    })
  }

  const nodes = payload?.nodes ?? []
  const links = payload?.links ?? []
  const summary = payload?.summary
  const groupOptions = useMemo(
    () => [
      { value: '', label: 'All Groups' },
      ...(payload?.groups ?? []).map(g => ({ value: g, label: g })),
    ],
    [payload?.groups],
  )

  const nodeMap = useMemo(() => {
    const m = new Map<string, TopologySchematicNode>()
    for (const n of nodes) m.set(n.node_key, n)
    return m
  }, [nodes])

  const connectedLinks = useMemo(() => {
    if (!selectedNode) return []
    return links.filter(
      l => l.source_key === selectedNode.node_key || l.target_key === selectedNode.node_key,
    )
  }, [selectedNode, links])

  const canvasView = (
    <div className="relative flex-1 min-h-0 overflow-hidden rounded-[12px] border border-[#E3E8EE] dark:border-[#1D3B5E]">
      {loading && !payload ? (
        <div className="w-full h-full flex items-center justify-center bg-[#F6F9FC] dark:bg-[#061424] text-xs text-[#697386]">
          Loading schematic topology...
        </div>
      ) : nodes.length === 0 ? (
        <div className="w-full h-full flex flex-col items-center justify-center bg-[#F6F9FC] dark:bg-[#061424] p-8 text-center space-y-3">
          <GitBranch className="w-9 h-9 text-[#635BFF]/70" />
          <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
            No Topology Nodes Yet
          </h3>
          <p className="text-xs text-[#697386] dark:text-[#ADBDCC] max-w-md">
            Assign an IP Gateway to your monitored devices or click &ldquo;+ Add IP / Gateway&rdquo; to build your schematic IP ↔ Gateway topology.
          </p>
        </div>
      ) : (
        <TopologySchematicCanvas
          nodes={nodes}
          links={links}
          selectedNodeKey={selectedNode?.node_key ?? null}
          selectedLinkKey={selectedLink?.link_key ?? null}
          editLayout={editLayout && !wallboard}
          dark={wallboard ? wallboardDark : isDark}
          fitTrigger={fitTrigger}
          onSelectNode={setSelectedNode}
          onSelectLink={setSelectedLink}
          onSavePositions={handleSavePositions}
        />
      )}

      {/* Inspector Side Drawer */}
      {(selectedNode || selectedLink) && (
        <div className="absolute top-3 right-3 bottom-3 w-full max-w-xl sm:w-[380px] z-30 rounded-[12px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] shadow-xl flex flex-col overflow-hidden">
          <div className="shrink-0 px-4 py-3 border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-bold uppercase tracking-wider text-[#697386] dark:text-[#ADBDCC]">
                {selectedNode ? 'Node Inspector' : 'Link Inspector'}
              </div>
              <div className="text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                {selectedNode ? selectedNode.label : selectedLink?.label || 'Connection Details'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedNode(null)
                setSelectedLink(null)
              }}
              className="w-7 h-7 inline-flex items-center justify-center rounded-md hover:bg-[#E3E8EE]/60 dark:hover:bg-[#1D3B5E] text-[#697386] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4 text-xs">
            {selectedNode && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <StateBadge state={selectedNode.status} />
                  <span className="font-mono text-[#0A2540] dark:text-[#F6F9FC] font-semibold">
                    {selectedNode.ip_address}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-2.5">
                    <div className="text-[10px] uppercase text-[#697386]">Latency</div>
                    <div className="font-mono font-bold text-sm mt-0.5 text-[#0A2540] dark:text-[#F6F9FC]">
                      {selectedNode.latency_ms != null
                        ? `${selectedNode.latency_ms.toFixed(1)} ms`
                        : '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-2.5">
                    <div className="text-[10px] uppercase text-[#697386]">Packet Loss</div>
                    <div className="font-mono font-bold text-sm mt-0.5 text-[#0A2540] dark:text-[#F6F9FC]">
                      {selectedNode.packet_loss.toFixed(0)}%
                    </div>
                  </div>
                </div>

                {selectedNode.gateway_ip && (
                  <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] p-3 space-y-1">
                    <div className="text-[10px] uppercase font-semibold text-[#697386]">
                      Upstream IP Gateway
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
                        {selectedNode.gateway_ip}
                      </span>
                      <StateBadge state={selectedNode.gateway_status ?? 'unknown'} />
                    </div>
                    {selectedNode.outage_cause === 'gateway_down' && (
                      <div className="flex items-center gap-1.5 text-[#DF1B41] font-semibold pt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Upstream Gateway {selectedNode.gateway_ip} is DOWN
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="text-[10px] uppercase font-semibold text-[#697386]">
                    Connected Links ({connectedLinks.length})
                  </div>
                  {connectedLinks.length === 0 ? (
                    <div className="text-[#697386]">No connected links.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {connectedLinks.map(l => {
                        const peerKey =
                          l.source_key === selectedNode.node_key ? l.target_key : l.source_key
                        const peer = nodeMap.get(peerKey)
                        return (
                          <button
                            key={l.link_key}
                            type="button"
                            onClick={() => {
                              setSelectedNode(null)
                              setSelectedLink(l)
                            }}
                            className="w-full text-left rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] px-3 py-2 flex items-center justify-between gap-2 hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                                {peer?.label ?? peerKey}
                              </div>
                              <div className="font-mono text-[11px] text-[#697386] truncate">
                                {peer?.ip_address ?? ''}
                              </div>
                            </div>
                            <StateBadge state={l.line_state} />
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                {!wallboard && (
                  <div className="pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E] flex flex-wrap gap-2">
                    {selectedNode.device_id != null && (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => navigate(`/devices/${selectedNode.device_id}/icmp`)}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        View Device Detail
                      </Button>
                    )}
                    {canEdit && selectedNode.manual_id != null && (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => navigate(`/topology/nodes/${selectedNode.manual_id}/edit`)}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit Node
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => void handleDeleteNode(selectedNode)}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-[#DF1B41]" />
                          Delete
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </>
            )}

            {selectedLink && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase text-[#697386]">
                    {selectedLink.kind === 'auto_gateway' ? 'Auto Gateway Link' : 'Custom Link'}
                  </span>
                  <StateBadge state={selectedLink.line_state} />
                </div>

                <div className="space-y-2">
                  {[
                    { role: 'Source', key: selectedLink.source_key, st: selectedLink.source_status },
                    { role: 'Target', key: selectedLink.target_key, st: selectedLink.target_status },
                  ].map(ep => {
                    const n = nodeMap.get(ep.key)
                    return (
                      <div
                        key={ep.role}
                        className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] p-3 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] uppercase text-[#697386]">{ep.role}</div>
                          <div className="font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                            {n?.label ?? ep.key}
                          </div>
                          <div className="font-mono text-[11px] text-[#697386]">
                            {n?.ip_address ?? ''}
                          </div>
                        </div>
                        <StateBadge state={ep.st} />
                      </div>
                    )
                  })}
                </div>

                {selectedLink.outage_cause && (
                  <div className="rounded-lg border border-[#DF1B41]/30 bg-[#DF1B41]/5 p-3 text-[#DF1B41] font-semibold flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {selectedLink.outage_cause === 'gateway_down'
                        ? 'Outage Cause: Upstream Gateway Down'
                        : 'Outage Cause: Endpoint Device Down'}
                    </span>
                  </div>
                )}

                {!wallboard && canEdit && selectedLink.custom_link_id != null && (
                  <div className="pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleDeleteLink(selectedLink)}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-[#DF1B41]" />
                      Delete Custom Link
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )

  if (wallboard) {
    return (
      <div
        className={`fixed inset-0 z-50 w-screen h-screen flex flex-col ${
          wallboardDark ? 'dark bg-[#061424] text-[#F6F9FC]' : 'bg-[#F6F9FC] text-[#0A2540]'
        }`}
      >
        <div className="shrink-0 h-12 px-4 border-b border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <NodiumLogo variant="icon" theme={wallboardDark ? 'dark' : 'light'} size="sm" />
            <span className="font-heading text-sm font-bold">nodium · IP ↔ Gateway Topology Wallboard</span>
            {summary && (
              <div className="hidden md:flex items-center gap-2 text-xs font-mono">
                <Badge tone="neutral" size="sm">Nodes {summary.total_nodes}</Badge>
                <Badge tone="success" size="sm">Up {summary.links_up}</Badge>
                <Badge tone="warning" size="sm">Degraded {summary.links_degraded}</Badge>
                <Badge tone="danger" size="sm">Down {summary.links_down}</Badge>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-[#697386] dark:text-[#ADBDCC] tabular-nums">
              {clockText}
            </span>
            <Button variant="secondary" size="sm" onClick={toggleWallboardTheme}>
              {wallboardDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              {wallboardDark ? 'Light' : 'Dark'}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setWallboard(false)}>
              <Minimize2 className="w-3.5 h-3.5" />
              Exit Wallboard
            </Button>
          </div>
        </div>
        <div className="flex-1 min-h-0 p-3 flex flex-col">{canvasView}</div>
      </div>
    )
  }

  return (
    <div className="h-[calc(100vh-110px)] min-h-[540px] flex flex-col gap-3">
      {/* Header & Summary */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral" size="sm">
            Total Nodes: <span className="font-mono ml-1">{summary?.total_nodes ?? 0}</span>
          </Badge>
          <Badge tone="info" size="sm">
            Gateways: <span className="font-mono ml-1">{summary?.gateways ?? 0}</span>
          </Badge>
          <Badge tone="success" size="sm">
            Links Up: <span className="font-mono ml-1">{summary?.links_up ?? 0}</span>
          </Badge>
          <Badge tone="warning" size="sm">
            Degraded: <span className="font-mono ml-1">{summary?.links_degraded ?? 0}</span>
          </Badge>
          <Badge tone="danger" size="sm">
            Down: <span className="font-mono ml-1">{summary?.links_down ?? 0}</span>
          </Badge>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            label=""
            aria-label="Filter by group"
            value={selectedGroup}
            onValueChange={setSelectedGroup}
            options={groupOptions}
            placeholder="All Groups"
            className="h-[36px] py-0 px-3 min-w-[160px] rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] text-[13px] font-medium box-border"
          />
          <button
            type="button"
            onClick={() => navigate('/topology/logs')}
            className="h-[36px] px-3 box-border inline-flex items-center gap-1.5 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] hover:bg-[#F6F9FC] dark:hover:bg-[#163459] text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC] transition-colors cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-[#635BFF]" />
            Logs
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={() => setEditLayout(v => !v)}
              className={`h-[36px] px-3 box-border inline-flex items-center gap-1.5 rounded-[8px] border text-[13px] font-medium transition-colors cursor-pointer ${
                editLayout
                  ? 'border-[#635BFF] bg-[#635BFF]/15 text-[#635BFF] dark:text-[#A5B4FC]'
                  : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] hover:bg-[#F6F9FC] dark:hover:bg-[#163459] text-[#0A2540] dark:text-[#F6F9FC]'
              }`}
            >
              <Edit3 className="w-3.5 h-3.5" />
              {editLayout ? 'Editing Layout' : 'Edit Layout'}
            </button>
          )}

          {canEdit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleAutoLayout()}
              className="!h-[36px] !px-3 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Auto-Layout
            </Button>
          )}

          {canEdit && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigate('/topology/nodes/new')}
              className="!h-[36px] !px-3 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium"
            >
              <Plus className="w-3.5 h-3.5" />
              Add IP / Gateway
            </Button>
          )}

          {canEdit && (
            <Button
              variant="secondary"
              size="sm"
              disabled={nodes.length < 2}
              onClick={() => navigate('/topology/links/new')}
              className="!h-[36px] !px-3 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium"
            >
              <GitBranch className="w-3.5 h-3.5" />
              Add Link
            </Button>
          )}

          {canActions && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleSyncNow()}
              disabled={syncing}
              className="!h-[36px] !px-3 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Polling...' : 'Sync Now'}
            </Button>
          )}

          <Button
            variant="primary"
            size="sm"
            onClick={() => setWallboard(true)}
            className="!h-[36px] !px-3 !rounded-[8px] inline-flex items-center gap-1.5 text-[13px] font-medium"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Wallboard Mode
          </Button>
        </div>
      </div>

      {canvasView}
    </div>
  )
}
