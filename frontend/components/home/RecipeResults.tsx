'use client'

import Link from 'next/link'
import type { Recipe } from '@hestia/shared/types'
import { Clock, Flame, NotebookPen, Pin, Users } from 'lucide-react'
import { mediaUrl } from '@/lib/media'
import { useTogglePin } from '@/lib/pins'
import { formatMinutes, matchReason, noteCount, totalTime, type ViewMode } from '@/lib/recipeFilters'

/** Small square thumbnail: the cover, or a tinted flame when there is none. */
export function Thumb({ recipe, size }: { recipe: Pick<Recipe, 'title'> & { cover_image?: string | null }; size: number }) {
  const radius = size >= 56 ? 'var(--radius-md)' : 'var(--radius-sm)'
  if (recipe.cover_image) {
    return (
      <img
        src={mediaUrl(recipe.cover_image)}
        alt=""
        loading="lazy"
        style={{ width: size, height: size, objectFit: 'cover', borderRadius: radius, flexShrink: 0, display: 'block' }}
      />
    )
  }
  return (
    <span
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: 'var(--color-brand-muted)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Flame size={Math.round(size * 0.4)} strokeWidth={1.5} style={{ color: 'var(--color-brand)', opacity: 0.7 }} />
    </span>
  )
}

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
 * Every tile has the same skeleton — cover area, two-line title, two-line
 * blurb, a tag row and a details row — with each slot a fixed height, so tiles
 * line up in tidy rows whatever a recipe does or doesn't have. Phones show two
 * tiles across, so they drop the blurb and tags and keep cover, title and time.
 */
function GridCard({ recipe, words, activeTags, pinned }: { recipe: Recipe; words: string[]; activeTags: string[]; pinned: boolean }) {
  const reason = matchReason(recipe, words)
  return (
    <div className="h-tile" style={{ position: 'relative', height: '100%' }}>
      <Link href={`/recipe/${recipe.id}`} className="h-card" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {/* overflow: hidden makes aspect-ratio win over the photo's own height. */}
        <div style={{ aspectRatio: '16 / 9', background: 'var(--color-brand-muted)', flexShrink: 0, overflow: 'hidden' }}>
          {recipe.cover_image ? (
            <img
              src={mediaUrl(recipe.cover_image)}
              alt=""
              loading="lazy"
              style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            <div aria-hidden style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Flame size={28} strokeWidth={1.5} style={{ color: 'var(--color-brand)', opacity: 0.6 }} />
            </div>
          )}
        </div>
        <div className="h-tile__body">
          <h3
            className="h-tile__title line-clamp-2"
            title={recipe.title}
            style={{
              fontFamily: 'var(--font-display)',
              fontWeight: 600,
              color: 'var(--color-ink)',
              letterSpacing: 'var(--tracking-snug)',
              lineHeight: 1.3,
              height: '2.6em', // always two lines tall
              margin: 0,
            }}
          >
            {recipe.title}
          </h3>
          {/* Two lines, always: the blurb, or why the search matched plus one line of
              blurb. On phones only the match line, and only while searching. */}
          <div className={`h-tile__blurb ${words.length ? '' : 'hidden sm:block'}`}>
            {reason && <MatchHint reason={reason} />}
            {recipe.description && (
              <p className={`hidden ${reason ? 'sm:line-clamp-1' : 'sm:line-clamp-2'}`} style={{ margin: 0, color: 'var(--color-ink-muted)' }}>
                {recipe.description}
              </p>
            )}
          </div>
          <div className="hidden sm:flex" style={{ height: '22px', marginTop: '8px', alignItems: 'center', minWidth: 0 }}>
            <TagPills recipe={recipe} max={2} activeTags={activeTags} singleLine />
          </div>
          <div style={{ height: '18px', marginTop: 'auto', paddingTop: '6px', boxSizing: 'content-box', display: 'flex', alignItems: 'center', gap: '10px', overflow: 'hidden' }}>
            <Meta recipe={recipe} />
          </div>
        </div>
      </Link>
      <PinButton recipe={recipe} pinned={pinned} style={{ position: 'absolute', top: 10, right: 10 }} />
    </div>
  )
}

function ListRow({ recipe, words, activeTags, pinned }: { recipe: Recipe; words: string[]; activeTags: string[]; pinned: boolean }) {
  const reason = matchReason(recipe, words)
  return (
    <li className="h-tile" style={{ position: 'relative' }}>
      {/* Right padding leaves room for the pin button laid over the row's end. */}
      <Link href={`/recipe/${recipe.id}`} className="h-row" style={{ paddingRight: 52 }}>
        <Thumb recipe={recipe} size={48} />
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
          ) : recipe.description ? (
            <p className="line-clamp-1" style={{ fontSize: '13px', color: 'var(--color-ink-muted)', margin: '2px 0 0' }}>
              {recipe.description}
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
        <div className="hidden sm:flex justify-end md:justify-start md:w-[150px]" style={{ flexWrap: 'wrap', gap: '2px 10px', maxWidth: '150px', flexShrink: 0 }}>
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
            <div className="skeleton" style={{ width: 48, height: 48, flexShrink: 0 }} />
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
        <div
          key={i}
          style={{
            background: 'var(--color-surface-raised)',
            border: '1px solid var(--color-border-subtle)',
            borderRadius: 'var(--radius-xl)',
            overflow: 'hidden',
            boxShadow: 'var(--shadow-xs)',
          }}
        >
          <div className="skeleton" style={{ aspectRatio: '16 / 9', borderRadius: 0 }} />
          <div className="h-tile__body">
            <div className="skeleton" style={{ height: 18, width: '70%', marginBottom: 26 }} />
            <div className="skeleton hidden sm:block" style={{ height: 13, width: '90%', marginBottom: 6 }} />
            <div className="skeleton hidden sm:block" style={{ height: 13, width: '60%', marginBottom: 14 }} />
            <div className="skeleton hidden sm:block" style={{ height: 18, width: '45%', marginBottom: 10 }} />
            <div className="skeleton" style={{ height: 12, width: '40%' }} />
          </div>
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
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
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
