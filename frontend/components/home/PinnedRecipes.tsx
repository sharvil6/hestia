'use client'

import Link from 'next/link'
import { Clock } from 'lucide-react'
import type { Recipe } from '@hestia/shared/types'
import { formatMinutes, totalTime } from '@/lib/recipeFilters'
import { PinButton, Thumb } from './RecipeResults'

/**
 * The favourites, as small same-size shortcuts rather than full tiles: a dozen
 * pins still leave the library in view. Two across on phones, four on desktop.
 * On touch screens the unpin button would crowd the title, so unpinning happens
 * on the recipe page or under the Pinned filter.
 */
export default function PinnedRecipes({ recipes }: { recipes: Recipe[] }) {
  return (
    <ul className="pinned-grid">
      {recipes.map(r => {
        const time = totalTime(r)
        return (
          <li key={r.id} className="h-tile" style={{ position: 'relative', minWidth: 0 }}>
            <Link href={`/recipe/${r.id}`} className="h-card pinned-tile" title={r.title}>
              <Thumb recipe={r} size={52} />
              <span style={{ minWidth: 0, flex: 1 }}>
                <span className="pinned-tile__title line-clamp-2">{r.title}</span>
                {time > 0 && (
                  <span className="hidden sm:flex" style={{ alignItems: 'center', gap: 4, marginTop: 3, fontSize: 12.5, color: 'var(--color-ink-muted)', fontVariantNumeric: 'tabular-nums' }}>
                    <Clock size={12} aria-hidden /> {formatMinutes(time)}
                  </span>
                )}
              </span>
            </Link>
            <PinButton recipe={r} pinned style={{ position: 'absolute', top: '50%', right: 10, transform: 'translateY(-50%)' }} />
          </li>
        )
      })}
    </ul>
  )
}
