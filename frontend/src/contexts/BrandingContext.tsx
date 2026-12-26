import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getBranding } from '../api'
import type { BrandingConfig } from '../types'

const DEFAULT_BRANDING: BrandingConfig = {
  site_name: 'nodium',
  page_title: '',
  footer_text: '',
  has_custom_assets: false,
  assets_version: '',
  assets: {
    logo_light: null,
    logo_dark: null,
    collapsed_logo_light: null,
    collapsed_logo_dark: null,
    favicon: null,
  },
}

export function resolveBrandingTitle(siteName: string, pageTitle?: string): string {
  const customTitle = pageTitle?.trim()
  if (customTitle) return customTitle
  const cleanSite = siteName?.trim() || 'nodium'
  return `${cleanSite} — Network Monitoring`
}

export function resolveBrandingFooter(siteName: string, footerText?: string): string {
  const year = String(new Date().getFullYear())
  const customFooter = footerText?.trim()
  if (customFooter) {
    return customFooter.replace(/\{year\}/g, year)
  }
  const cleanSite = siteName?.trim() || 'nodium'
  return `© ${year} - ${cleanSite}™`
}

interface BrandingContextValue {
  branding: BrandingConfig
  resolvedTitle: string
  resolvedFooter: string
  isLoading: boolean
  refreshBranding: () => Promise<void>
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  resolvedTitle: resolveBrandingTitle(DEFAULT_BRANDING.site_name, DEFAULT_BRANDING.page_title),
  resolvedFooter: resolveBrandingFooter(DEFAULT_BRANDING.site_name, DEFAULT_BRANDING.footer_text),
  isLoading: true,
  refreshBranding: async () => {},
})

function syncDocumentHead(branding: BrandingConfig) {
  if (typeof document === 'undefined') return
  document.title = resolveBrandingTitle(branding.site_name, branding.page_title)

  document
    .querySelectorAll('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]')
    .forEach(el => el.remove())

  let targetFaviconUrl = '/favicon.svg?v=default'
  if (branding.has_custom_assets && branding.assets.favicon) {
    targetFaviconUrl = branding.assets.favicon
    if (branding.assets_version && !targetFaviconUrl.includes('?v=')) {
      targetFaviconUrl = `${targetFaviconUrl}?v=${branding.assets_version}`
    }
  }

  const iconLink = document.createElement('link')
  iconLink.rel = 'icon'
  iconLink.type = 'image/svg+xml'
  iconLink.href = targetFaviconUrl
  document.head.appendChild(iconLink)

  const shortcutLink = document.createElement('link')
  shortcutLink.rel = 'shortcut icon'
  shortcutLink.type = 'image/svg+xml'
  shortcutLink.href = targetFaviconUrl
  document.head.appendChild(shortcutLink)
}

export function BrandingProvider({ children }: { children: ReactNode }) {
  const [branding, setBranding] = useState<BrandingConfig>(DEFAULT_BRANDING)
  const [isLoading, setIsLoading] = useState(true)

  const refreshBranding = useCallback(async () => {
    try {
      const data = await getBranding()
      setBranding(data)
      syncDocumentHead(data)
    } catch {
      // Keep default branding if unreachable
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshBranding()
  }, [refreshBranding])

  useEffect(() => {
    syncDocumentHead(branding)
  }, [branding])

  const resolvedTitle = useMemo(
    () => resolveBrandingTitle(branding.site_name, branding.page_title),
    [branding.site_name, branding.page_title],
  )

  const resolvedFooter = useMemo(
    () => resolveBrandingFooter(branding.site_name, branding.footer_text),
    [branding.site_name, branding.footer_text],
  )

  return (
    <BrandingContext.Provider
      value={{ branding, resolvedTitle, resolvedFooter, isLoading, refreshBranding }}
    >
      {children}
    </BrandingContext.Provider>
  )
}

export function useBranding() {
  return useContext(BrandingContext)
}
