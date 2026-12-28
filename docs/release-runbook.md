# Ai00-X 客户端修改、提交、发布与在线更新操作手册

适用于开发者和执行任务的 Agent。下文命令以 Windows PowerShell、当前目录为 `client/` 为准。先读 [客户端规范](../AGENTS.md)。更新机制和兼容边界见 [分级在线更新方案](online-update-plan.md)。

**日常开发使用 `develop`，正式发布使用 `master`。** 推送 develop 代码自动生成公开 Windows Beta 预发布，纯 Markdown 和 docs 目录变更除外。只要求编译时对已推送的 SHA 使用 build。未经正式发布授权不晋升 master、不更新 Latest、不同步生产镜像。

## 1. 先选发布单元

| 修改内容 | 处理方式 | 必查事项 |
| --- | --- | --- |
| 普通修复、文档 | 提交到对应仓库，检查 CI | 不为测试修改版本号 |
| 桌面 Rust、Loader、安装器、权限、更新协议 | Desktop Package 五平台整包 | 升级路径、签名、旧版兼容、安装后重启 |
| 工作台、桌宠、音效、驱动、随附插件 | 用桌面流水线生成分包和平台资源清单 | 清单绑定宿主版本，独立试验清单未接入生产 |
| Ai00-X Engine | 独立引擎仓库构建，`engine-stable` | 当前独立运行时为 Windows x64，协议变更联动宿主 |
| DSH | `dsh-stable` 独立版本 | Node、DSH、版本补丁、插件和宿主信任列表 |
| JEV 主干和头 | `jev-stable` 同一签名版本清单 | 验证主干与头配套，保留上一套可用版本 |
| DeskForge 等本地 Agent | 修改 `local-models-manifest.json` 对应版本，随桌面流水线签名 | 主模型、视觉投影、提示词和模板一起核对 |
| GUI 检测和 OCR、语音模型 | 自有模型库的模型清单 | 权重分发许可、格式、文件大小和 SHA-256。GUI 当前走 HTTPS 清单及摘要，不能声称已独立验签 |

客户端、`../engines/ai00-engine`、`../CUA-RSI` 是不同 Git 仓库，分别核对分支、提交和远端。源码保留在本地和 GitHub，分发端只放审核后的交付文件。**本机发布控制台 `tools/publisher/`、私钥、口令、令牌、模型权重和本地候选目录不得提交到客户端 Git。** 不把仓库拷到分发服务器构建。

## 2. 修改前记录基线

```powershell
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
chcp 65001 > $null
git rev-parse --show-toplevel
git status -sb
git diff --stat
git diff --cached --stat
git fetch origin --tags
git log -1 --oneline
git rev-list --left-right --count origin/master...HEAD
git tag --merged HEAD --list 'v*' --sort=-version:refname
gh repo view --json nameWithOwner,defaultBranchRef
```

核对客户端远端为 `cgisky1980/AI00-X`，日常代码推送 `develop`，正式版只从 `master` 发布。记录已有修改和暂存文件。不擅自建分支、worktree、移动标签、重置工作区或清理别人的文件。先看同类实现和测试，再修改。遇到失败先查原因，同一问题连续三次失败按工作区规范停下报告。

选择已发布稳定标签作比较基线，排除 nightly、草稿和组件预发布。以下变量需在同一个 PowerShell 会话中设置，尖括号表示需要替换的路径或编号。

```powershell
$base = gh release view --json tagName --jq .tagName
git log --oneline "$base..HEAD"
git diff --name-status --find-renames $base HEAD
git diff --stat HEAD
git ls-files --others --exclude-standard
```

首次发版没有 Latest 时，明确使用哪个初始提交做比较。更新说明按客户可见功能、修复、组件和模型、兼容性、已知问题分组。用文件净差异排除已撤回的提交。单独列出未提交内容，避免把本机功能写到云端版本说明里。

## 3. 本地验证

按影响范围执行。涉及打包、跨平台依赖或准备正式发布时，完整跑一遍。命令非零立即停下，修复后重跑受影响的检查。纯文档改动检查链接、命令来源、差异和暂存范围即可。

```powershell
pnpm install --frozen-lockfile
pnpm run check:cua-rsi
pnpm run lint:web
pnpm run build:web
pnpm exec node scripts/ci/check-agent-model.mjs
cargo fmt --all -- --check
cargo check --release --locked --workspace
cargo clippy --release --locked --workspace --all-targets -- -D warnings
cargo test --release --locked -p ai00-x-desktop --lib
```

- `build:web` 包括样式、工作台契约、Vditor 声明生成、类型检查、Vite 和 Monaco 资源验证。只查类型可用 `pnpm run type-check:web`。不能靠本机残留的 dist 通过。
- CUA 漂移先比较 `../CUA-RSI` 与 `packages/cua-driver-proxy`。确认上游版本正确后执行 `pnpm run sync:cua-rsi` 再检查。CI 拉远端，依赖上游新改动时先推送上游并核对 SHA。
- 内置便签、壁纸和办公插件改动后，从工作区 `../plugins` 执行同步，即在客户端目录运行 `pnpm exec node scripts/sync-bundled-plugins.mjs`。核对 `src/apps/desktop/bundled-plugins/` 的清单、代码和许可文件，和引用它们的 Rust 修改一起提交。检查 Git 归档在没有相邻目录时也能读取全部引用。
- Windows 专用依赖和调用都要受平台条件限制。用 `cargo tree --locked --target aarch64-unknown-linux-gnu -p ai00-x-desktop` 等检查依赖，目标三元组见打包矩阵。依赖树不能代替原生编译。平台算法尽量独立测试，覆盖超时、边界和恢复。
- 修改 Cargo 依赖时先有意更新并审查 `Cargo.lock`，再用 `--locked` 验证。不要通过禁用 lint、跳过签名、删除平台或放宽断言制造成功。

## 4. 精确提交与远端核验

```powershell
git status -sb
git diff --check
$files = @('相对路径/本次文件1', '相对路径/本次文件2') # 换成实际文件
git add -- $files
git diff --cached --stat
git diff --cached --check
git diff --cached -- $files
git commit --only -m "fix: 简述改动和原因" -- $files
git push origin develop
git fetch origin develop
git status -sb
git rev-parse HEAD
git rev-parse origin/develop
```

示例假定当前分支就是 develop。部分文件同时含别人的修改时，改用 `git add -p` 选择片段，逐块核对索引，不能再用按整文件提交的 `--only`。已有无关暂存项时先隔离提交范围，不能夹带。拒绝非快进时先检查远端差异，在工作区允许时 `git pull --rebase origin develop`，解决冲突并重测后推送，禁止强推。两端 SHA 相同才算代码已同步。其他未提交修改单独说明。

## 5. 一键构建、草稿和公开发布

本机控制台执行 `pnpm --dir tools/publisher run build` 后用 `pnpm --dir tools/publisher run start` 启动。控制台仅留本地，默认仅构建。刷新前先 `git fetch origin --tags`，对比基线默认取 `origin/master`。

### 5.1 仅编译，默认选择

```powershell
git fetch origin develop
$sha = git rev-parse HEAD
if ((git branch --show-current) -ne 'develop' -or $sha -ne (git rev-parse origin/develop)) { throw '先核对 develop 和远端 SHA' }
gh workflow run desktop-package.yml --ref develop -f mode=build -f expected_sha=$sha
gh run list --workflow desktop-package.yml --commit $sha --limit 5 --json databaseId,createdAt,status,conclusion,url
```

也可从 [Desktop Package](https://github.com/cgisky1980/AI00-X/actions/workflows/desktop-package.yml) 选 master、build。云端只读取已推送内容。记录这次请求对应的运行 ID，列表可能延迟，同一提交可能有多次运行，不要立即重复触发。

### 5.2 测试版与正式晋升

- Beta 版本为源码下一补丁版本加 `-beta.N`。N 取 `git rev-list --first-parent --count HEAD`，从仓库根提交开始，包含文档提交，合并只计一次。使用完整历史，同 SHA 重跑不涨号，不允许强推改写计数。运行 `pnpm exec node scripts/ci/beta-version.mjs` 可预览。
- develop 推送或手动 beta 仅发布 Windows x64。先验签和核对版本化预发布资产，再更新 `desktop-beta` 预发布入口，不占 Latest。手动 build 验证五平台，无公开发布。首次晋升前 GitHub 默认分支可能尚未列出 beta 选项，使用 develop 推送触发。已有版本标签不得覆盖。
- Beta 安装包使用 `com.ai00-x.desktop.beta`、Ai00-X Beta 数据目录、测试服、2110 和 3220 端口。配置只在临时 runner 中生成，裸跑本地源码不等同于安装 Beta。测试时不要用同一环境变量强制两个客户端共用数据、模型或 DSH 目录。
- 组件通道为 `engine-beta`、`dsh-beta`、`jev-beta`，独立三段版本。签名清单含 channel。Beta 的模型快照取自 `beta-models-manifest.json`，兼容的远端权重可复用。Beta 镜像命令在第 8 节参数后加 `--channel beta`，目标为 `resources/beta/`。正式版只读 stable 或旧版未标通道清单。
- 验收后在 develop 的本地控制台选择「合并并发布正式版」。同 SHA 的 CI、五平台 build 必须成功，master 必须是 develop 的祖先。默认正式补丁号加一，可指定更高版本。确认后在隔离目录同步版本和锁文件，原子快进远端 master、develop，触发正式版本发布。随后本地执行 `git pull --ff-only origin develop`。普通 Git 合并不自动改版本。若工作流失败，先查草稿和标签，不重复晋升。

### 5.3 生成正式 Release 草稿

以下正式版命令切到 master 并重新核对 `$sha = git rev-parse origin/master` 后使用。不要与控制台晋升同版本并行执行。

先确认没有同版本草稿、标签或并发任务。版本输入使用三段数字，不带 v，各段不超过 65535，不低于源码版本且高于已有稳定标签。下面命令沿用已核对的 `$sha`。

```powershell
$version = Read-Host '候选版本 X.Y.Z'
git fetch origin --tags
gh release list --limit 30
pnpm exec node scripts/ci/release-version.mjs $version
if ($LASTEXITCODE -ne 0) { throw '版本检查失败' }
gh workflow run desktop-package.yml --ref master -f mode=draft -f version=$version -f expected_sha=$sha
```

工作流在 runner 内同步版本，不回写本地。完成后用 `gh release view "v$version" --json isDraft,isPrerelease,targetCommitish,assets,url` 核对。检查五平台附件、安装升级和签名后，在已授权的情况下公开这份草稿。已有草稿不要再用 publish 重建同版本。

### 5.4 自动公开，以下路径只选一种

- **手动触发自动发布**。没有同版本草稿时，用上节命令将 `mode=draft` 改为 `mode=publish`。工作流创建草稿，上传并比对远端附件数量、状态、大小、SHA-256，复核版本后公开成 Latest。
- **推送版本号自动发布**。仅在明确要求正式发布时改客户端根 `package.json` 的 version，执行 `pnpm run sync-version`，审核生成差异并验证后推送 master。[Release On Version Bump](../.github/workflows/release-please.yml) 会检测版本变化并在标签不存在时调用 publish。普通推送的版本检测成功可能只代表跳过，必须核对实际 Release。

已有标签重建使用 `tag_name=vX.Y.Z`、`mode=build`，不再传 version。只有明确要覆盖**现有草稿**附件时才传 `upload_to_release=true`。先确认标签指向目标提交且在 master 历史中。不要用此操作改写已公开版本。

## 6. 逐平台验收与排错

```powershell
$run = Read-Host '本次运行 ID'
gh run view $run --json headSha,status,conclusion,jobs,url
gh run watch $run --exit-status
gh api "repos/cgisky1980/AI00-X/actions/runs/$run/artifacts" --jq '.artifacts[] | [.name,.size_in_bytes,.expired]'
gh run list --commit $sha --workflow ci.yml --limit 5
```

分别记录 Windows x64、Linux x64/ARM64、macOS Intel/Apple Silicon 的结果，再看最终汇总任务 `upload-release-assets`。某个平台成功时可以单独下载其 bundle 和 resources，不能据此宣布整版成功。build 模式也检查汇总资源，缺少签名密钥时仅允许无签名构建验证。正式发布必须具备 Tauri 签名配置。

| 现象 | 处理 |
| --- | --- |
| 任务失败 | 用 `gh run view $run --log-failed` 找最早的编译错误，按平台、文件、行号合并同源问题。不要只看最后一行退出码 |
| 日志未就绪或任务取消 | 用 `gh api "repos/cgisky1980/AI00-X/check-runs/$job/annotations"` 查看原因，`$job` 取 jobs 中的 databaseId。未分配运行器时记录为未编译 |
| 运行器容量不足、网络瞬断 | 确认 SHA 和产物范围不变后，可在仅构建运行中用 `gh run rerun $run --failed` 重试。改过代码必须对新 SHA 重新触发 |
| 资源或验签失败 | 核对最终文件名、宿主版本、平台映射、大小、摘要和签名配对。签名后改字节或重新打包都需重签 |
| 发布中断 | 先检查草稿、公开状态、标签及附件，禁止无条件重复发布或覆盖 Latest |

常规 [CI](../.github/workflows/ci.yml) 与 [打包流水线](../.github/workflows/desktop-package.yml) 分开看。nightly 是预发布，不能当作正式 Latest。CI 成功、生成构件、创建草稿、正式公开、镜像可用和客户实际升级是不同状态。

## 7. 独立组件和模型更新

1. **引擎**。核对独立仓库 HEAD 与远端 master。用本机控制台从已提交快照构建，核对 hidden、gui-parse、CUDA/Vulkan/OCR 参数和实际 Vulkan 截图解析。签名清单记录来源提交、GUI 格式、测试模型摘要、可执行文件和 ZIP 摘要。权重另发，不放入引擎 ZIP。
2. **DSH**。核对 `packages/shared/agent-versions.json`、Node 和 DSH 版本、补丁目录及插件。执行隔离配置检查和插件检查。补丁行为修改与升级核心版本分开提交。
3. **签名候选**。本机控制台输出到 `tools/publisher/dist-data/runtime/<版本>/<组件>-stable/`。目录内应有带版本 ZIP、`<组件>-manifest.json` 和同名 `.sig`。已签名版本不能覆盖。引擎与 DSH 可以使用不同版本目录。

```powershell
$env:AI00_TEST_RUNTIME_PACKS = (Resolve-Path 'tools/publisher/dist-data/runtime/<引擎版本>').Path
$env:AI00_TEST_DSH_PACKS = (Resolve-Path 'tools/publisher/dist-data/runtime/<DSH版本>').Path
cargo test --release --locked -p ai00-x-desktop --lib -- components::tests::local_candidates
```

变量指向包含通道文件夹的父目录。未设置第一个变量时用例会直接返回，不能把它计作真实签名包验收。测试完成后恢复这两个进程环境变量原值。

4. **上架**。有授权后更新 GitHub 同名预发布标签，正式通道使用 `engine-stable`、`dsh-stable` 或 `jev-stable`，测试通道使用 `engine-beta`、`dsh-beta` 或 `jev-beta`，保持非 Latest。先上传带版本归档并回读校验，最后切换签名与清单。保留旧归档，验证公共入口实际返回匹配的文件对。本地签名完成不代表已经上架。
5. **模型**。先上架已授权权重到自有库，核对两站下载摘要，再更新对应目录或组件清单。JEV 主干和头一起验收。DeskForge 的主模型、mmproj、提示词、模板不能跨版本混搭。GUI 兼容更新保持白名单路径，格式变化需先准备兼容引擎和宿主。不要用下面的资源同步命令上传模型权重。

## 8. 国内外镜像与 Loader 验收

桌面发布从已核验运行下载最终签名制品，使用全新空目录，不能混入其他版本。独立组件直接将 `$dir` 指向审核过的版本父目录，只保留本次要同步的通道。先核对版本和上架授权，草稿制品不得提前进入公开镜像。

```powershell
$dir = Join-Path $env:TEMP "ai00-signed-$run"
if (Test-Path $dir) { throw '请选择空的新目录' }
gh run download $run -n "ai00-x-v$version-signed-updates" -D $dir
if ($LASTEXITCODE -ne 0) { throw '未取得签名制品' }
uv run scripts/sync-models.py --only-resources --signed-updates --resources-dir $dir --dry-run
```

核对预演仅涉及预期 `resources/` 路径，签名由客户端内置公钥验证，脚本预检不能代替验签。正式同步时用同一命令去掉 `--dry-run`。仅修复魔搭时加 `--skip-hf`，仅修复 Hugging Face 时加 `--skip-ms`。两个站点独立提交，分别回读验证。不要记录凭据。

- 桌面资源位于魔搭 `cgisky/Ai00-X` 的 master 和 HF `cgisky/ai00-x` 的 main 下的 `resources/`，独立通道再加 `<组件>-stable/`。以 [客户端源配置](../src/apps/desktop/src/channels.rs) 为准。桌面 Latest 和独立组件预发布分开核对。
- 使用正式版在干净安装和旧版升级两种环境验证。登录后 Loader 自动检查，完成后进入工作台。分别验证大陆、海外、单源失败、断网、截断下载和摘要错误。已有可用版本应保留，首次缺必需文件时应明确记录并重试。检查重启后版本、模型加载、实际推理和 DSH 启动，无重复更新循环。
- Windows 独立运行时状态在 `%LOCALAPPDATA%/Ai00-X/components/<组件>/state.json`。核对 active、previous、pending、highest、trial。DSH 试运行失败下次启动回退，引擎启动校验失败尝试上一版。推理过程中出错不保证自动回滚。保留最高版本，修复用更高版本发布，不手改状态绕过保护。
- 发现坏包先停止继续推广，保留日志、原制品和清单。检查三处来源是否一致。桌面安装器和不可逆数据迁移优先前向修复，未验证降级前不要直接替换 exe 或覆盖用户数据。

## 9. 交付记录

每次按实际结果填写。重大步骤同时记录到工作区 `参考/`，敏感信息脱敏。

```text
变更范围与比较基线：
仓库、分支、本地和远端 SHA：
本地检查、真实候选包测试、跳过项及原因：
CI 与打包运行链接、五平台结果、汇总结果：
版本、制品名称、大小、SHA-256、签名校验：
发布状态（仅构建 / 草稿 / 已公开）、Latest 或组件通道：
魔搭 / HF 回读、首次安装 / 升级 / 回退结果：
剩余风险、未提交的无关改动、后续处理：
```
