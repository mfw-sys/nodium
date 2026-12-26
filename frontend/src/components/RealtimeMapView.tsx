import { useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Layers } from 'lucide-react'
import { useTheme } from '../contexts/ThemeContext'

export interface RealtimeMapDevice {
  id: number
  name: string
  ip_address?: string | null
  group_id: number
  group_path: string
  latitude: number
  longitude: number
  status: string
  latency_ms: number
  packet_loss_pct: number
  is_active: boolean
  last_checked_at: string | null
}

export type MapLayerMode = 'map' | 'satellite'

interface RealtimeMapViewProps {
  mode: 'internal' | 'public'
  devices: RealtimeMapDevice[]
  canViewDeviceDetail?: boolean
  onViewDetail?: (deviceId: number) => void
  timezone?: string
  timeFormat?: string
  fitTrigger?: number
  resizeTrigger?: number
  focusDeviceId?: number | null
  onFocusHandled?: () => void
  layerMode?: MapLayerMode
  onLayerModeChange?: (mode: MapLayerMode) => void
  hideLayerSwitcher?: boolean
  className?: string
}

const DEFAULT_CENTER: [number, number] = [-7.15, 110.14]
const DEFAULT_ZOOM = 8

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatMapTimestamp(
  iso: string | null | undefined,
  timezone: string,
  timeFormat: string,
): string {
  if (!iso) return '-'
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return '-'
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone || 'Asia/Jakarta',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: timeFormat === '12h',
    }).format(dt)
  } catch {
    return dt.toISOString()
  }
}

function getMarkerState(device: RealtimeMapDevice): 'up' | 'down' | 'paused' {
  if (!device.is_active || device.status === 'PAUSED') return 'paused'
  if (device.status === 'DOWN') return 'down'
  return 'up'
}

function createMarkerIcon(state: 'up' | 'down' | 'paused'): L.DivIcon {
  const pulseHtml = state === 'down' ? '<span class="pinger-map-pulse-ring"></span>' : ''
  return L.divIcon({
    className: '',
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    popupAnchor: [0, -12],
    html: `<div class="pinger-map-marker-wrap">${pulseHtml}<span class="pinger-map-dot pinger-map-dot--${state}"></span></div>`,
  })
}

function buildPopupHtml(
  device: RealtimeMapDevice,
  mode: 'internal' | 'public',
  canViewDetail: boolean,
  timezone: string,
  timeFormat: string,
): string {
  const state = getMarkerState(device)
  const statusLabel =
    state === 'paused' ? 'Paused' : device.status === 'WARN' ? 'WARN' : state === 'down' ? 'DOWN' : 'UP'
  const badgeStyle =
    state === 'down'
      ? 'background:#FEF2F2;color:#DF1B41;border:1px solid #FECACA;'
      : state === 'paused'
        ? 'background:#F3F4F6;color:#6B7280;border:1px solid #E5E7EB;'
        : device.status === 'WARN'
          ? 'background:#FFFBEB;color:#D97706;border:1px solid #FDE68A;'
          : 'background:#F0FDFA;color:#30B130;border:1px solid #99F6E4;'

  const ipRow = device.ip_address
    ? `<div style="display:flex;justify-content:space-between;gap:12px;"><span style="opacity:0.7;">IP Address</span><span style="font-family:monospace;font-weight:600;">${escapeHtml(device.ip_address)}</span></div>`
    : ''

  const detailBtn =
    mode === 'internal' && canViewDetail
      ? `<button type="button" data-view-detail-id="${device.id}" style="margin-top:10px;width:100%;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:6px 10px;border-radius:8px;border:none;background:#635BFF;color:#0A2540;font-size:12px;font-weight:600;cursor:pointer;">View Detail</button>`
      : ''

  return `
    <div style="padding:12px 14px;min-width:228px;font-size:12px;line-height:1.45;">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:6px;">
        <div style="min-width:0;">
          <div style="font-weight:700;font-size:13px;word-break:break-word;">${escapeHtml(device.name)}</div>
          <div style="font-size:11px;opacity:0.7;word-break:break-word;">${escapeHtml(device.group_path || 'root')}</div>
        </div>
        <span style="flex-shrink:0;padding:2px 8px;border-radius:9999px;font-size:10px;font-weight:700;${badgeStyle}">${statusLabel}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px solid rgba(156,163,175,0.22);font-variant-numeric:tabular-nums;">
        ${ipRow}
        <div style="display:flex;justify-content:space-between;gap:12px;">
          <span style="opacity:0.7;">Latency</span>
          <span style="font-weight:600;">${device.is_active ? `${device.latency_ms.toFixed(1)} ms` : '-'}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;">
          <span style="opacity:0.7;">Packet Loss</span>
          <span style="font-weight:600;">${device.is_active ? `${device.packet_loss_pct.toFixed(1)}%` : '-'}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:12px;">
          <span style="opacity:0.7;">Last Checked</span>
          <span style="font-weight:500;">${escapeHtml(formatMapTimestamp(device.last_checked_at, timezone, timeFormat))}</span>
        </div>
      </div>
      ${detailBtn}
    </div>
  `
}

export default function RealtimeMapView({
  mode,
  devices,
  canViewDeviceDetail = false,
  onViewDetail,
  timezone = 'Asia/Jakarta',
  timeFormat = '24h',
  fitTrigger = 0,
  resizeTrigger = 0,
  focusDeviceId = null,
  onFocusHandled,
  layerMode: controlledLayerMode,
  onLayerModeChange,
  hideLayerSwitcher = false,
  className = '',
}: RealtimeMapViewProps) {
  const { isDark } = useTheme()
  const [internalLayerMode, setInternalLayerMode] = useState<MapLayerMode>('map')
  const layerMode = controlledLayerMode ?? internalLayerMode
  const setLayerMode = (next: MapLayerMode) => {
    setInternalLayerMode(next)
    onLayerModeChange?.(next)
  }

  const containerRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const tileLayerRef = useRef<L.TileLayer | null>(null)
  const markersRef = useRef<Map<number, L.Marker>>(new Map())
  const hasInitialFitRef = useRef(false)
  const lastFitTriggerRef = useRef(fitTrigger)
  const onViewDetailRef = useRef(onViewDetail)
  const onFocusHandledRef = useRef(onFocusHandled)

  useEffect(() => {
    onViewDetailRef.current = onViewDetail
  }, [onViewDetail])

  useEffect(() => {
    onFocusHandledRef.current = onFocusHandled
  }, [onFocusHandled])

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current
    if (!el || mapRef.current) return
    const markers = markersRef.current

    const map = L.map(el, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true,
      attributionControl: true,
    })

    const tile = L.tileLayer('https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
      subdomains: ['0', '1', '2', '3'],
      maxZoom: 20,
      attribution: '&copy; Google Maps',
    }).addTo(map)

    map.on('popupopen', (e: L.PopupEvent) => {
      const popupEl = e.popup.getElement()
      if (!popupEl) return
      const btn = popupEl.querySelector<HTMLButtonElement>('[data-view-detail-id]')
      if (!btn) return
      btn.onclick = () => {
        const idVal = Number(btn.getAttribute('data-view-detail-id'))
        if (Number.isFinite(idVal) && onViewDetailRef.current) {
          onViewDetailRef.current(idVal)
        }
      }
    })

    mapRef.current = map
    tileLayerRef.current = tile

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize()
    })
    resizeObserver.observe(el)

    return () => {
      resizeObserver.disconnect()
      markers.clear()
      map.remove()
      mapRef.current = null
      tileLayerRef.current = null
      hasInitialFitRef.current = false
    }
  }, [])

  // Update Google Maps tile layer URL when switching Map vs Satellite
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (tileLayerRef.current) {
      map.removeLayer(tileLayerRef.current)
    }
    const lyrs = layerMode === 'satellite' ? 'y' : 'm'
    tileLayerRef.current = L.tileLayer(
      `https://mt{s}.google.com/vt/lyrs=${lyrs}&x={x}&y={y}&z={z}`,
      {
        subdomains: ['0', '1', '2', '3'],
        maxZoom: 20,
        attribution: '&copy; Google Maps',
      },
    ).addTo(map)
  }, [layerMode])

  // Force Leaflet invalidateSize when fullscreen / overlay triggers resize
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const raf = window.requestAnimationFrame(() => {
      map.invalidateSize()
    })
    const timer = window.setTimeout(() => {
      map.invalidateSize()
    }, 140)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [resizeTrigger])

  // Sync markers in-place without resetting user zoom/pan
  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const existing = markersRef.current
    const activeIds = new Set<number>()

    for (const dev of devices) {
      activeIds.add(dev.id)
      const state = getMarkerState(dev)
      const zOffset = state === 'down' ? 1000 : state === 'up' ? 100 : 0
      const popupHtml = buildPopupHtml(dev, mode, canViewDeviceDetail, timezone, timeFormat)

      const marker = existing.get(dev.id)
      if (marker) {
        marker.setLatLng([dev.latitude, dev.longitude])
        marker.setIcon(createMarkerIcon(state))
        marker.setZIndexOffset(zOffset)
        const popup = marker.getPopup()
        if (popup) {
          popup.setContent(popupHtml)
        } else {
          marker.bindPopup(popupHtml, { className: 'pinger-map-popup', maxWidth: 280 })
        }
      } else {
        const newMarker = L.marker([dev.latitude, dev.longitude], {
          icon: createMarkerIcon(state),
          zIndexOffset: zOffset,
        })
          .bindPopup(popupHtml, { className: 'pinger-map-popup', maxWidth: 280 })
          .addTo(map)
        existing.set(dev.id, newMarker)
      }
    }

    for (const [id, marker] of existing.entries()) {
      if (!activeIds.has(id)) {
        map.removeLayer(marker)
        existing.delete(id)
      }
    }

    const triggerChanged = fitTrigger !== lastFitTriggerRef.current
    if (triggerChanged) {
      lastFitTriggerRef.current = fitTrigger
    }

    if (focusDeviceId != null) {
      const targetMarker = existing.get(focusDeviceId)
      const targetDevice = devices.find(d => d.id === focusDeviceId)
      if (targetMarker && targetDevice) {
        hasInitialFitRef.current = true
        map.setView([targetDevice.latitude, targetDevice.longitude], 16, { animate: true })
        targetMarker.openPopup()
        onFocusHandledRef.current?.()
      }
      return
    }

    if (devices.length > 0 && (!hasInitialFitRef.current || triggerChanged)) {
      hasInitialFitRef.current = true
      const bounds = L.latLngBounds(devices.map(d => [d.latitude, d.longitude] as [number, number]))
      if (devices.length === 1) {
        map.setView(bounds.getCenter(), 14, { animate: true })
      } else {
        map.fitBounds(bounds, { padding: [44, 44], maxZoom: 16, animate: true })
      }
    }
  }, [devices, mode, canViewDeviceDetail, timezone, timeFormat, fitTrigger, focusDeviceId])

  const useDarkTileFilter = isDark && layerMode === 'map'

  return (
    <div
      className={`relative w-full h-full ${useDarkTileFilter ? 'pinger-map-dark-tiles' : ''} ${className}`}
    >
      <div ref={containerRef} className="w-full h-full z-0" />

      {/* Floating Map / Satellite Switcher */}
      {!hideLayerSwitcher && (
        <div className="absolute top-3 right-3 z-[400] inline-flex items-center rounded-lg bg-white/95 dark:bg-[#111827]/95 backdrop-blur border border-[#E3E8EE] dark:border-[#1D3B5E] shadow-md p-0.5 text-xs font-medium">
          <Layers className="w-3.5 h-3.5 text-[#425466] dark:text-[#ADBDCC] ml-2 mr-1.5" />
          <button
            type="button"
            onClick={() => setLayerMode('map')}
            className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
              layerMode === 'map'
                ? 'bg-[#635BFF] text-white font-semibold'
                : 'text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
            }`}
          >
            Map
          </button>
          <button
            type="button"
            onClick={() => setLayerMode('satellite')}
            className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
              layerMode === 'satellite'
                ? 'bg-[#635BFF] text-white font-semibold'
                : 'text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F3F4F6] dark:hover:bg-[#1F2937]'
            }`}
          >
            Satellite
          </button>
        </div>
      )}
    </div>
  )
}
