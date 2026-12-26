import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { Button } from './arc'

export interface BreadcrumbItem {
  label: string
  to?: string
  onClick?: () => void
}

export interface PageHeaderProps {
  breadcrumbs?: BreadcrumbItem[]
  backTo?: string
  backLabel?: string
  onBack?: () => void
  title: string
  subtitle?: ReactNode
  badge?: ReactNode
  actions?: ReactNode
  className?: string
}

export function PageHeader({
  breadcrumbs,
  backTo,
  backLabel = 'Back',
  onBack,
  title,
  subtitle,
  badge,
  actions,
  className = '',
}: PageHeaderProps) {
  const navigate = useNavigate()

  const handleBack = () => {
    if (onBack) {
      onBack()
      return
    }
    if (backTo) {
      navigate(backTo)
      return
    }
    navigate(-1)
  }

  return (
    <header className={`mb-5 space-y-3 ${className}`}>
      {(backTo || onBack || (breadcrumbs && breadcrumbs.length > 0)) && (
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#697386] dark:text-[#ADBDCC]">
          {(backTo || onBack) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleBack}
              className="!h-7 !px-2.5 !text-xs !font-medium !text-[#425466] dark:!text-[#ADBDCC] hover:!text-[#0A2540] dark:hover:!text-white !border !border-[#E3E8EE] dark:!border-[#1D3B5E] !bg-white dark:!bg-[#0D2137]"
            >
              <ArrowLeft className="w-3.5 h-3.5 mr-1" />
              {backLabel}
            </Button>
          )}
          {breadcrumbs && breadcrumbs.length > 0 && (
            <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 min-w-0">
              {breadcrumbs.map((crumb, idx) => {
                const isLast = idx === breadcrumbs.length - 1
                return (
                  <span key={`${crumb.label}-${idx}`} className="inline-flex items-center gap-1.5 min-w-0">
                    {idx > 0 && (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0 text-[#9AA5B4] dark:text-[#5B7088]" />
                    )}
                    {crumb.to && !isLast ? (
                      <Link
                        to={crumb.to}
                        className="truncate hover:text-[#635BFF] dark:hover:text-[#7A73FF] transition-colors font-medium"
                      >
                        {crumb.label}
                      </Link>
                    ) : crumb.onClick && !isLast ? (
                      <button
                        type="button"
                        onClick={crumb.onClick}
                        className="truncate hover:text-[#635BFF] dark:hover:text-[#7A73FF] transition-colors font-medium cursor-pointer"
                      >
                        {crumb.label}
                      </button>
                    ) : (
                      <span
                        className={`truncate ${
                          isLast
                            ? 'text-[#0A2540] dark:text-[#F6F9FC] font-semibold'
                            : 'font-medium'
                        }`}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </span>
                )
              })}
            </nav>
          )}
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl md:text-2xl font-bold tracking-tight text-[#0A2540] dark:text-[#F6F9FC] truncate">
              {title}
            </h1>
            {badge}
          </div>
          {subtitle && (
            <div className="text-xs md:text-sm text-[#697386] dark:text-[#ADBDCC]">
              {subtitle}
            </div>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {actions}
          </div>
        )}
      </div>
    </header>
  )
}
