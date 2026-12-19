// Pattern check: no GoF pattern (-) — rejected — persisted zustand map keyed by deviceKey, like devicePreviewStore; no abstraction.
import { create } from 'zustand'
import { createJSONStorage, devtools, persist } from 'zustand/middleware'

/** What the app remembers of one device it identified by uid (usb-ids plan
 *  §12, Q19), beside its snapshot, pin, recent and auto-connect entries. */
export interface DeviceMemory {
    /** The user's name for it, shown instead of the name its link reports. */
    nickname?: string
    /** The config_version it last reported while listed. */
    configVersion?: number
    /** The kinds of link it was last listed over, preferred first. */
    links?: string[]
    /** When it was last listed (ms). */
    seenAt?: number
}

interface DeviceMemoryState {
    devices: Record<string, DeviceMemory>
    /** The uid each link (deviceKey linkKey) told after connecting, so a link
     *  that cannot tell it before connecting (BLE) merges on later listings. */
    linkUids: Record<string, string>
    /** Remember the uid `link` told. */
    recordLinkUid: (link: string, uid: string) => void
    /** Set (or with an empty name clear) the nickname of a device. */
    setNickname: (key: string, nickname: string) => void
    /** Record what a listing showed of a device. */
    recordSeen: (
        key: string,
        seen: Pick<DeviceMemory, 'configVersion' | 'links'>,
    ) => void
}

const useDeviceMemoryStore = create<DeviceMemoryState>()(
    devtools(
        persist(
            (set) => ({
                devices: {},
                linkUids: {},
                recordLinkUid: (link, uid) =>
                    set((s) =>
                        s.linkUids[link] === uid
                            ? s
                            : { linkUids: { ...s.linkUids, [link]: uid } },
                    ),
                setNickname: (key, nickname) =>
                    set((s) => {
                        const name = nickname.trim()
                        return {
                            devices: {
                                ...s.devices,
                                [key]: {
                                    ...s.devices[key],
                                    nickname: name || undefined,
                                },
                            },
                        }
                    }),
                recordSeen: (key, seen) =>
                    set((s) => {
                        const prev = s.devices[key]
                        return {
                            devices: {
                                ...s.devices,
                                [key]: {
                                    ...prev,
                                    configVersion:
                                        seen.configVersion ??
                                        prev?.configVersion,
                                    links: seen.links,
                                    seenAt: Date.now(),
                                },
                            },
                        }
                    }),
            }),
            {
                name: 'device-memory-store',
                storage: createJSONStorage(() => localStorage),
                partialize: (s) => ({
                    devices: s.devices,
                    linkUids: s.linkUids,
                }),
                version: 0,
            },
        ),
    ),
)

export default useDeviceMemoryStore
