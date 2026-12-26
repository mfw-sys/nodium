import { useMemo } from 'react'
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react'

export interface PaginationProps {
  page: number
  totalPages: number
  onPageChange: (page: number) => void
  siblingCount?: number
  className?: string
}

type PageToken = number | 'ellipsis-left' | 'ellipsis-right'

function buildPageRange(currentPage: number, totalPages: number, siblingCount: number): PageToken[] {
  if (totalPages <= 1) return [1]

  const totalNumbers = siblingCount * 2 + 5
  if (totalPages <= totalNumbers) {
    return Array.from({ length: totalPages }, (_, i) => i + 1)
  }

  const leftSibling = Math.max(currentPage - siblingCount, 1)
  const rightSibling = Math.min(currentPage + siblingCount, totalPages)

  const showLeftDots = leftSibling > 2
  const showRightDots = rightSibling < totalPages - 1

  const tokens: PageToken[] = [1]

  if (showLeftDots) {
    tokens.push('ellipsis-left')
  } else {
    for (let p = 2; p < leftSibling; p += 1) {
      tokens.push(p)
    }
  }

  for (let p = Math.max(2, leftSibling); p <= Math.min(totalPages - 1, rightSibling); p += 1) {
    tokens.push(p)
  }

  if (showRightDots) {
    tokens.push('ellipsis-right')
  } else {
    for (let p = rightSibling + 1; p < totalPages; p += 1) {
      tokens.push(p)
    }
  }

  tokens.push(totalPages)
  return tokens
}

export function Pagination({
  page,
  totalPages,
  onPageChange,
  siblingCount = 1,
  className = '',
}: PaginationProps) {
  const safeTotal = Math.max(1, totalPages)
  const safePage = Math.min(Math.max(1, page), safeTotal)

  const tokens = useMemo(
    () => buildPageRange(safePage, safeTotal, siblingCount),
    [safePage, safeTotal, siblingCount],
  )

  const baseBtn =
    'inline-flex items-center justify-center min-w-[32px] h-8 px-2 rounded-[6px] text-xs font-medium border transition-colors tabular-nums select-none'
  const inactiveBtn =
    'bg-white dark:bg-[#0A2540] border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] hover:bg-[#F6F9FC] dark:hover:bg-[#112B4A] cursor-pointer'
  const activeBtn =
    'bg-[#635BFF] border-[#635BFF] text-white font-semibold shadow-sm cursor-default'
  const disabledBtn =
    'bg-[#F6F9FC] dark:bg-[#061424] border-[#E3E8EE] dark:border-[#1D3B5E] text-[#697386] dark:text-[#7B8DA3] cursor-not-allowed opacity-60'

  return (
    <nav aria-label="Pagination" className={`inline-flex items-center gap-1 ${className}`}>
      <button
        type="button"
        onClick={() => onPageChange(safePage - 1)}
        disabled={safePage <= 1}
        aria-label="Previous page"
        className={`${baseBtn} ${safePage <= 1 ? disabledBtn : inactiveBtn}`}
      >
        <ChevronLeft className="w-3.5 h-3.5" />
        <span className="hidden sm:inline ml-0.5">Prev</span>
      </button>

      {tokens.map(token => {
        if (token === 'ellipsis-left' || token === 'ellipsis-right') {
          return (
            <span
              key={token}
              aria-hidden="true"
              className="inline-flex items-center justify-center w-7 h-8 text-[#9CA3AF] dark:text-[#6B7280]"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </span>
          )
        }

        const isActive = token === safePage
        return (
          <button
            key={token}
            type="button"
            onClick={() => {
              if (!isActive) onPageChange(token)
            }}
            aria-current={isActive ? 'page' : undefined}
            aria-label={`Page ${token}`}
            className={`${baseBtn} ${isActive ? activeBtn : inactiveBtn}`}
          >
            {token}
          </button>
        )
      })}

      <button
        type="button"
        onClick={() => onPageChange(safePage + 1)}
        disabled={safePage >= safeTotal}
        aria-label="Next page"
        className={`${baseBtn} ${safePage >= safeTotal ? disabledBtn : inactiveBtn}`}
      >
        <span className="hidden sm:inline mr-0.5">Next</span>
        <ChevronRight className="w-3.5 h-3.5" />
      </button>
    </nav>
  )
}
