'use client'

import Link from 'next/link'
import { useMemo } from 'react'
import type { Recipe } from '@hestia/shared/types'
import { useRecentRecipeIds } from '@/lib/recentRecipes'
import { Thumb } from './RecipeResults'

const LIMIT = 8

/**
 * One slim row of the recipes this device opened lately: the "I was just
 * looking at that" shortcut, without taking the space a panel would. Pass only
 * unpinned recipes; the pinned ones are already on screen right above.
 */
export default function RecentlyViewed({ recipes }: { recipes: Recipe[] }) {
  const recentIds = useRecentRecipeIds()
  const items = useMemo(() => {
    const byId = new Map(recipes.map(r => [r.id, r]))
    return recentIds.map(id => byId.get(id)).filter((r): r is Recipe => !!r).slice(0, LIMIT)
  }, [recipes, recentIds])

  if (items.length === 0) return null

  return (
    <nav aria-label="Recently viewed" style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
      <span
        style={{
          fontSize: '11px', fontWeight: 600, letterSpacing: 'var(--tracking-label)', textTransform: 'uppercase',
          color: 'var(--color-ink-muted)', whiteSpace: 'nowrap', flexShrink: 0,
        }}
      >
        Recent
      </span>
      <ul className="no-scrollbar" style={{ listStyle: 'none', margin: 0, padding: '2px 0', display: 'flex', gap: '6px', overflowX: 'auto', minWidth: 0 }}>
        {items.map(r => (
          <li key={r.id} style={{ flexShrink: 0 }}>
            <Link href={`/recipe/${r.id}`} className="h-chip" style={{ paddingLeft: 4, gap: 8, maxWidth: 220, color: 'var(--color-ink)' }}>
              <Thumb recipe={r} size={24} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )
}
