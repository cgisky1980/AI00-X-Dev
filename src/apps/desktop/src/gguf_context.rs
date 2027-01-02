//! 本地 GGUF 模型的上下文长度解析。
//!
//! - 自动模式：按显卡总显存的固定预算比例（[`AUTO_BUDGET_PERCENT`]）扣除权重与
//!   固定运行时开销后，按模型架构的 SWA-aware KV 估算从 [`CONTEXT_LADDER`] 里
//!   选不超过训练上下文的最大可行档位。
//! - 手动模式：按模型（GGUF 绝对路径）记忆在 `ai.local_gguf_context` 配置中，
//!   `"auto"` 或缺省 = 自动，其余为十进制 token 数（超过训练上下文自动截断）。

use std::collections::HashMap;
use std::path::Path;

use ai00_x_core::service::config::{GgufLoadOptions, GgufOverride};
use serde::Serialize;

use crate::gguf_meta::LlmMeta;

/// 可选上下文档位（tokens）；自动模式从中取不超过训练上下文的最大可行档。
pub const CONTEXT_LADDER: &[u32] = &[
    4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576,
];

/// 自动档位可用预算占显卡总显存的比例（其余留给系统/显示/其他应用）。
pub const AUTO_BUDGET_PERCENT: u64 = 75;

/// 必要辅助引擎预留：ASR 1.5GiB + TTS 3GiB + 意图路由 0.25GiB
/// （与 `vram_engines.rs` 注册的 estimate_bytes 对齐）。自动档位先给它们
/// 留出空间，保证长上下文不会把语音识别/合成挤掉。
pub const AUX_ENGINE_RESERVE_BYTES: u64 = (1500 + 3000 + 256) * 1024 * 1024;

/// 固定显存开销估算：compute buffer + CUDA context + 碎片余量。
pub const FIXED_OVERHEAD_BYTES: u64 = 1024 * 1024 * 1024;

/// 无可用显存信息时的回退上下文（与旧上限一致）。
const FALLBACK_CONTEXT: u32 = 32768;

/// 其他架构的滑窗估算保留安全系数。Spark 使用引擎的全层 Q8 实际布局。
const KV_SAFETY_NUM: u64 = 3;
const KV_SAFETY_DEN: u64 = 2;

/// q8_0 KV cache：每 32 个元素 34 字节。
const KV_Q8_NUM: u64 = 17;
const KV_Q8_DEN: u64 = 16;

/// 每层每 token 的 KV 字节数（K+V，q8_0，含保守安全系数）。
fn per_layer_per_token_bytes(meta: &LlmMeta) -> u64 {
    let elems = 2u64
        .saturating_mul(u64::from(meta.n_kv_heads))
        .saturating_mul(u64::from(meta.head_dim));
    if meta.architecture == "spark2_5" {
        return elems.saturating_mul(KV_Q8_NUM) / KV_Q8_DEN;
    }
    elems
        .saturating_mul(KV_Q8_NUM)
        .saturating_mul(KV_SAFETY_NUM)
        / (KV_Q8_DEN * KV_SAFETY_DEN)
}

/// 全注意力层每 token 的 KV 字节数估算。
pub fn kv_bytes_per_token(meta: &LlmMeta) -> u64 {
    // Spark 的滑窗限制注意力范围，但引擎为每个注意力层分配相同容量。
    let layers = if meta.architecture == "spark2_5" {
        meta.n_layers
    } else {
        meta.full_attn_layers
    };
    per_layer_per_token_bytes(meta).saturating_mul(u64::from(layers))
}

/// 指定上下文下的 KV cache 字节数估算：全注意力层随上下文线性增长，
/// 滑窗层只计 `min(ctx, sliding_window)`。
pub fn kv_bytes_for_context(meta: &LlmMeta, context: u32) -> u64 {
    if meta.architecture == "spark2_5" {
        return kv_bytes_per_token(meta).saturating_mul(u64::from(context));
    }
    let per_layer = per_layer_per_token_bytes(meta);
    let full = u64::from(meta.full_attn_layers).saturating_mul(u64::from(context));
    let swa_layers = u64::from(meta.n_layers.saturating_sub(meta.full_attn_layers));
    let swa_tokens = meta
        .sliding_window
        .map(|win| u64::from(context.min(win)))
        .unwrap_or(0);
    per_layer.saturating_mul(full.saturating_add(swa_layers.saturating_mul(swa_tokens)))
}

/// 模型训练上下文（元数据缺失时回退 32k）。
pub fn trained_context(meta: &LlmMeta) -> u32 {
    meta.context_length
        .filter(|v| *v > 0)
        .unwrap_or(FALLBACK_CONTEXT)
}

/// 自动档位：按显卡总显存固定预算（总显存 × 75% 为可用上限），扣除权重、
/// 固定开销，以及 ASR/TTS/意图路由等必要辅助引擎的预留显存后，按模型架构的
/// SWA-aware KV 估算从档位阶梯里取不超过训练上下文的最大可行值。
pub fn auto_context(meta: &LlmMeta, weight_bytes: u64, total_vram_bytes: Option<u64>) -> u32 {
    let trained = trained_context(meta);
    let Some(total) = total_vram_bytes.filter(|t| *t > 0) else {
        return FALLBACK_CONTEXT.min(trained);
    };
    // 25% 留给系统/显示/其他应用；再显式扣除必要辅助引擎（ASR/TTS/路由）与固定开销。
    let system_reserve = total.saturating_mul(100 - AUTO_BUDGET_PERCENT) / 100;
    let reserved = system_reserve
        .saturating_add(AUX_ENGINE_RESERVE_BYTES)
        .saturating_add(FIXED_OVERHEAD_BYTES);
    let Some(kv_budget) = total.checked_sub(weight_bytes.saturating_add(reserved)) else {
        return CONTEXT_LADDER[0].min(trained);
    };
    let mut best = 0u32;
    for &candidate in CONTEXT_LADDER {
        if candidate > trained {
            break;
        }
        if kv_bytes_for_context(meta, candidate) <= kv_budget {
            best = candidate;
        }
    }
    if best == 0 {
        CONTEXT_LADDER[0].min(trained)
    } else {
        best
    }
}

/// 手动值解析：`"auto"`/空/非法 → None；否则取 token 数（下限 512）。
pub fn parse_manual_context(raw: Option<&str>) -> Option<u32> {
    let raw = raw?.trim();
    if raw.is_empty() || raw.eq_ignore_ascii_case("auto") {
        return None;
    }
    raw.parse::<u32>().ok().filter(|v| *v >= 512)
}

/// 解析结果（同时供启动参数、预算检查与设置页展示复用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextResolution {
    pub trained_context: u32,
    pub auto_context: u32,
    /// 手动档位（已按训练上下文截断）；None = 自动
    pub manual_context: Option<u32>,
    pub effective_context: u32,
    pub kv_bytes_per_token: u64,
    pub kv_bytes: u64,
    pub weight_bytes: u64,
    pub estimated_vram_bytes: u64,
    pub total_vram_bytes: Option<u64>,
    pub auto_budget_percent: u64,
}

/// 组合元数据、权重与总显存给出上下文解析结果。
pub fn resolve(
    meta: &LlmMeta,
    weight_bytes: u64,
    total_vram_bytes: Option<u64>,
    override_raw: Option<&str>,
) -> ContextResolution {
    let trained = trained_context(meta);
    let auto = auto_context(meta, weight_bytes, total_vram_bytes);
    let manual = parse_manual_context(override_raw).map(|v| v.min(trained));
    let effective = manual.unwrap_or(auto);
    let kv = kv_bytes_for_context(meta, effective);
    ContextResolution {
        trained_context: trained,
        auto_context: auto,
        manual_context: manual,
        effective_context: effective,
        kv_bytes_per_token: kv_bytes_per_token(meta),
        kv_bytes: kv,
        weight_bytes,
        estimated_vram_bytes: weight_bytes
            .saturating_add(kv)
            .saturating_add(FIXED_OVERHEAD_BYTES),
        total_vram_bytes,
        auto_budget_percent: AUTO_BUDGET_PERCENT,
    }
}

/// 模型权重字节数：curated 安装模型取全部文件合计，其余取文件大小。
pub fn weights_bytes(path: &Path) -> u64 {
    crate::local_models::installed_gguf_bytes(path)
        .unwrap_or_else(|| std::fs::metadata(path).map(|md| md.len()).unwrap_or(0))
}

/// 配置键规范化：只统一路径分隔符（Windows 下把 `/` 换成 `\`），不做
/// canonicalize——`models` 目录可能是 junction/软链，canonicalize 会换成另一套
/// 前缀，导致与设置页保存的键不一致（如 `target\release\models` → `.ai00-x-dev\models`）。
pub fn path_key(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    #[cfg(windows)]
    {
        text.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        text
    }
}

/// 读取 `ai.local_gguf_context` 覆盖表（未初始化配置时为空表 = 全部自动）。
pub async fn overrides_map() -> HashMap<String, GgufOverride> {
    if let Ok(service) = ai00_x_core::service::config::get_global_config_service() {
        if let Ok(cfg) = service
            .get_config::<ai00_x_core::service::config::GlobalConfig>(None)
            .await
        {
            return cfg.ai.local_gguf_context;
        }
    }
    HashMap::new()
}

pub fn options(value: Option<&GgufOverride>, meta: &LlmMeta) -> Option<GgufLoadOptions> {
    let mut opts = match value? {
        GgufOverride::Legacy(raw) => GgufLoadOptions {
            context: Some(parse_manual_context(Some(raw))?),
            ..Default::default()
        },
        GgufOverride::Custom(opts) => opts.clone(),
    };
    opts.context = opts
        .context
        .filter(|n| *n >= 512)
        .map(|n| n.min(trained_context(meta)));
    opts.kvmem &= meta.architecture != "rwkv7";
    opts.ngram &= meta.architecture != "rwkv7";
    opts.mtp &= meta.has_mtp
        && !opts.kvmem
        && !opts.ngram
        && meta.architecture != "rwkv7"
        && meta.architecture != "spark2_5";
    if !is_moe(meta) {
        opts.expert_mb = None;
    }
    Some(opts)
}

pub fn is_moe(meta: &LlmMeta) -> bool {
    meta.architecture == "qwen4exp" || meta.architecture.ends_with("moe")
}

use crate::vram_planner::{self, Plan, Snapshot, MIB};
fn planned(
    path: &Path,
    meta: &LlmMeta,
    weight: u64,
    snapshot: &Snapshot,
    custom: Option<&GgufLoadOptions>,
) -> Plan {
    let projector = crate::llama_server_manager::find_mmproj(path)
        .and_then(|p| p.metadata().ok())
        .map_or(0, |m| m.len());
    vram_planner::plan(snapshot, path, meta, weight, projector, custom)
}
fn apply_plan(res: &mut ContextResolution, p: &Plan, meta: &LlmMeta) {
    res.effective_context = p.context;
    res.kv_bytes = kv_bytes_for_context(meta, p.context);
    res.estimated_vram_bytes = p.estimate_mb.saturating_mul(MIB);
}
pub async fn resolve_path_async(path: &Path) -> Option<ContextResolution> {
    let overrides = overrides_map().await;
    let meta = crate::gguf_meta::read_llm_meta(path).ok()?;
    let custom = options(overrides.get(&path_key(path)), &meta);
    let weight = weights_bytes(path);
    let snapshot = Snapshot::read();
    let p = crate::llama_server_manager::running_plan(path)
        .unwrap_or_else(|| planned(path, &meta, weight, &snapshot, custom.as_ref()));
    let mut res = resolve(
        &meta,
        weight,
        snapshot.mem.map(|m| m.total_bytes),
        custom
            .as_ref()
            .and_then(|o| o.context)
            .map(|v| v.to_string())
            .as_deref(),
    );
    apply_plan(&mut res, &p, &meta);
    res.auto_context = if custom.is_none() {
        p.context
    } else {
        planned(path, &meta, weight, &snapshot, None).context
    };
    Some(res)
}

/// 指定模型当前生效的上下文长度。
pub async fn effective_context_window(path: &Path) -> Option<u32> {
    resolve_path_async(path).await.map(|r| r.effective_context)
}

/// 设置页展示用行数据。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GgufContextRow {
    pub plan: Plan,
    pub running: bool,
    pub gguf_path: String,
    pub display: String,
    pub trained_context: u32,
    pub auto_context: u32,
    pub manual_context: Option<u32>,
    pub effective_context: u32,
    pub kv_bytes_per_token: u64,
    pub kv_bytes: u64,
    pub weight_bytes: u64,
    pub estimated_vram_bytes: u64,
    pub total_vram_bytes: Option<u64>,
    pub custom: Option<GgufLoadOptions>,
    pub moe: bool,
    pub has_mtp: bool,
    pub recurrent: bool,
    pub auto_budget_percent: u64,
    /// 必要辅助引擎（ASR/TTS/意图路由）预留字节数。
    pub aux_engine_reserve_bytes: u64,
    /// 手动档位估算 + 辅助引擎预留是否超过总显存 75% 预算。
    pub over_budget: bool,
}

fn display_name_for(gguf_path: &str, fallback: &str) -> String {
    crate::llama_server_manager::builtin_display_for_path(Path::new(gguf_path))
        .unwrap_or_else(|| fallback.to_string())
}

/// 列出本机全部本地 GGUF 模型及其上下文设置/推荐值（设置页用）。
#[tauri::command]
pub async fn gguf_context_infos() -> Result<Vec<GgufContextRow>, String> {
    let overrides = overrides_map().await;
    let snapshot = Snapshot::read();
    let total = snapshot.mem.map(|m| m.total_bytes);

    let mut entries: Vec<(String, String)> = crate::llama_server_manager::list_gguf_models()
        .await
        .into_iter()
        .map(|m| {
            let display = display_name_for(&m.gguf_path, &m.id);
            (m.gguf_path, display)
        })
        .collect();
    for (path, display) in crate::local_models::installed_gguf_entries() {
        entries.push((path, display));
    }

    let mut seen = std::collections::HashSet::new();
    let mut rows = Vec::new();
    for (gguf_path, display) in entries {
        let path = Path::new(&gguf_path);
        let key = path_key(path);
        if !seen.insert(key.clone()) {
            continue;
        }
        let Ok(meta) = crate::gguf_meta::read_llm_meta(path) else {
            continue;
        };
        let weight_bytes = weights_bytes(path);
        let custom = options(overrides.get(&key), &meta);
        let override_raw = custom
            .as_ref()
            .and_then(|o| o.context)
            .map(|v| v.to_string());
        let mut res = resolve(&meta, weight_bytes, total, override_raw.as_deref());
        let active = crate::llama_server_manager::running_plan(path);
        let running = active.is_some();
        let plan = active
            .unwrap_or_else(|| planned(path, &meta, weight_bytes, &snapshot, custom.as_ref()));
        apply_plan(&mut res, &plan, &meta);
        res.auto_context = if custom.is_none() {
            plan.context
        } else {
            planned(path, &meta, weight_bytes, &snapshot, None).context
        };
        let over_budget = plan.estimate_mb > plan.budget_mb;
        rows.push(GgufContextRow {
            aux_engine_reserve_bytes: (plan.asr_mb + plan.tts_mb) * MIB + vram_planner::ROUTER,
            plan,
            running,
            gguf_path: key,
            display,
            trained_context: res.trained_context,
            auto_context: res.auto_context,
            manual_context: res.manual_context,
            effective_context: res.effective_context,
            kv_bytes_per_token: res.kv_bytes_per_token,
            kv_bytes: res.kv_bytes,
            weight_bytes,
            estimated_vram_bytes: res.estimated_vram_bytes,
            total_vram_bytes: total,
            custom,
            moe: is_moe(&meta),
            has_mtp: meta.has_mtp && meta.architecture != "spark2_5",
            recurrent: meta.architecture == "rwkv7",
            auto_budget_percent: AUTO_BUDGET_PERCENT,
            over_budget,
        });
    }
    rows.sort_by(|a, b| a.display.cmp(&b.display));
    Ok(rows)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)] // 测试代码
mod tests {
    use super::*;

    fn spark_meta(layers: u32, full_layers: u32, kv_heads: u32) -> LlmMeta {
        LlmMeta {
            has_mtp: false,
            architecture: "spark2_5".to_string(),
            n_layers: layers,
            n_kv_heads: kv_heads,
            head_dim: 256,
            context_length: Some(1_048_576),
            sliding_window: Some(512),
            full_attn_layers: full_layers,
        }
    }

    #[test]
    fn load_options_preserve_legacy_and_filter_unsupported_flags() {
        let mut meta = spark_meta(36, 9, 4);
        let old: GgufOverride = serde_json::from_str(r#""8192""#).unwrap();
        assert_eq!(options(Some(&old), &meta).unwrap().context, Some(8192));
        assert!(options(None, &meta).is_none());
        let raw: GgufOverride =
            serde_json::from_str(r#"{"mtp":true,"kvmem":true,"ngram":true,"expertMb":2048}"#)
                .unwrap();
        let spark = options(Some(&raw), &meta).unwrap();
        assert!(spark.kvmem && spark.ngram && !spark.mtp && spark.expert_mb.is_none());
        meta.architecture = "qwen4exp".into();
        meta.has_mtp = true;
        let moe = options(Some(&raw), &meta).unwrap();
        assert_eq!(moe.expert_mb, Some(2048));
        assert!(!moe.mtp);
        meta.architecture = "rwkv7".into();
        meta.has_mtp = false;
        let rwkv = options(Some(&raw), &meta).unwrap();
        assert!(!rwkv.kvmem && !rwkv.ngram && !rwkv.mtp);
    }

    #[test]
    fn picks_largest_ladder_within_total_vram_budget() {
        let total = 22_528u64 * 1024 * 1024;
        // 22GB 卡：系统预留 25% + ASR/TTS/路由预留后——
        // 1.7B Q5_K_M（28 层 / 7 全注意力层 / 2 KV head）自动到 256K（512K 放不下）
        let m17 = spark_meta(28, 7, 2);
        let r17 = resolve(&m17, 1_331_620_768, Some(total), None);
        assert_eq!(r17.auto_context, 262_144);
        assert_eq!(r17.effective_context, 262_144);

        // 4B Q8_0（36 层 / 9 全注意力层 / 4 KV head）自动到 64K
        let m4 = spark_meta(36, 9, 4);
        let r4 = resolve(&m4, 4_375_021_824, Some(total), None);
        assert_eq!(r4.auto_context, 65_536);
        assert_eq!(kv_bytes_for_context(&m4, 131_072), 9792 * 1024 * 1024);
        assert_eq!(kv_bytes_for_context(&m4, 512), 39_168 * 1024);
        // 估算总占用 + 辅助引擎预留不超过 75% 总显存
        assert!(
            r4.estimated_vram_bytes + AUX_ENGINE_RESERVE_BYTES <= total * AUTO_BUDGET_PERCENT / 100
        );
    }

    #[test]
    fn manual_override_allows_1m_beyond_auto_budget() {
        let total = 22_528u64 * 1024 * 1024;
        let m17 = spark_meta(28, 7, 2);
        let r = resolve(&m17, 1_331_620_768, Some(total), Some("1048576"));
        assert_eq!(r.auto_context, 262_144);
        assert_eq!(r.manual_context, Some(1_048_576));
        assert_eq!(r.effective_context, 1_048_576);
    }

    #[test]
    fn manual_override_clamps_to_trained_context() {
        let m = spark_meta(28, 7, 2);
        let r = resolve(&m, 1_331_620_768, None, Some("2000000"));
        assert_eq!(r.manual_context, Some(1_048_576));
        assert_eq!(r.effective_context, 1_048_576);

        let r_auto = resolve(&m, 1_331_620_768, None, Some("auto"));
        assert_eq!(r_auto.manual_context, None);
        assert_eq!(r_auto.effective_context, 32_768);
    }
}
