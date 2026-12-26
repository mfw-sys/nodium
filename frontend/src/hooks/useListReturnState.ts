import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

const STORAGE_PREFIX = 'nodium_return_'

export type ListModuleKey =
  | 'devices'
  | 'topology'
  | 'widgets'
  | 'rack_view'
  | 'status_pages'
  | 'users'
  | 'groups'
  | 'alerts'

export function saveListReturnState(moduleKey: ListModuleKey | string, url: string): void {
  try {
    if (url && url.startsWith('/')) {
      sessionStorage.setItem(`${STORAGE_PREFIX}${moduleKey}`, url)
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getReturnUrl(moduleKey: ListModuleKey | string, fallbackPath: string): string {
  try {
    const saved = sessionStorage.getItem(`${STORAGE_PREFIX}${moduleKey}`)
    if (saved && saved.startsWith('/')) {
      return saved
    }
  } catch {
    // Ignore storage errors
  }
  return fallbackPath
}

/**
 * Automatically persists the current list route + query string into sessionStorage
 * so Create/Edit/View pages can return to the exact filter, search, and page.
 */
export function useListReturnState(moduleKey: ListModuleKey | string): void {
  const location = useLocation()

  useEffect(() => {
    saveListReturnState(moduleKey, `${location.pathname}${location.search}`)
  }, [moduleKey, location.pathname, location.search])
}
