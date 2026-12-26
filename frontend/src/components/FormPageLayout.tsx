import type { FormEvent, ReactNode } from 'react'
import { Save } from 'lucide-react'
import { Button } from './arc'

export interface FormPageLayoutProps {
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void
  onCancel: () => void
  cancelLabel?: string
  saveLabel?: string
  saving?: boolean
  saveDisabled?: boolean
  error?: string | null
  maxWidth?: 'md' | 'lg' | 'xl' | 'full'
  children: ReactNode
  footerExtra?: ReactNode
  hideSubmitButton?: boolean
}

const MAX_WIDTH_CLASS: Record<NonNullable<FormPageLayoutProps['maxWidth']>, string> = {
  md: 'max-w-3xl',
  lg: 'max-w-5xl',
  xl: 'max-w-6xl',
  full: 'max-w-none',
}

export function FormPageLayout({
  onSubmit,
  onCancel,
  cancelLabel = 'Cancel',
  saveLabel = 'Save',
  saving = false,
  saveDisabled = false,
  error,
  maxWidth = 'full',
  children,
  footerExtra,
  hideSubmitButton = false,
}: FormPageLayoutProps) {
  const content = (
    <div className={`w-full ${MAX_WIDTH_CLASS[maxWidth]} space-y-5`}>
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#DF1B41]/30 bg-[#DF1B41]/8 px-4 py-3 text-sm text-[#DF1B41] dark:text-[#FF6B86]"
        >
          {error}
        </div>
      )}

      <div className="rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-5 md:p-6 shadow-xs space-y-6">
        {children}

        <div className="pt-4 border-t border-[#E3E8EE] dark:border-[#1D3B5E] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">{footerExtra}</div>
          <div className="flex items-center gap-3 ml-auto">
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={onCancel}
            >
              {cancelLabel}
            </Button>
            {!hideSubmitButton && (
              <Button
                type={onSubmit ? 'submit' : 'button'}
                variant="primary"
                loading={saving}
                disabled={saveDisabled || saving}
              >
                <Save className="w-4 h-4 mr-1.5" />
                {saveLabel}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )

  if (onSubmit) {
    return (
      <form onSubmit={onSubmit} noValidate>
        {content}
      </form>
    )
  }

  return content
}
