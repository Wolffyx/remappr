// Pattern check: no GoF pattern (-) — rejected — a hook merging three device sources (listed transports, dongle nodes, demo set) into one RosterEntry list; each source is one small builder function.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Bluetooth, Keyboard, Usb, type LucideIcon } from 'lucide-react'
import { DEMO_DEVICES, type DemoDeviceId } from '@firmware'
import type { DeviceForm, DeviceKind } from '@firmware/devices/types'
import type { NodeView } from '@firmware/service'
import { getTransports, subscribeToTransportChanges } from '@/lib/transports'
import { DEVICE_KIND_LABEL, FORM_LABEL } from '@/lib/devices/labels'
import { switchToDevice } from '@/features/connection/connectTransport'
import { listDevices } from '@/features/connection/listDevices'
import { deviceKey } from '@/features/connection/deviceKey'
import { nodeKey, useNodeRoster } from '@/features/connection/nodeRoster'
import type { DeviceWithTransport } from '@/features/connection/types'
import { rememberNodeUids } from '@/features/connection/rememberDevices'
import {
    connectDemo,
    useActiveDemo,
} from '@/features/connection/demo/connectDemo'
import { FORM_ICON, KIND_ICON } from '@/features/devices/formIcons'
import useConnectionStore from '@/stores/connectionStore'
import useDevicePreviewStore, {
    type DevicePreviewSnapshot,
} from '@/stores/devicePreviewStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'
import { shownBattery } from '@/features/battery/battery'
import { useDeviceBattery } from '@/features/battery/useDeviceBattery'
import {
    withDongleLink,
    type RosterEntry,
    type RosterGroup,
    type RosterKind,
} from './roster'

const FORM_KIND: Readonly<Record<DeviceForm, RosterKind>> = {
    keyboard: 'keyboard',
    macropad: 'keyboard',
    mouse: 'mouse',
    gamepad: 'pad',
    flightstick: 'stick',
}

const NODE_KIND: Readonly<Record<DeviceKind, RosterKind>> = {
    keyboard: 'keyboard',
    mouse: 'mouse',
    joystick: 'pad',
    dongle: 'other',
}

const USB: RosterGroup = { id: 'usb', label: 'USB', kind: 'direct' }
const BLE: RosterGroup = { id: 'ble', label: 'Bluetooth', kind: 'direct' }
const DEMO: RosterGroup = { id: 'demo', label: 'Demo devices', kind: 'demo' }
const VIA_DONGLE: RosterGroup = {
    id: 'via-dongle',
    label: 'Via dongle',
    kind: 'dongle',
}
const CLUSTER: RosterGroup = {
    id: 'cluster-members',
    label: 'Cluster members',
    kind: 'dongle',
}

/** The devices this computer can connect to now, refreshed when one is
 *  plugged in or removed. Lists nothing while `enabled` is false. */
function useListedDevices(enabled: boolean): DeviceWithTransport[] {
    const [devices, setDevices] = useState<DeviceWithTransport[]>([])
    useEffect(() => {
        if (!enabled) return
        let live = true
        const transports = getTransports()
        const load = (): void => {
            void listDevices(transports).then((found) => {
                if (live) setDevices(found)
            })
        }
        load()
        const off = subscribeToTransportChanges(load)
        return (): void => {
            live = false
            off()
        }
    }, [enabled])
    return enabled ? devices : []
}

/** How a node is reached now: through the dongle once its session is up. */
function nodeLink(n: NodeView): string {
    if (n.secured) return 'via dongle'
    return n.online ? 'connecting' : 'asleep'
}

/** What the last session on a device saw of it, else how it is attached. */
function describe(
    d: DeviceWithTransport,
    snapshot: DevicePreviewSnapshot | undefined,
): { icon: LucideIcon; label: string; kind: RosterKind } {
    const form = snapshot?.device?.model.form
    if (form)
        return {
            icon: FORM_ICON[form],
            label: FORM_LABEL[form],
            kind: FORM_KIND[form],
        }
    if (snapshot) return { icon: Keyboard, label: 'Keyboard', kind: 'keyboard' }
    if (d.transport.isWireless)
        return { icon: Bluetooth, label: 'Device', kind: 'other' }
    return { icon: Usb, label: 'Device', kind: 'other' }
}

/**
 * The listed device a connection without a known id came from (a browser
 * pick): the only one on its kind of transport carrying the connected
 * device's name. Undefined when none or several do.
 */
function matchListed(
    listed: readonly DeviceWithTransport[],
    name: string,
    communication: string | null,
): string | undefined {
    const hits = listed.filter(
        (d) =>
            d.transport.communication === communication &&
            d.device.label.trim() === name,
    )
    return hits.length === 1 ? hits[0].device.id : undefined
}

/** Open a node through its dongle; a refusal (an asleep or busy node) says
 *  why instead of failing silently. */
async function openNodeOrToast(
    openNode: (id: number) => Promise<void>,
    id: number,
): Promise<void> {
    try {
        await openNode(id)
    } catch (e) {
        toast.error('Failed to open the device', {
            description: e instanceof Error ? e.message : String(e),
        })
    }
}

function demoEntries(activeId: DemoDeviceId | null): RosterEntry[] {
    return DEMO_DEVICES.map((d) => ({
        key: `demo:${d.id}`,
        name: d.name,
        detail: `${FORM_LABEL[d.form]}${d.ready ? '' : ' · no layout'}`,
        icon: FORM_ICON[d.form],
        kind: FORM_KIND[d.form],
        group: DEMO,
        online: true,
        active: d.id === activeId,
        open: () => connectDemo(d.id),
    }))
}

/**
 * Every device the editor can switch to now, the open one marked active.
 * Opening an entry asks about unsaved edits first, like every device switch.
 */
export function useDeviceRoster(): {
    entries: RosterEntry[]
    refresh: () => void
} {
    const service = useConnectionStore((s) => s.service)
    const parentService = useConnectionStore((s) => s.parentService)
    const activeNodeId = useConnectionStore((s) => s.activeNodeId)
    const currentId = useConnectionStore((s) => s.lastConnectedDevice?.id)
    const currentKey = useConnectionStore((s) => s.lastConnectedDevice?.key)
    const deviceName = useConnectionStore((s) => s.deviceName)
    const communication = useConnectionStore((s) => s.communication)
    const openNode = useConnectionStore((s) => s.openNode)
    const returnToParent = useConnectionStore((s) => s.returnToParent)
    const snapshots = useDevicePreviewStore((s) => s.snapshots)
    const memory = useDeviceMemoryStore((s) => s.devices)
    const activeDemo = useActiveDemo((s) => s.id)
    const markDeviceUsed = useUserSettingsStore((s) => s.markDeviceUsed)

    const demo = !!service?.capabilities.demo
    const listed = useListedDevices(!!service && !demo)
    const dongle = parentService ?? service
    // The dongle landing's roster too: polled, and a failed read keeps the
    // last good list.
    const roster = useNodeRoster(demo ? undefined : dongle?.nodes)
    const nodes = roster.nodes
    const dongleName = dongle?.deviceInfo.name?.trim() || 'Dongle'
    const dongleId = currentKey ?? dongleName
    /** A node's roster key before it tells its uid (per dongle). */
    const nodeRosterKey = useCallback(
        (n: NodeView): string => `node:${dongleId}:${nodeKey(n)}`,
        [dongleId],
    )
    const refreshRoster = roster.refresh
    const refresh = useCallback((): void => {
        refreshRoster().catch((e: unknown) => {
            console.warn('Failed to list nodes', e)
        })
    }, [refreshRoster])
    // The open device's own reading: its threshold, and fresher than a roster.
    const battery = useDeviceBattery(service)

    const entries = useMemo((): RosterEntry[] => {
        if (!service) return []
        if (demo) {
            return demoEntries(activeDemo).map((e) =>
                e.active && battery ? { ...e, battery } : e,
            )
        }
        const name = deviceName?.trim() || service.deviceInfo.name || 'Device'
        const selfId = currentId ?? matchListed(listed, name, communication)
        // The node shown through its dongle, when it was opened as a listed
        // device (usb-ids plan §12.6): its dongle is the receiver under it.
        const shownRelay = listed.find((d) => d.relay && d.device.id === selfId)
        const out: RosterEntry[] = listed.map((d) => {
            const key = deviceKey(d.device)
            const { icon, label, kind } = describe(d, snapshots[key])
            // A node opened as a listed device stays its own entry; a dongle
            // whose node view is open is the parent to go back to.
            const current = d.relay
                ? d.device.id === selfId
                : d.device.id === selfId ||
                  d.device.id === shownRelay?.relay?.parent.id
            const shown = current && (!!d.relay || !parentService)
            const via = d.relay
                ? d.relay.member
                    ? `via ${d.relay.parent.label}`
                    : 'via dongle'
                : d.transport.isWireless
                  ? 'Bluetooth'
                  : 'USB'
            return {
                key: `dev:${key}`,
                name: memory[key]?.nickname ?? d.device.label,
                detail: `${d.receiver ? 'Receiver' : label} · ${via}`,
                icon,
                kind,
                group: d.relay
                    ? d.relay.member
                        ? CLUSTER
                        : VIA_DONGLE
                    : d.transport.isWireless
                      ? BLE
                      : USB,
                online: d.relay ? d.relay.secured : true,
                active: shown,
                ...(shown && battery ? { battery } : {}),
                open: async (): Promise<void> => {
                    if (current && !shown) return returnToParent()
                    if (current) return
                    await switchToDevice(d)
                },
            }
        })
        const relayKeys = new Set(
            listed
                .filter((d) => d.relay)
                .map((d) => `dev:${deviceKey(d.device)}`),
        )
        const dongleGroup: RosterGroup = {
            id: `dongle:${dongleId}`,
            label: dongleName,
            kind: 'dongle',
        }
        for (const n of nodes) {
            const kindLabel = n.kind ? DEVICE_KIND_LABEL[n.kind] : 'Node'
            const active = n.id === activeNodeId
            const nodeBattery =
                active && battery
                    ? battery
                    : n.battery
                      ? shownBattery(n.battery)
                      : undefined
            // The same device listed over USB or BLE (same uid) is one entry
            // (Q21): that link opens it, the dongle is noted as another way.
            const i = n.uid
                ? out.findIndex((e) => e.key === `dev:${n.uid}`)
                : -1
            if (i >= 0) {
                const merged = withDongleLink(
                    out[i],
                    n.secured,
                    active,
                    nodeBattery,
                )
                // A node listed through this dongle already says so.
                out[i] = relayKeys.has(out[i].key)
                    ? { ...merged, detail: out[i].detail }
                    : merged
                continue
            }
            out.push({
                key: n.uid ? `dev:${n.uid}` : nodeRosterKey(n),
                name: (n.uid && memory[n.uid]?.nickname) || n.label,
                detail: `${kindLabel} · ${nodeLink(n)}`,
                icon: n.kind ? KIND_ICON[n.kind] : Keyboard,
                kind: n.kind ? NODE_KIND[n.kind] : 'other',
                group: dongleGroup,
                // Opening relays through the node's secure session.
                online: n.secured,
                active,
                ...(nodeBattery ? { battery: nodeBattery } : {}),
                open: () => openNodeOrToast(openNode, n.id),
            })
        }
        if (out.some((e) => e.active)) return out
        // A device not on any listable transport (web simple-connect): still
        // the one being edited, so it leads the roster.
        return [
            {
                key: `self:${name}`,
                name,
                detail: service.deviceInfo.firmware,
                icon: Keyboard,
                kind: 'keyboard',
                group: USB,
                online: true,
                active: true,
                ...(battery ? { battery } : {}),
                open: async () => {},
            },
            ...out,
        ]
    }, [
        service,
        demo,
        activeDemo,
        listed,
        snapshots,
        memory,
        currentId,
        dongleId,
        dongleName,
        nodeRosterKey,
        parentService,
        returnToParent,
        nodes,
        activeNodeId,
        openNode,
        deviceName,
        communication,
        battery,
    ])

    // A node that told its uid keeps the pins and recents of its old key.
    useEffect(() => {
        rememberNodeUids(
            new Map(
                nodes.flatMap((n): [string, string][] =>
                    n.uid ? [[nodeRosterKey(n), `dev:${n.uid}`]] : [],
                ),
            ),
        )
    }, [nodes, nodeRosterKey])

    const activeKey = entries.find((e) => e.active)?.key
    useEffect(() => {
        if (activeKey) markDeviceUsed(activeKey)
    }, [activeKey, markDeviceUsed])

    return { entries, refresh }
}
