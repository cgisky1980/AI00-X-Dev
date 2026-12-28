# JEV 独立模型更新

JEV 属于 L2。正式版在 Loader 自动检查、下载和验证。GitHub 仓库 cgisky1980/AI00-X 的 jev-stable 预发布通道独立于桌面 Latest，并支持 ModelScope 和 Hugging Face 的 resources/jev-stable 镜像。未上架时继续使用当前安装。

## 版本与存储

- jev-manifest.json 与 .sig 使用客户端内置的 Tauri 公钥验证。整体使用独立三段版本号，基础包版本 1.0.0，分类头以各自 SHA-256 标识内容版本。
- jev-backbone-1.0.0.zip 内为含词表的 router-0.1B.gguf。训练权重摘要与 GGUF 摘要分别校验。当前只支持已验证的 0.1B、768 维、spec-base-seedq、linear 契约。更换主干须先增加兼容契约。
- jev-heads-版本.zip 包含十个分类头。相同主干复用本机副本。旧 models/rwkv 路径保持可用，安装官方包后使用 models/jev/official/backbone/1.0.0。
- models/jev/manifest.json 指向 releases/official-版本-r0，后续自进化继续生成 r1、r2 等独立目录，distribution.origin 标记 local。旧目录与 previous-摘要.json 留作回滚，不清空个人训练数据。
- 安装持有自进化锁，复核已确认计划、解压大小、各文件摘要和标签。调用 ai00-engine features 的 jev_probe_heads 模式，由引擎验证隐藏向量并对十个头打分。客户端检查标签概率，成功才原子替换清单，热重载失败恢复清单。

## 引擎兼容性

先部署支持 JEV 协议 1 的 Ai00-X Engine（引擎提交 471822d 或兼容版本），再升级桌面端。旧客户端仍能调用 /v1/hidden。新客户端检查独立 hidden 进程 /health 的 jev_protocol 字段，旧引擎不能执行新版意图和情绪推理。

客户端负责选择语言对应的分类头、校验模型、记录版本和管理进程。POST /v1/jev 使用 intent 或 emotion 任务，payload 保留原始 JSON 字符串的字段顺序。首次发送分类头，随后使用引擎返回的 generation。分类头内容摘要变化时重新加载，缓存冲突时重试一次。引擎完成提示词构造、主干前向、线性分类、概率归一化、低置信度回退和工作台细分。仅回放请求显式要求 hidden。自进化训练和评估继续由 jev-evolve 负责。

## 离线包

在 client 目录运行 `cargo build --release -p jev-evolve --bin jev-package`。以下命令的 MODELS 是模型根目录，DIR 包含两个 ZIP、清单及签名。离线安装时关闭客户端。

```text
jev-package pack MODELS OUTPUT 1.0.0
jev-package check MODELS DIR
jev-package install MODELS DIR ENGINE_EXE PLAN_ID
jev-package rollback MODELS
```

pack 只生成未签名产物。发布者需确认模型和分类头允许分发，再使用 Tauri signer 签署清单。check 输出的 id 绑定清单、活动版本及主干缓存状态，变更后需重新检查。rollback 需要已有可用快照。
