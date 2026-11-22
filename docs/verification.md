# 验证记录

## 命令

```bash
node --test tests/          # 引擎 15 + 集成 2 + 前端 11 = 28
```

无 `~/.dsh/sessions` 的机器：25 pass / 3 skip（真实格式用例自动跳过）。

## 分层证据

### 1. 引擎（`tests/engine/`）

- `encodeSegment` / `sessionLogDir` 与 DSH 的编码规则一致（含 `C:\Users\me`、根目录、无 cwd 的 `_no-cwd` 情形）。
- **真实 v4 zstd 日志副本**：`rewriteSessionLogCwd` 后
  - header 的 `cwd` 改到目标路径；
  - 事件数不变（示例 28 → 28）；
  - **首帧之外逐字节相同**（`Buffer.compare === 0`），字节数只因 header 行长度变化而增减（示例 37392 → 37394）；
  - 旧目录删除、新目录在 `<root>/<encodeSegment(新路径)>/<sessionId>`；
  - 再跑一次被 `ERR_NO_LOG` 拒绝（不会重复搬）。
- 更早代数（`session.v3…`）原样搬走；`session.lock` 不跟随。
- 写租约被占用时 `ERR_LOCKED`；cwd 不匹配 `ERR_CWD_MISMATCH`；目标在源之内 `ERR_TARGET_INSIDE_SOURCE`。
- 文件动作：移动、复制、`-2` 冲突、目录级回滚。

### 2. 集成（`tests/integration/`）

假 host 复刻 DSH 的归属语义（`sessionIds` 按 canonical cwd 相等过滤、`attachSession` 校验 header cwd），配合真实日志目录跑完整交易：

1. `/plan` 只列出"独占→移动、共用→复制"的文件；
2. `/relocate` 之后：日志目录搬家 + header 改写、独占文件移入 `<项目>/<会话名>/`、共用文件复制且源保留、无关文件不动、归属移出旧项目并进入（自动创建的）新项目；
3. `/undo` 之后：三者全部复位、新建且已空的目录被删除；
4. 运行中的会话：`/plan` 标 `session-live`，`/relocate` 抛 `session-live`，磁盘零改动。

### 3. 前端（`tests/client/`）

- 通过 `window.__ModuleLoader__` 桩加载 bundle，断言三个注册项（`sidebar.workspaces.session.menu.item`、`shell.overlay`、`sidebar.footer.action`）与 `exports.inject` 覆盖。
- 渲染组件并驱动真实处理器，断言四个端点的请求体、干跑 → 执行 → 撤销的顺序、`session-live` 的内联提示。
- 中英词典键一致、`{placeholder}` 一致、zh 值 ≥85% 为 CJK；引擎备注在界面里本地化。

### 4. 隔离实例上的真 UI（人工验收）

用独立 `DSH_HOME` 副本起第二个实例（独立端口、独立偏好），装插件、重启、截图，全程不碰正在使用的应用：行菜单 → 弹窗 → 新建项目 → 干跑 → 执行 → 撤销；执行后侧栏出现新项目分组、会话落在其下，撤销后归属复原且新建空项目消失。

截图见 `images/`：`01-row-menu`、`02-move-dialog`、`03-dry-run-preview`、`04-tidy-panel`（会话标题已打码）。
