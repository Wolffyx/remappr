// pattern-check: skip — settings section rendering diagnostics records (usb-ids plan §12.3.7, ruling Q20); one scan on mount and on demand, no abstraction.
import { useCallback, useEffect, useState } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/ui/button'
import { Badge } from '@/ui/badge'
import { getTransports, isElectron } from '@/transport'
import {
    bleDiscoveryOwner,
    hidDiscoveryOwners,
    identifyReport,
} from '@/transport/adapter/discovery'
import { lastWebHidDiagnostics } from '@/transport/web-hid'
import { listDevices } from '@/features/connection/listDevices'
import {
    bleRecords,
    hidRecord,
    type IdentityResult,
    type InterfaceDiagnostic,
    lastConnectError,
    looksLikePermission,
    parseHidDiagnostics,
} from '@/features/connection/diagnostics'
import { IpcChannels } from '@shared/ipc-types'

/** List every transport (the same scan the start page runs), then read what
 *  the HID listing recorded per interface. */
async function scan(): Promise<InterfaceDiagnostic[]> {
    const listed = await listDevices(getTransports())
    const hid = isElectron()
        ? parseHidDiagnostics(
              await window.api.invoke(IpcChannels.HID_DIAGNOSTICS),
          )
        : lastWebHidDiagnostics()
    const owners = hidDiscoveryOwners()
    return [
        ...hid.map((d) => hidRecord(d, owners, (r) => identifyReport(r)?.uid)),
        ...bleRecords(listed, bleDiscoveryOwner()),
    ]
}

const IDENTITY_TEXT: Record<IdentityResult, string> = {
    uid: 'Identified',
    'no-identity': 'No identity report',
    unreadable: 'Cannot open',
    'not-read': 'Not read before connecting',
}

/** Everything the section shows, as text to paste into a support request. */
function report(
    records: InterfaceDiagnostic[] | null,
    connectError: ReturnType<typeof lastConnectError>,
): string {
    return JSON.stringify(
        { userAgent: navigator.userAgent, connectError, records },
        null,
        2,
    )
}

const isLinux = (): boolean => /Linux/.test(navigator.userAgent)

function Row({ r }: { r: InterfaceDiagnostic }): JSX.Element {
    return (
        <tr className="border-t align-top">
            <td className="py-1.5 pr-2 uppercase">{r.transport}</td>
            <td className="py-1.5 pr-2">
                <div>{r.label}</div>
                <div className="font-mono text-xs break-all text-muted-foreground">
                    {r.id}
                </div>
            </td>
            <td className="py-1.5 pr-2 font-mono text-xs">
                {r.vidPid ?? '—'}
                {r.usage && (
                    <div className="text-muted-foreground">{r.usage}</div>
                )}
            </td>
            <td className="py-1.5 pr-2">
                <Badge variant={r.identity === 'uid' ? 'default' : 'outline'}>
                    {IDENTITY_TEXT[r.identity]}
                </Badge>
                {r.uid && (
                    <div className="font-mono text-xs text-muted-foreground">
                        {r.uid}
                    </div>
                )}
                {r.error && (
                    <div className="text-xs text-destructive">{r.error}</div>
                )}
            </td>
            <td className="py-1.5">
                {r.adapter ?? (
                    <span className="text-muted-foreground">None</span>
                )}
            </td>
        </tr>
    )
}

export function DiagnosticsSection(): JSX.Element {
    const [records, setRecords] = useState<InterfaceDiagnostic[] | null>(null)
    const [scanError, setScanError] = useState<string | null>(null)
    // Starts busy: the first scan runs on mount.
    const [busy, setBusy] = useState(true)
    const connectError = lastConnectError()

    const finish = useCallback((p: Promise<InterfaceDiagnostic[]>) => {
        let live = true
        p.then(
            (r) => live && setRecords(r),
            (e: unknown) =>
                live &&
                setScanError(e instanceof Error ? e.message : String(e)),
        ).finally(() => live && setBusy(false))
        return (): void => {
            live = false
        }
    }, [])

    const run = (): void => {
        setBusy(true)
        setScanError(null)
        finish(scan())
    }

    useEffect(() => finish(scan()), [finish])

    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(report(records, connectError))
            toast.success('Copied the diagnostics')
        } catch (e) {
            toast.error(
                `Couldn’t copy: ${e instanceof Error ? e.message : String(e)}`,
            )
        }
    }

    const permission =
        isLinux() &&
        (records?.some((r) => r.identity === 'unreadable') ||
            (connectError !== null &&
                looksLikePermission(connectError.message)))

    return (
        <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-4">
                <p className="text-sm text-muted-foreground">
                    Every USB HID and Bluetooth interface the last scan saw, and
                    why each one did or did not become a device. Use it when a
                    device is not showing.
                </p>
                <div className="flex shrink-0 gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => void copy()}
                    >
                        <Copy />
                        Copy for support
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={run}
                    >
                        <RefreshCw
                            className={busy ? 'animate-spin' : undefined}
                        />
                        Scan again
                    </Button>
                </div>
            </div>

            {permission && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                    Linux did not let the app open a HID interface. The
                    app&apos;s deb, rpm and pacman packages install the udev
                    rules that allow it; with the AppImage or tar.gz, install
                    them from the firmware&apos;s <code>tools/udev/</code>{' '}
                    folder (its README says how). Then unplug the device and
                    plug it in again.
                </div>
            )}

            {connectError && (
                <div className="text-sm">
                    <span className="font-medium">Last connect error</span> (
                    {new Date(connectError.at).toLocaleTimeString()}):{' '}
                    {connectError.message}
                </div>
            )}

            {scanError && (
                <div className="text-sm text-destructive">
                    Scan failed: {scanError}
                </div>
            )}

            {records && records.length === 0 && (
                <p className="text-sm text-muted-foreground">
                    No HID or Bluetooth interface seen. Check the cable or
                    radio; in a browser, grant the device first.
                </p>
            )}

            {records && records.length > 0 && (
                <table className="w-full text-left text-sm">
                    <thead className="text-xs text-muted-foreground">
                        <tr>
                            <th className="pb-1 pr-2 font-medium">Link</th>
                            <th className="pb-1 pr-2 font-medium">Interface</th>
                            <th className="pb-1 pr-2 font-medium">
                                VID:PID / usage
                            </th>
                            <th className="pb-1 pr-2 font-medium">Identity</th>
                            <th className="pb-1 font-medium">Adapter</th>
                        </tr>
                    </thead>
                    <tbody>
                        {records.map((r) => (
                            <Row key={`${r.transport}:${r.id}`} r={r} />
                        ))}
                    </tbody>
                </table>
            )}
        </div>
    )
}
