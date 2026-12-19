// pattern-check: skip — a settings section of small components bound to
// userSettingsStore and the board-source IPC helpers.
//
// Settings → Board sources (boards plan §4.7, §7.3): where controllers and
// devices come from, in priority order. The built-in snapshot is always last.
// Tokens go straight to main's encrypted store; this page only learns
// whether one is saved.
import { useState } from 'react'
import { ArrowDown, ArrowUp, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/ui/badge'
import { Button } from '@/ui/button'
import { Input } from '@/ui/input'
import { Label } from '@/ui/label'
import { Segmented } from '@/ui/segmented'
import { isElectron } from '@/transport'
import useUserSettingsStore from '@/stores/userSettingsStore'
import {
    type BoardSourceConfig,
    type BoardSourceKind,
    boardSourceToken,
    newSourceId,
    pickBoardSourceFolder,
    refreshBoardSource,
} from '@/lib/boardSources'

const KIND_LABEL: Record<BoardSourceKind, string> = {
    github: 'GitHub',
    git: 'Git',
    folder: 'Folder',
}

const errText = (e: unknown): string =>
    e instanceof Error ? e.message : String(e)

function where(s: BoardSourceConfig): string {
    if (s.kind === 'folder') return s.path ?? ''
    const at = s.ref ? `@${s.ref}` : ''
    return `${s.kind === 'github' ? s.repo : s.url}${at}`
}

function SourceRow({
    source,
    first,
    last,
}: {
    source: BoardSourceConfig
    first: boolean
    last: boolean
}): JSX.Element {
    const { updateBoardSource, removeBoardSource, moveBoardSource } =
        useUserSettingsStore()
    const [busy, setBusy] = useState(false)

    const refresh = async (): Promise<void> => {
        setBusy(true)
        try {
            updateBoardSource(source.id, await refreshBoardSource(source))
            toast.success(`${source.label ?? source.id} refreshed`)
        } catch (e) {
            toast.error(errText(e))
        } finally {
            setBusy(false)
        }
    }

    const remove = async (): Promise<void> => {
        try {
            if (source.auth) await boardSourceToken.delete(source.id)
            removeBoardSource(source.id)
        } catch (e) {
            toast.error(errText(e))
        }
    }

    return (
        <li className="flex items-center gap-2 rounded-md border p-2">
            <div className="flex flex-col">
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-5 w-6"
                    aria-label="Move up"
                    disabled={first}
                    onClick={() => moveBoardSource(source.id, -1)}
                >
                    <ArrowUp />
                </Button>
                <Button
                    variant="ghost"
                    size="icon"
                    className="h-5 w-6"
                    aria-label="Move down"
                    disabled={last}
                    onClick={() => moveBoardSource(source.id, 1)}
                >
                    <ArrowDown />
                </Button>
            </div>
            <div className="min-w-0 flex-1 text-sm">
                <div className="flex items-center gap-2">
                    <span className="font-semibold">
                        {source.label ?? source.id}
                    </span>
                    <Badge tone="muted">{KIND_LABEL[source.kind]}</Badge>
                    {source.auth && <Badge tone="info">token</Badge>}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                    {where(source)}
                </div>
                {source.lastRefreshedAt && (
                    <div className="text-xs text-muted-foreground">
                        {source.lastCommitSha &&
                            `${source.lastCommitSha.slice(0, 7)} · `}
                        read {new Date(source.lastRefreshedAt).toLocaleString()}
                    </div>
                )}
            </div>
            <Button
                variant="ghost"
                size="icon"
                aria-label="Refresh"
                disabled={busy}
                onClick={() => void refresh()}
            >
                <RefreshCw className={busy ? 'animate-spin' : undefined} />
            </Button>
            <Button
                variant="ghost"
                size="icon"
                aria-label="Remove"
                onClick={() => void remove()}
            >
                <Trash2 />
            </Button>
        </li>
    )
}

function AddSource(): JSX.Element {
    const { boardSources, addBoardSource, updateBoardSource } =
        useUserSettingsStore()
    const [kind, setKind] = useState<BoardSourceKind>('github')
    const [repo, setRepo] = useState('')
    const [url, setUrl] = useState('')
    const [ref, setRef] = useState('')
    const [token, setToken] = useState('')
    const [path, setPath] = useState('')

    const reset = (): void => {
        setRepo('')
        setUrl('')
        setRef('')
        setToken('')
        setPath('')
    }

    const name = kind === 'github' ? repo : kind === 'git' ? url : path
    const ready =
        kind === 'github' ? /^[\w.-]+\/[\w.-]+$/.test(repo.trim()) : !!name

    const add = async (): Promise<void> => {
        const id = newSourceId(
            name,
            boardSources.map((b) => b.id),
        )
        const source: BoardSourceConfig = {
            id,
            kind,
            label: kind === 'github' ? repo.trim() : undefined,
            repo: kind === 'github' ? repo.trim() : undefined,
            url: kind === 'git' ? url.trim() : undefined,
            ref: kind !== 'folder' ? ref.trim() || undefined : undefined,
            path: kind === 'folder' ? path : undefined,
        }
        addBoardSource(source)
        try {
            if (kind === 'github' && token.trim()) {
                if (!(await boardSourceToken.set(id, token.trim())))
                    throw new Error(
                        'Secure storage is unavailable, so the token was not saved.',
                    )
                updateBoardSource(id, { auth: `token:${id}` })
            }
            updateBoardSource(id, await refreshBoardSource(source))
            toast.success(`Added ${source.label ?? id}`)
        } catch (e) {
            toast.error(errText(e))
        }
        reset()
    }

    return (
        <form
            className="space-y-3 rounded-md border p-3"
            onSubmit={(e) => {
                e.preventDefault()
                void add()
            }}
        >
            <Segmented
                label="Source kind"
                value={kind}
                onChange={(k) => {
                    setKind(k)
                    reset()
                }}
                options={[
                    { value: 'github', label: 'GitHub repo' },
                    { value: 'folder', label: 'Local folder' },
                    { value: 'git', label: 'Git URL' },
                ]}
            />
            {kind === 'github' && (
                <>
                    <Input
                        aria-label="Repository"
                        value={repo}
                        onChange={(e) => setRepo(e.target.value)}
                        placeholder="owner/repository"
                    />
                    <Label htmlFor="board-source-token" className="text-xs">
                        Token (only for a private repo): a fine-grained token
                        for this one repo with Contents read. Kept on this
                        device; it is never shown again.
                    </Label>
                    <Input
                        id="board-source-token"
                        type="password"
                        autoComplete="off"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder="github_pat_…"
                    />
                </>
            )}
            {kind === 'git' && (
                <Input
                    aria-label="Git URL"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="https://gitlab.com/me/boards.git"
                />
            )}
            {kind !== 'folder' ? (
                <Input
                    aria-label="Ref"
                    value={ref}
                    onChange={(e) => setRef(e.target.value)}
                    placeholder="Branch, tag or commit (default branch if empty)"
                />
            ) : (
                <div className="flex items-center gap-2">
                    <Button
                        type="button"
                        variant="outline"
                        onClick={() =>
                            void pickBoardSourceFolder().then(
                                (p) => p && setPath(p),
                            )
                        }
                    >
                        <FolderOpen />
                        Choose folder
                    </Button>
                    <span className="truncate text-xs text-muted-foreground">
                        {path || 'No folder chosen'}
                    </span>
                </div>
            )}
            <Button type="submit" disabled={!ready}>
                Add source
            </Button>
        </form>
    )
}

export function BoardSourcesSection(): JSX.Element {
    const boardSources = useUserSettingsStore((s) => s.boardSources)
    return (
        <div className="space-y-4">
            <div>
                <h3 className="text-lg font-semibold">Board sources</h3>
                <p className="text-sm text-muted-foreground">
                    Where controllers and devices come from. A source higher in
                    the list wins when two define the same id.
                </p>
            </div>
            {!isElectron() ? (
                <p className="text-sm text-muted-foreground">
                    Board sources are set up in the desktop app.
                </p>
            ) : (
                <>
                    <ol className="space-y-2">
                        {boardSources.map((s, i) => (
                            <SourceRow
                                key={s.id}
                                source={s}
                                first={i === 0}
                                last={i === boardSources.length - 1}
                            />
                        ))}
                        <li className="flex items-center gap-2 rounded-md border border-dashed p-2 text-sm">
                            <span className="flex-1 font-semibold">
                                Built-in snapshot
                            </span>
                            <Badge tone="muted">read-only · always last</Badge>
                        </li>
                    </ol>
                    <AddSource />
                </>
            )}
        </div>
    )
}
