/**
 * dsh-session-projects — browser half.
 *
 * Hand-written DSH client plugin bundle (no build step, no npm deps): a Session
 * row menu entry ("移动到项目…"), the 整理 (tidy) batch panel launched from the
 * sidebar foot, and one frame-wide overlay hosting both surfaces.
 *
 * Wire contract: docs/contract.md — GET /state, POST /plan, POST /relocate,
 * POST /undo under /session-projects/api. No other network call is made.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-projects',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this package. */
    const NS = 'session-projects'
    /** Every request this bundle makes lives under this base. */
    const API_BASE = '/session-projects/api'
    /** Slot ids of the three contributions. */
    const MENU_ID = 'session-projects:move'
    const OVERLAY_ID = 'session-projects:surfaces'
    const TIDY_ID = 'session-projects:tidy'

    /* ============================== dictionaries ============================== */

    const ZH = Object.freeze({
      'common.close': '关闭',
      'common.cancel': '取消',
      'common.back': '返回',
      'common.refresh': '刷新',
      'menu.move': '移动到项目…',
      'tidy.launch': '整理会话',
      'tidy.launchShort': '整理',
      'tidy.title': '整理会话',
      'tidy.subtitle': '把会话连同产出文件一起整理到目标项目。',
      'tidy.selectHint': '勾选要移动的会话，再选择目标项目。',
      'tidy.selected': '已选 {count} 个会话',
      'tidy.selectGroup': '全选本组',
      'tidy.unfiled': '未归入项目',
      'tidy.empty': '没有可整理的会话。',
      'tidy.live': '运行中，需先关闭会话',
      'tidy.archived': '已归档',
      'tidy.filesCount': '{count} 个文件',
      'tidy.preview': '干跑预览',
      'tidy.previewing': '正在生成预览…',
      'tidy.execute': '执行',
      'tidy.executing': '正在整理…',
      'tidy.needSelection': '请先勾选至少一个会话。',
      'move.title': '移动到项目…',
      'move.subtitle': '把「{title}」移动到目标项目。',
      'move.untitled': '未命名会话',
      'move.confirm': '移动',
      'move.moving': '正在移动…',
      'target.label': '目标项目',
      'target.empty': '还没有项目，可新建一个。',
      'target.sessionCount': '{count} 个会话',
      'target.newOption': '新建项目…',
      'target.pathLabel': '项目目录',
      'target.pathPlaceholder': '/绝对路径，例如 /home/me/code/app',
      'target.titleLabel': '项目名称（可选）',
      'target.titlePlaceholder': '留空则使用目录名',
      'target.browse': '浏览…',
      'target.pickFailed': '无法打开目录选择器，请直接输入路径。',
      'target.need': '请选择或填写目标项目。',
      'plan.target': '目标位置：{path}',
      'plan.totals': '移动 {move} 个文件，复制 {copy} 个文件，涉及 {sessions} 个会话',
      'plan.blocked': '{count} 个会话无法处理，已跳过',
      'plan.nothing': '没有需要移动的文件。',
      'plan.filesMore': '还有 {count} 个文件…',
      'plan.renamed': '已改名',
      'plan.shared': '与其他会话共享，将复制',
      'plan.notes': '备注：{text}',
      'note.noFiles': '会话记录里没有可搬移的文件',
      'note.copies': '{count} 个文件同时属于其他会话，将改为复制',
      'plan.from': '来自 {path}',
      'plan.to': '到 {path}',
      'file.move': '移动',
      'file.copy': '复制',
      'result.summary': '成功 {completed} 个，失败 {failed} 个',
      'result.failedItem': '{sessionId}：{message}',
      'undo.entry': '{count} 个会话 → {path}',
      'undo.title': '最近整理记录',
      'undo.empty': '还没有整理记录。',
      'undo.undo': '撤销',
      'undo.undoing': '正在撤销…',
      'undo.undone': '已撤销',
      'undo.undoneAt': '{time} 撤销',
      'undo.done': '已撤销这次整理。',
      'undo.failed': '撤销失败：{message}',
      'undo.undoThis': '撤销本次整理',
      'status.done': '已完成',
      'status.partial': '部分完成',
      'status.failed': '失败',
      'error.invalidInput': '请求参数有误。',
      'error.sessionLive': '会话正在使用，请先关闭该会话再重试。',
      'error.notFound': '找不到要处理的对象。',
      'error.conflict': '目标位置存在冲突。',
      'error.internal': '服务端出错：{message}',
      'error.network': '无法连接服务：{message}',
      'error.unknown': '未知错误',
      'blocker.sessionLive': '会话正在使用，需先关闭会话',
      'blocker.missingCwd': '会话没有记录工作目录',
      'blocker.noLog': '找不到会话日志',
      'blocker.cwdEqualsTarget': '会话已在目标项目内',
      'blocker.other': '无法处理（{code}）',
      'state.failed': '读取项目与会话失败',
      'state.loading': '正在读取项目与会话…',
    })

    const EN = Object.freeze({
      'common.close': 'Close',
      'common.cancel': 'Cancel',
      'common.back': 'Back',
      'common.refresh': 'Refresh',
      'menu.move': 'Move to project…',
      'tidy.launch': 'Tidy sessions',
      'tidy.launchShort': 'Tidy',
      'tidy.title': 'Tidy sessions',
      'tidy.subtitle': 'Gather sessions and their output files into a target project.',
      'tidy.selectHint': 'Select the sessions to move, then choose a target project.',
      'tidy.selected': '{count} sessions selected',
      'tidy.selectGroup': 'Select all in group',
      'tidy.unfiled': 'No project',
      'tidy.empty': 'No sessions to tidy.',
      'tidy.live': 'In use — close the session first',
      'tidy.archived': 'Archived',
      'tidy.filesCount': '{count} files',
      'tidy.preview': 'Dry-run preview',
      'tidy.previewing': 'Building preview…',
      'tidy.execute': 'Run',
      'tidy.executing': 'Tidying…',
      'tidy.needSelection': 'Select at least one session.',
      'move.title': 'Move to project…',
      'move.subtitle': 'Move “{title}” to a target project.',
      'move.untitled': 'Untitled session',
      'move.confirm': 'Move',
      'move.moving': 'Moving…',
      'target.label': 'Target project',
      'target.empty': 'No projects yet — create one.',
      'target.sessionCount': '{count} sessions',
      'target.newOption': 'New project…',
      'target.pathLabel': 'Project directory',
      'target.pathPlaceholder': 'Absolute path, e.g. /home/me/code/app',
      'target.titleLabel': 'Project name (optional)',
      'target.titlePlaceholder': 'Leave empty to use the folder name',
      'target.browse': 'Browse…',
      'target.pickFailed': 'The directory picker is unavailable; type the path instead.',
      'target.need': 'Choose or enter a target project.',
      'plan.target': 'Destination: {path}',
      'plan.totals': 'Move {move} files, copy {copy} files, across {sessions} sessions',
      'plan.blocked': '{count} sessions cannot be processed and are skipped',
      'plan.nothing': 'No files need to move.',
      'plan.filesMore': '{count} more files…',
      'plan.renamed': 'renamed',
      'plan.shared': 'shared with another session — copied',
      'plan.notes': 'Notes: {text}',
      'note.noFiles': 'The session log names no files to move',
      'note.copies': '{count} file(s) are also owned by another session and will be copied',
      'plan.from': 'From {path}',
      'plan.to': 'To {path}',
      'file.move': 'move',
      'file.copy': 'copy',
      'result.summary': '{completed} succeeded, {failed} failed',
      'result.failedItem': '{sessionId}: {message}',
      'undo.entry': '{count} sessions → {path}',
      'undo.title': 'Recent tidy runs',
      'undo.empty': 'No tidy runs yet.',
      'undo.undo': 'Undo',
      'undo.undoing': 'Undoing…',
      'undo.undone': 'Undone',
      'undo.undoneAt': 'undone {time}',
      'undo.done': 'This tidy run was undone.',
      'undo.failed': 'Undo failed: {message}',
      'undo.undoThis': 'Undo this run',
      'status.done': 'Done',
      'status.partial': 'Partial',
      'status.failed': 'Failed',
      'error.invalidInput': 'The request was invalid.',
      'error.sessionLive': 'The session is in use — close it and try again.',
      'error.notFound': 'Not found.',
      'error.conflict': 'Conflict at the destination.',
      'error.internal': 'Server error: {message}',
      'error.network': 'Cannot reach the service: {message}',
      'error.unknown': 'Unknown error',
      'blocker.sessionLive': 'In use — close the session first',
      'blocker.missingCwd': 'The session has no recorded working directory',
      'blocker.noLog': 'Session log not found',
      'blocker.cwdEqualsTarget': 'The session already lives in the target project',
      'blocker.other': 'Cannot process ({code})',
      'state.failed': 'Could not load projects and sessions',
      'state.loading': 'Loading projects and sessions…',
    })

    /* ================================ utilities =============================== */

    /** Minimal external store: components subscribe, actions replace the value. */
    function createStore(initial) {
      let value = initial
      const listeners = new Set()
      const store = {
        getSnapshot: () => value,
        set(next) {
          if (next === value) return
          value = next
          for (const listener of Array.from(listeners)) {
            try {
              listener()
            } catch (error) {
              console.warn('session-projects: store listener failed', error)
            }
          }
        },
        update(mutate) {
          store.set(mutate(value))
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      }
      return store
    }

    /** Read one store as render state (no useSyncExternalStore: works on any React 18+). */
    function useStore(store) {
      const [snapshot, setSnapshot] = React.useState(store.getSnapshot)
      React.useEffect(() => {
        let alive = true
        const sync = () => {
          if (alive) setSnapshot(store.getSnapshot())
        }
        sync()
        const off = store.subscribe(sync)
        return () => {
          alive = false
          off()
        }
      }, [store])
      return snapshot
    }

    /** Bump a revision whenever a Host list service publishes, so rows stay fresh. */
    function useHostRevision(serviceName) {
      const [, setRevision] = React.useState(0)
      React.useEffect(() => {
        let off = null
        try {
          const service = clientCtx && clientCtx.get(serviceName)
          const list = service && service.list
          if (list && typeof list.subscribe === 'function') {
            off = list.subscribe(() => { setRevision((value) => value + 1) })
          }
        } catch {
          off = null
        }
        return () => {
          if (typeof off === 'function') off()
        }
      }, [serviceName])
    }

    function isChineseActive() {
      try {
        const docLang = typeof document !== 'undefined' && document.documentElement ? document.documentElement.lang : ''
        const navLang = typeof navigator !== 'undefined' ? navigator.language : ''
        return String(docLang || navLang || '').toLowerCase().indexOf('zh') === 0
      } catch {
        return true
      }
    }

    /** Dictionary fallback for the case the locale seat is absent. */
    function fallbackTranslate(key, params) {
      const primary = isChineseActive() ? ZH : EN
      const template = primary[key] !== undefined ? primary[key] : EN[key] !== undefined ? EN[key] : key
      if (!params) return template
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    }

    /** The injected locale seat, or the bundle's own dictionary. */
    function useT(props) {
      const seat = props && props.t
      return React.useMemo(() => (typeof seat === 'function' ? seat : fallbackTranslate), [seat])
    }

    /** Localized text for a host failure with the contract's code vocabulary. */
    function errorText(t, failure) {
      const code = failure && failure.code
      const message = (failure && failure.message) || ''
      if (code === 'invalid-input') return t('error.invalidInput')
      if (code === 'session-live') return t('error.sessionLive')
      if (code === 'not-found') return t('error.notFound')
      if (code === 'conflict') return t('error.conflict')
      if (code === 'internal') return t('error.internal', { message: message || t('error.unknown') })
      if (code === 'network') return t('error.network', { message: message || t('error.unknown') })
      return message || t('error.unknown')
    }

    /** Localized text for one plan blocker code. */
    function blockerText(t, blocker) {
      const code = blocker && blocker.code
      if (code === 'session-live') return t('blocker.sessionLive')
      if (code === 'missing-cwd') return t('blocker.missingCwd')
      if (code === 'no-log') return t('blocker.noLog')
      if (code === 'cwd-equals-target') return t('blocker.cwdEqualsTarget')
      return t('blocker.other', { code: code || 'unknown' })
    }

    function statusText(t, status) {
      if (status === 'done') return t('status.done')
      if (status === 'partial') return t('status.partial')
      if (status === 'failed') return t('status.failed')
      return String(status || '')
    }

    function formatTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (isNaN(date.getTime())) return String(value)
      try {
        return date.toLocaleString()
      } catch {
        return date.toISOString()
      }
    }

    function asArray(value) {
      return Array.isArray(value) ? value : []
    }

    /* ================================== wire ================================= */

    /** Parse one JSON response into the contract's ok/failure shape. */
    async function readResponse(response, fallbackMessage) {
      if (!response) return { ok: false, code: 'internal', message: fallbackMessage || '' }
      let payload = null
      try {
        const text = await response.text()
        payload = text ? JSON.parse(text) : null
      } catch {
        payload = null
      }
      if (payload && typeof payload === 'object') {
        if (payload.ok === false) return payload
        if (payload.ok === true) return payload
      }
      return {
        ok: false,
        code: 'internal',
        message: fallbackMessage || (response.status ? 'HTTP ' + response.status : 'HTTP error'),
      }
    }

    /** GET /state — projects, session rows and the journal list. */
    async function fetchState() {
      if (typeof fetch !== 'function') return { ok: false, code: 'network', message: 'fetch unavailable' }
      let response = null
      try {
        response = await fetch(API_BASE + '/state', {
          method: 'GET',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
      } catch (error) {
        return { ok: false, code: 'network', message: String((error && error.message) || error) }
      }
      return readResponse(response)
    }

    /** One JSON POST against the contract's base, never throwing. */
    async function postJson(path, body) {
      if (typeof fetch !== 'function') return { ok: false, code: 'network', message: 'fetch unavailable' }
      let response = null
      try {
        response = await fetch(API_BASE + path, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch (error) {
        return { ok: false, code: 'network', message: String((error && error.message) || error) }
      }
      return readResponse(response)
    }

    /** The complete network surface of this bundle (also the integration seam for tests). */
    const hostApi = {
      state: fetchState,
      plan: (sessionIds, target) => postJson('/plan', { sessionIds, target }),
      relocate: (sessionIds, target) => postJson('/relocate', { sessionIds, target }),
      undo: (journalId) => postJson('/undo', { journalId }),
    }

    /* ============================ host data (GET state) ====================== */

    const hostStore = createStore({ phase: 'idle', data: null, error: null })
    let inflight = null

    function normalizeState(payload) {
      return {
        projects: asArray(payload.projects).map((row) => ({
          workspaceId: String((row && row.workspaceId) || ''),
          path: String((row && row.path) || ''),
          title: String((row && row.title) || (row && row.path) || (row && row.workspaceId) || ''),
          sessionCount: typeof (row && row.sessionCount) === 'number' ? row.sessionCount : undefined,
        })).filter((row) => row.workspaceId !== ''),
        sessions: asArray(payload.sessions).map((row) => ({
          sessionId: String((row && row.sessionId) || ''),
          cwd: (row && row.cwd) || undefined,
          workspaceId: (row && row.workspaceId) || undefined,
          live: (row && row.live) === true,
          archived: (row && row.archived) === true,
          filesCount: typeof (row && row.filesCount) === 'number' ? row.filesCount : undefined,
        })).filter((row) => row.sessionId !== ''),
        journals: asArray(payload.journals).map((row) => ({
          journalId: String((row && row.journalId) || ''),
          createdAt: (row && row.createdAt) || '',
          status: (row && row.status) || 'failed',
          sessionCount: typeof (row && row.sessionCount) === 'number' ? row.sessionCount : 0,
          targetPath: String((row && row.targetPath) || ''),
          undoneAt: (row && row.undoneAt) || undefined,
        })).filter((row) => row.journalId !== ''),
      }
    }

    /** Load the host state once; force refetches. Concurrent callers share one request. */
    function loadHostState(force) {
      if (inflight) return inflight
      const snapshot = hostStore.getSnapshot()
      if (!force && snapshot.data) return Promise.resolve(snapshot.data)
      hostStore.set({ phase: 'loading', data: snapshot.data, error: null })
      inflight = fetchState().then((outcome) => {
        inflight = null
        if (outcome && outcome.ok) {
          const data = normalizeState(outcome)
          hostStore.set({ phase: 'ready', data, error: null })
          return data
        }
        hostStore.set({ phase: 'error', data: snapshot.data, error: outcome || { code: 'unknown' } })
        return null
      }, (reason) => {
        inflight = null
        hostStore.set({
          phase: 'error',
          data: snapshot.data,
          error: { code: 'network', message: String((reason && reason.message) || reason) },
        })
        return null
      })
      return inflight
    }

    /* ======================== host services (titles, dirs) =================== */

    /** Session display title from the client Session list; the state rows carry none. */
    function sessionTitle(sessionId) {
      try {
        const sessions = clientCtx && clientCtx.get('sessions')
        const list = sessions && sessions.list
        const row = list && typeof list.getSnapshot === 'function' ? list.getSnapshot().byId[sessionId] : null
        if (!row) return ''
        const title = row.displayTitle || row.title
        return typeof title === 'string' ? title.trim() : ''
      } catch {
        return ''
      }
    }

    /** Existing Workspaces as project rows, merged with the host state's own list. */
    function mergeProjects(live, fromState) {
      const rows = []
      const byId = new Map()
      const push = (workspaceId, path, title, sessionCount) => {
        if (!workspaceId) return
        const existing = byId.get(workspaceId)
        if (existing) {
          if (!existing.path && path) existing.path = path
          if (!existing.title && title) existing.title = title
          if (existing.sessionCount === undefined && sessionCount !== undefined) existing.sessionCount = sessionCount
          return
        }
        const row = {
          workspaceId: String(workspaceId),
          path: String(path || ''),
          title: String(title || path || workspaceId),
          sessionCount,
        }
        byId.set(row.workspaceId, row)
        rows.push(row)
      }
      for (const item of asArray(live)) push(item.workspaceId, item.path, item.title, item.sessionCount)
      for (const item of asArray(fromState)) push(item.workspaceId, item.path, item.title, item.sessionCount)
      return rows
    }

    function liveProjects() {
      try {
        const workspaces = clientCtx && clientCtx.get('workspaces')
        const snapshot = workspaces && workspaces.list && typeof workspaces.list.getSnapshot === 'function'
          ? workspaces.list.getSnapshot()
          : null
        return snapshot ? asArray(snapshot.items) : []
      } catch {
        return []
      }
    }

    /** Hook: project rows for the target selector, from the live Workspace list and GET /state. */
    function useProjects(data) {
      useHostRevision('workspaces')
      return mergeProjects(liveProjects(), data ? data.projects : null)
    }

    /** Ask the composed directory picker for one directory; never throws. */
    async function pickDirectory() {
      let picker = null
      try {
        picker = clientCtx && clientCtx.get('remote.directoryPicker')
      } catch {
        picker = null
      }
      if (!picker) {
        try {
          picker = clientCtx && clientCtx.remote ? clientCtx.remote.directoryPicker : null
        } catch {
          picker = null
        }
      }
      if (!picker || typeof picker.pick !== 'function') {
        return { ok: false, code: 'unavailable', message: 'directory picker unavailable' }
      }
      try {
        const result = await picker.pick()
        if (result && result.ok) return { ok: true, value: result.value || null }
        return {
          ok: false,
          code: (result && result.error && result.error.code) || 'unavailable',
          message: (result && result.error && result.error.message) || '',
        }
      } catch (error) {
        return { ok: false, code: 'unavailable', message: String((error && error.message) || error) }
      }
    }

    /* ============================== surface store ============================ */

    const surfaceStore = createStore({ moveRequest: null, tidyOpen: false, seq: 0 })

    function openMoveDialog(sessionId, displayTitle) {
      const id = String(sessionId || '')
      if (!id) return
      surfaceStore.update((state) => ({
        moveRequest: { seq: state.seq + 1, sessionIds: [id], title: String(displayTitle || '') },
        tidyOpen: false,
        seq: state.seq + 1,
      }))
      void loadHostState()
    }

    function closeMoveDialog() {
      surfaceStore.update((state) => ({ ...state, moveRequest: null }))
    }

    function toggleTidyPanel() {
      surfaceStore.update((state) => ({ ...state, tidyOpen: !state.tidyOpen, moveRequest: null }))
      if (!surfaceStore.getSnapshot().tidyOpen) return
      void loadHostState(true)
    }

    function closeTidyPanel() {
      surfaceStore.update((state) => ({ ...state, tidyOpen: false }))
    }

    /* ================================ fragments ============================== */

    function DialogShell({ t, title, subtitle, onClose, children, footer, wide }) {
      const closeRef = React.useRef(onClose)
      closeRef.current = onClose
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          try {
            closeRef.current()
          } catch {
            /* the surface is already gone */
          }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [])
      return h('div', { className: 'sp-scrim' },
        h('div', {
          className: wide ? 'sp-dialog sp-dialog-wide' : 'sp-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
        },
        h('div', { className: 'sp-dialog-head' },
          h('div', { className: 'sp-dialog-titles' },
            h('h2', { className: 'sp-title' }, title),
            subtitle ? h('p', { className: 'sp-subtitle' }, subtitle) : null,
          ),
          h('button', { type: 'button', className: 'sp-close', 'aria-label': t('common.close'), onClick: onClose }, '\u00d7'),
        ),
        h('div', { className: 'sp-body' }, children),
        footer ? h('div', { className: 'sp-foot' }, footer) : null,
        ),
      )
    }

    function ErrorNote({ text }) {
      if (!text) return null
      return h('p', { className: 'sp-error', role: 'alert' }, text)
    }

    function TargetPicker({ t, projects, value, onChange, disabled }) {
      const [pickError, setPickError] = React.useState(null)
      const browse = () => {
        setPickError(null)
        pickDirectory().then((outcome) => {
          if (outcome.ok && outcome.value) {
            onChange({ ...value, kind: 'new', newPath: outcome.value })
            return
          }
          if (!outcome.ok) setPickError(t('target.pickFailed'))
        })
      }
      return h('div', { className: 'sp-target' },
        h('div', { className: 'sp-target-list', role: 'radiogroup', 'aria-label': t('target.label') },
          projects.length === 0 ? h('p', { className: 'sp-muted' }, t('target.empty')) : null,
          projects.map((project) => {
            const checked = value.kind === 'existing' && value.workspaceId === project.workspaceId
            return h('label', { key: project.workspaceId, className: checked ? 'sp-project sp-project-active' : 'sp-project' },
              h('input', {
                type: 'radio',
                name: 'sp-target-project',
                checked,
                disabled,
                onChange: () => onChange({ ...value, kind: 'existing', workspaceId: project.workspaceId }),
              }),
              h('span', { className: 'sp-project-text' },
                h('span', { className: 'sp-project-title' }, project.title || project.path || project.workspaceId),
                h('span', { className: 'sp-project-meta' },
                  project.path,
                  project.sessionCount === undefined
                    ? ''
                    : ' \u00b7 ' + t('target.sessionCount', { count: project.sessionCount }),
                ),
              ),
            )
          }),
          h('label', { className: value.kind === 'new' ? 'sp-project sp-project-active' : 'sp-project' },
            h('input', {
              type: 'radio',
              name: 'sp-target-project',
              checked: value.kind === 'new',
              disabled,
              onChange: () => onChange({ ...value, kind: 'new' }),
            }),
            h('span', { className: 'sp-project-text' },
              h('span', { className: 'sp-project-title' }, t('target.newOption')),
            ),
          ),
        ),
        value.kind === 'new'
          ? h('div', { className: 'sp-new' },
            h('label', { className: 'sp-field' },
              h('span', { className: 'sp-field-label' }, t('target.pathLabel')),
              h('div', { className: 'sp-field-row' },
                h('input', {
                  className: 'sp-input',
                  value: value.newPath,
                  placeholder: t('target.pathPlaceholder'),
                  disabled,
                  onChange: (event) => onChange({ ...value, newPath: event.target.value }),
                }),
                h('button', { type: 'button', className: 'sp-btn', disabled, onClick: browse }, t('target.browse')),
              ),
            ),
            h('label', { className: 'sp-field' },
              h('span', { className: 'sp-field-label' }, t('target.titleLabel')),
              h('input', {
                className: 'sp-input',
                value: value.newTitle,
                placeholder: t('target.titlePlaceholder'),
                disabled,
                onChange: (event) => onChange({ ...value, newTitle: event.target.value }),
              }),
            ),
            h(ErrorNote, { text: pickError }),
          )
          : null,
      )
    }

    /** Localize an engine plan note; unknown notes pass through unchanged. */
    function noteText(t, note) {
      const text = String(note == null ? '' : note)
      if (text === 'no files attributed to this session') return t('note.noFiles')
      const copies = /^(\d+) file\(s\) are also owned by another session and will be copied$/.exec(text)
      if (copies) return t('note.copies', { count: Number(copies[1]) })
      return text
    }

    function PlanView({ t, plan }) {
      const sessions = asArray(plan.sessions)
      const blockers = asArray(plan.blockers)
      const totals = plan.totals || { move: 0, copy: 0, sessions: sessions.length }
      return h('div', { className: 'sp-plan' },
        h('p', { className: 'sp-plan-target' }, t('plan.target', { path: plan.targetPath || '' })),
        h('p', { className: 'sp-total' },
          t('plan.totals', { move: totals.move || 0, copy: totals.copy || 0, sessions: totals.sessions || 0 })),
        blockers.length > 0
          ? h('div', { className: 'sp-warn' },
            h('p', null, t('plan.blocked', { count: blockers.length })),
            h('ul', { className: 'sp-blockers' },
              blockers.map((blocker) => h('li', { key: blocker.sessionId },
                h('span', { className: 'sp-blocker-text' }, blockerText(t, blocker)),
                h('span', { className: 'sp-blocker-id' },
                  ' \u00b7 ',
                  sessionTitle(blocker.sessionId) || blocker.sessionId,
                ),
              )),
            ),
          )
          : null,
        sessions.map((session) => {
          const files = asArray(session.files)
          const shown = files.slice(0, 5)
          const rest = files.length - shown.length
          return h('div', { key: session.sessionId, className: 'sp-plan-session' },
            h('div', { className: 'sp-plan-session-head' },
              h('span', { className: 'sp-plan-session-title' }, sessionTitle(session.sessionId) || session.sessionId),
              h('span', { className: 'sp-muted' }, t('tidy.filesCount', { count: files.length })),
            ),
            h('div', { className: 'sp-plan-paths' },
              h('div', null, t('plan.from', { path: session.fromCwd || '' })),
              h('div', null, t('plan.to', { path: session.sessionDir || '' })),
            ),
            files.length === 0 ? h('p', { className: 'sp-muted' }, t('plan.nothing')) : null,
            files.length > 0
              ? h('ul', { className: 'sp-files' },
                shown.map((file) => h('li', { key: file.from || file.to, className: 'sp-file' },
                  h('span', { className: file.action === 'copy' ? 'sp-badge sp-badge-copy' : 'sp-badge' },
                    file.action === 'copy' ? t('file.copy') : t('file.move'),
                  ),
                  h('span', { className: 'sp-file-name' }, file.to || file.from || ''),
                  file.renamed ? h('span', { className: 'sp-flag' }, t('plan.renamed')) : null,
                  asArray(file.sharedWith).length > 0 ? h('span', { className: 'sp-flag' }, t('plan.shared')) : null,
                )),
                rest > 0 ? h('li', { className: 'sp-muted' }, t('plan.filesMore', { count: rest })) : null,
              )
              : null,
            asArray(session.notes).length > 0
              ? h('p', { className: 'sp-muted' }, t('plan.notes', { text: asArray(session.notes).map(note => noteText(t, note)).join('; ') }))
              : null,
          )
        }),
      )
    }

    function ResultView({ t, outcome, undoState, onUndo }) {
      const result = (outcome && outcome.result) || {}
      const completed = asArray(result.completed)
      const failed = asArray(result.failed)
      const journalId = outcome && outcome.journalId
      return h('div', { className: 'sp-result' },
        h('p', { className: 'sp-result-summary' },
          t('result.summary', { completed: completed.length, failed: failed.length })),
        failed.length > 0
          ? h('ul', { className: 'sp-failures' },
            failed.map((row, index) => h('li', { key: (row && row.sessionId) || index, className: 'sp-error' },
              t('result.failedItem', {
                sessionId: (row && row.sessionId) || '',
                message: (row && row.message) || '',
              }),
            )),
          )
          : null,
        undoState && undoState.error ? h(ErrorNote, { text: undoState.error }) : null,
        undoState && undoState.done ? h('p', { className: 'sp-done' }, t('undo.done')) : null,
        journalId && !(undoState && undoState.done)
          ? h('div', { className: 'sp-result-actions' },
            h('button', {
              type: 'button',
              className: 'sp-btn',
              disabled: Boolean(undoState && undoState.busy),
              onClick: () => onUndo(journalId),
            }, undoState && undoState.busy ? t('undo.undoing') : t('undo.undoThis')),
          )
          : null,
      )
    }

    function JournalList({ t, journals, busyId, onUndo }) {
      const rows = asArray(journals)
      if (rows.length === 0) return h('p', { className: 'sp-muted' }, t('undo.empty'))
      return h('ul', { className: 'sp-journals' },
        rows.map((journal) => h('li', { key: journal.journalId, className: 'sp-journal' },
          h('div', { className: 'sp-journal-main' },
            h('span', { className: 'sp-journal-title' },
              t('undo.entry', { count: journal.sessionCount, path: journal.targetPath })),
            h('span', { className: 'sp-journal-meta' },
              formatTime(journal.createdAt),
              ' \u00b7 ',
              statusText(t, journal.status),
              journal.undoneAt ? ' \u00b7 ' + t('undo.undoneAt', { time: formatTime(journal.undoneAt) }) : '',
            ),
          ),
          journal.undoneAt
            ? h('span', { className: 'sp-badge' }, t('undo.undone'))
            : h('button', {
              type: 'button',
              className: 'sp-btn',
              disabled: busyId === journal.journalId,
              onClick: () => onUndo(journal.journalId),
            }, busyId === journal.journalId ? t('undo.undoing') : t('undo.undo')),
        )),
      )
    }

    /* ============================== move dialog ============================= */

    const EMPTY_TARGET = { kind: 'existing', workspaceId: '', newPath: '', newTitle: '' }

    /** Resolve the selector state into the contract's Target, or null while incomplete. */
    function toTarget(value) {
      if (!value) return null
      if (value.kind === 'new') {
        const path = String(value.newPath || '').trim()
        if (!path) return null
        const title = String(value.newTitle || '').trim()
        return title ? { kind: 'new', path, title } : { kind: 'new', path }
      }
      if (!value.workspaceId) return null
      return { kind: 'existing', workspaceId: value.workspaceId }
    }

    /** Undo of one journal: busy state, one-shot success and a localized failure. */
    function useUndoAction(t) {
      const [undoState, setUndoState] = React.useState({ busy: false, done: false, error: null })
      const [busyId, setBusyId] = React.useState(null)
      const run = async (journalId) => {
        if (!journalId) return
        setBusyId(journalId)
        setUndoState({ busy: true, done: false, error: null })
        const response = await hostApi.undo(journalId)
        setBusyId(null)
        if (response && response.ok) {
          setUndoState({ busy: false, done: true, error: null })
          void loadHostState(true)
          return
        }
        setUndoState({ busy: false, done: false, error: t('undo.failed', { message: errorText(t, response) }) })
      }
      return { run, undoState, busyId }
    }

    function MoveDialog({ t, request, onClose }) {
      const host = useStore(hostStore)
      const projects = useProjects(host.data)
      const [target, setTarget] = React.useState(EMPTY_TARGET)
      const [step, setStep] = React.useState('target')
      const [plan, setPlan] = React.useState(null)
      const [failure, setFailure] = React.useState(null)
      const [busy, setBusy] = React.useState(null)
      const [outcome, setOutcome] = React.useState(null)
      const undo = useUndoAction(t)
      const sessionIds = request.sessionIds
      const title = request.title || sessionTitle(sessionIds[0]) || t('move.untitled')

      const resolved = toTarget(target)
      const canPreview = Boolean(resolved) && sessionIds.length > 0 && !busy

      const runPlan = async () => {
        if (!canPreview) {
          setFailure({ code: 'invalid-input', message: t('target.need') })
          return
        }
        setBusy('plan')
        setFailure(null)
        const response = await hostApi.plan(sessionIds, resolved)
        setBusy(null)
        if (response && response.ok && response.plan) {
          setPlan(response.plan)
          setStep('preview')
          return
        }
        setFailure(response || { code: 'unknown' })
      }

      const runRelocate = async () => {
        if (!resolved || busy) return
        setBusy('execute')
        setFailure(null)
        const response = await hostApi.relocate(sessionIds, resolved)
        setBusy(null)
        if (response && response.ok) {
          setOutcome(response)
          setStep('result')
          void loadHostState(true)
          return
        }
        setFailure(response || { code: 'unknown' })
      }

      const body = () => {
        if (step === 'preview' && plan) return h(PlanView, { t, plan })
        if (step === 'result') return h(ResultView, { t, outcome, undoState: undo.undoState, onUndo: undo.run })
        if (host.phase === 'loading' && !host.data) return h('p', { className: 'sp-muted' }, t('state.loading'))
        return h('div', null,
          h('p', { className: 'sp-hint' }, t('target.label')),
          h(TargetPicker, { t, projects, value: target, onChange: setTarget, disabled: Boolean(busy) }),
        )
      }

      const footer = () => {
        if (step === 'preview') {
          return [
            h('button', {
              key: 'back', type: 'button', className: 'sp-btn', disabled: Boolean(busy),
              onClick: () => setStep('target'),
            }, t('common.back')),
            h('button', {
              key: 'go', type: 'button', className: 'sp-btn sp-primary', disabled: Boolean(busy), onClick: runRelocate,
            }, busy === 'execute' ? t('move.moving') : t('move.confirm')),
          ]
        }
        if (step === 'result') {
          return [h('button', { key: 'done', type: 'button', className: 'sp-btn sp-primary', onClick: onClose }, t('common.close'))]
        }
        return [
          h('button', { key: 'cancel', type: 'button', className: 'sp-btn', onClick: onClose }, t('common.cancel')),
          h('button', {
            key: 'preview', type: 'button', className: 'sp-btn sp-primary', disabled: !canPreview, onClick: runPlan,
          }, busy === 'plan' ? t('tidy.previewing') : t('tidy.preview')),
        ]
      }

      return h(DialogShell, {
        t,
        title: t('move.title'),
        subtitle: t('move.subtitle', { title }),
        onClose,
        footer: footer(),
      }, body(), h(ErrorNote, { text: failure ? errorText(t, failure) : null }))
    }

    /* =============================== tidy panel ============================= */

    /** Sessions grouped by owning project, ordered by the project list. */
    function groupSessions(t, sessions, projects) {
      const groups = []
      const byKey = new Map()
      const projectById = new Map()
      for (const project of projects) projectById.set(project.workspaceId, project)
      const ensure = (key, title) => {
        const existing = byKey.get(key)
        if (existing) return existing
        const group = { key, title, rows: [] }
        byKey.set(key, group)
        groups.push(group)
        return group
      }
      for (const project of projects) ensure(project.workspaceId, project.title || project.path || project.workspaceId)
      for (const session of sessions) {
        const project = session.workspaceId ? projectById.get(session.workspaceId) : null
        const key = project ? project.workspaceId : session.cwd ? 'cwd:' + session.cwd : 'unfiled'
        const title = project ? project.title : session.cwd || t('tidy.unfiled')
        ensure(key, title).rows.push(session)
      }
      const label = (row) => sessionTitle(row.sessionId) || row.sessionId
      return groups
        .filter((group) => group.rows.length > 0)
        .map((group) => ({ ...group, rows: group.rows.slice().sort((a, b) => label(a).localeCompare(label(b))) }))
    }

    function TidyPanel({ t, onClose }) {
      const host = useStore(hostStore)
      const projects = useProjects(host.data)
      const [selected, setSelected] = React.useState([])
      const [target, setTarget] = React.useState(EMPTY_TARGET)
      const [step, setStep] = React.useState('select')
      const [plan, setPlan] = React.useState(null)
      const [failure, setFailure] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [busy, setBusy] = React.useState(null)
      const [outcome, setOutcome] = React.useState(null)
      const undo = useUndoAction(t)

      const data = host.data || { projects: [], sessions: [], journals: [] }
      const groups = groupSessions(t, asArray(data.sessions), projects)
      const selectedSet = new Set(selected)
      const resolved = toTarget(target)

      const toggle = (sessionId) => {
        setSelected((current) => current.indexOf(sessionId) === -1
          ? current.concat([sessionId])
          : current.filter((id) => id !== sessionId))
      }
      const toggleGroup = (rows) => {
        const selectable = rows.filter((row) => !row.live).map((row) => row.sessionId)
        const allSelected = selectable.length > 0 && selectable.every((id) => selectedSet.has(id))
        setSelected((current) => allSelected
          ? current.filter((id) => selectable.indexOf(id) === -1)
          : Array.from(new Set(current.concat(selectable))))
      }
      const runPlan = async () => {
        setNotice(null)
        setFailure(null)
        if (selected.length === 0) {
          setNotice(t('tidy.needSelection'))
          return
        }
        if (!resolved) {
          setFailure({ code: 'invalid-input', message: t('target.need') })
          return
        }
        setBusy('plan')
        const response = await hostApi.plan(selected, resolved)
        setBusy(null)
        if (response && response.ok && response.plan) {
          setPlan(response.plan)
          setStep('preview')
          return
        }
        setFailure(response || { code: 'unknown' })
      }
      const runRelocate = async () => {
        if (!resolved || busy) return
        setBusy('execute')
        setFailure(null)
        const response = await hostApi.relocate(selected, resolved)
        setBusy(null)
        if (response && response.ok) {
          setOutcome(response)
          setStep('result')
          void loadHostState(true)
          return
        }
        setFailure(response || { code: 'unknown' })
      }

      const journalBlock = (journals) => h('div', { className: 'sp-journal-block' },
        h('p', { className: 'sp-hint' }, t('undo.title')),
        h(JournalList, { t, journals, busyId: undo.busyId, onUndo: undo.run }),
      )

      const selectBody = () => {
        if (host.phase === 'loading' && !host.data) return h('p', { className: 'sp-muted' }, t('state.loading'))
        if (host.phase === 'error' && !host.data) {
          return h('div', null,
            h(ErrorNote, { text: t('state.failed') + ' ' + errorText(t, host.error) }),
            h('button', {
              type: 'button', className: 'sp-btn', onClick: () => { void loadHostState(true) },
            }, t('common.refresh')),
          )
        }
        return h('div', null,
          h('p', { className: 'sp-hint' }, t('tidy.selectHint')),
          groups.length === 0 ? h('p', { className: 'sp-muted' }, t('tidy.empty')) : null,
          groups.map((group) => h('div', { key: group.key, className: 'sp-group' },
            h('div', { className: 'sp-group-head' },
              h('span', { className: 'sp-group-title' }, group.title),
              h('span', { className: 'sp-muted' }, String(group.rows.length)),
              h('button', { type: 'button', className: 'sp-link', onClick: () => toggleGroup(group.rows) },
                t('tidy.selectGroup')),
            ),
            h('ul', { className: 'sp-sessions' },
              group.rows.map((row) => h('li', {
                key: row.sessionId,
                className: row.live ? 'sp-session sp-session-live' : 'sp-session',
              },
              h('label', { className: 'sp-session-main' },
                h('input', {
                  type: 'checkbox',
                  checked: selectedSet.has(row.sessionId),
                  disabled: row.live,
                  onChange: () => toggle(row.sessionId),
                }),
                h('span', { className: 'sp-session-title' }, sessionTitle(row.sessionId) || row.sessionId),
              ),
              row.live ? h('span', { className: 'sp-badge sp-badge-live' }, t('tidy.live')) : null,
              row.archived ? h('span', { className: 'sp-badge' }, t('tidy.archived')) : null,
              row.filesCount === undefined
                ? null
                : h('span', { className: 'sp-muted' }, t('tidy.filesCount', { count: row.filesCount })),
              )),
            ),
          )),
          h('div', { className: 'sp-target-block' },
            h('p', { className: 'sp-hint' }, t('target.label')),
            h(TargetPicker, { t, projects, value: target, onChange: setTarget, disabled: Boolean(busy) }),
          ),
          journalBlock(data.journals),
        )
      }

      const body = () => {
        if (step === 'preview' && plan) return h(PlanView, { t, plan })
        if (step === 'result') {
          return h('div', null,
            h(ResultView, { t, outcome, undoState: undo.undoState, onUndo: undo.run }),
            journalBlock((host.data || data).journals),
          )
        }
        return selectBody()
      }

      const footer = () => {
        if (step === 'preview') {
          return [
            h('button', {
              key: 'back', type: 'button', className: 'sp-btn', disabled: Boolean(busy), onClick: () => setStep('select'),
            }, t('common.back')),
            h('button', {
              key: 'run', type: 'button', className: 'sp-btn sp-primary', disabled: Boolean(busy), onClick: runRelocate,
            }, busy === 'execute' ? t('tidy.executing') : t('tidy.execute')),
          ]
        }
        if (step === 'result') {
          return [h('button', { key: 'close', type: 'button', className: 'sp-btn sp-primary', onClick: onClose }, t('common.close'))]
        }
        return [
          h('span', { key: 'count', className: 'sp-selected' }, t('tidy.selected', { count: selected.length })),
          h('button', {
            key: 'refresh', type: 'button', className: 'sp-btn', disabled: Boolean(busy),
            onClick: () => { void loadHostState(true) },
          }, t('common.refresh')),
          h('button', { key: 'cancel', type: 'button', className: 'sp-btn', onClick: onClose }, t('common.cancel')),
          h('button', {
            key: 'preview', type: 'button', className: 'sp-btn sp-primary', disabled: Boolean(busy), onClick: runPlan,
          }, busy === 'plan' ? t('tidy.previewing') : t('tidy.preview')),
        ]
      }

      return h(DialogShell, {
        t,
        wide: true,
        title: t('tidy.title'),
        subtitle: t('tidy.subtitle'),
        onClose,
        footer: footer(),
      }, body(),
      notice ? h('p', { className: 'sp-hint', role: 'status' }, notice) : null,
      h(ErrorNote, { text: failure ? errorText(t, failure) : null }))
    }

    /* ============================== contributions =========================== */

    /** Small inline icon that follows the surrounding text colour. */
    function icon(kind) {
      const sizes = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'aria-hidden': 'true' }
      if (kind === 'tidy') {
        return h('svg', sizes, h('path', { key: 'a', d: 'M4 6h10M4 12h7M4 18h7' }), h('path', { key: 'b', d: 'm15 15 2.5 2.5L22 13' }))
      }
      return h('svg', sizes, h('path', { key: 'a', d: 'M3 7.5A1.5 1.5 0 0 1 4.5 6h5l2 2.5h8A1.5 1.5 0 0 1 21 10v7.5A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z' }), h('path', { key: 'b', d: 'M10.5 13.5h5m0 0-2-2m2 2-2 2' }))
    }

    /** sidebar.workspaces.session.menu.item — one row menu entry per Session row. */
    function SessionMenuEntry(props) {
      const t = useT(props)
      const openState = typeof props.useMenuOpenState === 'function' ? props.useMenuOpenState() : [false, () => {}]
      const setOpen = typeof openState[1] === 'function' ? openState[1] : () => {}
      return h('button', {
        type: 'button',
        role: 'menuitem',
        className: 'sp-menu-item',
        onClick: () => {
          try {
            setOpen(false)
          } catch {
            /* the menu is already dismissed */
          }
          openMoveDialog(props.sessionId, props.displayTitle)
        },
      }, h('span', { className: 'sp-menu-icon' }, icon('move')), h('span', null, t('menu.move')))
    }

    /** sidebar.footer.action — the 整理 (tidy) launcher beside Settings. */
    function TidyFooterAction(props) {
      const t = useT(props)
      const surface = useStore(surfaceStore)
      const wide = props.wide !== false
      return h('button', {
        type: 'button',
        className: surface.tidyOpen ? 'sp-footer-action sp-footer-action-on' : 'sp-footer-action',
        title: t('tidy.launch'),
        'aria-pressed': surface.tidyOpen === true,
        onClick: () => { toggleTidyPanel() },
      }, h('span', { className: 'sp-footer-icon' }, icon('tidy')), wide ? t('tidy.launch') : t('tidy.launchShort'))
    }

    /** shell.overlay — the frame-wide host of both surfaces. */
    function SurfacesOverlay(props) {
      const t = useT(props)
      const surface = useStore(surfaceStore)
      const request = surface.moveRequest
      return h(React.Fragment, null,
        request
          ? h(MoveDialog, { key: 'move-' + request.seq, t, request, onClose: closeMoveDialog })
          : null,
        surface.tidyOpen ? h(TidyPanel, { t, onClose: closeTidyPanel }) : null,
      )
    }

    /* ================================= styles =============================== */

    const STYLE_ID = 'session-projects-styles'
    const STYLE_TEXT = [
      '.sp-scrim{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;',
      'background:rgba(0,0,0,.32);pointer-events:auto;padding:24px}',
      '.sp-dialog{display:flex;flex-direction:column;width:min(560px,100%);max-height:min(82vh,760px);',
      'background:var(--dsw-alias-bg-primary,#1b1b1f);color:var(--dsw-alias-label-primary,#eee);',
      'border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.12));border-radius:var(--dsw-radius-lg,12px);',
      'box-shadow:0 18px 48px rgba(0,0,0,.42);font-size:13px;line-height:1.5;overflow:hidden}',
      '.sp-dialog-wide{width:min(760px,100%)}',
      '.sp-dialog-head{display:flex;align-items:flex-start;gap:12px;padding:16px 18px 10px}',
      '.sp-dialog-titles{flex:1;min-width:0}',
      '.sp-title{margin:0;font-size:15px;font-weight:600}',
      '.sp-subtitle{margin:4px 0 0;color:var(--dsw-alias-label-tertiary,#9a9aa2);font-size:12px}',
      '.sp-close{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#b9b9c0);font-size:18px;',
      'line-height:1;cursor:pointer;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px)}',
      '.sp-close:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}',
      '.sp-body{padding:4px 18px 14px;overflow:auto;flex:1;min-height:0}',
      '.sp-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;',
      'border-top:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.12))}',
      '.sp-foot>.sp-selected{margin-right:auto}',
      '.sp-btn{border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.16));background:transparent;',
      'color:inherit;font:inherit;padding:6px 12px;border-radius:var(--dsw-radius-sm,6px);cursor:pointer}',
      '.sp-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}',
      '.sp-btn:disabled{opacity:.5;cursor:default}',
      '.sp-primary{background:var(--dsw-alias-state-business-primary,#4b7bec);border-color:transparent;color:#fff}',
      '.sp-primary:hover:not(:disabled){filter:brightness(1.06)}',
      '.sp-link{border:0;background:transparent;color:var(--dsw-alias-link,#7aa2f7);font:inherit;font-size:12px;',
      'cursor:pointer;padding:0}',
      '.sp-muted{color:var(--dsw-alias-label-tertiary,#9a9aa2);font-size:12px;margin:4px 0}',
      '.sp-hint{color:var(--dsw-alias-label-secondary,#b9b9c0);font-size:12px;margin:10px 0 6px;font-weight:600}',
      '.sp-error{color:var(--dsw-alias-state-error-primary,#f7768e);font-size:12px;margin:6px 0;white-space:pre-wrap}',
      '.sp-done{color:var(--dsw-alias-state-success-primary,#73d13d);font-size:12px;margin:6px 0}',
      '.sp-warn{background:rgba(224,175,104,.12);border:1px solid rgba(224,175,104,.35);',
      'border-radius:var(--dsw-radius-sm,6px);padding:8px 10px;margin:8px 0;font-size:12px}',
      '.sp-blockers{margin:4px 0 0;padding-left:16px}',
      '.sp-blocker-id{color:var(--dsw-alias-label-tertiary,#9a9aa2)}',
      '.sp-target-list{display:flex;flex-direction:column;gap:4px;max-height:34vh;overflow:auto;margin:0 0 8px}',
      '.sp-project{display:flex;align-items:flex-start;gap:8px;padding:6px 8px;',
      'border-radius:var(--dsw-radius-sm,6px);cursor:pointer}',
      '.sp-project:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.06))}',
      '.sp-project-active{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.1))}',
      '.sp-project input{margin-top:2px}',
      '.sp-project-text{display:flex;flex-direction:column;min-width:0}',
      '.sp-project-title{font-weight:500}',
      '.sp-project-meta{color:var(--dsw-alias-label-tertiary,#9a9aa2);font-size:11px;overflow:hidden;',
      'text-overflow:ellipsis;white-space:nowrap}',
      '.sp-new{display:flex;flex-direction:column;gap:8px;padding:8px;',
      'border:1px dashed var(--dsw-alias-border-l4,rgba(255,255,255,.18));border-radius:var(--dsw-radius-sm,6px)}',
      '.sp-field{display:flex;flex-direction:column;gap:4px}',
      '.sp-field-label{font-size:12px;color:var(--dsw-alias-label-secondary,#b9b9c0)}',
      '.sp-field-row{display:flex;gap:8px}',
      '.sp-input{flex:1;min-width:0;background:var(--dsw-alias-bg-skeleton,rgba(255,255,255,.06));color:inherit;',
      'border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.16));border-radius:var(--dsw-radius-sm,6px);',
      'padding:6px 8px;font:inherit}',
      '.sp-input:focus{outline:2px solid var(--dsw-alias-link,#7aa2f7);outline-offset:-1px}',
      '.sp-group{margin:10px 0;border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.1));',
      'border-radius:var(--dsw-radius-sm,6px)}',
      '.sp-group-head{display:flex;align-items:center;gap:8px;padding:6px 10px;',
      'background:rgba(255,255,255,.04);border-radius:6px 6px 0 0}',
      '.sp-group-title{font-weight:600;font-size:12px}',
      '.sp-group-head>.sp-muted{margin:0}',
      '.sp-group-head>.sp-link{margin-left:auto}',
      '.sp-sessions{list-style:none;margin:0;padding:0}',
      '.sp-session{display:flex;align-items:center;gap:8px;padding:5px 10px;',
      'border-top:1px solid rgba(255,255,255,.06)}',
      '.sp-session-main{display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer}',
      '.sp-session-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sp-session-live .sp-session-title{color:var(--dsw-alias-label-dimmed,#8a8a92)}',
      '.sp-badge{font-size:11px;padding:1px 6px;border-radius:999px;',
      'border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.18));',
      'color:var(--dsw-alias-label-secondary,#b9b9c0);white-space:nowrap}',
      '.sp-badge-live{border-color:rgba(224,175,104,.5);color:#e0af68}',
      '.sp-badge-copy{border-color:rgba(122,162,247,.5);color:#7aa2f7}',
      '.sp-plan-target{font-weight:600;margin:6px 0}',
      '.sp-total{color:var(--dsw-alias-label-secondary,#b9b9c0);font-size:12px;margin:0 0 8px}',
      '.sp-plan-session{border:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.1));',
      'border-radius:var(--dsw-radius-sm,6px);padding:8px 10px;margin:8px 0}',
      '.sp-plan-session-head{display:flex;align-items:center;gap:8px;justify-content:space-between}',
      '.sp-plan-session-title{font-weight:600}',
      '.sp-plan-paths{color:var(--dsw-alias-label-tertiary,#9a9aa2);font-size:11px;margin:4px 0}',
      '.sp-plan-paths>div{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sp-files{list-style:none;margin:4px 0 0;padding:0;font-size:11px}',
      '.sp-file{display:flex;align-items:center;gap:6px;padding:2px 0}',
      '.sp-file-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left;flex:1}',
      '.sp-flag{color:var(--dsw-alias-label-tertiary,#9a9aa2)}',
      '.sp-result-summary{font-weight:600;margin:6px 0}',
      '.sp-failures{list-style:none;margin:4px 0;padding:0}',
      '.sp-result-actions{margin:10px 0 0}',
      '.sp-journal-block{margin-top:14px;border-top:1px solid var(--dsw-alias-border-l4,rgba(255,255,255,.1));',
      'padding-top:4px}',
      '.sp-journals{list-style:none;margin:0;padding:0}',
      '.sp-journal{display:flex;align-items:center;gap:8px;padding:5px 0;',
      'border-bottom:1px solid rgba(255,255,255,.06)}',
      '.sp-journal-main{display:flex;flex-direction:column;flex:1;min-width:0}',
      '.sp-journal-title{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sp-journal-meta{color:var(--dsw-alias-label-tertiary,#9a9aa2);font-size:11px}',
      '.sp-menu-item{display:flex;align-items:center;gap:8px;width:100%;padding:6px 10px;border:0;',
      'background:transparent;color:inherit;font:inherit;text-align:left;',
      'border-radius:var(--dsw-radius-sm,6px);cursor:pointer}',
      '.sp-menu-item:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08))}',
      '.sp-menu-icon{display:inline-flex;align-items:center;opacity:.75}',
      '.sp-footer-action{gap:6px;justify-content:flex-start;width:100%}',
      '.sp-footer-icon{display:inline-flex;align-items:center;opacity:.85}',
      '.sp-footer-action{border:0;background:transparent;color:var(--dsw-alias-label-secondary,#b9b9c0);',
      'font:inherit;font-size:12px;padding:4px 8px;border-radius:var(--dsw-radius-sm,6px);',
      'cursor:pointer;white-space:nowrap}',
      '.sp-footer-action:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(255,255,255,.08));',
      'color:var(--dsw-alias-label-primary,#eee)}',
      '.sp-footer-action-on{color:var(--dsw-alias-link,#7aa2f7)}',
    ].join('')

    function installStyles() {
      if (typeof document === 'undefined' || !document.head) return null
      const existing = document.getElementById(STYLE_ID)
      if (existing) return existing
      const tag = document.createElement('style')
      tag.id = STYLE_ID
      tag.textContent = STYLE_TEXT
      document.head.appendChild(tag)
      return tag
    }

    /* ================================== apply =============================== */

    /** The client root context, read lazily by helpers that need Host services. */
    let clientCtx = null

    function safe(label, run) {
      try {
        run()
      } catch (error) {
        console.warn('session-projects: ' + label + ' unavailable', error)
      }
    }

    /** Locale-bound translate for non-component projections (slot labels). */
    let projectedLabel = fallbackTranslate

    /** Register both dictionaries through the locale service. */
    function registerLocale(ctx) {
      const locale = ctx.get('locale')
      if (!locale || typeof locale.register !== 'function') return
      if (typeof locale.bind === 'function') {
        const bound = locale.bind(NS)
        if (typeof bound === 'function') projectedLabel = bound
      }
      const register = () => locale.register(NS, { zh: ZH, en: EN })
      if (typeof ctx.effect === 'function') ctx.effect(register, 'session-projects: dictionaries')
      else register()
    }

    /**
     * Register the three contributions. Every step is isolated: a Host that
     * lacks one service or slot must not cost the others.
     * @param ctx client root context.
     */
    function apply(ctx) {
      clientCtx = ctx
      safe('styles', () => {
        if (typeof ctx.effect === 'function') ctx.effect(installStyles, 'session-projects: styles')
        else installStyles()
      })
      safe('locale', () => registerLocale(ctx))
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function') return
      safe('session menu entry', () => ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register({
        name: 'sidebar.workspaces.session.menu.item',
        id: MENU_ID,
        order: 600,
        locale: NS,
      }, SessionMenuEntry)))
      safe('overlay surfaces', () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
        name: 'shell.overlay',
        id: OVERLAY_ID,
        order: 400,
        locale: NS,
      }, SurfacesOverlay)))
      safe('tidy launcher', () => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: TIDY_ID,
        order: 600,
        locale: NS,
        label: () => projectedLabel('tidy.launch'),
      }, TidyFooterAction)))
    }

    const moduleExports = {
      apply,
      inject: ['slots', 'locale', 'sessions', 'workspaces', 'remote', 'remote.directoryPicker'],
      /** Test/integration seam: this bundle's complete network surface. */
      hostApi,
      /** Test seam: the registered dictionaries (mirrored by locale/zh.json, locale/en.json). */
      locales: { zh: ZH, en: EN },
      namespace: NS,
      slotIds: { menu: MENU_ID, overlay: OVERLAY_ID, tidy: TIDY_ID },
    }
    if (typeof module !== 'undefined' && module && typeof module === 'object') module.exports = moduleExports
    return moduleExports
  },
})
