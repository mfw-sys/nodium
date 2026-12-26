import { BellRing, Download, Send, Smartphone } from 'lucide-react'
import { Button, Switch } from './arc'
import { useToast } from './ToastProvider'
import { usePwa } from '../contexts/PwaContext'

export default function PushNotificationsSection() {
  const { showToast } = useToast()
  const {
    isOffline,
    canInstall,
    isStandalone,
    isIosSafari,
    promptInstall,
    pushSupported,
    pushPermission,
    pushEnabled,
    pushBusy,
    enablePush,
    disablePush,
    sendTestPush,
  } = usePwa()

  const handleTogglePush = async (checked: boolean) => {
    const res = checked ? await enablePush() : await disablePush()
    showToast(
      res.ok ? (checked ? 'Push Alerts Enabled' : 'Push Alerts Disabled') : 'Push Alert Error',
      res.ok ? 'success' : 'error',
      res.message,
    )
  }

  const handleTestPush = async () => {
    const res = await sendTestPush()
    showToast(
      res.ok ? 'Test Alert Sent' : 'Test Alert Failed',
      res.ok ? 'success' : 'error',
      res.message,
    )
  }

  const handleInstall = async () => {
    const accepted = await promptInstall()
    if (accepted) {
      showToast('App Installed', 'success', 'nodium has been added to your home screen.')
    }
  }

  return (
    <div className="space-y-4">
      <div className="card p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-[10px] bg-[#635BFF]/10 text-[#635BFF] dark:bg-[#7A73FF]/15 dark:text-[#7A73FF] flex items-center justify-center shrink-0">
              <BellRing className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-heading text-base font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Mobile &amp; Browser Push Alerts
              </h2>
              <p className="text-xs text-[#697386] dark:text-[#ADBDCC] mt-0.5">
                Receive real-time lock-screen alerts when devices go DOWN, recover, or optical DDM thresholds degrade.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 self-start sm:self-center">
            <span className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
              Enable Lock-Screen Alerts
            </span>
            <Switch
              checked={pushEnabled}
              onCheckedChange={handleTogglePush}
              disabled={!pushSupported || pushBusy || isOffline}
              aria-label="Enable Lock-Screen Alerts"
            />
          </div>
        </div>

        {!pushSupported && (
          <div className="rounded-lg border border-[#E3E8EE] dark:border-[#1D3B5E] bg-[#F6F9FC] dark:bg-[#112B4A] px-3.5 py-2.5 text-xs text-[#697386] dark:text-[#ADBDCC]">
            Web Push notifications are not supported in this browser context. On iOS, install nodium to your Home Screen first.
          </div>
        )}

        {pushSupported && pushPermission === 'denied' && (
          <div className="rounded-lg border border-[#DF1B41]/30 bg-[#DF1B41]/10 px-3.5 py-2.5 text-xs text-[#DF1B41] dark:text-[#FF5C7C]">
            Notification permission is blocked in browser settings. Allow notifications for this site and toggle the switch again.
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E3E8EE] dark:border-[#1D3B5E]">
          <div className="text-xs text-[#697386] dark:text-[#ADBDCC]">
            Status:{' '}
            <span className="font-semibold text-[#0A2540] dark:text-[#F6F9FC]">
              {pushEnabled ? 'Subscribed on this device' : 'Not subscribed'}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            disabled={!pushEnabled || pushBusy || isOffline}
            onClick={handleTestPush}
            className="gap-1.5"
          >
            <Send className="w-3.5 h-3.5" />
            Send Test Alert
          </Button>
        </div>
      </div>

      {(canInstall || (!isStandalone && isIosSafari)) && (
        <div className="card p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-[10px] bg-[#0A2540]/8 text-[#0A2540] dark:bg-[#F6F9FC]/10 dark:text-[#F6F9FC] flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-heading text-sm font-bold text-[#0A2540] dark:text-[#F6F9FC]">
                Install nodium App
              </h3>
              <p className="text-xs text-[#697386] dark:text-[#ADBDCC] mt-0.5">
                {canInstall
                  ? 'Install nodium as a standalone app for instant launch and offline read-only snapshots.'
                  : 'Tap Share → Add to Home Screen in Safari to install nodium and enable iOS lock-screen push alerts.'}
              </p>
            </div>
          </div>
          {canInstall && (
            <Button variant="primary" size="sm" onClick={handleInstall} className="gap-1.5 shrink-0">
              <Download className="w-4 h-4" />
              Install App
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
