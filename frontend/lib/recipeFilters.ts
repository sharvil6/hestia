import type { Recipe } from '@hestia/shared/types'

// Pure search / filter / sort logic for the home library. Kept out of the page
// so the rules are easy to read in one place.

export type SortKey = 'match' | 'recent' | 'az' | 'quick' | 'notes'
export type ViewMode = 'grid' | 'list'
export type TimeLimit = 15 | 30 | 60

export const TIME_LIMITS: TimeLimit[] = [15, 30, 60]

export const SORT_LABELS: Record<SortKey, string> = {
  match: 'Best match',
  recent: 'Newest',
  az: 'A–Z',
  quick: 'Quickest',
  notes: 'Most notes',
}

export interface LibraryFilters {
  query: string
  tags: string[]
  maxTime: TimeLimit | null
  withNotes: boolean
  pinnedOnly: boolean
  sort: SortKey | null // null = automatic (best match while searching, else newest)
}

export function totalTime(r: Recipe): number {
  return (r.prep_time || 0) + (r.cook_time || 0)
}

export function formatMinutes(min: number): string {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h} hr ${m} min` : `${h} hr`
}

export function timeLimitLabel(t: TimeLimit): string {
  return t === 60 ? 'Under 1 hr' : `Under ${t} min`
}

export function noteCount(r: Recipe): number {
  return r.annotations?.length ?? 0
}

const STAPLE = /^((kosher |sea |table )?salt|(black |ground )*pepper|salt and pepper|water|(olive|vegetable|canola|neutral|cooking) oil|oil)$/i

/** "chicken stock, orzo, lemons": what a recipe is made of, for tiles with no description. */
export function mainIngredients(r: Recipe, max = 5): string {
  const names = (r.ingredients ?? [])
    // Scraped items carry asides: "(8 ounce) can tomato sauce", "onion, diced".
    .map(i => i.item.replace(/\([^)]*\)/g, ' ').split(',')[0].replace(/\s+/g, ' ').trim())
    .filter(n => n && !STAPLE.test(n))
  const text = [...new Set(names)].slice(0, max).join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Tag name → number of recipes carrying it, most common first. */
export function tagCounts(recipes: Recipe[]): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const r of recipes) {
    for (const t of r.tags ?? []) {
      if (t.name) counts.set(t.name, (counts.get(t.name) ?? 0) + 1)
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

// ─── Text search ────────────────────────────────────────────────
// Built for how people type in a kitchen: accents, plurals and filler words don't
// matter, and near-miss spellings still find the recipe.

const FILLER = new Set(['a', 'an', 'and', 'the', 'of', 'with', 'in', 'for', 'to', 'recipe', 'recipes'])

/** Lower-case, without accents or apostrophes: "Jalapeño" → "jalapeno", "Mom's" → "moms". */
function normalize(s: string | null | undefined): string {
  return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase()
}

/** The words worth searching for. Falls back to every word if all are filler. */
export function queryWords(q: string): string[] {
  const all = normalize(q).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const useful = all.filter(w => !FILLER.has(w))
  return useful.length ? useful : all
}

/** Rough singular, so "tomatoes" finds "tomato". Singulars already match plurals. */
function singular(w: string): string {
  if (w.length < 4 || w.endsWith('ss')) return w
  if (w.endsWith('ies') && w.length > 5) return w.slice(0, -2) // berries → berri, cookies → cooki
  if (/(oes|shes|ches|sses|xes)$/.test(w)) return w.slice(0, -2)
  return w.endsWith('s') ? w.slice(0, -1) : w
}

interface Field {
  text: string
  words: string[]
}

interface SearchIndex {
  title: Field
  tags: Field
  ingredients: Field
  description: Field
  notes: Field
}

function field(parts: Array<string | null | undefined>): Field {
  const words = normalize(parts.join(' ')).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return { text: ` ${words.join(' ')}`, words }
}

// Normalising every recipe on each keystroke adds up; recipes are immutable
// query results, so index each one once.
const indexCache = new WeakMap<Recipe, SearchIndex>()

function indexOf(r: Recipe): SearchIndex {
  let ix = indexCache.get(r)
  if (!ix) {
    ix = {
      title: field([r.title]),
      tags: field((r.tags ?? []).map(t => t.name)),
      ingredients: field((r.ingredients ?? []).map(i => i.item)),
      description: field([r.description]),
      notes: field((r.annotations ?? []).flatMap(a => [a.content, a.author_name])),
    }
    indexCache.set(r, ix)
  }
  return ix
}

/** Edit distance (with swapped neighbours as one edit), giving up past `max`. */
function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1)
      row.push(d)
    }
    if (Math.min(...row) > max) return false
    prev2 = prev
    prev = row
  }
  return prev[b.length] <= max
}

/** How well one search word hits a field: 1 whole word, 0.8 word start, 0.5 inside a word, 0 none. */
function hit(f: Field, word: string, fuzzy: boolean): number {
  const stem = singular(word)
  if (f.words.some(w => w === word || singular(w) === stem)) return 1
  if (f.text.includes(` ${stem}`)) return 0.8
  // Two letters inside a word is noise ("in" in "chicken"); three is a real match.
  if (stem.length >= 3 && f.text.includes(stem)) return 0.5
  if (fuzzy && stem.length >= 4) {
    const max = stem.length >= 8 ? 2 : 1
    if (f.words.some(w => w[0] === stem[0] && withinEdits(singular(w), stem, max))) return 0.4
  }
  return 0
}

/**
 * exact: every word matches somewhere. close: every word matches, allowing
 * typos. partial: only some of the words match.
 */
export type MatchLevel = 'exact' | 'close' | 'partial'

/**
 * Relevance of a recipe for a query, or 0 when it doesn't match. Title hits
 * weigh most, so "chicken" ranks Chicken Tikka above a soup that contains some.
 */
function matchScore(r: Recipe, words: string[], level: MatchLevel): number {
  if (words.length === 0) return 1
  const ix = indexOf(r)
  const fuzzy = level !== 'exact'
  let score = 0
  for (const w of words) {
    const best = Math.max(
      10 * hit(ix.title, w, fuzzy),
      6 * hit(ix.tags, w, fuzzy),
      4 * hit(ix.ingredients, w, fuzzy),
      2 * hit(ix.description, w, fuzzy),
      1.5 * hit(ix.notes, w, fuzzy),
    )
    if (best === 0 && level !== 'partial') return 0
    score += best
  }
  // Typing a recipe's full name puts it first: "lasagna" → Lasagna, then Alysia's Lasagna.
  if (ix.title.text === ` ${words.join(' ')}`) score += 5
  return score
}

/**
 * Why a recipe is in the results when its title doesn't say so, for the small
 * hint on each tile: the ingredient, or the family note, that matched.
 */
export function matchReason(r: Recipe, words: string[]): { label: string; text: string } | null {
  if (words.length === 0) return null
  const ix = indexOf(r)
  const unexplained = words.filter(w => !hit(ix.title, w, true))
  for (const w of unexplained) {
    // Exact hits first, so a typo-level match never outranks the real one.
    for (const fuzzy of [false, true]) {
      const ing = (r.ingredients ?? []).find(i => i.item && hit(field([i.item]), w, fuzzy))
      if (ing) return { label: 'Uses', text: ing.item }
    }
    if (hit(ix.tags, w, true) || hit(ix.description, w, true)) continue
    const note = (r.annotations ?? []).find(a => hit(field([a.content, a.author_name]), w, true))
    if (note) return { label: note.author_name ? `${note.author_name}:` : 'Note:', text: note.content }
  }
  return null
}

export function effectiveSort(f: LibraryFilters): SortKey {
  if (f.sort && !(f.sort === 'match' && !f.query.trim())) return f.sort
  return f.query.trim() ? 'match' : 'recent'
}

export interface LibraryResults {
  recipes: Recipe[]
  /** How loosely the search had to match to find anything. */
  level: MatchLevel
}

/**
 * Filter + sort the library. If no recipe matches every search word, retry
 * allowing typos, then accept recipes matching only some of the words: a cook
 * who misspells "lasagna" should get lasagna, not an empty page.
 *
 * While browsing or filtering, pinned recipes come first. While searching, the
 * best match wins and pins only break ties, so a favourite that merely contains
 * chicken never sits above Chicken Noodle Soup.
 */
export function searchLibrary(recipes: Recipe[], f: LibraryFilters, pinned: Set<string> = new Set()): LibraryResults {
  const words = queryWords(f.query)
  const candidates = recipes.filter(r => {
    if (f.pinnedOnly && !pinned.has(r.id)) return false
    if (f.tags.length && !f.tags.every(tag => r.tags?.some(t => t.name === tag))) return false
    if (f.maxTime) {
      const t = totalTime(r)
      if (t <= 0 || t > f.maxTime) return false
    }
    return !(f.withNotes && noteCount(r) === 0)
  })

  let level: MatchLevel = 'exact'
  let scored: Array<{ r: Recipe; score: number }> = []
  for (level of ['exact', 'close', 'partial'] as const) {
    // "partial" only means something with two or more words to split up.
    if (level === 'partial' && words.length < 2) break
    const l = level
    scored = candidates.map(r => ({ r, score: matchScore(r, words, l) })).filter(s => s.score > 0)
    if (scored.length || !words.length) break
  }

  const pinRank = (r: Recipe) => (pinned.has(r.id) ? 0 : 1)
  const byRecent = (a: Recipe, b: Recipe) =>
    new Date(b.created_at).getTime() - new Date(a.created_at).getTime()

  switch (effectiveSort(f)) {
    case 'match':
      scored.sort((a, b) => b.score - a.score || pinRank(a.r) - pinRank(b.r) || a.r.title.localeCompare(b.r.title))
      break
    case 'az':
      scored.sort((a, b) => a.r.title.localeCompare(b.r.title))
      break
    case 'quick':
      // Recipes with no time recorded sink to the bottom rather than read as "0 min".
      scored.sort((a, b) => (totalTime(a.r) || Infinity) - (totalTime(b.r) || Infinity) || a.r.title.localeCompare(b.r.title))
      break
    case 'notes':
      scored.sort((a, b) => noteCount(b.r) - noteCount(a.r) || byRecent(a.r, b.r))
      break
    default:
      scored.sort((a, b) => byRecent(a.r, b.r))
  }
  const ordered = scored.map(s => s.r)
  // Array.sort is stable, so each group keeps the chosen order.
  if (pinned.size && !words.length) ordered.sort((a, b) => pinRank(a) - pinRank(b))
  return { recipes: ordered, level }
}

// ─── URL (de)serialisation ──────────────────────────────────────

const SORT_KEYS: SortKey[] = ['match', 'recent', 'az', 'quick', 'notes']

export function filtersFromParams(p: URLSearchParams): LibraryFilters & { view: ViewMode | null } {
  const time = Number(p.get('time'))
  const sort = p.get('sort') as SortKey | null
  const view = p.get('view')
  return {
    query: p.get('q') ?? '',
    tags: (p.get('tags') ?? '').split(',').map(s => s.trim()).filter(Boolean),
    maxTime: (TIME_LIMITS as number[]).includes(time) ? (time as TimeLimit) : null,
    withNotes: p.get('notes') === '1',
    pinnedOnly: p.get('pinned') === '1',
    sort: sort && SORT_KEYS.includes(sort) ? sort : null,
    view: view === 'list' || view === 'grid' ? view : null,
  }
}

export function filtersToSearch(f: LibraryFilters, view: ViewMode | null): string {
  const p = new URLSearchParams()
  if (f.query.trim()) p.set('q', f.query)
  if (f.tags.length) p.set('tags', f.tags.join(','))
  if (f.maxTime) p.set('time', String(f.maxTime))
  if (f.withNotes) p.set('notes', '1')
  if (f.pinnedOnly) p.set('pinned', '1')
  if (f.sort) p.set('sort', f.sort)
  if (view) p.set('view', view)
  const s = p.toString()
  return s ? `?${s}` : ''
}
