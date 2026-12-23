'use client'

import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { RecipePin } from '@hestia/shared/types'
import { getPins, pinRecipe, unpinRecipe } from '@/lib/api'

export const PINS_QUERY_KEY = ['pins'] as const

/** The signed-in user's pinned recipe ids, for quick "is this pinned?" checks. */
export function usePinnedIds(): { pinned: Set<string>; isLoaded: boolean } {
  const { data, isSuccess } = useQuery<RecipePin[]>({ queryKey: PINS_QUERY_KEY, queryFn: getPins })
  const pinned = useMemo(() => new Set((data ?? []).map(p => p.recipe_id)), [data])
  return { pinned, isLoaded: isSuccess }
}

/**
 * Pin / unpin with the change shown instantly. The server calls are idempotent,
 * so a rollback on failure plus a refetch afterwards always converges.
 */
export function useTogglePin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ recipeId, pin }: { recipeId: string; pin: boolean }) =>
      pin ? pinRecipe(recipeId) : unpinRecipe(recipeId),
    onMutate: async ({ recipeId, pin }) => {
      await queryClient.cancelQueries({ queryKey: PINS_QUERY_KEY })
      const previous = queryClient.getQueryData<RecipePin[]>(PINS_QUERY_KEY)
      queryClient.setQueryData<RecipePin[]>(PINS_QUERY_KEY, (old = []) => {
        const rest = old.filter(p => p.recipe_id !== recipeId)
        return pin ? [{ recipe_id: recipeId, pinned_at: new Date().toISOString() }, ...rest] : rest
      })
      return { previous }
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(PINS_QUERY_KEY, ctx.previous)
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: PINS_QUERY_KEY })
    },
  })
}
