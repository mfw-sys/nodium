import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cpu,
  Fan,
  MinusCircle,
  RefreshCw,
  Thermometer,
  XCircle,
  Zap,
} from 'lucide-react'
import { Badge, Button } from './arc'
import { Gauge, type GaugeTone } from './ui/Gauge'
import { getDeviceTelemetry } from '../api'
import { subscribeSseEvent } from '../useSSE'
import type { HardwareSensor } from '../types'

interface HardwareHealthTabProps {
  deviceId: number
  open: boolean
  sensors: HardwareSensor[]
  onSensorsUpdated?: (sensors: HardwareSensor[]) => void
}

function formatClockTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function resolveTempTone(sensor: HardwareSensor): GaugeTone {
  if (sensor.status === 'critical') return 'critical'
  if (sensor.status === 'warning') return 'warning'
  if (sensor.numeric_value != null) {
    if (sensor.numeric_value > 75) return 'critical'
    if (sensor.numeric_value >= 60) return 'warning'
  }
  return 'normal'
}

function resolveFanTone(sensor: HardwareSensor): GaugeTone {
  if (sensor.status === 'critical') return 'critical'
  if (sensor.status === 'warning') return 'warning'
  if (sensor.status === 'absent') return 'neutral'
  return 'normal'
}

function resolveFanMax(rpm: number): number {
  if (rpm <= 6000) return 8000
  if (rpm <= 10000) return 12000
  if (rpm <= 14000) return 15000
  return Math.ceil(rpm / 5000) * 5000
}

function statusPillBadge(status: HardwareSensor['status'], labelOverride?: string) {
  const text = labelOverride ?? status.toUpperCase()
  if (status === 'ok') {
    return (
      <Badge tone="success" size="sm" pill>
        {text}
      </Badge>
    )
  }
  if (status === 'warning') {
    return (
      <Badge tone="warning" size="sm" pill>
        {text}
      </Badge>
    )
  }
  if (status === 'critical') {
    return (
      <Badge tone="danger" size="sm" pill>
        {text}
      </Badge>
    )
  }
  return (
    <Badge tone="neutral" size="sm" pill>
      {text}
    </Badge>
  )
}

export function HardwareHealthTab({
  deviceId,
  open,
  sensors: initialSensors,
  onSensorsUpdated,
}: HardwareHealthTabProps) {
  const [sensors, setSensors] = useState<HardwareSensor[]>(initialSensors)
  const [refreshing, setRefreshing] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date>(() => new Date())

  useEffect(() => {
    setSensors(initialSensors)
  }, [initialSensors])

  const fetchTelemetry = useCallback(
    async (manual = false) => {
      if (manual) setRefreshing(true)
      try {
        const res = await getDeviceTelemetry(deviceId)
        setSensors(res.hardware_sensors)
        setLastUpdated(new Date())
        onSensorsUpdated?.(res.hardware_sensors)
      } catch {
        // Keep existing sensor state on transient fetch errors
      } finally {
        if (manual) setRefreshing(false)
      }
    },
    [deviceId, onSensorsUpdated],
  )

  useEffect(() => {
    if (!open) return
    const handleEvent = (rawData: string) => {
      try {
        const parsed = JSON.parse(rawData) as { device_id?: number }
        if (parsed.device_id === undefined || parsed.device_id === deviceId) {
          void fetchTelemetry(false)
        }
      } catch {
        // ignore malformed SSE payload
      }
    }

    const unsubHw = subscribeSseEvent('hardware_update', handleEvent)
    const unsubSnmp = subscribeSseEvent('snmp_update', handleEvent)
    return () => {
      unsubHw()
      unsubSnmp()
    }
  }, [open, deviceId, fetchTelemetry])

  const { tempSensors, fanSensors, psuSensors } = useMemo(() => {
    const temp: HardwareSensor[] = []
    const fan: HardwareSensor[] = []
    const psu: HardwareSensor[] = []
    for (const s of sensors) {
      if (s.sensor_type === 'temperature') temp.push(s)
      else if (s.sensor_type === 'fan') fan.push(s)
      else if (s.sensor_type === 'psu') psu.push(s)
    }
    return { tempSensors: temp, fanSensors: fan, psuSensors: psu }
  }, [sensors])

  return (
    <div className="space-y-6 pb-2">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36] px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#30B130] opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#30B130]" />
          </span>
          <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
            Hardware Telemetry
          </span>
          <span className="text-xs font-mono text-[#697386] dark:text-[#ADBDCC] tabular-nums">
            Real-time · Updated {formatClockTime(lastUpdated)}
          </span>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => void fetchTelemetry(true)}
          disabled={refreshing}
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing...' : 'Refresh Sensors'}
        </Button>
      </div>

      {sensors.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] py-14 px-6 text-center space-y-2.5">
          <div className="mx-auto w-10 h-10 rounded-full bg-[#F6F9FC] dark:bg-[#112B4A] flex items-center justify-center text-[#697386] dark:text-[#ADBDCC]">
            <Cpu className="w-5 h-5" />
          </div>
          <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
            No Hardware Sensors Detected
          </h3>
          <p className="text-xs text-[#697386] dark:text-[#ADBDCC] max-w-md mx-auto">
            SNMP hardware telemetry (temperature, cooling fans, and power supply units) has not been reported for this device yet.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* 1. Temperature Sensors */}
          {tempSensors.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Thermometer className="w-4 h-4 text-[#635BFF]" />
                  <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Temperature Sensors
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[#EFF3F7] dark:bg-[#112B4A] text-[#425466] dark:text-[#ADBDCC]">
                    {tempSensors.length}
                  </span>
                </div>
                <span className="text-[11px] text-[#697386] dark:text-[#ADBDCC]">
                  Normal &lt; 60°C · Warning 60–75°C · Critical &gt; 75°C
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {tempSensors.map(sensor => {
                  const val = sensor.numeric_value ?? 0
                  const tone = resolveTempTone(sensor)
                  return (
                    <div
                      key={sensor.id}
                      className="rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] p-4 flex flex-col items-center justify-between gap-3 shadow-2xs"
                    >
                      <div className="w-full flex items-start justify-between gap-2">
                        <span
                          className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate"
                          title={sensor.label}
                        >
                          {sensor.label}
                        </span>
                        {statusPillBadge(
                          tone === 'critical'
                            ? 'critical'
                            : tone === 'warning'
                              ? 'warning'
                              : 'ok',
                          tone === 'critical'
                            ? 'CRITICAL'
                            : tone === 'warning'
                              ? 'WARN'
                              : 'NORMAL',
                        )}
                      </div>

                      <Gauge
                        value={val}
                        min={0}
                        max={100}
                        size={116}
                        strokeWidth={10}
                        unit={sensor.unit || '°C'}
                        tone={tone}
                        formatValue={v => v.toFixed(1)}
                      />

                      <div className="w-full flex items-center justify-between text-[11px] text-[#697386] dark:text-[#ADBDCC] pt-2 border-t border-[#EFF3F7] dark:border-[#1D3B5E]">
                        <span className="font-mono truncate">{sensor.sensor_key}</span>
                        <span className="font-mono tabular-nums shrink-0">0–100°C</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* 2. Cooling Fans */}
          {fanSensors.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Fan className="w-4 h-4 text-[#635BFF]" />
                  <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Cooling Fans
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[#EFF3F7] dark:bg-[#112B4A] text-[#425466] dark:text-[#ADBDCC]">
                    {fanSensors.length}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {fanSensors.map(sensor => {
                  const val = sensor.numeric_value ?? 0
                  const maxRpm = resolveFanMax(val)
                  const tone = resolveFanTone(sensor)
                  return (
                    <div
                      key={sensor.id}
                      className="rounded-[10px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0F294A] p-4 flex flex-col items-center justify-between gap-3 shadow-2xs"
                    >
                      <div className="w-full flex items-start justify-between gap-2">
                        <span
                          className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate"
                          title={sensor.label}
                        >
                          {sensor.label}
                        </span>
                        {statusPillBadge(sensor.status, sensor.status === 'ok' ? 'ACTIVE' : undefined)}
                      </div>

                      <Gauge
                        value={val}
                        min={0}
                        max={maxRpm}
                        size={116}
                        strokeWidth={10}
                        unit={sensor.unit || 'RPM'}
                        tone={tone}
                        formatValue={v => Math.round(v).toLocaleString()}
                      />

                      <div className="w-full flex items-center justify-between text-[11px] text-[#697386] dark:text-[#ADBDCC] pt-2 border-t border-[#EFF3F7] dark:border-[#1D3B5E]">
                        <span className="font-mono truncate">{sensor.sensor_key}</span>
                        <span className="font-mono tabular-nums shrink-0">
                          Max {maxRpm.toLocaleString()}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* 3. Power Supply Units (PSU) */}
          {psuSensors.length > 0 && (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-[#635BFF]" />
                  <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                    Power Supply Units (PSU)
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[#EFF3F7] dark:bg-[#112B4A] text-[#425466] dark:text-[#ADBDCC]">
                    {psuSensors.length}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {psuSensors.map(sensor => {
                  const st = sensor.status
                  const isOk = st === 'ok'
                  const isCritical = st === 'critical'
                  const isWarning = st === 'warning'

                  const cardClasses = isOk
                    ? 'border-[#30B130]/35 bg-[#30B130]/5 dark:bg-[#30B130]/10'
                    : isCritical
                      ? 'border-[#DF1B41]/35 bg-[#DF1B41]/5 dark:bg-[#DF1B41]/10'
                      : isWarning
                        ? 'border-[#FFBB00]/45 bg-[#FFBB00]/10 dark:bg-[#FFBB00]/10'
                        : 'border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#081D36]'

                  const iconNode = isOk ? (
                    <CheckCircle2 className="w-6 h-6 text-[#30B130] shrink-0" />
                  ) : isCritical ? (
                    <XCircle className="w-6 h-6 text-[#DF1B41] shrink-0" />
                  ) : isWarning ? (
                    <AlertCircle className="w-6 h-6 text-[#D97706] dark:text-[#FFBB00] shrink-0" />
                  ) : (
                    <MinusCircle className="w-6 h-6 text-[#697386] dark:text-[#ADBDCC] shrink-0" />
                  )

                  return (
                    <div
                      key={sensor.id}
                      className={`rounded-[10px] border p-4 flex items-start justify-between gap-3 transition-colors ${cardClasses}`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="mt-0.5">{iconNode}</div>
                        <div className="min-w-0 space-y-1">
                          <div
                            className="text-sm font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate"
                            title={sensor.label}
                          >
                            {sensor.label}
                          </div>
                          <div className="text-[11px] font-mono text-[#697386] dark:text-[#ADBDCC] truncate">
                            {sensor.sensor_key}
                            {sensor.numeric_value != null &&
                              ` · ${sensor.numeric_value}${sensor.unit ? ` ${sensor.unit}` : ''}`}
                          </div>
                          <div className="inline-flex items-center gap-1 text-[11px] text-[#425466] dark:text-[#ADBDCC]">
                            <Activity className="w-3 h-3 opacity-70" />
                            <span>
                              {isOk
                                ? 'Power output normal'
                                : isCritical
                                  ? 'Power failure detected'
                                  : isWarning
                                    ? 'Power warning / degraded'
                                    : 'Module absent / not present'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0">
                        {isOk ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#30B130] text-white">
                            OK
                          </span>
                        ) : (
                          statusPillBadge(st)
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
