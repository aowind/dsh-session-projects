# dsh-session-projects — frozen contracts

Owner: lead (host wiring + registry + journal persistence). Subagents fill the
engine (server/engine.mjs) and the browser half (client.js) against this file.
Do not change a signature or a wire shape without the owner's sign-off.

## Product decisions (settled with the user, do not re-litigate)

1. Delivery: one standalone profile plugin, ZERO patches inside app.asar.
2. Project membership = the session's stored header `cwd` equals the project
   directory (DSH invariant: `Workspace.sessionIds` is filtered by exact
   canonical-cwd equality, and `attachSession` throws unless
   `realpath(header.cwd) === workspace.path`).
   => Relocation rewrites the session header `cwd` to the target project path,
   moves the session log directory to the target project's encoded directory,
   attaches the session to the target workspace and detaches it from the old one.
3. Session cwd = the project root. File output of the session goes to
   `<project>/<session-slug>/` (a plain folder inside the project).
4. File attribution comes from the session log (paths the session's file tools
   changed/referenced). Files also attributable to *another* session (not in the
   same batch) are COPIED (source kept); exclusively attributable files are MOVED.
5. Name conflicts resolve by suffix `-2`, `-3`, … Never overwrite.
6. Undo: journal keeps the last 20 operations or 7 days (whichever drops it first);
   undo reverses files, log directory, header cwd and membership.
7. Batch UX: a dedicated "整理" (tidy) mode with per-session checkboxes and a
   batch action bar; the single-session path is the row menu item
   "移动到项目…".
8. Live sessions (an attached agent / running turn) are refused: the client must
   close the session first; the host refuses with `code: "session-live"`.

## Storage

Plugin directory: `<dsh home>/storages/session-projects/`
- `journals.json` — { version: 1, items: Journal[] }

```ts
type Journal = {
  version: 1
  journalId: string            // 'j-<uuid>'
  createdAt: string            // ISO
  status: 'done' | 'partial' | 'failed'
  targetPath: string
  targetWorkspaceId?: string
  sessions: JournalSession[]
}
type JournalSession = {
  sessionId: string
  title?: string
  fromCwd: string
  toCwd: string                 // == targetPath
  fromWorkspaceId?: string
  toWorkspaceId?: string
  sessionDir: string            // <targetPath>/<slug>
  log: { fromDir: string, toDir: string, currentGeneration: string }
  files: MoveRecord[]
  membership: 'moved' | 'unchanged' | 'failed'
}
type MoveRecord = {
  from: string                  // absolute source path
  to: string                    // absolute destination path
  action: 'moved' | 'copied'
  sharedWith?: string[]         // other session ids that also own this file
}
```

## Host HTTP surface (owner-authenticated, same-origin)

Base: `/session-projects/api`. Every response is JSON. Failure shape:
`{ ok: false, code: 'invalid-input'|'session-live'|'not-found'|'conflict'|'internal', message: string }`.

`GET /session-projects/api/state`
-> `{ ok: true, projects: Project[], sessions: SessionRow[], journals: JournalSummary[] }`
```ts
type Project = { workspaceId: string, path: string, title: string, sessionCount: number }
type SessionRow = { sessionId: string, title?: string, cwd?: string, workspaceId?: string, live: boolean, archived: boolean, filesCount?: number }
type JournalSummary = { journalId: string, createdAt: string, status: Journal['status'], sessionCount: number, targetPath: string, undoneAt?: string }
```

`POST /session-projects/api/plan` — dry run, never mutates anything on disk.
body: `{ sessionIds: string[], target: Target }`
```ts
type Target = { kind: 'existing', workspaceId: string } | { kind: 'new', path: string, title?: string }
type Plan = {
  targetPath: string
  targetWorkspaceId?: string
  targetTitle?: string
  sessions: PlannedSession[]
  totals: { move: number, copy: number, sessions: number }
  blockers: { sessionId: string, code: 'session-live'|'missing-cwd'|'no-log'|'cwd-equals-target', message: string }[]
}
type PlannedSession = {
  sessionId: string
  title?: string
  fromCwd: string
  sessionDir: string                        // <targetPath>/<slug>, slug already de-conflicted
  logFrom: string, logTo: string
  files: PlannedFile[]
  notes: string[]
}
type PlannedFile = {
  from: string, to: string
  action: 'move' | 'copy'
  sharedWith: string[]
  renamed: boolean
}
```

`POST /session-projects/api/relocate` — executes; recomputes the plan server-side.
body: `{ sessionIds: string[], target: Target, options?: { sessionDirPerSession?: boolean } }`
-> `{ ok: true, journalId: string, plan: Plan, result: { completed: string[], failed: { sessionId: string, message: string }[] } }`

`POST /session-projects/api/undo`
body: `{ journalId: string }`
-> `{ ok: true, journalId: string, result: { completed: string[], failed: { sessionId: string, message: string }[] } }`

## Engine module (server/engine.mjs)

Plain Node ESM, no DSH imports (the plugin cannot resolve @deepseek-ai/*),
no cordis dependency, injectable for tests. Required exports:

```js
export function encodeSegment(raw)                       // DSH log-dir encoding
export function sessionLogDir(root, cwd, sessionId)      // <root>/<enc(cwd)>/<sessionId>
export function slugFor(title, sessionId)                // filesystem-safe, <=64 chars, non-empty
export async function listSessionIdsAt(root, cwd)        // session ids with a log dir under <root>/<enc(cwd)>/
export async function readSessionLogHeader(logDir)       // { header, generationFile, compressed, eventCount }
export async function rewriteSessionLogCwd({ root, sessionId, fromCwd, toCwd })  // -> { fromDir, toDir, currentGeneration }
export async function attributeSessionFiles({ root, sessionId, cwd }) // -> string[] absolute paths
export async function planRelocation({ root, sessions, target, readOtherSessionFiles }) // -> Plan (filesystem reads only)
export async function applyFileMoves({ files })           // -> MoveRecord[]
export async function undoFileMoves({ records })          // -> void
```
Failure codes raised by the engine: `ERR_NO_LOG`, `ERR_BAD_LOG`, `ERR_LOCKED`,
`ERR_CWD_MISMATCH`, `ERR_TARGET_INSIDE_SOURCE`, `ERR_IO`.
Every mutation must be crash-ordered: write/rename the destination durably first,
then remove the source; a half-finished relocate must leave the source log intact.

## Browser half (client.js)

Hand-written bundle in the DSH client-module format:

```js
window.__ModuleLoader__.load({ id: 'dsh-session-projects', factory: (require) => { … return module.exports } })
```
with `exports.apply = apply`, `exports.inject = ['slots','locale','sessions','workspaces','remote','remote.directoryPicker','shell'…]`.

Contributions:
1. `sidebar.workspaces.session.menu.item` (list, id `session-projects:move`, order 600):
   row "移动到项目…" -> opens the picker dialog.
2. `shell.overlay` entry rendering: the picker/confirm dialog, the "整理" panel,
   and the undo toast/entry list.
3. `sidebar.footer.action` entry "整理会话" -> toggles the tidy panel.
All host calls go through `fetch('/session-projects/api/…', { credentials: 'same-origin' })`.
Labels live in `locale/zh.json` + `locale/en.json` (register via `ctx.locale.register`).
