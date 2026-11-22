# dsh-session-projects

[English](README.en.md) | 中文

把对话完的会话**归进项目**：右键（三点）菜单里多一项「移动到项目…」，选已有项目或就地新建，会话连同它的产出文件一起搬过去；先干跑、再执行，随时可撤销。

![会话行菜单](docs/images/01-row-menu.png)

这是 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 profile 插件——**零内核补丁**，不改 `app.asar`，AppImage 升级不丢。

## 为什么不是一个"改个字段"的小功能

DSH 本身就有项目（`Workspace` = 一个本地目录 + 在里面跑过的会话），但**成员判定是严格相等**：会话记录头里的 `cwd` 必须正好等于项目目录——`sessionIds` 按 canonical cwd 过滤，`attachSession` 里 `realpath(header.cwd) !== workspace.path` 直接抛错。整套 API 里没有"把会话挪到另一个项目"这种操作。

所以"归到项目"必须三件事一起做：

1. **搬会话日志**：从 `<日志根>/<旧 cwd 的编码目录>/<sessionId>/` 搬到 `<日志根>/<项目路径的编码目录>/<sessionId>/`，并把日志第一帧（header）里的 `cwd` 重写成项目路径——其余 zstd 帧逐字节保留；
2. **搬会话产出**：按会话自己的日志判定"它写过哪些文件"，把这些文件搬进 `<项目>/<会话名>/`；
3. **改归属**：`attachSession` 到目标项目、从旧项目 `detachSession`。

## 安装

```bash
git clone https://github.com/aowind/dsh-session-projects
cd dsh-session-projects
node scripts/install.mjs      # 写 profile 的 package.json（依赖 + bundle 列表）并调用 dsh plugin add
```

然后**重启一次** DSH 桌面应用（host 半边只在启动时加载）。浏览器半边由 `/plugins/dsh-session-projects/client.js` 提供，之后只改 UI 的话页面刷新即可。

卸载 / 回滚：

```bash
node scripts/install.mjs --remove
```

## 用法

- **单个会话**：会话行悬停 → 「…」→ **移动到项目…** → 选已有项目，或「新建项目…」填/浏览目录 → **干跑预览** → **移动**。
- **批量整理**：侧栏左下 **整理会话** → 面板里按项目分组勾选（可「全选本组」）→ 选目标项目 → 干跑 → 执行。
- **撤销**：每次执行都写迁移日志（`~/.dsh/storages/session-projects/journals.json`，保留最近 20 次 / 7 天），结果面板里可一键撤销——文件、日志、归属一起回滚，本次新建且已空的项目也会被回收。

![整理会话面板（会话标题已打码）](docs/images/04-tidy-panel.png)

## 文件冲突怎么解

这是设计时最先要回答的问题。策略是"永不覆盖 + 归属可解释"：

| 情况 | 处理 |
| --- | --- |
| 文件只被这个会话写过 | **移动**到 `<项目>/<会话名>/`，源文件消失 |
| 文件也被同目录下别的会话写过 | **复制**（别的会话保留自己那份，不替它搬） |
| 目标位置已有同名 | 自动加 `-2`、`-3` 后缀，**从不覆盖** |
| 会话还开着 / 有回合在跑 | 直接拒绝（`session-live`）——它持有日志写租约，硬搬会损坏日志 |

"归属"只认**写**类工具（`write` / `edit` / `multi_edit` / `create_file` / 非 view 的 `str_replace_editor`），路径必须落在会话的项目目录内且真实存在；`bash` 里生成的文件无法归因，就留在原地——干跑预览会把"到底搬什么"逐条列出来，先看再决定。

![干跑预览](docs/images/03-dry-run-preview.png)

## 验证

```bash
node --test tests/          # 引擎 15 + 集成 2 + 前端 11
```

- **引擎**：拿一份真实的当前格式（v4 zstd）会话日志副本做手术，断言 header 重写后**其余事件逐字节不变**、旧目录消失、新目录正好落在 `encodeSegment(新路径)` 下、二次搬迁被拒绝；文件移动/复制/`-2` 冲突/目录回滚 round-trip。
- **集成**：假 host（按 DSH 语义做"cwd 相等才进 sessionIds + attach 校验"）跑通"日志 → 文件 → 归属"整笔交易与撤销；运行中的会话被拒且一个字节都不动。
- **前端**：注册项、请求体、端点预算、备注本地化。
- 没有 `~/.dsh/sessions` 的机器上，真实格式用例会自动跳过而不是失败。

## 已知边界

- 装完必须重启一次应用；会话必须是冷态（标签页已关、没有在跑的回合）。
- 只改写**当前代**日志（`session.v4.jsonl.zstd`）的 header；更早的 `session.v3…` 代数原样搬走。
- 历史里的旧绝对路径（如 `working-directory/change` 事件、历史文件引用）不改写，它们只是历史。
- 归属落地依赖 DSH 0.2.2 的内部行为（`attachSession` 校验、`sessionIds` 按 cwd 过滤、注册表冷 header 缓存）；取不到缓存时降级为"重启后由启动分组自愈"。

## 设计长文

为什么这事要动会话日志、冲突到底怎么解、踩了哪些坑：**[docs/ARTICLE.zh.md](docs/ARTICLE.zh.md)**（可直接发公众号/知乎）。验证细节在 [docs/verification.md](docs/verification.md)，接口契约在 [docs/contract.md](docs/contract.md)。

MIT License。
