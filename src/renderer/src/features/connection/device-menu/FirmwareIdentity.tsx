// pattern-check: skip — presentational rows over one FW_GET_INFO read.
//
// Where the connected image's board came from (boards plan §4.7, D11): the
// source class (official / private / local) and the hardware id the build
// stamped, from FW_GET_INFO. Firmware that predates them shows nothing.
import { useEffect, useState } from 'react'
import type { KeyboardService } from '@firmware/service'
import { DropdownMenuSeparator } from '@/ui/dropdown-menu'

/** What FW_GET_INFO says about the image (the client's `FwInfo` fields
 *  shown here). */
interface ImageIdentity {
    board?: string
    hwId?: string
    source?: string
}

const SOURCE_LABEL: Record<string, string> = {
    official: 'Official (Remappr boards)',
    private: 'Private board source',
    local: 'Local file',
}

/** The adapter's optional `fwInfo()` facade (FW_GET_INFO); null when the
 *  firmware or its client has none, or the read fails. The app never reaches
 *  into a client's RPC for it (no-restricted-imports). */
async function readFwInfo(
    service: KeyboardService,
): Promise<ImageIdentity | null> {
    const facade = (
        service as KeyboardService & {
            fwInfo?: () => Promise<ImageIdentity>
        }
    ).fwInfo
    return facade ? facade.call(service).catch(() => null) : null
}

/** "Board" and "Source" rows for the device menu; nothing when unknown. */
export function FirmwareIdentity({
    service,
}: {
    service: KeyboardService
}): JSX.Element | null {
    const [info, setInfo] = useState<ImageIdentity | null>(null)
    useEffect(() => {
        let live = true
        void readFwInfo(service).then((i) => live && setInfo(i))
        return () => {
            live = false
        }
    }, [service])
    const board = info?.hwId ?? info?.board
    if (!info || (!board && !info.source)) return null
    return (
        <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 px-2 py-1.5 text-meta">
                {board && (
                    <>
                        <dt className="text-muted-foreground">Board</dt>
                        <dd className="truncate font-mono" title={board}>
                            {board}
                        </dd>
                    </>
                )}
                {info.source && (
                    <>
                        <dt className="text-muted-foreground">Source</dt>
                        <dd className="truncate">
                            {SOURCE_LABEL[info.source] ?? info.source}
                        </dd>
                    </>
                )}
            </dl>
            <DropdownMenuSeparator />
        </>
    )
}
