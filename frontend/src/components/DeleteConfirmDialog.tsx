import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button, Dialog, DialogContent } from './arc'

export interface DeleteConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: string
  confirmLabel?: string
  onConfirm: () => Promise<void>
}

export function DeleteConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = 'Delete',
  onConfirm,
}: DeleteConfirmDialogProps) {
  const [deleting, setDeleting] = useState(false)

  const handleConfirm = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await onConfirm()
      onOpenChange(false)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!deleting) onOpenChange(next) }}>
      <DialogContent title={title}>
        <div className="space-y-5">
          <div className="flex items-start gap-3.5 p-4 rounded-xl bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#FECACA] dark:border-[#EF4444]/30">
            <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-white dark:bg-[#161E2E] border border-[#FECACA] dark:border-[#EF4444]/30 text-[#DF1B41] dark:text-[#EF4444]">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
            <p className="text-sm text-[#0A2540] dark:text-[#F6F9FC] leading-relaxed font-normal">
              {description}
            </p>
          </div>

          <hr className="section-divider" />

          <div className="flex items-center justify-end gap-3">
            <Button
              variant="ghost"
              disabled={deleting}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleting}
              onClick={handleConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
