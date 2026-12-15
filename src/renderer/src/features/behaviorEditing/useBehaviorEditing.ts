// pattern-check: skip — store-reading hook re-rendering on the facade's change events.
import { useEffect, useReducer } from 'react'

import useConnectionStore from '@/stores/connectionStore'
import useDynamicCatalogStore from '@/stores/dynamicCatalogStore'

import { behaviorEditingOf, type BehaviorEditingApi } from './api'

/** The connected device's behavior-editing facade; re-renders on every draft
 *  change and keeps the key picker's macro tiles in step, so a new entry can
 *  be bound right away. */
export function useBehaviorEditing(): BehaviorEditingApi | undefined {
    const service = useConnectionStore((s) => s.service)
    const api = behaviorEditingOf(service)
    const [, bump] = useReducer((n: number) => n + 1, 0)
    useEffect(() => {
        if (!api) return
        return api.onChange(() => {
            bump()
            void useDynamicCatalogStore.getState().refresh(service)
        })
    }, [api, service])
    return api
}
