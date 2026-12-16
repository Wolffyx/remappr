// Pattern check: no GoF pattern (-) — rejected — App's onConnect lifted into a module and split into open / publish, so the start page and the sidebar's Switch device share one connect path; plain async functions.
import { toast } from 'sonner'
import type { Transport } from '@firmware'
import { pickAdapter, UserCancelledError } from '@firmware'
import type { KeyboardService } from '@firmware/service'
import type { LockState } from '@firmware/types'
import { failoverLink } from '@firmware/linkMerge'
import { rememberConnectedDeviceName } from '@/transport/web-serial'
import { ensureFirmwareClientsLoaded } from '@/transport/adapter/firmwareClients'
import { getTransports } from '@/lib/transports'
import { withSaveMode } from '@/lib/saveMode'
import { withUnlockPrompt } from '@/lib/unlockPrompt'
import useConnectionStore, {
    isClosingOnPurpose,
    readLockState,
    type OpenDevices,
} from '@/stores/connectionStore'
import { confirmLeave } from '@/stores/leaveGuardStore'
import undoRedoStore from '@/stores/undoRedoStore'
import useUserSettingsStore from '@/stores/userSettingsStore'
import { linkRank, listDevices } from './listDevices'
import type { DeviceWithTransport } from './types'
import { noteConnectError } from './diagnostics'
import { linkKey } from './deviceKey'
import useDeviceMemoryStore from '@/stores/deviceMemoryStore'

export type Communication = 'serial' | 'ble' | 'hid'

// Abort a connect that hangs (a silent / half-flashed device) so the UI
// recovers instead of sitting on "Connecting" forever. Generous enough not to
// trip a slow-but-valid BLE link.
const CONNECT_TIMEOUT_MS = 15_000

// How long a dropped link waits for the device's other link to be listed
// (usb-ids plan Q18), and how often it looks meanwhile.
const FAILOVER_WINDOW_MS = 2_000
const FAILOVER_POLL_MS = 250

// How often the dongle is asked whether the node shown through it is still
// connected (its own roster poll is the 30 s battery one).
const NODE_WATCH_MS = 2_000

/** A device whose adapter handshake succeeded, not yet shown. */
interface OpenedDevice {
    service: KeyboardService
    /** The connected service as the app holds it (save mode, unlock prompt). */
    wrapped: KeyboardService
    abort: AbortController
}

/** Toast a failed connect, except when the user cancelled a picker. */
export function reportConnectError(e: unknown, fallback: string): void {
    if (e instanceof UserCancelledError) return
    if (e instanceof DOMException && e.name === 'NotFoundError') return
    if (e instanceof Error) {
        noteConnectError(e.message)
        toast.error(fallback, { description: e.message })
    }
}

/** Run the adapter handshake on `t`. Null (after a toast) when no adapter
 *  takes the device or the handshake fails or times out. Shows nothing. */
async function openDevice(
    t: Transport,
    communication: Communication,
): Promise<OpenedDevice | null> {
    const adapter = await pickAdapter(t, { transportKind: communication })
    if (!adapter) {
        noteConnectError('No firmware adapter handled the device.')
        toast.error('Failed to connect to the selected device.', {
            description: 'No firmware adapter handled the device.',
        })
        return null
    }
    // Fresh controller per attempt: the handshake can hang on a silent device,
    // so a timeout aborts it (adapter.connect honours the signal).
    const abort = new AbortController()
    const timeout = setTimeout(
        () => abort.abort(new Error('Connection timed out')),
        CONNECT_TIMEOUT_MS,
    )
    try {
        const service = await adapter.connect(t, abort.signal)
        // Re-apply a previously imported QMK/VIA/Keychron layout BEFORE the
        // service is exposed, so the first keymap read already reflects it
        // (and never races the editor's own first read on the transport).
        await service.sideload?.restoreCached?.().catch((err: unknown) => {
            console.warn('Failed to restore cached layout', err)
        })
        // Save mode (Settings → Communication → Auto-save) and, for an
        // 'actions' lock (Vial), the unlock-and-retry prompt.
        const wrapped = withUnlockPrompt(
            withSaveMode(service, useUserSettingsStore.getState().autosave),
        )
        return { service, wrapped, abort }
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        noteConnectError(message)
        toast.error('Failed to connect to the selected device.', {
            description: message,
        })
        return null
    } finally {
        clearTimeout(timeout)
    }
}

/** The connected link told its uid only now (BLE cannot before connecting):
 *  remember it for later listings, and give it to the connected device so a
 *  drop can fail over to the device's other links. */
function rememberLinkUid(
    uid: string | undefined,
    communication: Communication,
): void {
    const store = useConnectionStore.getState()
    const link = store.lastConnectedDevice
    // Only a link that did not tell its uid when listed (a node opened through
    // its dongle knows its own, which is not the dongle's).
    if (!uid || !link || link.uid) return
    useDeviceMemoryStore
        .getState()
        .recordLinkUid(linkKey(communication, link), uid)
    store.setLastConnectedDevice({ ...link, uid })
}

/** Show an opened device as the connected one. With its lock state known,
 *  everything up to the service landing in the store runs in one tick. */
async function publishDevice(
    opened: OpenedDevice,
    communication: Communication,
    lockState?: LockState,
): Promise<void> {
    const store = useConnectionStore.getState()
    // Disconnect aborts whichever controller is live.
    store.setConnectionAbort(opened.abort)
    // Once: a second close report must not cut a failover short.
    let closed = false
    opened.service.onClosed((): void => {
        if (closed) return
        closed = true
        void linkClosed(opened, communication)
    })
    rememberLinkUid(opened.service.deviceInfo.uid, communication)
    store.setDeviceName(opened.service.deviceInfo.name)
    if (communication === 'serial') {
        rememberConnectedDeviceName(opened.service.deviceInfo.name)
    }
    await store.publishService(opened.wrapped, communication, lockState)
    // The client's own notes on how this connection was made (e.g. it had to
    // fall back to a reduced mode) — shown once, never silent.
    for (const notice of opened.service.connectNotices ?? []) {
        toast[notice.level](notice.title, { description: notice.description })
    }
}

/** Connect `t` from the start page. Resolves true once the device is shown,
 *  false when the handshake failed (already reported). */
export async function connectTransport(
    t: Transport,
    communication: Communication,
): Promise<boolean> {
    const opened = await openDevice(t, communication)
    if (!opened) return false
    await publishDevice(opened, communication)
    return true
}

/** A node opened through the dongle `opened` holds, by its uid. */
interface OpenedNode {
    id: number
    view: KeyboardService
}

/** Open the node `uid` through the dongle `opened` (usb-ids plan §12.6). */
async function openRelayedNode(
    opened: OpenedDevice,
    uid: string,
): Promise<OpenedNode> {
    const nodes = opened.service.nodes
    const node = (await nodes?.list())?.find((n) => n.uid === uid)
    if (!nodes || !node) throw new Error('The dongle does not list this device')
    if (!node.secured)
        throw new Error('The device is asleep or still connecting')
    return { id: node.id, view: await nodes.open(node.id) }
}

/** activeNodeId of a member view: past every dongle short-id (u16), so a
 *  member never marks a dongle node with the same number as open. */
const MEMBER_VIEW_ID = 0x10000

/** Open cluster member `uid` through the coordinator, or the dongle, that
 *  `opened` holds (its `members` facade finds the coordinator). */
async function openRelayedMember(
    opened: OpenedDevice,
    uid: string,
): Promise<OpenedNode> {
    const members = opened.service.members
    const member = (await members?.list())?.find((m) => m.uid === uid)
    if (!members || !member)
        throw new Error('The cluster does not list this device now')
    return { id: MEMBER_VIEW_ID + member.shortId, view: await members.open(uid) }
}

/** Open `target`'s transport and run the handshake; null (after a toast)
 *  when that fails. A node behind a dongle opens the dongle, then the node
 *  through it (`node`). */
async function openTarget(
    target: DeviceWithTransport,
): Promise<(OpenedDevice & { node?: OpenedNode }) | null> {
    const { device, transport, relay } = target
    let opened: OpenedDevice | null = null
    try {
        await ensureFirmwareClientsLoaded()
        const rpc = await transport.pick_and_connect!.connect(
            relay?.parent ?? device,
        )
        opened = await openDevice(rpc, transport.communication)
        if (!opened || !relay || !device.uid) return opened
        const node = relay.member
            ? await openRelayedMember(opened, device.uid)
            : await openRelayedNode(opened, device.uid)
        return { ...opened, node }
    } catch (e) {
        console.error('Connection error:', e)
        if (opened) {
            await opened.service.disconnect().catch(() => undefined)
            opened.abort.abort('Node not opened')
        }
        reportConnectError(e, 'Failed to connect to the selected device.')
        return null
    }
}

/** The devices open now, for closing once the switch no longer shows them. */
function openDevices(): OpenDevices {
    const { service, parentService, connectionAbort } =
        useConnectionStore.getState()
    return { service, parentService, connectionAbort }
}

/** Show `opened` as `target`, with a fresh edit history, in one store update:
 *  the screen goes from the device left straight to the next one, never
 *  through the start page. */
async function showTarget(
    target: DeviceWithTransport,
    opened: OpenedDevice & { node?: OpenedNode },
): Promise<void> {
    const lockState = await readLockState(opened.wrapped)
    const store = useConnectionStore.getState()
    undoRedoStore.getState().reset()
    store.resetConnection()
    // The whole device: its stable `key` (USB serial) must survive the switch.
    store.setLastConnectedDevice(target.device)
    await publishDevice(opened, target.transport.communication, lockState)
    // A node behind the dongle: its view, the dongle kept under it.
    if (opened.node) {
        store.showNode(opened.node.view, opened.node.id)
        // shortcut: no failover watch for a cluster member yet (it watches the
        // dongle's node list); add one reading members.list() if needed.
        if (!target.relay?.member) watchRelayedNode(target, opened, opened.node.id)
    }
}

/** Close the current device, then open `target`; the device left stays on
 *  screen meanwhile. A failed open lands on the start page. */
async function closeThenOpen(target: DeviceWithTransport): Promise<boolean> {
    const store = useConnectionStore.getState()
    await store.closeDevices(openDevices())
    const opened = await openTarget(target)
    if (!opened) {
        store.resetConnection()
        store.setConnectionAbort(new AbortController())
        return false
    }
    await showTarget(target, opened)
    return true
}

/** Open `target` beside the current device, show it, then close the device
 *  left, so a failed open leaves the user where they were. */
async function openThenClose(target: DeviceWithTransport): Promise<boolean> {
    const opened = await openTarget(target)
    if (!opened) return false
    const left = openDevices()
    await showTarget(target, opened)
    await useConnectionStore.getState().closeDevices(left)
    return true
}

/** A switch or a failover is running; another click waits for it instead
 *  of racing it. */
let switching = false

/** The device `uid`'s best other link listed within the failover window,
 *  null when none shows up or `shown()` turns false (the device was closed
 *  on purpose meanwhile). */
async function findFailover(
    uid: string,
    isDropped: (d: DeviceWithTransport) => boolean,
    shown: () => boolean,
): Promise<DeviceWithTransport | null> {
    const deadline = Date.now() + FAILOVER_WINDOW_MS
    for (;;) {
        const links = (await listDevices(getTransports())).flatMap((d) => [
            d,
            ...(d.others ?? []),
        ])
        if (!shown()) return null
        const next = failoverLink(
            links,
            uid,
            (d) => d.device.uid,
            linkRank,
            isDropped,
        )
        if (next) return next
        if (Date.now() + FAILOVER_POLL_MS >= deadline) return null
        await new Promise((r) => setTimeout(r, FAILOVER_POLL_MS))
    }
}

/**
 * The link `opened` was shown over closed (usb-ids plan Q18). When nothing
 * closed it on purpose and the same device (identity uid) is listed over
 * another link, reopen it there and keep the screen; otherwise clear the
 * connection as before (back to the start page).
 */
async function linkClosed(
    opened: OpenedDevice,
    communication: Communication,
): Promise<void> {
    const closed = (): void =>
        useConnectionStore.getState().serviceClosed(opened.wrapped)
    // A disconnect or a switch aborts the controller or replaces the service.
    const shown = (): boolean => {
        const { service, parentService } = useConnectionStore.getState()
        return (
            !isClosingOnPurpose(opened.wrapped) &&
            !opened.abort.signal.aborted &&
            (service === opened.wrapped || parentService === opened.wrapped)
        )
    }
    const dropped = useConnectionStore.getState().lastConnectedDevice
    if (switching || !dropped?.uid || !shown()) return closed()
    switching = true
    try {
        const target = await findFailover(
            dropped.uid,
            (d) =>
                d.device.id === dropped.id &&
                d.transport.communication === communication,
            shown,
        )
        const next = target && (await openTarget(target))
        if (!target || !next) return closed()
        if (!shown()) {
            // Closed on purpose while the other link opened: drop it too.
            await next.service.disconnect().catch(() => undefined)
            next.abort.abort('Device closed during failover')
            return
        }
        const left = openDevices()
        await showTarget(target, next)
        await useConnectionStore.getState().closeDevices(left)
        toast.info(`Reconnected over ${target.transport.label}`)
    } finally {
        switching = false
    }
}

/**
 * While the node `id` is shown through the dongle `opened`, ask the dongle
 * every NODE_WATCH_MS whether the node is still connected. When it is not and
 * the same device (identity uid) is listed over another link, switch there;
 * otherwise keep the node shown, as before. A failed read is a busy relay,
 * not a dropped node. Stops once the node is no longer shown.
 */
function watchRelayedNode(
    target: DeviceWithTransport,
    opened: OpenedDevice,
    id: number,
): void {
    const uid = target.device.uid
    const dongleId = target.relay?.parent.id
    const nodes = opened.service.nodes
    if (!uid || !nodes) return
    const shown = (): boolean => {
        const { parentService, activeNodeId } = useConnectionStore.getState()
        return (
            !isClosingOnPurpose(opened.wrapped) &&
            !opened.abort.signal.aborted &&
            parentService === opened.wrapped &&
            activeNodeId === id
        )
    }
    const timer = setInterval(() => void check(), NODE_WATCH_MS)
    const check = async (): Promise<void> => {
        if (!shown()) return clearInterval(timer)
        if (switching) return
        const listed = await nodes.list().catch(() => null)
        if (!listed || listed.find((n) => n.id === id)?.secured) return
        switching = true
        try {
            const links = (await listDevices(getTransports())).flatMap((d) => [
                d,
                ...(d.others ?? []),
            ])
            const next = failoverLink(
                links,
                uid,
                (d) => d.device.uid,
                linkRank,
                (d) => d.relay?.parent.id === dongleId,
            )
            if (!next || !shown()) return
            // Like a switch: the dongle left closes on purpose, and on a
            // single-link transport (Electron holds one HID device) opening
            // the other link would close it first.
            const store = useConnectionStore.getState()
            store.setSwitching(true)
            const sameLink =
                !!next.transport.singleLink &&
                store.communication === next.transport.communication
            const moved = sameLink
                ? await closeThenOpen(next)
                : await openThenClose(next)
            if (moved) toast.info(`Reconnected over ${next.transport.label}`)
            // Moved, or lost on the way (closeThenOpen lands on the start
            // page): this node is no longer shown either way.
            if (moved || sameLink) clearInterval(timer)
        } finally {
            useConnectionStore.getState().setSwitching(false)
            switching = false
        }
    }
}

/**
 * Switch from the connected device to `target`. Asks first when the current
 * device holds unsaved edits. Opens the new device before closing the old
 * one, so a failed connect leaves the user where they were and a good one
 * never passes through the start page — except on a single-link transport
 * already holding the current device, where opening would close it first.
 * Resolves true once `target` is shown; false while another switch runs.
 */
export async function switchToDevice(
    target: DeviceWithTransport,
): Promise<boolean> {
    if (switching) return false
    switching = true
    const store = useConnectionStore.getState()
    // The device left closes during the switch; its close must not clear
    // the connection on the way to the next one.
    store.setSwitching(true)
    try {
        const { service, communication } = useConnectionStore.getState()
        if (!(await confirmLeave(service))) return false
        const sameLink =
            !!target.transport.singleLink &&
            communication === target.transport.communication
        return sameLink
            ? await closeThenOpen(target)
            : await openThenClose(target)
    } finally {
        store.setSwitching(false)
        switching = false
    }
}
