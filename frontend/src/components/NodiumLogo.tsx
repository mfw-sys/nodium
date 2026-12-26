import { useBranding } from '../contexts/BrandingContext'
import type { BrandingConfig } from '../types'

export type NodiumLogoVariant = 'horizontal' | 'icon' | 'mark-only'
export type NodiumLogoTheme = 'light' | 'dark' | 'auto'
export type NodiumLogoSize = 'sm' | 'md' | 'lg'

export interface NodiumLogoProps {
  variant?: NodiumLogoVariant
  theme?: NodiumLogoTheme
  size?: NodiumLogoSize
  className?: string
  brandingOverride?: BrandingConfig
}

export function NodiumLogo({
  variant = 'horizontal',
  theme = 'auto',
  size = 'md',
  className = '',
  brandingOverride,
}: NodiumLogoProps) {
  const { branding: ctxBranding } = useBranding()
  const branding = brandingOverride ?? ctxBranding
  const siteName = branding.site_name?.trim() || 'nodium'

  const textColorClass =
    theme === 'light'
      ? 'text-[#111827]'
      : theme === 'dark'
        ? 'text-[#FFFFFF]'
        : 'text-[#111827] dark:text-[#FFFFFF]'

  const isIcon = variant === 'icon' || variant === 'mark-only'

  if (!branding.has_custom_assets) {
    if (isIcon) {
      return (
        <span
          className={`inline-block font-['Sora','Inter',sans-serif] font-medium text-[11px] leading-none tracking-tight truncate max-w-[56px] text-center select-none ${textColorClass} ${className}`}
          title={siteName}
        >
          {siteName}
        </span>
      )
    }

    const sizeClass =
      size === 'lg'
        ? 'text-[28px] leading-none tracking-[-0.02em]'
        : 'text-[20px] leading-none tracking-[-0.02em]'

    return (
      <span
        className={`inline-block font-['Sora','Inter',sans-serif] font-medium ${sizeClass} truncate max-w-[220px] select-none ${textColorClass} ${className}`}
        title={siteName}
      >
        {siteName}
      </span>
    )
  }

  if (isIcon) {
    const lightSrc = branding.assets.collapsed_logo_light || branding.assets.logo_light
    const darkSrc = branding.assets.collapsed_logo_dark || branding.assets.logo_dark
    if (theme === 'light' && lightSrc) {
      return (
        <img
          src={lightSrc}
          alt={siteName}
          className={`w-[32px] h-[32px] object-contain shrink-0 select-none ${className}`}
        />
      )
    }
    if (theme === 'dark' && darkSrc) {
      return (
        <img
          src={darkSrc}
          alt={siteName}
          className={`w-[32px] h-[32px] object-contain shrink-0 select-none ${className}`}
        />
      )
    }
    return (
      <span className={`inline-flex items-center justify-center shrink-0 select-none ${className}`}>
        {lightSrc && (
          <img
            src={lightSrc}
            alt={siteName}
            className="w-[32px] h-[32px] object-contain dark:hidden"
          />
        )}
        {darkSrc && (
          <img
            src={darkSrc}
            alt={siteName}
            className="w-[32px] h-[32px] object-contain hidden dark:block"
          />
        )}
      </span>
    )
  }

  const sizeClass =
    size === 'lg'
      ? 'h-[40px] max-w-[220px] w-auto object-contain'
      : 'h-[32px] max-w-[160px] w-auto object-contain'

  const lightSrc = branding.assets.logo_light
  const darkSrc = branding.assets.logo_dark

  if (theme === 'light' && lightSrc) {
    return (
      <img
        src={lightSrc}
        alt={siteName}
        className={`${sizeClass} shrink-0 select-none ${className}`}
      />
    )
  }
  if (theme === 'dark' && darkSrc) {
    return (
      <img
        src={darkSrc}
        alt={siteName}
        className={`${sizeClass} shrink-0 select-none ${className}`}
      />
    )
  }

  return (
    <span className={`inline-flex items-center shrink-0 select-none ${className}`}>
      {lightSrc && (
        <img
          src={lightSrc}
          alt={siteName}
          className={`${sizeClass} dark:hidden`}
        />
      )}
      {darkSrc && (
        <img
          src={darkSrc}
          alt={siteName}
          className={`${sizeClass} hidden dark:block`}
        />
      )}
    </span>
  )
}
