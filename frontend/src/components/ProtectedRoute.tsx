import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ShieldAlert, ArrowLeft } from 'lucide-react'
import { Button } from './arc'

export function AccessDeniedPage({
  message = 'You do not have permission to access this page.',
}: {
  message?: string
}) {
  const navigate = useNavigate()

  return (
    <div className="min-h-[60vh] flex items-center justify-center px-4 py-12">
      <div className="max-w-md w-full rounded-xl border border-[#E3E8EE] dark:border-[#1D3B5E] bg-white dark:bg-[#0D2137] p-6 md:p-8 text-center space-y-4 shadow-xs">
        <div className="mx-auto w-12 h-12 rounded-full bg-[#DF1B41]/10 text-[#DF1B41] flex items-center justify-center">
          <ShieldAlert className="w-6 h-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-lg font-bold text-[#0A2540] dark:text-[#F6F9FC]">
            Access Denied
          </h1>
          <p className="text-sm text-[#697386] dark:text-[#ADBDCC]">
            {message}
          </p>
        </div>
        <div className="pt-2 flex items-center justify-center gap-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => navigate('/dashboard', { replace: true })}
          >
            <ArrowLeft className="w-4 h-4 mr-1.5" />
            Back to Dashboard
          </Button>
        </div>
      </div>
    </div>
  )
}

export function ProtectedRoute({
  allowed,
  message,
  children,
}: {
  allowed: boolean
  message?: string
  children: ReactNode
}) {
  if (!allowed) {
    return <AccessDeniedPage message={message} />
  }
  return <>{children}</>
}
