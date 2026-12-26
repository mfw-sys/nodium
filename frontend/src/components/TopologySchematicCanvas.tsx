import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react'
import type { TopologySchematicLink, TopologySchematicNode, TopologyState } from '../types'

interface TopologySchematicCanvasProps {
  nodes: TopologySchematicNode[]
  links: TopologySchematicLink[]
  selectedNodeKey: string | null
  selectedLinkKey: string | null
  editLayout?: boolean
  dark?: boolean
  fitTrigger?: number
  onSelectNode?: (node: TopologySchematicNode | null) => void
  onSelectLink?: (link: TopologySchematicLink | null) => void
  onSavePositions?: (positions: { node_key: string; pos_x: number; pos_y: number }[]) => void
}

const STATE_COLOR: Record<TopologyState, string> = {
  up: '#30B130',
  degraded: '#FFBB00',
  down: '#DF1B41',
  unknown: '#697386',
}

function snap20(v: number): number {
  return Math.round(v / 20) * 20
}

export function TopologySchematicCanvas({
  nodes,
  links,
  selectedNodeKey,
  selectedLinkKey,
  editLayout = false,
  dark = false,
  fitTrigger = 0,
  onSelectNode,
  onSelectLink,
  onSavePositions,
}: TopologySchematicCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [pan, setPan] = useState({ x: 40, y: 40 })
  const [zoom, setZoom] = useState(1)
  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>({})
  const draggingNodeRef = useRef<{
    key: string
    startMouseX: number
    startMouseY: number
    origX: number
    origY: number
    moved: boolean
  } | null>(null)
  const panningRef = useRef<{
    startMouseX: number
    startMouseY: number
    origPanX: number
    origPanY: number
    moved: boolean
  } | null>(null)

  const nodePos = useCallback(
    (n: TopologySchematicNode) => {
      const override = dragPositions[n.node_key]
      return override ?? { x: n.pos_x, y: n.pos_y }
    },
    [dragPositions],
  )

  const nodeMap = useMemo(() => {
    const m = new Map<string, TopologySchematicNode>()
    for (const n of nodes) m.set(n.node_key, n)
    return m
  }, [nodes])

  // Path highlighter: when a node or link is selected, highlight connected branch
  const { highlightedNodes, highlightedLinks } = useMemo(() => {
    const hNodes = new Set<string>()
    const hLinks = new Set<string>()
    if (selectedNodeKey) {
      hNodes.add(selectedNodeKey)
      for (const l of links) {
        if (l.source_key === selectedNodeKey || l.target_key === selectedNodeKey) {
          hLinks.add(l.link_key)
          hNodes.add(l.source_key)
          hNodes.add(l.target_key)
        }
      }
    } else if (selectedLinkKey) {
      for (const l of links) {
        if (l.link_key === selectedLinkKey) {
          hLinks.add(l.link_key)
          hNodes.add(l.source_key)
          hNodes.add(l.target_key)
        }
      }
    }
    return { highlightedNodes: hNodes, highlightedLinks: hLinks }
  }, [selectedNodeKey, selectedLinkKey, links])

  const hasHighlight = highlightedNodes.size > 0 || highlightedLinks.size > 0

  const fitToScreen = useCallback(() => {
    const el = containerRef.current
    if (!el || nodes.length === 0) return
    const w = el.clientWidth || 900
    const h = el.clientHeight || 560
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of nodes) {
      const p = nodePos(n)
      minX = Math.min(minX, p.x - 120)
      maxX = Math.max(maxX, p.x + 120)
      minY = Math.min(minY, p.y - 60)
      maxY = Math.max(maxY, p.y + 60)
    }
    const spanX = Math.max(240, maxX - minX)
    const spanY = Math.max(180, maxY - minY)
    const nextZoom = Math.max(0.35, Math.min(1.25, Math.min((w - 80) / spanX, (h - 80) / spanY)))
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    setZoom(nextZoom)
    setPan({
      x: w / 2 - cx * nextZoom,
      y: h / 2 - cy * nextZoom,
    })
  }, [nodes, nodePos])

  useEffect(() => {
    if (nodes.length > 0) {
      fitToScreen()
    }
  }, [fitTrigger]) // eslint-disable-line react-hooks/exhaustive-deps

  const didInitFitRef = useRef(false)
  useEffect(() => {
    if (!didInitFitRef.current && nodes.length > 0) {
      didInitFitRef.current = true
      fitToScreen()
    }
  }, [nodes.length, fitToScreen])

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const el = containerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const factor = e.deltaY < 0 ? 1.12 : 0.89
    const nextZoom = Math.max(0.3, Math.min(2.2, zoom * factor))
    const scaleRatio = nextZoom / zoom
    setZoom(nextZoom)
    setPan(prev => ({
      x: mx - (mx - prev.x) * scaleRatio,
      y: my - (my - prev.y) * scaleRatio,
    }))
  }

  const handlePointerDownCanvas = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    panningRef.current = {
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
      moved: false,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingNodeRef.current) {
      const d = draggingNodeRef.current
      const dx = (e.clientX - d.startMouseX) / zoom
      const dy = (e.clientY - d.startMouseY) / zoom
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true
      const nx = snap20(d.origX + dx)
      const ny = snap20(d.origY + dy)
      setDragPositions(prev => ({ ...prev, [d.key]: { x: nx, y: ny } }))
      return
    }
    if (panningRef.current) {
      const p = panningRef.current
      const dx = e.clientX - p.startMouseX
      const dy = e.clientY - p.startMouseY
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) p.moved = true
      setPan({ x: p.origPanX + dx, y: p.origPanY + dy })
    }
  }

  const handlePointerUp = () => {
    if (draggingNodeRef.current) {
      const d = draggingNodeRef.current
      draggingNodeRef.current = null
      if (d.moved && onSavePositions) {
        const finalPos = dragPositions[d.key]
        if (finalPos) {
          onSavePositions([{ node_key: d.key, pos_x: finalPos.x, pos_y: finalPos.y }])
        }
      }
    }
    if (panningRef.current) {
      const p = panningRef.current
      panningRef.current = null
      if (!p.moved) {
        onSelectNode?.(null)
        onSelectLink?.(null)
      }
    }
  }

  const bgGridColor = dark ? '#162F4D' : '#E3E8EE'
  const canvasBg = dark ? '#061424' : '#F6F9FC'
  const cardBg = dark ? '#0A2540' : '#FFFFFF'
  const gwCardBg = dark ? '#0F294A' : '#F8FAFF'
  const cardBorder = dark ? '#1D3B5E' : '#E3E8EE'
  const titleColor = dark ? '#F6F9FC' : '#0A2540'
  const subColor = dark ? '#ADBDCC' : '#697386'

  return (
    <div
      ref={containerRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDownCanvas}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerUp}
      className="relative w-full h-full overflow-hidden select-none touch-none"
      style={{ backgroundColor: canvasBg, cursor: panningRef.current ? 'grabbing' : 'grab' }}
    >
      {/* Subtle 20px Schematic Grid */}
      <svg className="absolute inset-0 w-full h-full pointer-events-none">
        <defs>
          <pattern
            id="topo-grid-20"
            width={20 * zoom}
            height={20 * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x % (20 * zoom)}
            y={pan.y % (20 * zoom)}
          >
            <circle cx={1} cy={1} r={1} fill={bgGridColor} />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#topo-grid-20)" />
      </svg>

      {/* Main SVG Graph */}
      <svg className="w-full h-full">
        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Links */}
          {links.map(link => {
            const src = nodeMap.get(link.source_key)
            const dst = nodeMap.get(link.target_key)
            if (!src || !dst) return null
            const p1 = nodePos(src)
            const p2 = nodePos(dst)
            const mx = (p1.x + p2.x) / 2
            const my = (p1.y + p2.y) / 2
            const dx = p2.x - p1.x
            const dy = p2.y - p1.y
            const len = Math.hypot(dx, dy) || 1
            const nx = -dy / len
            const ny = dx / len
            const curve = link.curve_offset || (link.kind === 'custom' ? 24 : 0)
            const cx = mx + nx * curve
            const cy = my + ny * curve
            const dAttr = `M ${p1.x} ${p1.y} Q ${cx} ${cy} ${p2.x} ${p2.y}`
            const color = STATE_COLOR[link.line_state] ?? STATE_COLOR.unknown
            const isSelected = selectedLinkKey === link.link_key
            const isHighlighted = !hasHighlight || highlightedLinks.has(link.link_key)
            const isDown = link.line_state === 'down'

            return (
              <g
                key={link.link_key}
                style={{ opacity: isHighlighted ? 1 : 0.2, transition: 'opacity 180ms ease' }}
                className="cursor-pointer"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => {
                  e.stopPropagation()
                  onSelectNode?.(null)
                  onSelectLink?.(link)
                }}
              >
                {/* Invisible wide hit-area */}
                <path d={dAttr} fill="none" stroke="transparent" strokeWidth={16} />
                <path
                  d={dAttr}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSelected ? 4 : link.link_role === 'backup' ? 2 : 2.5}
                  strokeDasharray={isDown ? '7 5' : link.link_role === 'backup' ? '4 4' : undefined}
                  strokeLinecap="round"
                >
                  {isDown && (
                    <animate
                      attributeName="stroke-dashoffset"
                      values="24;0"
                      dur="1.1s"
                      repeatCount="indefinite"
                    />
                  )}
                </path>
              </g>
            )
          })}

          {/* Nodes */}
          {nodes.map(node => {
            const p = nodePos(node)
            const isGateway = node.kind === 'gateway' || node.is_gateway === true
            const w = isGateway ? 210 : 196
            const h = isGateway ? 72 : 64
            const color = STATE_COLOR[node.status] ?? STATE_COLOR.unknown
            const isSelected = selectedNodeKey === node.node_key
            const isHighlighted = !hasHighlight || highlightedNodes.has(node.node_key)

            return (
              <g
                key={node.node_key}
                transform={`translate(${p.x - w / 2}, ${p.y - h / 2})`}
                style={{
                  opacity: isHighlighted ? 1 : 0.25,
                  transition: 'opacity 180ms ease',
                  cursor: editLayout ? 'move' : 'pointer',
                }}
                onPointerDown={e => {
                  e.stopPropagation()
                  if (editLayout) {
                    draggingNodeRef.current = {
                      key: node.node_key,
                      startMouseX: e.clientX,
                      startMouseY: e.clientY,
                      origX: p.x,
                      origY: p.y,
                      moved: false,
                    }
                  }
                }}
                onClick={e => {
                  e.stopPropagation()
                  onSelectLink?.(null)
                  onSelectNode?.(node)
                }}
              >
                <rect
                  width={w}
                  height={h}
                  rx={10}
                  ry={10}
                  fill={isGateway ? gwCardBg : cardBg}
                  stroke={isSelected ? '#635BFF' : isGateway ? '#635BFF' : cardBorder}
                  strokeWidth={isSelected ? 2.5 : isGateway ? 1.75 : 1.25}
                />

                {/* Left status accent bar */}
                <rect x={0} y={8} width={4} height={h - 16} rx={2} fill={color} />

                {/* Status Ring */}
                <circle
                  cx={18}
                  cy={isGateway ? 24 : 21}
                  r={5.5}
                  fill={color}
                  stroke={isGateway ? gwCardBg : cardBg}
                  strokeWidth={2}
                />

                {/* Node Label */}
                <text
                  x={30}
                  y={isGateway ? 28 : 25}
                  fill={titleColor}
                  fontSize={12.5}
                  fontWeight={700}
                  fontFamily="Inter, sans-serif"
                >
                  {node.label.length > (isGateway ? 15 : 19)
                    ? `${node.label.slice(0, isGateway ? 14 : 18)}…`
                    : node.label}
                </text>

                {/* GATEWAY Badge */}
                {isGateway && (
                  <g transform={`translate(${w - 64}, 13)`}>
                    <rect width={54} height={17} rx={4} fill="rgba(99, 91, 255, 0.14)" />
                    <text
                      x={27}
                      y={12}
                      textAnchor="middle"
                      fill="#635BFF"
                      fontSize={9}
                      fontWeight={700}
                      fontFamily="Inter, sans-serif"
                    >
                      GATEWAY
                    </text>
                  </g>
                )}

                {/* IP Address (Fira Code) + Latency */}
                <text
                  x={14}
                  y={h - 14}
                  fill={subColor}
                  fontSize={11}
                  fontFamily="'Fira Code', monospace"
                >
                  {node.ip_address}
                </text>

                <text
                  x={w - 12}
                  y={h - 14}
                  textAnchor="end"
                  fill={node.status === 'down' ? '#DF1B41' : color}
                  fontSize={10.5}
                  fontWeight={600}
                  fontFamily="'Fira Code', monospace"
                >
                  {node.status === 'down'
                    ? 'DOWN'
                    : node.latency_ms != null
                      ? `${node.latency_ms.toFixed(1)}ms`
                      : node.status.toUpperCase()}
                </text>
              </g>
            )
          })}
        </g>
      </svg>

      {/* Bottom-Right Zoom & Fit Controls */}
      <div
        className="absolute bottom-4 right-4 flex items-center gap-1.5 rounded-[10px] border p-1 shadow-sm"
        style={{
          backgroundColor: cardBg,
          borderColor: cardBorder,
        }}
        onPointerDown={e => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={() => setZoom(z => Math.min(2.2, z * 1.15))}
          title="Zoom in"
          className="w-8 h-8 inline-flex items-center justify-center rounded-[7px] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] transition-colors cursor-pointer"
          style={{ color: titleColor }}
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => setZoom(z => Math.max(0.3, z * 0.87))}
          title="Zoom out"
          className="w-8 h-8 inline-flex items-center justify-center rounded-[7px] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] transition-colors cursor-pointer"
          style={{ color: titleColor }}
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={fitToScreen}
          title="Fit to screen"
          className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-[7px] text-xs font-semibold hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] transition-colors cursor-pointer"
          style={{ color: titleColor }}
        >
          <Maximize2 className="w-3.5 h-3.5" />
          Fit
        </button>
      </div>
    </div>
  )
}
