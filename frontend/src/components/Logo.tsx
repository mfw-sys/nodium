import React from 'react'
import { motion } from 'motion/react'

// ===== KPI CARD =====
interface KpiCardProps {
  title: string
  value: React.ReactNode
  subtitle?: string
  accentColor: string
  iconBg: string
  icon: React.ReactNode
}

export function KpiCard({ title, value, subtitle, accentColor, iconBg, icon }: KpiCardProps) {
  return (
    <motion.div
      className="card p-4 sm:p-6 transition-all duration-200 hover:shadow-[var(--shadow-level-2)]"
      whileHover={{ y: -1, transition: { duration: 0.15 } }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-[0.05em] text-[#697386] dark:text-[#7B8DA3] mb-1.5">
            {title}
          </div>
          <div
            className="font-heading text-3xl font-bold text-[#0A2540] dark:text-[#F6F9FC] tabular-nums leading-tight"
            style={{ letterSpacing: '-0.02em' }}
          >
            {value}
          </div>
          {subtitle && (
            <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-1.5 tabular-nums">{subtitle}</div>
          )}
        </div>
        <div
          className="w-10 h-10 rounded-[8px] flex items-center justify-center shrink-0"
          style={{ backgroundColor: iconBg, color: accentColor }}
        >
          {icon}
        </div>
      </div>
    </motion.div>
  )
}

// ===== GROUP SUMMARY CARD =====
interface GroupSummaryCardProps {
  name: string
  total: number
  up: number
  warn: number
  down: number
  avgMs: number
}

export function GroupSummaryCard({ name, total, up, warn, down, avgMs }: GroupSummaryCardProps) {
  const upPct = total > 0 ? (up / total) * 100 : 0
  const warnPct = total > 0 ? (warn / total) * 100 : 0
  const downPct = total > 0 ? (down / total) * 100 : 0
  const healthPct = total > 0 ? Math.round((up / total) * 100) : 0

  return (
    <motion.div
      className="card p-5 transition-all duration-200 hover:shadow-[var(--shadow-level-2)]"
      whileHover={{ y: -1 }}
      transition={{ duration: 0.15 }}
    >
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="font-heading font-semibold text-sm text-[#0A2540] dark:text-[#F6F9FC] truncate">{name}</div>
        <span className="text-xs font-semibold text-[#30B130] dark:text-[#38C938] tabular-nums">{healthPct}% UP</span>
      </div>
      <div className="flex items-center gap-3 text-xs mb-3 tabular-nums">
        <span className="font-semibold text-[#30B130] dark:text-[#38C938]">{up} UP</span>
        <span className="font-medium text-[#9A6B00] dark:text-[#FFBB00]">{warn} WARN</span>
        <span className="font-medium text-[#DF1B41] dark:text-[#F2385A]">{down} DOWN</span>
        <span className="ml-auto text-[#697386] dark:text-[#7B8DA3]">{total} total</span>
      </div>
      {/* Health progress bar */}
      <div className="flex h-2 rounded-full overflow-hidden gap-0.5 bg-[#E3E8EE] dark:bg-[#112B4A]">
        {upPct > 0 && <div style={{ width: `${upPct}%`, background: 'var(--color-success)' }} />}
        {warnPct > 0 && <div style={{ width: `${warnPct}%`, background: 'var(--color-warning)' }} />}
        {downPct > 0 && <div style={{ width: `${downPct}%`, background: 'var(--color-error)' }} />}
      </div>
      <div className="text-xs text-[#425466] dark:text-[#ADBDCC] mt-2.5 tabular-nums">
        Avg latency <span className="font-mono font-semibold text-[#0A2540] dark:text-[#F6F9FC]">{avgMs.toFixed(1)} ms</span>
      </div>
    </motion.div>
  )
}
