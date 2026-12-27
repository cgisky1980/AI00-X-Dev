# Ai00-X Publisher

在 client 目录执行 `pnpm --dir tools/publisher build`，然后执行 `pnpm --dir tools/publisher start`。Windows 也可以直接运行 src-tauri/target/release/ai00-x-publisher.exe。应用调用编译时工作区里的 Node 脚本，移动仓库后需要重新编译。需要 Node、pnpm、Git、Tauri 构建环境及 WebView2。GitHub 功能使用已登录的 gh。

## 核对更新

首页默认比较已合入当前提交的最高稳定版本地标签与 HEAD。可选择其他已合入的稳定版、nightly 或 HEAD。GitHub 列表中的比较按钮也使用本地同名标签。发布前需复核标签是否与远端一致，程序不会自动移动标签。

- 更新记录按 Git 提交前缀分类。提交包含已撤销或重复调整的内容，最终变动以版本文件差异为准。
- 版本文件差异按路径唯一归组，仅将内容不变的重命名合并。共享库、头像资源和工程文件需要人工复核影响范围。
- 工作区差异展示 HEAD 到当前文件的净变化及未跟踪文件。暂存后又改回原样的路径可能只在签名前的 Git 状态检查中出现。
- 构建操作使用当前工作区，选择比较基线不会切换代码。构建可能写入 dist 和项目生成文件。构建桌面宿主前先退出桌面客户端。

## 签名与草稿

仅支持工作台和桌宠界面单包试发布。签名前须在干净工作区内从当前提交构建。使用仓库外的 Ed25519 PEM 密钥文件，通过 PUBLISHER_PRIVATE_KEY 和 PUBLISHER_PUBLIC_KEY 配置路径。私钥文件需限制为当前发布者可读。不要复用 Tauri 安装器密钥。

本地记录位于 dist-data。确认上传会向 cgisky1980/AI00-X 创建 GitHub Release 草稿并下载核对。失败后先检查远端是否已产生草稿。灰度值只写入候选清单，尚未接入客户端。不要把试验清单用作生产更新入口。
