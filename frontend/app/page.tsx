'use client'

import { Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import type { Recipe, RecipeDraftSummary } from '@hestia/shared/types'
import {
  BookOpen,
  Camera,
  ChevronDown,
  ChevronUp,
  CloudOff,
  FileText,
  LayoutGrid,
  Link2,
  List,
  NotebookPen,
  Pin,
  PenLine,
  Plus,
  Search,
  Shuffle,
  X,
} from 'lucide-react'
import { getAllRecipes, getRecipeDrafts } from '@/lib/api'
import { useCurrentUser } from '@/lib/currentUser'
import { DEMO_MODE } from '@/lib/demo'
import { rememberHomeSearch, useHomeView } from '@/lib/recentRecipes'
import {
  SORT_LABELS,
  TIME_LIMITS,
  effectiveSort,
  filtersFromParams,
  filtersToSearch,
  queryWords,
  searchLibrary,
  tagCounts,
  timeLimitLabel,
  type LibraryFilters,
  type MatchLevel,
  type SortKey,
  type TimeLimit,
} from '@/lib/recipeFilters'
import AppNav from '@/components/AppNav'
import AddRecipeModal, { type TabMode } from '@/components/AddRecipeModal'
import { DRAFTS_QUERY_KEY } from '@/components/DraftsPanel'
import RecipeResults, { ResultsSkeleton } from '@/components/home/RecipeResults'
import PinnedRecipes from '@/components/home/PinnedRecipes'
import RecentlyViewed from '@/components/home/RecentlyViewed'
import { usePinnedIds } from '@/lib/pins'

const PAGE_SIZE = 48
// Tags shown before "All tags" is opened.
const INLINE_TAGS = 6

function greetingFor(d: Date): string {
  const h = d.getHours()
  if (h < 12) return 'Good morning'
  if (h < 17) return 'Good afternoon'
  return 'Good evening'
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

const pageShell: React.CSSProperties = { maxWidth: '1120px', margin: '0 auto', padding: '0 20px 112px' }

export default function Home() {
  // useSearchParams() opts this subtree into client rendering; `next build`
  // requires the Suspense boundary (see CLAUDE.md gotchas).
  return (
    <Suspense
      fallback={
        <main style={{ minHeight: '100vh', background: 'var(--color-canvas)' }}>
          <div style={pageShell}>
            <AppNav />
            <ResultsSkeleton view="grid" />
          </div>
        </main>
      }
    >
      <HomeInner />
    </Suspense>
  )
}

function HomeInner() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const searchParams = useSearchParams()
  const { data: currentUser } = useCurrentUser()

  // ── Library state, mirrored into the URL so Back / reload / sharing a link
  //    all land on the same view ──────────────────────────────────────────
  const [filters, setFilters] = useState<LibraryFilters>(() => filtersFromParams(new URLSearchParams(searchParams.toString())))
  const [view, changeView] = useHomeView()
  const [tagsExpanded, setTagsExpanded] = useState(false)
  const [visible, setVisible] = useState(PAGE_SIZE)

  const [addOpen, setAddOpen] = useState(false)
  const [addView, setAddView] = useState<'form' | 'drafts'>('form')
  const [addTab, setAddTab] = useState<TabMode | undefined>(undefined)

  const searchRef = useRef<HTMLInputElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const stuckSentinelRef = useRef<HTMLDivElement>(null)
  const loadMoreRef = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)

  // (Grid vs list is a per-device preference kept in localStorage, not the URL.)

  // State → URL. Debounced so typing doesn't hammer history.replaceState
  // (Safari throttles it), and replace rather than push so Back leaves the page.
  const search = filtersToSearch(filters, null)
  const paramString = searchParams.toString()
  // The query string this page itself last wrote, so the URL → state sync below
  // can tell our own echo apart from a real navigation (and never rewinds a
  // half-typed search to an older value).
  const [written, setWritten] = useState(paramString)
  const [seenParams, setSeenParams] = useState(paramString)
  useEffect(() => {
    rememberHomeSearch(search)
    const t = setTimeout(() => {
      const next = search.replace(/^\?/, '')
      setWritten(next)
      if (window.location.search !== search) {
        window.history.replaceState(window.history.state, '', `/${search}`)
      }
    }, 250)
    return () => clearTimeout(t)
  }, [search])

  // URL → state, for navigations that land here with new params while mounted
  // (e.g. "Recipes" in the nav resetting the view). Adjusted during render, the
  // React-recommended way to derive state from a changed input.
  if (paramString !== seenParams) {
    setSeenParams(paramString)
    if (paramString !== written) {
      setWritten(paramString)
      setFilters(filtersFromParams(new URLSearchParams(paramString)))
      setVisible(PAGE_SIZE)
    }
  }

  const patch = useCallback((p: Partial<LibraryFilters>) => {
    setFilters(f => ({ ...f, ...p }))
    setVisible(PAGE_SIZE)
    // Changing filters from deep in the list (the toolbar is sticky) would leave
    // you mid-way through the new results — jump back to their start.
    const sentinel = stuckSentinelRef.current
    if (sentinel && sentinel.getBoundingClientRect().top < 0) {
      window.scrollTo({ top: sentinel.getBoundingClientRect().top + window.scrollY })
    }
  }, [])

  const toggleTag = (tag: string) =>
    patch({ tags: filters.tags.includes(tag) ? filters.tags.filter(t => t !== tag) : [...filters.tags, tag] })

  const clearFiltersOnly = () => patch({ tags: [], maxTime: null, withNotes: false, pinnedOnly: false })
  const clearAll = () => patch({ query: '', tags: [], maxTime: null, withNotes: false, pinnedOnly: false })

  // ── Data ─────────────────────────────────────────────────────────────
  const { data: recipes, isLoading, error } = useQuery<Recipe[], Error & { response?: { status?: number } }>({
    queryKey: ['recipes'],
    queryFn: getAllRecipes as () => Promise<Recipe[]>,
    // An expired session won't fix itself; anything else gets a couple of tries.
    retry: (failures, err) => err.response?.status !== 401 && failures < 2,
  })
  const { data: drafts } = useQuery<RecipeDraftSummary[]>({
    queryKey: DRAFTS_QUERY_KEY,
    queryFn: getRecipeDrafts,
  })
  const draftCount = drafts?.length ?? 0

  // Typing stays responsive on big libraries: filtering trails the keystroke.
  const deferredQuery = useDeferredValue(filters.query)
  const activeFilters = useMemo(() => ({ ...filters, query: deferredQuery }), [filters, deferredQuery])
  const words = useMemo(() => queryWords(deferredQuery), [deferredQuery])

  const { pinned, isLoaded: pinsLoaded } = usePinnedIds()
  const { recipes: results, level } = useMemo(
    () => searchLibrary(recipes ?? [], activeFilters, pinned),
    [recipes, activeFilters, pinned],
  )

  // A filter left on can hide the very recipe being searched for. When the whole
  // library has a better answer than the filtered view, say so and offer it.
  const hasOtherFilters = filters.tags.length > 0 || filters.maxTime !== null || filters.withNotes || filters.pinnedOnly
  const hiddenMatches = useMemo(() => {
    if (!recipes || !hasOtherFilters || !words.length) return 0
    const all = searchLibrary(recipes, { query: deferredQuery, tags: [], maxTime: null, withNotes: false, pinnedOnly: false, sort: null })
    const rank: Record<MatchLevel, number> = { exact: 0, close: 1, partial: 2 }
    const better = results.length === 0 || rank[all.level] < rank[level]
    return better ? all.recipes.length : 0
  }, [recipes, hasOtherFilters, words, deferredQuery, results, level])

  // Chips keep one stable order (library-wide popularity) so nothing jumps
  // under the cursor; the counts are faceted — how many of the *current*
  // results carry each tag — and a tag that would empty the page is disabled.
  const globalTags = useMemo(() => (recipes ? tagCounts(recipes).map(([t]) => t) : []), [recipes])
  const facetCounts = useMemo(() => new Map(tagCounts(results)), [results])

  const isFiltering =
    filters.query.trim() !== '' || filters.tags.length > 0 || filters.maxTime !== null || filters.withNotes || filters.pinnedOnly

  // While browsing, pinned recipes get their own shelf above everything else.
  // (searchLibrary already puts them first; this just splits the two groups.)
  const pinnedResults = useMemo(() => results.filter(r => pinned.has(r.id)), [results, pinned])
  const otherResults = useMemo(() => results.filter(r => !pinned.has(r.id)), [results, pinned])
  const pinnedCount = useMemo(() => (recipes ?? []).filter(r => pinned.has(r.id)).length, [recipes, pinned])
  const mainList = isFiltering ? results : otherResults
  const sort = effectiveSort(activeFilters)
  const recipeCount = recipes?.length ?? 0

  // ── Sticky toolbar: show its shadow only once it's actually stuck ────────
  const hasToolbar = isLoading || recipeCount > 0
  useEffect(() => {
    const el = stuckSentinelRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [hasToolbar])

  // ── Progressive rendering: 48 at a time, more as you near the end ───────
  // Re-observed after every batch, so a sentinel still in range loads the next.
  const hasMore = mainList.length > visible
  useEffect(() => {
    const el = loadMoreRef.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) setVisible(v => v + PAGE_SIZE)
    }, { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [hasMore, visible])

  /** Bring the library to the top of the screen so results show as you type. */
  const focusSearch = useCallback(() => {
    const input = searchRef.current
    if (!input) return
    const bar = toolbarRef.current
    if (bar && bar.getBoundingClientRect().top > 8) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      bar.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
    }
    input.focus({ preventScroll: true })
  }, [])

  // "/" jumps to search from anywhere on the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      if (addOpen || isTypingTarget(e.target)) return
      e.preventDefault()
      focusSearch()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [addOpen, focusSearch])

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (filters.query) patch({ query: '' })
      else e.currentTarget.blur()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // One match: go straight to it. Several: put the phone keyboard away so
      // they can be seen, rather than guessing. Searched afresh because
      // `results` trails fast typing.
      const { recipes: hits, level: found } = searchLibrary(recipes ?? [], filters, pinned)
      if (filters.query.trim() && hits.length === 1 && found !== 'partial') router.push(`/recipe/${hits[0].id}`)
      else e.currentTarget.blur()
    }
  }

  const openAdd = (tab?: TabMode, v: 'form' | 'drafts' = 'form') => {
    setAddTab(tab)
    setAddView(v)
    setAddOpen(true)
  }

  const surprise = () => {
    const pool = results.length ? results : recipes ?? []
    if (!pool.length) return
    router.push(`/recipe/${pool[Math.floor(Math.random() * pool.length)].id}`)
  }

  const firstName = currentUser?.display_name?.trim().split(/\s+/)[0] ?? ''
  // Collapsed: the top tags, plus any selected tag from further down the list.
  const tagsShown = tagsExpanded
    ? globalTags
    : globalTags.filter((t, i) => i < INLINE_TAGS || filters.tags.includes(t))

  return (
    <main style={{ minHeight: '100vh', background: 'var(--color-canvas)', color: 'var(--color-ink)' }}>
      <div style={pageShell}>
        <AppNav />

        {/* ── Header: greeting + the ways in ─────────────────────────── */}
        <section style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '10px 20px', marginBottom: '6px' }}>
          <h1
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 'clamp(1.35rem, 3.5vw, 2.1rem)',
              fontWeight: 600,
              letterSpacing: 'var(--tracking-tight)',
              lineHeight: 1.15,
              margin: 0,
              minWidth: 0,
            }}
          >
            {greetingFor(new Date())}{firstName ? `, ${firstName}` : ''}.
          </h1>

          {/* Phones: icons only, so they share the greeting's line. */}
          <div role="group" aria-label="Add a recipe" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {draftCount > 0 && (
              <button className="h-btn h-btn--soft" onClick={() => openAdd(undefined, 'drafts')} aria-label={draftCount === 1 ? 'Resume draft' : `${draftCount} drafts`}>
                <FileText size={14} />
                <span className="sm:hidden">{draftCount}</span>
                <span className="hidden sm:inline">{draftCount === 1 ? 'Resume draft' : `${draftCount} drafts`}</span>
              </button>
            )}
            <button className="h-btn h-btn--compact" onClick={() => openAdd('url')} aria-label="Import link" title="Paste a link from any recipe site">
              <Link2 size={15} /> <span className="hidden sm:inline">Import link</span>
            </button>
            {!DEMO_MODE && (
              <button className="h-btn h-btn--compact" onClick={() => openAdd('photo')} aria-label="Scan photo" title="Snap a recipe card or cookbook page">
                <Camera size={15} /> <span className="hidden sm:inline">Scan photo</span>
              </button>
            )}
            <button className="h-btn h-btn--primary hidden sm:inline-flex" onClick={() => openAdd('manual')}>
              <Plus size={15} /> New recipe
            </button>
          </div>
        </section>

        {error && !recipes ? (
          <LoadFailed
            signedOut={error.response?.status === 401}
            onRetry={() => queryClient.refetchQueries({ type: 'active' })}
          />
        ) : !isLoading && recipeCount === 0 ? (
          <EmptyLibrary onAdd={openAdd} />
        ) : (
          <>
            {/* ── Library: search sits right under the header, above the fold
                 on every screen; it sticks to the top while you scroll ───── */}
            <section aria-label="Recipe library">
              <div ref={stuckSentinelRef} aria-hidden style={{ height: 1 }} />
              <div
                ref={toolbarRef}
                style={{
                  position: 'sticky',
                  top: 0,
                  zIndex: 20,
                  margin: '0 -20px',
                  padding: '10px 20px 10px',
                  background: 'var(--color-canvas)',
                  borderBottom: `1px solid ${stuck ? 'var(--color-border-subtle)' : 'transparent'}`,
                  boxShadow: stuck ? 'var(--shadow-sm)' : 'none',
                  transition: 'box-shadow var(--duration-base) var(--ease-standard), border-color var(--duration-base) var(--ease-standard)',
                  scrollMarginTop: 0,
                }}
              >
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                    <Search
                      size={18}
                      aria-hidden
                      style={{ position: 'absolute', left: '15px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-ink-muted)', pointerEvents: 'none' }}
                    />
                    <input
                      ref={searchRef}
                      type="search"
                      className="h-search"
                      aria-label="Search recipes by name, ingredient or tag"
                      placeholder="Recipe or ingredient…"
                      value={filters.query}
                      onChange={e => patch({ query: e.target.value })}
                      onKeyDown={onSearchKey}
                      onFocus={() => {
                        const bar = toolbarRef.current
                        if (bar && bar.getBoundingClientRect().top > 8 && window.innerWidth < 768) focusSearch()
                      }}
                      enterKeyHint="search"
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', display: 'flex', alignItems: 'center' }}>
                      {filters.query ? (
                        <button
                          className="h-btn h-btn--ghost h-btn--icon"
                          style={{ width: 30, height: 30 }}
                          aria-label="Clear search"
                          onClick={() => { patch({ query: '' }); searchRef.current?.focus() }}
                        >
                          <X size={15} />
                        </button>
                      ) : (
                        <kbd className="h-kbd hidden sm:inline" style={{ marginRight: '8px' }} title="Press / to search">/</kbd>
                      )}
                    </span>
                  </div>
                  <button
                    className="h-btn h-btn--compact"
                    style={{ height: 44 }}
                    onClick={surprise}
                    disabled={!results.length}
                    aria-label="Surprise me"
                    title={isFiltering ? 'Open a random recipe from these results' : 'Open a random recipe'}
                  >
                    <Shuffle size={16} /> <span className="hidden sm:inline">Surprise me</span>
                  </button>
                  {/* Only once the header's own New recipe button has scrolled away. */}
                  {stuck && (
                    <button className="h-btn h-btn--primary h-btn--icon hidden sm:inline-flex" style={{ width: 44, height: 44 }} onClick={() => openAdd('manual')} aria-label="New recipe" title="New recipe">
                      <Plus size={18} />
                    </button>
                  )}
                </div>

                {/* Filter chips: quick filters, then tags (faceted, AND-combined).
                     Time is one dropdown so tags are in reach without swiping. */}
                <div
                  role="group"
                  aria-label="Filters"
                  className={`no-scrollbar -mx-5 px-5 sm:mx-0 sm:px-0 ${tagsExpanded ? 'flex-wrap' : 'flex-nowrap overflow-x-auto sm:flex-wrap sm:overflow-visible'}`}
                  style={{ display: 'flex', gap: '6px', marginTop: '10px', paddingBottom: '1px' }}
                >
                  <button
                    className="h-chip"
                    aria-pressed={filters.pinnedOnly}
                    disabled={!filters.pinnedOnly && pinnedCount === 0}
                    title={pinnedCount === 0 ? 'Pin recipes to filter by them' : undefined}
                    onClick={() => patch({ pinnedOnly: !filters.pinnedOnly })}
                  >
                    <Pin size={13} /> Pinned
                  </button>
                  <select
                    className="h-chip h-chip--select"
                    aria-label="Total time"
                    data-active={filters.maxTime !== null}
                    value={filters.maxTime ?? ''}
                    onChange={e => patch({ maxTime: e.target.value ? (Number(e.target.value) as TimeLimit) : null })}
                  >
                    <option value="">Any time</option>
                    {TIME_LIMITS.map(t => <option key={t} value={t}>{timeLimitLabel(t)}</option>)}
                  </select>
                  {globalTags.length > INLINE_TAGS && (
                    <button
                      className="h-chip"
                      style={{ borderStyle: 'dashed' }}
                      aria-expanded={tagsExpanded}
                      onClick={() => setTagsExpanded(x => !x)}
                    >
                      {tagsExpanded ? <>Fewer tags <ChevronUp size={13} /></> : <>All {globalTags.length} tags <ChevronDown size={13} /></>}
                    </button>
                  )}
                  <button className="h-chip" aria-pressed={filters.withNotes} onClick={() => patch({ withNotes: !filters.withNotes })}>
                    <NotebookPen size={13} /> Family notes
                  </button>
                  <span aria-hidden style={{ width: 1, alignSelf: 'stretch', margin: '4px 4px', background: 'var(--color-border)', flexShrink: 0 }} />
                  {tagsShown.map(tag => {
                    const selected = filters.tags.includes(tag)
                    const count = facetCounts.get(tag) ?? 0
                    return (
                      <button
                        key={tag}
                        className="h-chip"
                        aria-pressed={selected}
                        disabled={!selected && count === 0}
                        title={!selected && count === 0 ? 'No recipes match this together with your other filters' : undefined}
                        onClick={() => toggleTag(tag)}
                      >
                        {tag}
                        {!selected && count > 0 && <span className="h-chip__count">{count}</span>}
                      </button>
                    )
                  })}
                </div>
              </div>

              {isLoading ? (
                <div style={{ marginTop: 18 }}><ResultsSkeleton view={view} /></div>
              ) : (
                <>
                  {/* Browsing: favourites, then what you last opened, then everything. */}
                  {!isFiltering && (
                    <>
                      {pinnedResults.length > 0 ? (
                        <div style={{ marginTop: 14 }}>
                          <SectionHeading icon={<Pin size={15} fill="currentColor" />} title="Pinned" count={pinnedResults.length} />
                          <PinnedRecipes recipes={pinnedResults} />
                        </div>
                      ) : pinsLoaded && <PinHint />}
                      <div style={{ marginTop: 14 }}>
                        <RecentlyViewed recipes={otherResults} />
                      </div>
                    </>
                  )}

                  {/* What's listed, and how it's sorted and laid out */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px 12px', margin: isFiltering ? '12px 0' : '20px 0 12px' }}>
                    <div aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      {isFiltering ? (
                        <>
                          <SectionHeading title={`${results.length} ${results.length === 1 ? 'recipe' : 'recipes'}`} flush />
                          <button className="h-btn h-btn--ghost" style={{ height: 32, padding: '0 8px' }} onClick={clearAll}>
                            <X size={13} /> Clear
                          </button>
                        </>
                      ) : (
                        <SectionHeading title={pinnedResults.length ? 'More recipes' : 'All recipes'} count={otherResults.length} flush />
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <label className="sr-only" htmlFor="sort-select">Sort recipes</label>
                      <select
                        id="sort-select"
                        className="h-select"
                        value={sort}
                        onChange={e => patch({ sort: e.target.value as SortKey })}
                      >
                        {(Object.keys(SORT_LABELS) as SortKey[])
                          .filter(k => k !== 'match' || filters.query.trim())
                          .map(k => <option key={k} value={k}>{SORT_LABELS[k]}</option>)}
                      </select>
                      <div
                        role="group"
                        aria-label="Layout"
                        style={{ display: 'inline-flex', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-pill)', padding: 2, background: 'var(--color-surface-raised)' }}
                      >
                        {([['grid', LayoutGrid, 'Cards'], ['list', List, 'Compact list']] as const).map(([v, Icon, label]) => (
                          <button
                            key={v}
                            className="h-btn h-btn--ghost h-btn--icon"
                            style={{
                              width: 30, height: 30,
                              background: view === v ? 'var(--color-brand-muted)' : undefined,
                              color: view === v ? 'var(--color-brand-text)' : undefined,
                            }}
                            aria-pressed={view === v}
                            aria-label={label}
                            title={label}
                            onClick={() => changeView(v)}
                          >
                            <Icon size={15} />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {hiddenMatches > 0 && (
                    <div
                      role="status"
                      style={{
                        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px',
                        margin: '0 0 14px', padding: '10px 14px', fontSize: '14px',
                        background: 'var(--color-brand-muted)', color: 'var(--color-brand-text)', borderRadius: 'var(--radius-lg)',
                      }}
                    >
                      <span>
                        Your filters are hiding {hiddenMatches === 1 ? 'a recipe that matches' : `${hiddenMatches} recipes that match`} “{deferredQuery.trim()}”.
                      </span>
                      <button className="h-btn" style={{ height: 32 }} onClick={clearFiltersOnly}>
                        Show {hiddenMatches === 1 ? 'it' : 'them'}
                      </button>
                    </div>
                  )}

                  {results.length === 0 ? (
                    <NoResults filters={filters} onPatch={patch} onToggleTag={toggleTag} onClear={clearAll} />
                  ) : (
                    <>
                      <LooseMatchNote level={level} query={deferredQuery.trim()} />
                      <RecipeResults recipes={mainList.slice(0, visible)} view={view} words={words} activeTags={filters.tags} pinned={pinned} />
                      {mainList.length > visible && (
                        <div ref={loadMoreRef} style={{ display: 'flex', justifyContent: 'center', marginTop: '24px' }}>
                          <button className="h-btn" onClick={() => setVisible(v => v + PAGE_SIZE)}>
                            Show more ({mainList.length - visible} left)
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </section>
          </>
        )}
      </div>

      {/* Phones: thumb-reach add button (the header/toolbar buttons cover larger screens). */}
      <button
        onClick={() => openAdd('manual')}
        aria-label="New recipe"
        className="flex sm:hidden focus-ring"
        style={{
          position: 'fixed',
          bottom: 'calc(20px + env(safe-area-inset-bottom))',
          right: '20px',
          zIndex: 30,
          width: '56px',
          height: '56px',
          borderRadius: 'var(--radius-pill)',
          background: 'var(--color-brand)',
          color: 'var(--color-canvas)',
          border: 'none',
          cursor: 'pointer',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: 'var(--shadow-brand)',
        }}
      >
        <Plus size={24} strokeWidth={2} />
      </button>

      <AddRecipeModal isOpen={addOpen} onClose={() => setAddOpen(false)} initialView={addView} initialTab={addTab} />
    </main>
  )
}

function SectionHeading({ title, count, icon, flush = false }: { title: string; count?: number; icon?: React.ReactNode; flush?: boolean }) {
  return (
    <h2
      style={{
        display: 'flex', alignItems: 'center', gap: '8px', whiteSpace: 'nowrap',
        margin: flush ? 0 : '0 0 10px',
        fontFamily: 'var(--font-display)', fontSize: '19px', fontWeight: 600, letterSpacing: 'var(--tracking-tight)',
      }}
    >
      {icon && <span style={{ color: 'var(--color-brand)', display: 'inline-flex' }}>{icon}</span>}
      {title}
      {count !== undefined && (
        <span style={{ fontFamily: 'var(--font-body)', fontSize: '13px', fontWeight: 500, color: 'var(--color-ink-muted)' }}>{count}</span>
      )}
    </h2>
  )
}

/** Says so when the search had to be loosened, so odd results aren't a mystery. */
function LooseMatchNote({ level, query }: { level: MatchLevel; query: string }) {
  if (level === 'exact' || !query) return null
  return (
    <p style={{ fontSize: '13.5px', color: 'var(--color-ink-secondary)', margin: '0 0 12px' }}>
      {level === 'close'
        ? <>Nothing spelled “{query}”. Showing the closest matches.</>
        : <>Nothing matches all of “{query}”. Showing recipes that match part of it.</>}
    </p>
  )
}

/** The library didn't load. Never let this pass for an empty library. */
function LoadFailed({ signedOut, onRetry }: { signedOut: boolean; onRetry: () => Promise<unknown> }) {
  const [retrying, setRetrying] = useState(false)
  return (
    <section role="alert" style={{ padding: '56px 0', textAlign: 'center' }}>
      <CloudOff size={28} strokeWidth={1.5} aria-hidden style={{ color: 'var(--color-ink-muted)', margin: '0 auto 14px' }} />
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '22px', fontWeight: 600, margin: '0 0 6px' }}>
        {signedOut ? 'You’ve been signed out' : 'Can’t load your recipes right now'}
      </h2>
      <p style={{ fontSize: '15px', color: 'var(--color-ink-secondary)', margin: '0 auto 20px', maxWidth: 380 }}>
        {signedOut ? 'Sign in again to see the family’s recipes.' : 'Hestia isn’t answering. Check your connection, then try again.'}
      </p>
      {signedOut ? (
        <Link href="/login" className="h-btn h-btn--primary">Sign in</Link>
      ) : (
        <button
          className="h-btn h-btn--primary"
          disabled={retrying}
          onClick={async () => {
            setRetrying(true)
            try { await onRetry() } finally { setRetrying(false) }
          }}
        >
          {retrying ? 'Trying…' : 'Try again'}
        </button>
      )}
    </section>
  )
}

/** Shown in the pinned shelf's place until something is pinned. */
function PinHint() {
  return (
    <p
      style={{
        display: 'flex', alignItems: 'center', gap: '10px',
        margin: '14px 0 0', padding: '10px 14px',
        fontSize: '13.5px', color: 'var(--color-ink-secondary)',
        border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-lg)',
      }}
    >
      <Pin size={15} style={{ color: 'var(--color-brand)', flexShrink: 0 }} />
      <span>
        Pin the recipes you make most and they&rsquo;ll stay up here. Use the pin on any recipe card
        <span className="hidden sm:inline"> (it shows when you hover)</span>.
      </span>
    </p>
  )
}

function NoResults({
  filters,
  onPatch,
  onToggleTag,
  onClear,
}: {
  filters: LibraryFilters
  onPatch: (p: Partial<LibraryFilters>) => void
  onToggleTag: (t: string) => void
  onClear: () => void
}) {
  // Offer each active constraint as a one-tap removal — the fastest way out of a dead end.
  const constraints: Array<{ key: string; label: string; remove: () => void }> = [
    ...(filters.query.trim() ? [{ key: 'q', label: `“${filters.query.trim()}”`, remove: () => onPatch({ query: '' }) }] : []),
    ...filters.tags.map(t => ({ key: `t:${t}`, label: t, remove: () => onToggleTag(t) })),
    ...(filters.maxTime ? [{ key: 'time', label: timeLimitLabel(filters.maxTime), remove: () => onPatch({ maxTime: null }) }] : []),
    ...(filters.withNotes ? [{ key: 'notes', label: 'Family notes', remove: () => onPatch({ withNotes: false }) }] : []),
    ...(filters.pinnedOnly ? [{ key: 'pinned', label: 'Pinned', remove: () => onPatch({ pinnedOnly: false }) }] : []),
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '48px 20px', textAlign: 'center' }}>
      <h3 style={{ fontFamily: 'var(--font-display)', fontSize: '20px', fontWeight: 600, margin: '0 0 6px' }}>No recipes match</h3>
      <p style={{ fontSize: '14px', color: 'var(--color-ink-secondary)', margin: '0 0 16px', maxWidth: 360 }}>
        Remove a filter to widen the search:
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: '6px', marginBottom: '14px' }}>
        {constraints.map(c => (
          <button key={c.key} className="h-chip" onClick={c.remove} aria-label={`Remove ${c.label}`}>
            {c.label} <X size={12} />
          </button>
        ))}
      </div>
      {constraints.length > 1 && (
        <button className="h-btn h-btn--ghost" onClick={onClear}>Clear everything</button>
      )}
    </div>
  )
}

function EmptyLibrary({ onAdd }: { onAdd: (tab: TabMode) => void }) {
  const ways: Array<{ tab: TabMode; icon: typeof PenLine; title: string; body: string }> = [
    { tab: 'manual', icon: PenLine, title: 'Type it in', body: 'Grandma’s card, from memory, or your own invention.' },
    { tab: 'url', icon: Link2, title: 'Import a link', body: 'Paste any recipe site — we pull out the ingredients and steps.' },
    ...(!DEMO_MODE
      ? [{ tab: 'photo' as TabMode, icon: Camera, title: 'Scan a photo', body: 'Snap a recipe card or cookbook page.' }]
      : []),
  ]
  return (
    <section style={{ padding: '32px 0', textAlign: 'center' }}>
      <div
        style={{
          width: 64, height: 64, borderRadius: 'var(--radius-lg)', background: 'var(--color-brand-muted)',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', marginBottom: 16,
        }}
      >
        <BookOpen size={28} strokeWidth={1.5} style={{ color: 'var(--color-brand)' }} />
      </div>
      <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '22px', fontWeight: 600, margin: '0 0 6px' }}>Your hearth is waiting</h2>
      <p style={{ fontSize: '15px', color: 'var(--color-ink-secondary)', margin: '0 auto 24px', maxWidth: 360 }}>
        Add the first family recipe. Pick whichever is easiest:
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, maxWidth: 720, margin: '0 auto', textAlign: 'left' }}>
        {ways.map(w => (
          <button
            key={w.tab}
            className="h-card"
            onClick={() => onAdd(w.tab)}
            style={{ padding: '18px', cursor: 'pointer', font: 'inherit', textAlign: 'left' }}
          >
            <w.icon size={20} style={{ color: 'var(--color-brand)' }} />
            <span style={{ display: 'block', fontFamily: 'var(--font-display)', fontSize: '17px', fontWeight: 600, color: 'var(--color-ink)', marginTop: 10 }}>
              {w.title}
            </span>
            <span style={{ display: 'block', fontSize: '13.5px', color: 'var(--color-ink-secondary)', marginTop: 4, lineHeight: 1.5 }}>{w.body}</span>
          </button>
        ))}
      </div>
    </section>
  )
}
