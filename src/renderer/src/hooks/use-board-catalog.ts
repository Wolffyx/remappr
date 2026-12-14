// pattern-check: skip — one shared zustand slice over the client's loadCatalog;
// the hook only reads it and reloads when the configured sources change.
//
// The merged boards catalog (boards plan §4.7): the configured sources in
// priority order, then the built-in snapshot, always last, so the app works
// offline and with no sources. Clash warnings name both sources; a source
// that cannot be read is left out and reported in `errors`.
import { useEffect } from 'react'
import { create } from 'zustand'
import {
    type BoardSource,
    type Catalog,
    type CatalogClashWarning,
    type CatalogLoadResult,
    builtinBoardSource,
    getBuiltinCatalog,
    loadCatalog,
} from '@firmware/config'
import { type BoardSourceConfig, createBoardSource } from '@/lib/boardSources'
import useUserSettingsStore from '@/stores/userSettingsStore'

/** Loads @p configs, then the built-in snapshot, into one catalog. A source
 *  that cannot be made (no desktop bridge, bad repo) is an error, not a throw. */
export async function buildBoardCatalog(
    configs: readonly BoardSourceConfig[],
    make: (cfg: BoardSourceConfig) => BoardSource = createBoardSource,
): Promise<CatalogLoadResult> {
    const errors: CatalogLoadResult['errors'] = []
    const sources: BoardSource[] = []
    for (const cfg of configs) {
        try {
            sources.push(make(cfg))
        } catch (e) {
            errors.push({ sourceId: cfg.id, message: (e as Error).message })
        }
    }
    const r = await loadCatalog([...sources, builtinBoardSource()])
    return { ...r, errors: [...errors, ...r.errors] }
}

interface CatalogState {
    catalog: Catalog
    warnings: CatalogClashWarning[]
    errors: CatalogLoadResult['errors']
    loading: boolean
    /** The source list the catalog was loaded from. */
    key: string | null
}

const useCatalogStore = create<CatalogState>()(() => ({
    catalog: getBuiltinCatalog(),
    warnings: [],
    errors: [],
    loading: false,
    key: null,
}))

let seq = 0

/** (Re)loads the catalog for @p configs; a later call wins over a slower one. */
export async function reloadBoardCatalog(
    configs: readonly BoardSourceConfig[],
): Promise<void> {
    const mine = ++seq
    useCatalogStore.setState({ loading: true, key: JSON.stringify(configs) })
    try {
        const r = await buildBoardCatalog(configs)
        if (mine === seq)
            useCatalogStore.setState({
                catalog: r.catalog,
                warnings: r.warnings,
                errors: r.errors,
                loading: false,
            })
    } catch (e) {
        if (mine === seq)
            useCatalogStore.setState({
                loading: false,
                errors: [{ sourceId: '', message: (e as Error).message }],
            })
    }
}

/** The merged catalog of the configured board sources plus the built-in one. */
export function useBoardCatalog(): Omit<CatalogState, 'key'> & {
    refresh: () => Promise<void>
} {
    const configs = useUserSettingsStore((s) => s.boardSources)
    const state = useCatalogStore()
    const key = JSON.stringify(configs)
    useEffect(() => {
        if (useCatalogStore.getState().key !== key)
            void reloadBoardCatalog(configs)
    }, [key, configs])
    return {
        catalog: state.catalog,
        warnings: state.warnings,
        errors: state.errors,
        loading: state.loading,
        refresh: () => reloadBoardCatalog(configs),
    }
}
