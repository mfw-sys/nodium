'use client'

import { useEffect, useRef, useState } from 'react'
import { ChevronDown, LogOut, Moon, Settings, Sun } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Badge } from '../badge/badge'
import { useTheme } from '../../../contexts/ThemeContext'

export interface UserMenuProps {
  username: string
  roleName: string
  canViewSettings: boolean
  isSettingsActive?: boolean
  onNavigateSettings: () => void
  onLogout: () => void
}

function getInitials(name: string): string {
  const parts = (name || 'U').trim().split(/[\s._-]+/).filter(Boolean)
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase()
  }
  return (name || 'U').slice(0, 2).toUpperCase()
}

export function UserMenu({
  username,
  roleName,
  canViewSettings,
  isSettingsActive = false,
  onNavigateSettings,
  onLogout,
}: UserMenuProps) {
  const { isDark, setTheme } = useTheme()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const initials = getInitials(username)

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`User menu for ${username}`}
        className="inline-flex items-center gap-2.5 rounded-[8px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] px-2.5 py-1.5 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#635BFF]"
      >
        <div className="relative w-7 h-7 rounded-[6px] bg-[#0A2540] text-white dark:bg-[#635BFF] dark:text-white border border-[#0A2540]/20 dark:border-[#7A73FF]/30 flex items-center justify-center text-[11px] font-heading font-bold shrink-0">
          {initials}
          <span
            aria-hidden
            className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-[#30B130] ring-2 ring-white dark:ring-[#0A2540]"
          />
        </div>

        <div className="hidden sm:flex flex-col items-start text-left leading-tight min-w-0 max-w-[140px]">
          <span className="text-xs font-semibold text-[#0A2540] dark:text-[#F6F9FC] truncate w-full">
            {username}
          </span>
          <span className="text-[10px] text-[#425466] dark:text-[#ADBDCC] truncate w-full">
            {roleName}
          </span>
        </div>

        <ChevronDown
          className={`w-3.5 h-3.5 text-[#697386] dark:text-[#ADBDCC] transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            aria-label="User account menu"
            initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: -4 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute right-0 top-full mt-2 w-64 rounded-[12px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0A2540] shadow-[var(--shadow-level-3)] z-50 overflow-hidden"
          >
            {/* 1. Identity Summary Header */}
            <div className="px-3.5 py-3 bg-[#F6F9FC] dark:bg-[#061424]/70 border-b border-[#E3E8EE] dark:border-[#1D3B5E]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-heading font-bold text-[#0A2540] dark:text-[#F6F9FC] truncate">
                  {username}
                </span>
                <Badge color="teal" size="sm">
                  {roleName}
                </Badge>
              </div>
              <div className="text-[11px] text-[#425466] dark:text-[#ADBDCC] mt-1">
                Authenticated via TOTP
              </div>
            </div>

            <div className="p-1.5 space-y-1">
              {/* 2. Appearance (Light / Dark Mode) */}
              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-[6px]">
                <div className="flex items-center gap-2 text-xs font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                  {isDark ? (
                    <Moon className="w-3.5 h-3.5 text-[#7A73FF]" />
                  ) : (
                    <Sun className="w-3.5 h-3.5 text-[#635BFF]" />
                  )}
                  <span>Appearance</span>
                </div>
                <div
                  role="group"
                  aria-label="Theme mode"
                  className="inline-flex rounded-[6px] border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#061424] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setTheme('light')}
                    className={`px-2 py-0.5 rounded-[4px] text-[11px] font-semibold transition-colors cursor-pointer ${
                      !isDark
                        ? 'bg-[#0A2540] text-white shadow-xs'
                        : 'text-[#ADBDCC] hover:text-white'
                    }`}
                  >
                    Light
                  </button>
                  <button
                    type="button"
                    onClick={() => setTheme('dark')}
                    className={`px-2 py-0.5 rounded-[4px] text-[11px] font-semibold transition-colors cursor-pointer ${
                      isDark
                        ? 'bg-[#635BFF] text-white shadow-xs'
                        : 'text-[#425466] hover:text-[#0A2540]'
                    }`}
                  >
                    Dark
                  </button>
                </div>
              </div>

              {/* 3. Settings (RBAC Guard: settings.view) */}
              {canViewSettings && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onNavigateSettings()
                    setOpen(false)
                  }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[6px] text-xs font-medium transition-colors cursor-pointer ${
                    isSettingsActive
                      ? 'bg-[#635BFF]/[0.08] text-[#635BFF] dark:bg-[#635BFF]/20 dark:text-[#7A73FF] font-semibold'
                      : 'text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A]'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5 shrink-0" />
                  <span>Settings</span>
                </button>
              )}
            </div>

            <div className="border-t border-[#E3E8EE] dark:border-[#1D3B5E] p-1.5">
              {/* 4. Log Out (Destructive) */}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  onLogout()
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[6px] text-xs font-semibold text-[#DF1B41] dark:text-[#FF5C7C] hover:bg-[#DF1B41]/10 transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>Log Out</span>
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
