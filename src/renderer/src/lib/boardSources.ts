// pattern-check: skip — one adapter factory per source kind over the
// board-source IPC channels; plain functions, no class hierarchy.
//
// Board sources in the app (boards plan §4.7, §7.3). Settings keep only the
// source list (`BoardSourceConfig`); a token is saved through main and never
// read back. `createBoardSource` turns a config into the `BoardSource` shape
// the client's catalog takes: `list()`, `read(path)`, optional `write`.
import {
    type BoardSourceHttpResult,
    type ElectronIpcApi,
    IpcChannels,
} from '@shared/ipc-types'
import { getApi } from '@/electron/api'
import {
    type BoardSource,
    type BoardWriteResult,
    assertSafeRelativePath,
    createGithubBoardSource,
} from '@firmware/config'

export type { BoardSource, BoardWriteResult }

export const BOARD_SOURCE_KINDS = ['github', 'git', 'folder'] as const
export type BoardSourceKind = (typeof BOARD_SOURCE_KINDS)[number]

// pattern-check: skip — flat settings record, no behavior
/** One configured source, as kept in settings. Never holds a token. */
export interface BoardSourceConfig {
    id: string
    kind: BoardSourceKind
    label?: string
    /** github: `owner/name`. */
    repo?: string
    /** git: the clone URL. */
    url?: string
    /** github / git: branch, tag or commit; the default branch if unset. */
    ref?: string
    /** folder: the folder the user picked. */
    path?: string
    /** `token:<id>` when a token is stored for this source (in main). */
    auth?: `token:${string}`
    lastCommitSha?: string
    /** ISO date-time of the last refresh. */
    lastRefreshedAt?: string
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

const str = (v: unknown): string | undefined =>
    typeof v === 'string' && v ? v : undefined

/** Only the known fields of a stored or new source, so nothing else (a token
 *  pasted by mistake, an old field) is ever persisted. Null when invalid. */
export function cleanBoardSource(raw: unknown): BoardSourceConfig | null {
    if (!raw || typeof raw !== 'object') return null
    const r = raw as Record<string, unknown>
    const id = str(r.id)
    const kind = r.kind as BoardSourceKind
    if (!id || !ID_RE.test(id) || !BOARD_SOURCE_KINDS.includes(kind))
        return null
    const out: BoardSourceConfig = { id, kind }
    for (const k of [
        'label',
        'repo',
        'url',
        'ref',
        'path',
        'lastCommitSha',
        'lastRefreshedAt',
    ] as const) {
        const v = str(r[k])
        if (v) out[k] = v
    }
    if (r.auth === `token:${id}`) out.auth = `token:${id}`
    return out
}

/** A free id for a new source, from a name (`acme/keyboards` → `keyboards`). */
export function newSourceId(name: string, taken: readonly string[]): string {
    const base =
        name
            .replace(/\.git$/, '')
            .split(/[\\/:]/)
            .filter(Boolean)
            .pop()
            ?.toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^[-_]+/, '')
            .slice(0, 48) || 'source'
    let id = base
    for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`
    return id
}

function need(api: ElectronIpcApi | undefined): ElectronIpcApi {
    if (!api) throw new Error('Board sources need the desktop app')
    return api
}

async function github(
    api: ElectronIpcApi,
    cfg: BoardSourceConfig,
    path: string,
    accept?: string,
): Promise<string> {
    const res = (await api.invoke(IpcChannels.BOARD_SOURCE_GITHUB_FETCH, {
        sourceId: cfg.id,
        url: `https://api.github.com/repos/${cfg.repo}/${path}`,
        accept,
    })) as BoardSourceHttpResult
    if (res.status === 200) return res.text
    throw new Error(
        res.status === 404
            ? `${cfg.repo}: not found (a private repo needs a token)`
            : `${cfg.repo}: GitHub answered ${res.status}`,
    )
}

function validRepo(cfg: BoardSourceConfig): string {
    if (!cfg.repo || !REPO_RE.test(cfg.repo))
        throw new Error(`Invalid GitHub repo: ${cfg.repo ?? ''}`)
    return cfg.repo
}

/** A `fetch` for the client's GitHub source that goes through main, which
 *  adds the stored token; the renderer never holds it. */
export function ipcGithubFetch(api: ElectronIpcApi, sourceId: string) {
    return async (
        input: RequestInfo | URL,
        init: RequestInit = {},
    ): Promise<Response> => {
        const method = (init.method ?? 'GET').toUpperCase()
        const accept = new Headers(init.headers).get('Accept') ?? undefined
        const url = String(input)
        const res = (await api.invoke(
            method === 'GET'
                ? IpcChannels.BOARD_SOURCE_GITHUB_FETCH
                : IpcChannels.BOARD_SOURCE_GITHUB_WRITE,
            method === 'GET'
                ? { sourceId, url, accept }
                : { sourceId, url, accept, method, body: init.body },
        )) as BoardSourceHttpResult
        const empty = [204, 205, 304].includes(res.status)
        return new Response(empty ? null : res.text, { status: res.status })
    }
}

/** The `BoardSource` for a configured source (desktop app only). A GitHub
 *  source is the client's, over main; it saves to the PR branch
 *  `remappr/<maker>-<device>` (D10). A folder writes the file; git is
 *  read-only (the user commits and pushes). */
export function createBoardSource(
    cfg: BoardSourceConfig,
    api: ElectronIpcApi | undefined = getApi(),
): BoardSource {
    const ipc = need(api)
    if (cfg.kind === 'github') return githubSource(ipc, cfg)
    const read = async (path: string): Promise<string> =>
        (await ipc.invoke(
            cfg.kind === 'git'
                ? IpcChannels.BOARD_SOURCE_GIT_READ
                : IpcChannels.BOARD_SOURCE_FOLDER_READ,
            { id: cfg.id, root: cfg.path, path: assertSafeRelativePath(path) },
        )) as string
    const source: BoardSource = {
        id: cfg.id,
        kind: cfg.kind,
        sourceClass: 'private',
        commitSha: cfg.lastCommitSha,
        list: async () => JSON.parse(await read('index.json')),
        read,
    }
    if (cfg.kind !== 'folder') return source
    // The user commits a folder; the message is for sources that commit.
    return {
        ...source,
        write: async (path, text) => {
            await ipc.invoke(IpcChannels.BOARD_SOURCE_FOLDER_WRITE, {
                root: cfg.path,
                path,
                text,
            })
            return {}
        },
    }
}

function githubSource(
    ipc: ElectronIpcApi,
    cfg: BoardSourceConfig,
): BoardSource {
    const repo = validRepo(cfg)
    const src = createGithubBoardSource({
        id: cfg.id,
        repo,
        // No ref: the default branch (the commits API takes HEAD).
        ref: cfg.ref || 'HEAD',
        writable: true,
        fetch: ipcGithubFetch(ipc, cfg.id) as typeof fetch,
    })
    if (cfg.ref) return src
    // Compare against the default branch, not the literal "HEAD".
    const write = src.write!
    src.write = async (path, text, message) => {
        const r = await write(path, text, message)
        return r.branch
            ? {
                  ...r,
                  compareUrl: `https://github.com/${repo}/compare/${encodeURI(r.branch)}?expand=1`,
              }
            : r
    }
    return src
}

/** Re-read a source's ref: the commit it now points at, and when. A git
 *  source is fetched again; a folder has no commit. */
export async function refreshBoardSource(
    cfg: BoardSourceConfig,
    api: ElectronIpcApi | undefined = getApi(),
): Promise<Pick<BoardSourceConfig, 'lastCommitSha' | 'lastRefreshedAt'>> {
    const ipc = need(api)
    let lastCommitSha: string | undefined
    if (cfg.kind === 'git') {
        const r = (await ipc.invoke(IpcChannels.BOARD_SOURCE_GIT_SYNC, {
            id: cfg.id,
            url: cfg.url,
            ref: cfg.ref,
        })) as { commitSha: string }
        lastCommitSha = r.commitSha
    } else if (cfg.kind === 'github') {
        validRepo(cfg)
        lastCommitSha = (
            await github(
                ipc,
                cfg,
                `commits/${encodeURIComponent(cfg.ref || 'HEAD')}`,
                'application/vnd.github.sha',
            )
        ).trim()
    } else {
        await ipc.invoke(IpcChannels.BOARD_SOURCE_FOLDER_LIST, {
            root: cfg.path,
        })
    }
    return { lastCommitSha, lastRefreshedAt: new Date().toISOString() }
}

/** Token storage for a source, through main. A saved token is never read
 *  back; `has` only says whether one is stored. */
export const boardSourceToken = {
    set: async (id: string, token: string): Promise<boolean> =>
        (await need(getApi()).invoke(IpcChannels.BOARD_SOURCE_TOKEN_SET, {
            id,
            token,
        })) === true,
    delete: async (id: string): Promise<void> => {
        await need(getApi()).invoke(IpcChannels.BOARD_SOURCE_TOKEN_DELETE, {
            id,
        })
    },
    has: async (id: string): Promise<boolean> =>
        (await need(getApi()).invoke(IpcChannels.BOARD_SOURCE_TOKEN_HAS, {
            id,
        })) === true,
}

/** Ask main for a folder through the OS picker; null when cancelled. */
export async function pickBoardSourceFolder(): Promise<string | null> {
    const r = await need(getApi()).invoke(IpcChannels.BOARD_SOURCE_PICK_FOLDER)
    return typeof r === 'string' ? r : null
}
