'use client'

import Link from 'next/link'
import type { Recipe } from '@hestia/shared/types'
import { Clock, NotebookPen, Pin, Users } from 'lucide-react'
import { useTogglePin } from '@/lib/pins'
import { formatMinutes, mainIngredients, matchReason, noteCount, totalTime, type ViewMode } from '@/lib/recipeFilters'

const metaStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  fontSize: '12.5px',
  color: 'var(--color-ink-muted)',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums',
}

function Meta({ recipe }: { recipe: Recipe }) {
  const time = totalTime(recipe)
  const notes = noteCount(recipe)
  return (
    <>
      {time > 0 && (
        <span style={metaStyle} title="Total time">
          <Clock size={12} aria-hidden />
          {formatMinutes(time)}
        </span>
      )}
      {recipe.original_yield ? (
        <span style={metaStyle} title="Serves">
          <Users size={12} aria-hidden style={{ color: 'var(--color-sage)' }} />
          {recipe.original_yield}
        </span>
      ) : null}
      {notes > 0 && (
        <span style={metaStyle} title={`${notes} family ${notes === 1 ? 'note' : 'notes'}`}>
          <NotebookPen size={12} aria-hidden style={{ color: 'var(--color-brand)' }} />
          {notes}
        </span>
      )}
    </>
  )
}

function TagPills({ recipe, max, activeTags, singleLine = false }: { recipe: Recipe; max: number; activeTags: string[]; singleLine?: boolean }) {
  const tags = recipe.tags ?? []
  if (!tags.length) return null
  // Lead with the tags the user is filtering by, so the card shows why it's here.
  const ordered = [...tags].sort((a, b) => Number(activeTags.includes(b.name)) - Number(activeTags.includes(a.name)))
  const shown = ordered.slice(0, max)
  const extra = tags.length - shown.length
  return (
    <span style={{ display: 'inline-flex', gap: '4px', flexWrap: singleLine ? 'nowrap' : 'wrap', minWidth: 0, overflow: singleLine ? 'hidden' : undefined }}>
      {shown.map(t => (
        <span
          key={t.id}
          style={{
            fontSize: '11px',
            fontWeight: 500,
            color: 'var(--color-sage-text)',
            background: 'var(--color-sage-muted)',
            borderRadius: 'var(--radius-pill)',
            padding: '2px 8px',
            letterSpacing: 'var(--tracking-label)',
            textTransform: 'uppercase',
            lineHeight: 1.5,
            whiteSpace: 'nowrap',
            ...(singleLine ? { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, flexShrink: 1 } : null),
          }}
        >
          {t.name}
        </span>
      ))}
      {extra > 0 && (
        <span style={{ fontSize: '11px', color: 'var(--color-ink-muted)', alignSelf: 'center', flexShrink: 0 }}>+{extra}</span>
      )}
    </span>
  )
}

function MatchHint({ reason }: { reason: { label: string; text: string } }) {
  return (
    <p className="line-clamp-1" style={{ margin: 0, color: 'var(--color-ink-secondary)' }}>
      <span style={{ color: 'var(--color-ink-muted)' }}>{reason.label} </span>
      {reason.text}
    </p>
  )
}

/**
 * Pin toggle. A sibling of the card's link (never inside it — a button within
 * an <a> is invalid and would navigate). Pinned: always shown, filled. Not
 * pinned: appears on hover / keyboard focus, and always on touch screens.
 */
export function PinButton({
  recipe,
  pinned,
  style,
}: {
  recipe: Pick<Recipe, 'id' | 'title'>
  pinned: boolean
  style?: React.CSSProperties
}) {
  const toggle = useTogglePin()
  const label = pinned ? `Unpin ${recipe.title}` : `Pin ${recipe.title} to the top`
  return (
    <button
      type="button"
      className="pin-btn"
      aria-pressed={pinned}
      aria-label={label}
      title={pinned ? 'Unpin' : 'Pin to the top'}
      onClick={e => {
        e.preventDefault()
        e.stopPropagation()
        toggle.mutate({ recipeId: recipe.id, pin: !pinned })
      }}
      style={style}
    >
      <Pin size={15} strokeWidth={2} fill={pinned ? 'currentColor' : 'none'} />
    </button>
  )
}

/**
 * Text-first tiles: most family recipes have no photo, so none is shown and no
 * space is held for one. Every tile has the same slots at fixed heights (up to
 * two title lines and two blurb lines, a tag row, a details row), so rows line
 * up whatever a recipe does or doesn't have. The blurb follows the title
 * directly; spare room collects above the tags. Phones drop the tag row.
 */
function GridCard({ recipe, words, activeTags, pinned }: { recipe: Recipe; words: string[]; activeTags: string[]; pinned: boolean }) {
  const reason = matchReason(recipe, words)
  // The match line already names an ingredient, so don't list them again under it.
  const blurb = recipe.description?.trim() || (reason ? '' : mainIngredients(recipe))
  return (
    <div className="h-tile" style={{ position: 'relative', height: '100%' }}>
      <Link href={`/recipe/${recipe.id}`} className="h-card recipe-tile">
        <div className="recipe-tile__text">
          <h3 className="recipe-tile__title line-clamp-2" title={recipe.title}>{recipe.title}</h3>
          {/* While searching, one of the two lines says why the recipe matched. */}
          <div className="recipe-tile__blurb">
            {reason && <MatchHint reason={reason} />}
            {blurb && <p className={reason ? 'line-clamp-1' : 'line-clamp-2'} style={{ margin: 0 }}>{blurb}</p>}
          </div>
        </div>
        <div className="recipe-tile__tags">
          <TagPills recipe={recipe} max={2} activeTags={activeTags} singleLine />
        </div>
        <div className="recipe-tile__meta">
          <Meta recipe={recipe} />
        </div>
      </Link>
      <PinButton recipe={recipe} pinned={pinned} />
    </div>
  )
}

function ListRow({ recipe, words, activeTags, pinned }: { recipe: Recipe; words: string[]; activeTags: string[]; pinned: boolean }) {
  const reason = matchReason(recipe, words)
  const blurb = recipe.description?.trim() || mainIngredients(recipe)
  return (
    <li className="h-tile" style={{ position: 'relative' }}>
      {/* Right padding leaves room for the pin button laid over the row's end. */}
      <Link href={`/recipe/${recipe.id}`} className="h-row" style={{ paddingRight: 52 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3
            className="line-clamp-1"
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: '16px',
              fontWeight: 600,
              color: 'var(--color-ink)',
              letterSpacing: 'var(--tracking-snug)',
              lineHeight: 1.35,
              margin: 0,
            }}
          >
            {recipe.title}
          </h3>
          {reason ? (
            <div style={{ fontSize: '13px', marginTop: '2px' }}><MatchHint reason={reason} /></div>
          ) : blurb ? (
            <p className="line-clamp-1" style={{ fontSize: '13px', color: 'var(--color-ink-muted)', margin: '2px 0 0' }}>
              {blurb}
            </p>
          ) : null}
          {/* Phones: time / serves / notes tuck under the title so it keeps the width. */}
          <div className="flex sm:hidden" style={{ flexWrap: 'wrap', gap: '2px 10px', marginTop: '3px' }}>
            <Meta recipe={recipe} />
          </div>
        </div>
        <div className="hidden md:flex" style={{ alignItems: 'center', justifyContent: 'flex-end', width: '220px', flexShrink: 0 }}>
          <TagPills recipe={recipe} max={2} activeTags={activeTags} />
        </div>
        {/* Fixed-width column on wider screens so times line up row to row. */}
        <div className="hidden sm:flex justify-end md:justify-start md:w-[175px]" style={{ flexWrap: 'wrap', gap: '2px 10px', maxWidth: '175px', flexShrink: 0 }}>
          <Meta recipe={recipe} />
        </div>
      </Link>
      <PinButton recipe={recipe} pinned={pinned} style={{ position: 'absolute', top: '50%', right: 10, transform: 'translateY(-50%)' }} />
    </li>
  )
}

export function ResultsSkeleton({ view }: { view: ViewMode }) {
  if (view === 'list') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '14px', padding: '10px 12px' }}>
            <div style={{ flex: 1 }}>
              <div className="skeleton" style={{ height: 16, width: '45%', marginBottom: 8 }} />
              <div className="skeleton" style={{ height: 12, width: '70%' }} />
            </div>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div className="recipe-grid">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="recipe-tile recipe-tile--skeleton">
          <div className="recipe-tile__text">
            <div className="skeleton" style={{ height: 18, width: '70%', marginBottom: 12 }} />
            <div className="skeleton" style={{ height: 12, width: '95%', marginBottom: 8 }} />
            <div className="skeleton" style={{ height: 12, width: '60%' }} />
          </div>
          <div className="recipe-tile__tags"><div className="skeleton" style={{ height: 18, width: '45%' }} /></div>
          <div className="recipe-tile__meta"><div className="skeleton" style={{ height: 12, width: '40%' }} /></div>
        </div>
      ))}
    </div>
  )
}

export default function RecipeResults({
  recipes,
  view,
  words,
  activeTags,
  pinned,
}: {
  recipes: Recipe[]
  view: ViewMode
  words: string[]
  activeTags: string[]
  pinned: Set<string>
}) {
  if (view === 'list') {
    return (
      <ul className="recipe-list">
        {recipes.map(r => (
          <ListRow key={r.id} recipe={r} words={words} activeTags={activeTags} pinned={pinned.has(r.id)} />
        ))}
      </ul>
    )
  }
  return (
    <div className="recipe-grid">
      {recipes.map(r => (
        <GridCard key={r.id} recipe={r} words={words} activeTags={activeTags} pinned={pinned.has(r.id)} />
      ))}
    </div>
  )
}
