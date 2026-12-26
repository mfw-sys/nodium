import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { motion } from 'motion/react'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Moon,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react'
import { authIdentify, authVerifyPassword, authVerifySetupToken, authVerifyTotp } from '../api'
import { ActionButton, Badge, Button, Input, Progress } from '../components/arc'
import { NodiumLogo } from '../components/NodiumLogo'
import { useToast } from '../components/ToastProvider'
import { useAuth } from '../contexts/AuthContext'
import { useBranding } from '../contexts/BrandingContext'
import { useTheme } from '../contexts/ThemeContext'
import type { AuthMode } from '../types'

type AuthStep = 'lookup' | 'verify_token' | 'setup_totp' | 'otp' | 'setup_password' | 'password'

function formatOtpInput(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6)
}

export default function AuthPage() {
  const { setAuthenticatedUser } = useAuth()
  const { resolvedFooter } = useBranding()
  const { isDark, toggleTheme } = useTheme()
  const { showToast } = useToast()

  const [step, setStep] = useState<AuthStep>('lookup')
  const [username, setUsername] = useState('')
  const [setupToken, setSetupToken] = useState('')
  const [authMode, setAuthMode] = useState<AuthMode>('password')
  const [qrCode, setQrCode] = useState<string | null>(null)
  const [manualSecret, setManualSecret] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [bgError, setBgError] = useState(false)
  const [verifyProgress, setVerifyProgress] = useState<{ value: number; label: string } | null>(null)
  const progressTimerRef = useRef<number | null>(null)
  const isSubmitting = verifyProgress !== null

  const clearProgressTimer = () => {
    if (progressTimerRef.current !== null) {
      window.clearTimeout(progressTimerRef.current)
      progressTimerRef.current = null
    }
  }

  const stopProgress = () => {
    clearProgressTimer()
    setVerifyProgress(null)
  }

  useEffect(() => {
    return () => clearProgressTimer()
  }, [])

  const handleLookup = async () => {
    if (isSubmitting) return
    const trimmed = username.trim()
    if (!trimmed) {
      const msg = 'Please enter your username.'
      setError(msg)
      throw new Error(msg)
    }
    setError(null)
    setVerifyProgress({ value: 30, label: 'Checking account...' })
    progressTimerRef.current = window.setTimeout(() => {
      setVerifyProgress(prev => (prev ? { value: 70, label: 'Validating access...' } : prev))
    }, 220)
    try {
      const res = await authIdentify(trimmed)
      setUsername(res.username)
      setAuthMode(res.auth_mode)
      setCode('')
      setPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setCopied(false)

      if (res.requires_setup) {
        if (!res.requires_setup_token) {
          const setupRes = await authVerifySetupToken(res.username)
          clearProgressTimer()
          setVerifyProgress({ value: 100, label: 'Account verified. Continuing...' })
          await new Promise(resolve => window.setTimeout(resolve, 320))
          setVerifyProgress(null)
          setQrCode(setupRes.qr_code ?? null)
          setManualSecret(setupRes.manual_secret ?? null)
          setStep(setupRes.auth_mode === 'totp' ? 'setup_totp' : 'setup_password')
          return
        }
        clearProgressTimer()
        setVerifyProgress({ value: 100, label: 'Setup required. Continuing...' })
        await new Promise(resolve => window.setTimeout(resolve, 320))
        setVerifyProgress(null)
        setSetupToken('')
        setStep('verify_token')
        return
      }

      clearProgressTimer()
      setVerifyProgress({ value: 100, label: 'Account verified. Continuing...' })
      await new Promise(resolve => window.setTimeout(resolve, 320))
      setVerifyProgress(null)
      setStep(res.auth_mode === 'totp' ? 'otp' : 'password')
    } catch (err) {
      stopProgress()
      const rawMsg = err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Unable to verify username.'
      setError(rawMsg)
      throw err
    }
  }

  const handleVerifySetupToken = async () => {
    if (isSubmitting) return
    const trimmedToken = setupToken.trim()
    if (!trimmedToken) {
      const msg = 'Please enter the setup token provided by your administrator.'
      setError(msg)
      throw new Error(msg)
    }
    setError(null)
    setVerifyProgress({ value: 35, label: 'Verifying setup token...' })
    progressTimerRef.current = window.setTimeout(() => {
      setVerifyProgress(prev => (prev ? { value: 75, label: 'Preparing credential setup...' } : prev))
    }, 220)
    try {
      const res = await authVerifySetupToken(username, trimmedToken)
      clearProgressTimer()
      setVerifyProgress({ value: 100, label: 'Token verified. Continuing...' })
      await new Promise(resolve => window.setTimeout(resolve, 320))
      setVerifyProgress(null)
      setAuthMode(res.auth_mode)
      setQrCode(res.qr_code ?? null)
      setManualSecret(res.manual_secret ?? null)
      setStep(res.auth_mode === 'totp' ? 'setup_totp' : 'setup_password')
    } catch (err) {
      stopProgress()
      const msg = err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Invalid or expired setup token.'
      setError(msg)
      throw err
    }
  }

  const handleVerifyTotp = async () => {
    if (isSubmitting) return
    const cleanCode = formatOtpInput(code)
    if (cleanCode.length !== 6) {
      const msg = 'Enter the 6-digit code from your authenticator app.'
      setError(msg)
      throw new Error(msg)
    }
    setError(null)
    setVerifyProgress({ value: 30, label: 'Verifying authenticator code...' })
    progressTimerRef.current = window.setTimeout(() => {
      setVerifyProgress(prev => (prev ? { value: 70, label: 'Validating security session...' } : prev))
    }, 260)
    try {
      const user = await authVerifyTotp(
        username,
        cleanCode,
        step === 'setup_totp' && setupToken.trim() ? setupToken.trim() : undefined,
      )
      clearProgressTimer()
      setVerifyProgress({ value: 100, label: 'Access granted. Loading dashboard...' })
      await new Promise(resolve => window.setTimeout(resolve, 420))
      showToast(`Welcome back, ${user.username}`, 'success')
      setAuthenticatedUser(user)
    } catch (err) {
      stopProgress()
      const msg = err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Invalid authenticator code.'
      setError(msg)
      throw err
    }
  }

  const handleVerifyPassword = async () => {
    if (isSubmitting) return
    if (step === 'setup_password') {
      if (newPassword.length < 8) {
        const msg = 'Password must be at least 8 characters long.'
        setError(msg)
        throw new Error(msg)
      }
      if (newPassword !== confirmPassword) {
        const msg = 'Passwords do not match.'
        setError(msg)
        throw new Error(msg)
      }
    } else if (!password) {
      const msg = 'Please enter your password.'
      setError(msg)
      throw new Error(msg)
    }

    setError(null)
    setVerifyProgress({
      value: 30,
      label: step === 'setup_password' ? 'Saving password...' : 'Verifying password...',
    })
    progressTimerRef.current = window.setTimeout(() => {
      setVerifyProgress(prev => (prev ? { value: 75, label: 'Validating security session...' } : prev))
    }, 240)
    try {
      const user = await authVerifyPassword(
        step === 'setup_password'
          ? {
              username,
              setup_token: setupToken.trim(),
              new_password: newPassword,
              confirm_password: confirmPassword,
            }
          : {
              username,
              password,
            },
      )
      clearProgressTimer()
      setVerifyProgress({ value: 100, label: 'Access granted. Loading dashboard...' })
      await new Promise(resolve => window.setTimeout(resolve, 420))
      showToast(`Welcome back, ${user.username}`, 'success')
      setAuthenticatedUser(user)
    } catch (err) {
      stopProgress()
      const msg = err instanceof Error ? err.message.replace(/\s*\(HTTP \d+\)$/, '') : 'Authentication failed.'
      setError(msg)
      throw err
    }
  }

  const handleBackToLookup = () => {
    setStep('lookup')
    setCode('')
    setPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setShowPassword(false)
    setShowNewPassword(false)
    setShowConfirmPassword(false)
    setError(null)
    setCopied(false)
    setQrCode(null)
    setManualSecret(null)
    setSetupToken('')
  }

  const handleCopySecret = async () => {
    if (!manualSecret) return
    try {
      await navigator.clipboard.writeText(manualSecret)
      setCopied(true)
      showToast('Setup key copied', 'success')
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      showToast('Unable to copy setup key to clipboard', 'error')
    }
  }

  const handleOtpPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = formatOtpInput(e.clipboardData.getData('text'))
    if (pasted) {
      e.preventDefault()
      setCode(pasted)
      setError(null)
    }
  }

  const handleLookupFormSubmit = (e: FormEvent) => {
    e.preventDefault()
    void handleLookup().catch(() => {})
  }

  const handleTokenFormSubmit = (e: FormEvent) => {
    e.preventDefault()
    void handleVerifySetupToken().catch(() => {})
  }

  const handleTotpFormSubmit = (e: FormEvent) => {
    e.preventDefault()
    void handleVerifyTotp().catch(() => {})
  }

  const handlePasswordFormSubmit = (e: FormEvent) => {
    e.preventDefault()
    void handleVerifyPassword().catch(() => {})
  }

  const passwordsMatch = newPassword.length > 0 && confirmPassword.length > 0 && newPassword === confirmPassword
  const passwordsMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword

  return (
    <div className="min-h-screen w-full flex flex-col lg:flex-row bg-white dark:bg-[#0A2540] text-[#0A2540] dark:text-[#F6F9FC]">
      {/* Top-Right Theme Toggle */}
      <div className="fixed top-5 right-5 z-30">
        <button
          type="button"
          onClick={toggleTheme}
          aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="h-10 px-3.5 rounded-[8px] inline-flex items-center gap-2 text-[13px] font-medium transition-colors duration-150 backdrop-blur-md shadow-md cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#635BFF] bg-white/90 hover:bg-white text-[#0A2540] border border-[#E3E8EE] dark:bg-[#0A2540]/90 dark:hover:bg-[#112B4A] dark:text-[#F6F9FC] dark:border-[#1D3B5E]"
        >
          {isDark ? (
            <>
              <Sun className="w-4 h-4 text-[#FFBB00]" />
              <span>Light</span>
            </>
          ) : (
            <>
              <Moon className="w-4 h-4 text-[#0A2540]" />
              <span>Dark</span>
            </>
          )}
        </button>
      </div>

      {/* LEFT PANEL (35%): Brand + Form + Centered Footer */}
      <div className="w-full lg:w-[35%] min-h-screen flex flex-col justify-between px-6 py-7 sm:px-10 xl:px-12 bg-white dark:bg-[#0A2540] lg:border-r lg:border-[#E3E8EE] dark:lg:border-[#1D3B5E]">
        {/* Top-Left Brand Header */}
        <div className="flex items-center py-1">
          <NodiumLogo variant="horizontal" size="lg" />
        </div>

        {/* Center Form Container */}
        <div className="w-full max-w-[340px] mx-auto my-auto py-8">
          <motion.div
            key={step}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="space-y-5"
          >
            <div>
              {step === 'lookup' && (
                <>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Welcome back!
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Please enter your username. Make sure you&apos;re registered.
                  </p>
                </>
              )}

              {step === 'verify_token' && (
                <>
                  <div className="mb-2">
                    <Badge color="teal" size="md" icon={<ShieldCheck className="w-3.5 h-3.5" />}>
                      First-Time Setup Required
                    </Badge>
                  </div>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Verify Setup Token
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Enter the one-time setup token provided by your administrator for{' '}
                    <span className="font-semibold text-[#0A2540] dark:text-white">{username}</span>.
                  </p>
                </>
              )}

              {step === 'setup_totp' && (
                <>
                  <div className="mb-2">
                    <Badge color="teal" size="md" icon={<ShieldCheck className="w-3.5 h-3.5" />}>
                      Administrator Setup
                    </Badge>
                  </div>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Set Up Authenticator
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Scan the QR code below with your authenticator app for{' '}
                    <span className="font-semibold text-[#0A2540] dark:text-white">{username}</span>.
                  </p>
                </>
              )}

              {step === 'otp' && (
                <>
                  <div className="mb-2">
                    <Badge tone="info" size="md" icon={<User className="w-3.5 h-3.5" />}>
                      {username}
                    </Badge>
                  </div>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Authenticator Verification
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Enter the 6-digit code from your authenticator app to sign in.
                  </p>
                </>
              )}

              {step === 'setup_password' && (
                <>
                  <div className="mb-2">
                    <Badge color="teal" size="md" icon={<Lock className="w-3.5 h-3.5" />}>
                      Account Activation
                    </Badge>
                  </div>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Create Your Password
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Set a strong password (minimum 8 characters) for{' '}
                    <span className="font-semibold text-[#0A2540] dark:text-white">{username}</span>.
                  </p>
                </>
              )}

              {step === 'password' && (
                <>
                  <div className="mb-2">
                    <Badge tone="info" size="md" icon={<User className="w-3.5 h-3.5" />}>
                      {username}
                    </Badge>
                  </div>
                  <h1 className="text-[24px] font-heading font-bold tracking-[-0.02em] text-[#0A2540] dark:text-white leading-tight">
                    Enter Your Password
                  </h1>
                  <p className="text-[13.5px] text-[#425466] dark:text-[#A3ACB9] mt-1.5 mb-6">
                    Sign in with your account password to access nodium.
                  </p>
                </>
              )}
            </div>

            {/* Inline Error Alert */}
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#FEF2F2] dark:bg-[rgba(239,68,68,0.12)] border border-[#FECACA] dark:border-[rgba(239,68,68,0.30)] text-[#B91C1C] dark:text-red-400 text-sm"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#DF1B41] dark:text-[#EF4444]" />
                <span>{error}</span>
              </div>
            )}

            {/* STEP 1: Username Identification */}
            {step === 'lookup' && (
              <form onSubmit={handleLookupFormSubmit} className="space-y-5">
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Username
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={username}
                      onChange={e => {
                        setUsername(e.target.value)
                        if (error) setError(null)
                      }}
                      placeholder="Enter your username"
                      disabled={isSubmitting}
                      autoFocus
                      autoComplete="username"
                      required
                      className="w-full h-[44px] px-3.5 pr-10 rounded-[8px] text-[14px] bg-white dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] placeholder:text-[#697386] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]"
                    />
                    <User className="w-4 h-4 text-[#697386] dark:text-[#8792A2] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                </div>

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <ActionButton
                  label="Continue"
                  pendingLabel="Checking..."
                  successLabel="Ready"
                  variant="primary"
                  disabled={isSubmitting}
                  className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                  onAction={handleLookup}
                />
              </form>
            )}

            {/* STEP 2: Setup Token Verification (First-Time Login) */}
            {step === 'verify_token' && (
              <form onSubmit={handleTokenFormSubmit} className="space-y-5">
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Admin Setup Token
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={setupToken}
                      onChange={e => {
                        setSetupToken(e.target.value)
                        if (error) setError(null)
                      }}
                      placeholder="Paste setup token from administrator"
                      disabled={isSubmitting}
                      autoFocus
                      required
                      className="w-full h-[44px] px-3.5 pr-10 rounded-[8px] text-[14px] font-mono bg-white dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] placeholder:font-sans placeholder:text-[#697386] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]"
                    />
                    <KeyRound className="w-4 h-4 text-[#697386] dark:text-[#8792A2] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  </div>
                  <p className="text-xs text-[#697386] dark:text-[#8792A2]">
                    Expires in 24 hours and can only be used once.
                  </p>
                </div>

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <ActionButton
                    label="Verify Setup Token"
                    pendingLabel="Verifying..."
                    successLabel="Verified"
                    variant="primary"
                    disabled={isSubmitting}
                    className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                    onAction={handleVerifySetupToken}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={handleBackToLookup}
                    className="w-full"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to username
                  </Button>
                </div>
              </form>
            )}

            {/* STEP 3A (First-Time): Administrator TOTP Setup */}
            {step === 'setup_totp' && authMode === 'totp' && (
              <form onSubmit={handleTotpFormSubmit} className="space-y-4">
                {qrCode && (
                  <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] space-y-2.5">
                    <div className="p-2.5 rounded-xl bg-white border border-[#E5E7EB] shadow-xs inline-flex items-center justify-center">
                      <img
                        src={qrCode}
                        alt={`TOTP QR code for ${username}`}
                        className="w-40 h-40 block"
                      />
                    </div>
                    <p className="text-xs text-[#425466] dark:text-[#ADBDCC] text-center">
                      Scan with Google Authenticator, Authy, Microsoft Authenticator, or 1Password.
                    </p>
                  </div>
                )}

                {manualSecret && (
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-[#425466] dark:text-[#ADBDCC]">
                      Manual Setup Key
                    </div>
                    <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                      <code className="font-mono text-xs text-[#0A2540] dark:text-[#F6F9FC] tracking-wider tabular-nums select-all break-all">
                        {manualSecret}
                      </code>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={handleCopySecret}
                        aria-label="Copy setup key"
                        className="shrink-0 whitespace-nowrap"
                      >
                        {copied ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-[#30B130]" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                )}

                <Input
                  label="Authenticator Code"
                  placeholder="000000"
                  value={code}
                  onChange={e => {
                    setCode(formatOtpInput(e.target.value))
                    if (error) setError(null)
                  }}
                  onPaste={handleOtpPaste}
                  inputMode="numeric"
                  maxLength={6}
                  disabled={isSubmitting}
                  autoFocus
                  autoComplete="one-time-code"
                  className="font-mono text-center text-lg font-bold tracking-[0.35em] tabular-nums !h-[44px]"
                  required
                />

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <ActionButton
                    label="Complete Setup & Sign In"
                    pendingLabel="Verifying..."
                    successLabel="Signed In!"
                    variant="primary"
                    disabled={isSubmitting}
                    className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                    onAction={handleVerifyTotp}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={handleBackToLookup}
                    className="w-full"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to username
                  </Button>
                </div>
              </form>
            )}

            {/* STEP 3A (Regular): Administrator TOTP Check */}
            {step === 'otp' && (
              <form onSubmit={handleTotpFormSubmit} className="space-y-5">
                <div className="flex items-center gap-3 p-3 rounded-[8px] bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-xs text-[#425466] dark:text-[#ADBDCC]">
                  <KeyRound className="w-4 h-4 shrink-0 text-[#30B130] dark:text-[#38C938]" />
                  <span>Open your authenticator app and enter the current 6-digit verification code.</span>
                </div>

                <Input
                  label="Authenticator Code"
                  placeholder="000000"
                  value={code}
                  onChange={e => {
                    setCode(formatOtpInput(e.target.value))
                    if (error) setError(null)
                  }}
                  onPaste={handleOtpPaste}
                  inputMode="numeric"
                  maxLength={6}
                  disabled={isSubmitting}
                  autoFocus
                  autoComplete="one-time-code"
                  className="font-mono text-center text-lg font-bold tracking-[0.35em] tabular-nums !h-[44px]"
                  required
                />

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <ActionButton
                    label="Sign In"
                    pendingLabel="Signing in..."
                    successLabel="Signed In!"
                    variant="primary"
                    disabled={isSubmitting}
                    className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                    onAction={handleVerifyTotp}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={handleBackToLookup}
                    className="w-full"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to username
                  </Button>
                </div>
              </form>
            )}

            {/* STEP 3B (First-Time): User Password Setup (No Authenticator) */}
            {step === 'setup_password' && (
              <form onSubmit={handlePasswordFormSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    New Password
                  </label>
                  <div className="relative">
                    <input
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={e => {
                        setNewPassword(e.target.value)
                        if (error) setError(null)
                      }}
                      placeholder="Minimum 8 characters"
                      disabled={isSubmitting}
                      autoFocus
                      autoComplete="new-password"
                      required
                      className="w-full h-[44px] px-3.5 pr-10 rounded-[8px] text-[14px] bg-white dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] placeholder:text-[#697386] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword(v => !v)}
                      aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#697386] hover:text-[#0A2540] dark:hover:text-[#F6F9FC] cursor-pointer"
                    >
                      {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Confirm New Password
                  </label>
                  <div className="relative">
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={e => {
                        setConfirmPassword(e.target.value)
                        if (error) setError(null)
                      }}
                      placeholder="Re-enter your password"
                      disabled={isSubmitting}
                      autoComplete="new-password"
                      required
                      className="w-full h-[44px] px-3.5 pr-10 rounded-[8px] text-[14px] bg-white dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] placeholder:text-[#697386] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(v => !v)}
                      aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#697386] hover:text-[#0A2540] dark:hover:text-[#F6F9FC] cursor-pointer"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {passwordsMatch && (
                    <p className="text-xs font-medium text-[#30B130]">Passwords match.</p>
                  )}
                  {passwordsMismatch && (
                    <p className="text-xs font-medium text-[#DF1B41]">Passwords do not match.</p>
                  )}
                </div>

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <div className="flex flex-col gap-2.5 pt-1">
                  <ActionButton
                    label="Set Password & Sign In"
                    pendingLabel="Activating..."
                    successLabel="Signed In!"
                    variant="primary"
                    disabled={isSubmitting}
                    className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                    onAction={handleVerifyPassword}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={handleBackToLookup}
                    className="w-full"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to username
                  </Button>
                </div>
              </form>
            )}

            {/* STEP 3B (Regular): User Password Login */}
            {step === 'password' && (
              <form onSubmit={handlePasswordFormSubmit} className="space-y-5">
                <div className="space-y-1.5">
                  <label className="block text-[13px] font-medium text-[#0A2540] dark:text-[#F6F9FC]">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={e => {
                        setPassword(e.target.value)
                        if (error) setError(null)
                      }}
                      placeholder="Enter your password"
                      disabled={isSubmitting}
                      autoFocus
                      autoComplete="current-password"
                      required
                      className="w-full h-[44px] px-3.5 pr-10 rounded-[8px] text-[14px] bg-white dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E] text-[#0A2540] dark:text-[#F6F9FC] placeholder:text-[#697386] focus:outline-none focus:ring-2 focus:ring-[#635BFF]/30 focus:border-[#635BFF]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(v => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[#697386] hover:text-[#0A2540] dark:hover:text-[#F6F9FC] cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {verifyProgress && (
                  <div className="p-3.5 rounded-xl bg-[#F6F9FC] dark:bg-[#061424] border border-[#E3E8EE] dark:border-[#1D3B5E]">
                    <Progress
                      value={verifyProgress.value}
                      label={verifyProgress.label}
                      showValue
                    />
                  </div>
                )}

                <div className="flex flex-col gap-2.5">
                  <ActionButton
                    label="Sign In"
                    pendingLabel="Signing in..."
                    successLabel="Signed In!"
                    variant="primary"
                    disabled={isSubmitting}
                    className="w-full !h-[44px] !rounded-[8px] !bg-[#635BFF] hover:!bg-[#7A73FF] text-white font-semibold text-[14px] justify-center transition-all"
                    onAction={handleVerifyPassword}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isSubmitting}
                    onClick={handleBackToLookup}
                    className="w-full"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    Back to username
                  </Button>
                </div>
              </form>
            )}
          </motion.div>
        </div>

        {/* Bottom-Centered Footer Copyright */}
        <footer className="w-full text-center text-[12px] text-[#697386] dark:text-[#8792A2] pt-4">
          {resolvedFooter}
        </footer>
      </div>

      {/* RIGHT PANEL (65%): Full-Bleed NOC Wallpaper */}
      <div
        className="hidden lg:block lg:w-[65%] relative min-h-screen overflow-hidden bg-[#0A2540]"
        style={
          bgError
            ? { background: 'linear-gradient(135deg, #0A2540 0%, #635BFF 60%, #A259FF 100%)' }
            : undefined
        }
      >
        {!bgError && (
          <img
            src="/login-wallpaper.jpeg"
            alt="nodium Operations"
            onError={() => setBgError(true)}
            className="h-full w-full object-cover object-center"
          />
        )}
        <div
          aria-hidden="true"
          className="hidden dark:block absolute inset-0 bg-[#061424]/25 pointer-events-none"
        />
      </div>
    </div>
  )
}
