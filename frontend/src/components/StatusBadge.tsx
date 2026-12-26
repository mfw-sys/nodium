import { Badge, type BadgeTone } from './arc/badge/badge'

interface StatusBadgeProps {
  status: 'UP' | 'WARN' | 'DOWN' | 'UNKNOWN'
  className?: string
}

const statusToneMap: Record<StatusBadgeProps['status'], { tone: BadgeTone; label: string }> = {
  UP: { tone: 'success', label: 'UP' },
  WARN: { tone: 'warning', label: 'WARN' },
  DOWN: { tone: 'danger', label: 'DOWN' },
  UNKNOWN: { tone: 'neutral', label: 'UNKNOWN' },
}

export function StatusBadge({ status, className }: StatusBadgeProps) {
  const cfg = statusToneMap[status] ?? statusToneMap.UNKNOWN
  return (
    <Badge tone={cfg.tone} size="sm" dot pill outline className={className}>
      {cfg.label}
    </Badge>
  )
}
