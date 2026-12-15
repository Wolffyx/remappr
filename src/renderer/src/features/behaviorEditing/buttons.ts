// pattern-check: skip — accessor for the optional layered button map of a mouse / joystick service plus pure cell-state helpers; no state.
//
// Plan v3 §1 button contract, as the app shows it: position N is button N. On
// the base layer `transparent` is the button's native behavior; above it,
// transparent falls through to the layer below. `none` blocks the press. A
// direct action (TBL_ACTION_BINDING) wins over every layer, so the engine
// binding under it is shadowed until the user switches that button to the
// engine.
import type { KeyboardService } from '@firmware'
import type { ConfigDevice } from '@firmware/config/device'
import type { CanonAction } from '@firmware/config/types'

/** One layer of the button map: position N = button N. */
export interface NodeButtonLayer {
    name: string
    bindings: CanonAction[]
}

/** The app's view of the optional `buttons` member a mouse or joystick
 *  service has when its image runs the behavior engine. Structural, so the
 *  app needs no client internals; the client's NodeButtonMapApi satisfies it. */
export interface NodeButtonMapApi {
    readonly positions: number
    readonly maxLayers: number
    readOnly(): boolean
    /** Base first; [] while the device holds no keymap (every button native). */
    layers(): NodeButtonLayer[]
    /** Positions a direct action owns (it wins over every layer). */
    shadowed(): ReadonlySet<number>
    setBinding(layer: number, position: number, action: CanonAction): void
    addLayer(name?: string): number
    removeLayer(layer: number): void
    onChanged(cb: () => void): () => void
}

/** The service's layered button map, when its image has a behavior engine. */
export function buttonsOf(
    service: KeyboardService | null | undefined,
): NodeButtonMapApi | undefined {
    return (service as { buttons?: NodeButtonMapApi } | null | undefined)
        ?.buttons
}

export type ButtonCellState = 'native' | 'fallsThrough' | 'blocked' | 'engine'

/** What a button does on `layer` by its binding alone. */
export function cellState(
    action: CanonAction | undefined,
    layer: number,
): ButtonCellState {
    if (!action || action.type === 'transparent')
        return layer === 0 ? 'native' : 'fallsThrough'
    return action.type === 'none' ? 'blocked' : 'engine'
}

/** Bindings of `layer`, padded with `transparent` up to `positions` (the
 *  draft holds no keymap yet, or a short layer). */
export function layerBindings(
    layers: readonly { bindings: readonly CanonAction[] }[],
    layer: number,
    positions: number,
): CanonAction[] {
    const b = layers[layer]?.bindings ?? []
    return Array.from(
        { length: positions },
        (_, i) => b[i] ?? ({ type: 'transparent' } as CanonAction),
    )
}

/** `doc` with button `position`'s direct action cleared, so the engine keymap
 *  drives it; null when no direct action owns it. */
export function withoutDirect(
    doc: ConfigDevice,
    position: number,
): ConfigDevice | null {
    const next = structuredClone(doc)
    const section = (next.mouse ?? next.joystick) as
        | { buttonActions?: (object | null)[] }
        | undefined
    if (!section?.buttonActions?.[position]) return null
    section.buttonActions[position] = null
    return next
}
