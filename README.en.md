# dsh-session-projects

English | [中文](README.md)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that files finished sessions under the right project:
move a session into an existing project (or create one on the spot), and take its output files with it — with a dry run first, a journal, and one-click undo.

![Row menu](docs/images/01-row-menu.png)

## Why it is not a one-line feature

DSH already groups sessions by project (`Workspace` = one directory + the sessions that ran in it), but **membership is exact**: the session header's `cwd` must equal the project directory — `sessionIds` is filtered by canonical-cwd equality and `attachSession` throws when `realpath(header.cwd) !== workspace.path`. There is no "move session to another project" call anywhere in the API.

So filing a session under a project means doing three things together:

1. **Move the session log** from `<root>/<encoded old cwd>/<sessionId>/` to `<root>/<encoded project>/<sessionId>/` and rewrite `cwd` inside the log's first (header) frame, keeping every other zstd frame byte-for-byte;
2. **Move the session's output** — the files its own log says it wrote — into `<project>/<session-name>/`;
3. **Re-attach the session** to the target project and detach it from the old one.

## Install

```bash
# from a checkout
git clone https://github.com/aowind/dsh-session-projects
cd dsh-session-projects
node scripts/install.mjs                 # writes the profile manifest + runs `dsh plugin add`
# restart the DSH desktop app once: the host half loads at boot
```

The browser half is served from `/plugins/dsh-session-projects/client.js`, so UI-only edits need a page reload, not a restart.

## Use

- **One session**: hover a session row → "`...`" → **移动到项目…** → pick a project or **新建项目…** → **dry run** → **move**.
- **A batch**: sidebar footer → **整理会话** → tick sessions (or 全选本组) → pick the target project → dry run → execute.
- **Undo**: every run is journaled (`~/.dsh/storages/session-projects/journals.json`, newest 20 / 7 days); undo restores files, log and membership, and retires a project this run created and left empty.

![Dry run](docs/images/03-dry-run-preview.png)

## File conflict policy

| Situation | What happens |
| --- | --- |
| A file only this session wrote | **moved** into `<project>/<session>/` |
| A file another session in the same directory also wrote | **copied** (the other session keeps its copy) |
| Destination name already exists | suffixed `-2`, `-3`, … — never overwritten |
| Session still open or running | refused with `session-live`; close it first (the log write lease must be free) |

Attribution is deliberately conservative: only `write` / `edit` / `multi_edit` / `create_file` / non-view `str_replace_editor` calls count, resolved inside the session's project directory, existing files only. Shell-written files are invisible to attribution and stay where they are — the dry run lists exactly what will move.

## Verify

```bash
node --test tests/     # engine 15, integration 2, client 11
```
The real-format cases stage a copy of a real current-format (v4 zstd) session log and assert every event byte is preserved; on machines without `~/.dsh/sessions` they skip instead of failing.

## Limits

- Host half loads at boot: restart the app once after installing.
- Live sessions cannot be relocated.
- Only the current log generation's header is rewritten; older generations move verbatim.
- Historical absolute paths inside a session (e.g. `working-directory/change` events) are history and are not rewritten.
- Membership relies on DSH 0.2.2 internals; the plugin keeps a guarded fallback (restart re-derives grouping) if the registry's cold header cache cannot be reached.

MIT licensed.
