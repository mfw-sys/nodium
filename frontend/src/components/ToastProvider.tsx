import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import Toast, { type ToastTone } from './arc/toast/toast'

interface ToastItem {
  id: number
  title: string
  description?: string
  tone: ToastTone
  open: boolean
}

interface ToastContextValue {
  showToast: (title: string, tone?: ToastTone, description?: string) => void
}

const ToastCtx = createContext<ToastContextValue>({ showToast: () => {} })

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const idSeq = useRef(0)

  const showToast = useCallback((title: string, tone: ToastTone = 'success', description?: string) => {
    idSeq.current += 1
    const id = idSeq.current
    setToasts(prev => [...prev.filter(t => t.open).slice(-3), { id, title, description, tone, open: true }])
  }, [])

  const handleOpenChange = useCallback((id: number, open: boolean) => {
    if (!open) {
      setToasts(prev => prev.map(t => (t.id === id ? { ...t, open: false } : t)))
      window.setTimeout(() => {
        setToasts(prev => prev.filter(t => t.id !== id))
      }, 350)
    }
  }, [])

  return (
    <ToastCtx.Provider value={{ showToast }}>
      {children}
      <div className="fixed bottom-6 right-6 z-[200] flex flex-col gap-2.5 items-end pointer-events-none max-w-[calc(100vw-3rem)]">
        {toasts.map(t => (
          <div key={t.id} className="pointer-events-auto w-full sm:w-auto">
            <Toast
              title={t.title}
              description={t.description}
              tone={t.tone}
              open={t.open}
              onOpenChange={(open) => handleOpenChange(t.id, open)}
              duration={4500}
            />
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

export const useToast = () => useContext(ToastCtx)
