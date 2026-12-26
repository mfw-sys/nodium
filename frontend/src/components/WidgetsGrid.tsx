import WidgetCard from './WidgetCard'
import type { WidgetResolvedData, WidgetTimeRange, WidgetWidthSpan } from '../types'

interface WidgetsGridProps {
  items: WidgetResolvedData[]
  dark?: boolean
  readOnly?: boolean
  canManage?: boolean
  reorderMode?: boolean
  onChangeTimeRange?: (widgetId: number, range: WidgetTimeRange) => void
  onEdit?: (widgetId: number) => void
  onDuplicate?: (widgetId: number) => void
  onDelete?: (widgetId: number) => void
  onMove?: (widgetId: number, dir: 'left' | 'right') => void
}

const SPAN_CLASS: Record<WidgetWidthSpan, string> = {
  third: 'lg:col-span-4',
  half: 'lg:col-span-6',
  two_thirds: 'lg:col-span-8',
  full: 'lg:col-span-12',
}

export default function WidgetsGrid({
  items,
  dark = false,
  readOnly = false,
  canManage = false,
  reorderMode = false,
  onChangeTimeRange,
  onEdit,
  onDuplicate,
  onDelete,
  onMove,
}: WidgetsGridProps) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {items.map((item, idx) => (
        <div
          key={item.widget_id}
          className={`min-w-0 ${SPAN_CLASS[item.width_span] ?? 'lg:col-span-6'}`}
        >
          <WidgetCard
            data={item}
            dark={dark}
            readOnly={readOnly}
            canManage={canManage}
            reorderMode={reorderMode}
            isFirst={idx === 0}
            isLast={idx === items.length - 1}
            onChangeTimeRange={onChangeTimeRange}
            onEdit={onEdit}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
            onMove={onMove}
          />
        </div>
      ))}
    </div>
  )
}
