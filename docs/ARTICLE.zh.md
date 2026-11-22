# 把 70 个会话归进项目：给 DeepSeek Harness 写一个"会话项目管理器"

> 起因很简单：我在 DSH（DeepSeek Harness）的侧栏里攒了 70 多个会话，横着一条条排开。
> 我想做的是对话完之后再整理——"这个项目相关的都收一起"，然后发现：**DSH 里没有这个动作**。
> 于是有了这个插件：**dsh-session-projects**（[GitHub](https://github.com/aowind/dsh-session-projects)，MIT，零内核补丁）。

![会话行菜单](images/01-row-menu.png)

## 一、先弄清 DSH 的项目模型，别急着写 UI

我一开始也以为"归属"就是给会话打个标签。翻完 `@deepseek-ai/dsh-workspace` 和 `dsh-api-session-controller` 的源码才明白：在 DSH 里，**项目 = 一个本地目录**，而"会话属于哪个项目"是**严格相等**判定出来的：

```ts
// WorkspaceEntity#sessionIds：成员的唯一依据是 canonical cwd 相等
get sessionIds(): readonly SessionId[] {
  return this.record.sessionIds.filter(id => this.host.candidateMatches(id, this.record.path))
}
```

```ts
// WorkspaceEntity#attachSession：cwd 不是这个目录就直接抛
if (cwd !== this.record.path) {
  throw new Error(`cannot attach session '${id}' to workspace '${this.record.path}': its cwd resolves to '${cwd}'`)
}
```

也就是说：**会话记录头里的 `cwd` 就是它的项目身份**。整套 API 里没有"把会话挪到另一个项目"的调用——只有项目内排序 `insertSessionBefore`、归档、置顶。

这条约束顺带否掉了两个我原本想要的设计：

- "把会话搬到 `<项目>/<会话名>/` 子目录里，它就归这个项目了"——不行。它归的是那个**子目录**，会在侧栏变成一个独立项目（除非切到"按工作区树"视图）。
- "只改 UI 分组，不动会话"——不行。分组不是 UI 状态，是会话记录里的 `cwd` 加项目注册表里的成员列表。

所以功能被逼成了三件事：**搬日志、搬文件、改归属**。

## 二、搬日志：给 zstd 帧做手术

DSH 的会话日志长这样：`<日志根>/<cwd 编码目录>/<sessionId>/session.v4.jsonl.zstd`。注意路径是从 `cwd` 推出来的——**改了 cwd 却不搬日志，会话下次打开就是空的**。

而"改 cwd"没那么轻松：当前格式是 zstd **分帧**存储，第一帧单独可解、只装 header，后面的帧是事件批次。做法是：

1. 解第一帧，拿到 header JSON，把 `cwd` 换成目标项目路径，重新序列化并压缩成新首帧；
2. **其余帧一个字节都不碰**，直接接在后面；
3. 写到新目录的临时文件 → `rename` → 再读一遍校验（cwd、事件数、尾部字节）→ 才删源目录。

测试里我用一份**真实的 v4 日志副本**卡这道关：

```
ℹ before header: {"type":"session","version":4,...,"cwd":"/home/.../default-workspace",...}
ℹ after  header: {"type":"session","version":4,...,"cwd":"/tmp/.../project-target",...}
ℹ events 28 -> 28, bytes 37392 -> 37394, first frame 257 -> 259
```

字节数只多了 2——正好是路径变长的差值，说明**事件区逐字节未变**（断言里直接 `Buffer.compare === 0`）。

顺便记两个只有翻真实日志才知道的细节：

- 工具参数在 `data.arguments` 里，而且 `tool/call` 是 **JSON 字符串**、`tool/ptc-dispatch` 是**对象**，得分别解析；
- 更早的代数（`session.v3…`）header 形状不同，只搬不改；`session.lock` 是写租约，不能跟着搬。

## 三、搬文件：先回答"哪些文件算这个会话的"

这是整件事里最容易想当然的一步。你可能会说"会话目录里的文件不都是它的吗"——不是。DSH 里会话**共用**项目目录：我这台机器上 70 个会话全在同一个 `default-workspace` 里。

所以我按**会话日志自己的工具调用**来归因：只认"写"类工具（`write` / `edit` / `multi_edit` / `create_file` / 非 view 的 `str_replace_editor`），路径必须落在项目目录内、真实存在、不是它自己的日志目录。`read` 不算（读过的文件不归它），`bash` 里生成的文件也无从归因——这些宁可留在原地，也不猜。

然后是最现实的问题：**冲突**。

- 文件只被这个会话写过 → **移动**；
- 文件也被同目录下别的会话写过 → **复制**（别人那份不替它搬走，源保留）；
- 目标已有同名 → 自动 `-2`、`-3` 后缀，**永不覆盖**。

永不覆盖这条是硬规矩：搬到一半发现重名然后让你二选一，批量整理时会变成弹窗地狱。所以宁可名字难看一点。

再加两条工程护栏：

- **干跑预览**：先算出"移动几个 / 复制几个 / 落到哪个目录 / 哪些会话不可搬"，人看一眼再执行（下图）。
- **迁移日志 + 撤销**：每次执行写一条日志（文件清单、日志目录前后、归属前后），保留最近 20 次 / 7 天；撤销把三者一起回滚，并回收"这次新建且已空"的项目。

![干跑预览](images/03-dry-run-preview.png)

## 四、改归属：注册表那关怎么过

`attachSession` 会校验 `realpath(header.cwd) === workspace.path`，而注册表里按会话 id 缓存了冷 header。日志改完了、缓存还是旧的，attach 就会被自己的缓存挡住。这里我没有去改内核，而是：

1. 清掉注册表里该会话的冷 header 缓存（`instanceof Map` 守卫，取不到就降级为"重启后由启动分组自愈"）；
2. `attachSession` 到目标项目（必要时先 `create` 项目注册）；
3. 旧项目 `detachSession`。

**为什么坚持不改 `app.asar`**：桌面版是打包好的 Electron 应用，打补丁要重打包 270MB 的 asar，AppImage 一升级就丢。而 DSH 的插件模型（profile + cordis）本身就能做完整功能，代价只是上面那点内部行为的适配——值得。

## 五、界面：一条菜单 + 一个批量模式

单会话走会话行菜单（就是这条 `移动到项目…`），批量走侧栏左下「整理会话」：按项目分组的清单、逐行复选框、「全选本组」、选目标项目、干跑、执行、撤销入口都在一个面板里。

![整理会话面板（会话标题已打码）](images/04-tidy-panel.png)

面板和弹窗都是通过 DSH 官方的槽位（`sidebar.workspaces.session.menu.item` / `shell.overlay` / `sidebar.footer.action`）注册进去的，没有一处绕过扩展点。

## 六、踩坑清单（都是真机上才暴露的）

1. **运行中的会话不能搬**。它持有 `session.lock` 的 flock 写租约，硬搬就是日志损坏。做法：`session-live` 直接拒绝，并告诉用户先关会话。Node 没有 flock，探测用 `flock(1)`，`/proc/locks` 作为后备（这台机器上叠加文件系统的设备号对不上，只能按 inode 匹配）。
2. **"新路径"的 realpath 会 ENOENT**。目标项目目录还不存在时，`resolveByPath` 内部 realpath 直接抛，整笔搬迁 500。修法是"预存在判断"容错——这个 bug 单测没抓到，是隔离实例上第一次点「移动」才炸出来的。
3. **撤销后的空项目**。撤销把会话搬回去了，但那次新建的空项目还挂在侧栏。改成：日志里记 `targetWorkspaceCreated`，撤销时若为空就把注册也回收。
4. **英文备注漏进中文界面**。引擎给的 `notes` 是英文，界面直接显示了。改成本地化映射（`note.noFiles` / `note.copies`），顺手加了一条渲染测试。
5. **冷启动分组会自愈**。就算 attach 因为缓存没成功，重启后启动分组会按 `header.cwd` 重新归位——所以最坏情况是"重启后正确"，不是"数据错了"。

## 七、怎么验证的（不想拿你的真实数据当小白鼠）

- **单元 + 集成**：`node --test tests/` 28 项。集成测试里我写了个"假 host"，把 DSH 的归属语义（cwd 相等才进 `sessionIds`、attach 校验）复刻出来，配真实日志目录跑整笔交易与撤销。
- **真 UI**：用**独立 `DSH_HOME` 副本**起了第二个实例（独立端口、独立偏好、独立日志根），装插件、重启、截图、执行、撤销——全程不碰正在用的应用。截图就是本文这些。
- 顺带修掉一处隔离外溢：早期启动时子进程继承了真实的 `DSH_PROFILE_DIR`，往真实注册表写进过一个多余项目；清洗环境变量后复测无残留，并把那条记录删掉了。

## 八、装上试试

```bash
git clone https://github.com/aowind/dsh-session-projects
cd dsh-session-projects && node scripts/install.mjs
# 重启一次 DSH 桌面应用
```

**边界先说清楚**：必须重启一次（host 半边只在启动时加载）；会话必须是冷态；只改写当前代日志的 header；历史里的旧绝对路径不改写。

如果你也在 DSH 里攒了几十个会话，希望这个插件能省下你手动 `mv` 的那半小时。有问题、想法、PR 都欢迎：<https://github.com/aowind/dsh-session-projects>。
