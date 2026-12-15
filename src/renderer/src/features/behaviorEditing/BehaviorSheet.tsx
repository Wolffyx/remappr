// Pattern check: no GoF pattern (-) — rejected — dock shell listing the adapter's collections; the section bodies are CollectionPanel and the existing macro step editor.
//
// The Advanced dock on a device whose adapter offers behaviorEditing: one
// section per collection the image supports, shown even when empty so New is
// reachable, plus any unsupported one that still holds saved entries. Works
// the same for keyboards, mice and joysticks: device type never hides a
// collection. Saving is the editor's ordinary Save (the whole draft commits).
import { useState } from 'react'
import { ArrowLeft, Sliders } from 'lucide-react'

import type { KeyboardService } from '@firmware'
import useAdvancedSheetStore from '@/stores/advancedSheetStore'
import { Button } from '@/ui/button'
import { DockShell } from '@/ui/dock-shell'

import { MacrosTab } from '@/features/dynamic/tabs/MacrosTab'

import {
    COLLECTION_LABEL,
    type BehaviorCollection,
    type BehaviorEditingApi,
} from './api'
import { CollectionPanel } from './CollectionPanel'
import { visibleCollections } from './collections'

interface Props {
    service: KeyboardService
    api: BehaviorEditingApi
    onClose: () => void
}

export function BehaviorSheet({ service, api, onClose }: Props): JSX.Element {
    const section = useAdvancedSheetStore((s) => s.section)
    const setSection = useAdvancedSheetStore((s) => s.setSection)
    const [steps, setSteps] = useState<number | null>(null)

    const infos = visibleCollections(
        api.collections(),
        (i) => api.list(i.collection).length,
    )
    const ids = infos.map((i) => i.collection)
    const active = (ids as string[]).includes(section)
        ? (section as BehaviorCollection)
        : ids[0]
    const info = infos.find((i) => i.collection === active)

    return (
        <DockShell
            icon={Sliders}
            title="Saved behaviors"
            tabs={infos.map((i) => ({
                id: i.collection,
                label: `${COLLECTION_LABEL[i.collection].many} ${api.list(i.collection).length}`,
            }))}
            active={active ?? 'macros'}
            onTab={(id) => {
                setSteps(null)
                setSection(id)
            }}
            onClose={onClose}
        >
            {!info ? (
                <p className="text-control text-muted-foreground">
                    This device has no behaviors to edit.
                </p>
            ) : steps !== null && info.collection === 'macros' ? (
                <>
                    <Button
                        size="sm"
                        variant="ghost"
                        className="mb-2 -mt-2"
                        onClick={() => setSteps(null)}
                    >
                        <ArrowLeft /> All macros
                    </Button>
                    <MacrosTab service={service} opened start={steps} />
                </>
            ) : (
                <CollectionPanel
                    key={info.collection}
                    api={api}
                    info={info}
                    onEditSteps={
                        service.macros?.setMacro ? setSteps : undefined
                    }
                />
            )}
        </DockShell>
    )
}
