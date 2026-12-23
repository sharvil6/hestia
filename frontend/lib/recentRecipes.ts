'use client'

import { useSyncExternalStore } from 'react'

// Recipes this browser opened most recently, newest first. Lives in
// localStorage: it's a per-device convenience ("jump back in"), not account data.
const KEY = 'hestia:recent-recipes'
const MAX = 8
const EVENT = 'hestia:recent-recipes'

const EMPTY: string[] = []
let cachedRaw: string | null = null
let cachedIds: string[] = EMPTY

function read(): string[] {
  if (typeof window === 'undefined') return EMPTY
  let raw: string | null = null
  try { raw = window.localStorage.getItem(KEY) } catch { return EMPTY }
  if (raw === cachedRaw) return cachedIds
  cachedRaw = raw
  try {
    const parsed = raw ? JSON.parse(raw) : []
    cachedIds = Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : EMPTY
  } catch {
    cachedIds = EMPTY
  }
  return cachedIds
}

export function recordRecipeView(id: string): void {
  if (typeof window === 'undefined' || !id) return
  const next = [id, ...read().filter(x => x !== id)].slice(0, MAX)
  try { window.localStorage.setItem(KEY, JSON.stringify(next)) } catch { return }
  window.dispatchEvent(new Event(EVENT))
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

export function useRecentRecipeIds(): string[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY)
}

// ─── Last home view ─────────────────────────────────────────────
// The home page keeps its search / filters in the URL. Remember the latest query
// string so "Recipes" in the nav returns to the same view instead of a reset one.
const HOME_KEY = 'hestia:home-search'

export function rememberHomeSearch(search: string): void {
  try { window.sessionStorage.setItem(HOME_KEY, search) } catch { /* private mode */ }
}

function lastHomeHref(): string {
  if (typeof window === 'undefined') return '/'
  try {
    const s = window.sessionStorage.getItem(HOME_KEY)
    return s ? `/${s.startsWith('?') ? s : `?${s}`}` : '/'
  } catch {
    return '/'
  }
}

// Read fresh on every render; nothing to subscribe to, since only the home page
// writes it and the nav re-renders whenever the route changes.
const noopSubscribe = () => () => {}

/** Where "Recipes" in the nav should go: the home view the user last had open. */
export function useLastHomeHref(): string {
  return useSyncExternalStore(noopSubscribe, lastHomeHref, () => '/')
}

// ─── Home layout preference (cards vs compact list) ─────────────
const VIEW_KEY = 'hestia:home-view'
const VIEW_EVENT = 'hestia:home-view'
export type HomeView = 'grid' | 'list'

function readView(): HomeView {
  try {
    return window.localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

function subscribeView(cb: () => void) {
  window.addEventListener(VIEW_EVENT, cb)
  window.addEventListener('storage', cb)
  return () => {
    window.removeEventListener(VIEW_EVENT, cb)
    window.removeEventListener('storage', cb)
  }
}

export function useHomeView(): [HomeView, (v: HomeView) => void] {
  const view = useSyncExternalStore(subscribeView, readView, () => 'grid' as HomeView)
  const set = (v: HomeView) => {
    try { window.localStorage.setItem(VIEW_KEY, v) } catch { /* private mode */ }
    window.dispatchEvent(new Event(VIEW_EVENT))
  }
  return [view, set]
}
