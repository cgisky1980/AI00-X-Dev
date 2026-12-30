/**
 * PluginMarketApi — 插件市场（正式服 / Beta 双渠道，服务端 /api/v1/plugin-market/*）。
 *
 * 浏览/解析/更新/撤销/下载凭证均为公开无鉴权（noAuth）；作者投稿接口走 member JWT。
 * 安全约定：页面只提交插件 ID 与精确版本，宿主（Rust）通过受信目录重新解析并校验
 * 签名、摘要、撤销状态；前端不得透传任意下载地址。
 */
import { invoke } from '@tauri-apps/api/core';
import { fetchWithAuth } from '../../auth/fetchWithAuth';

export interface MarketCategory {
  id: string;
  name: string;
  sortOrder: number;
  submissionOpen: boolean;
  visible: boolean;
}

export interface MarketItem {
  pluginId: string;
  version: string;
  digest: string;
  size: number;
  runtime: string;
  title: string;
  summary: string;
  author: string;
  category: string;
  tags: string[];
  permissions: string[];
  license: string;
  homepage: string;
  repoUrl: string;
  screenshots: string[];
  minHost?: string | null;
  initialDownloadBytes: number;
  optionalResources: Array<Record<string, unknown>>;
  channels: string[];
  beta: boolean;
  source: string;
  publishedAt: string;
}

export interface MarketItemVersion {
  version: string;
  digest: string;
  size: number;
  runtime: string;
  minHost?: string | null;
  permissions: string[];
  channels: string[];
  beta: boolean;
  publishedAt: string;
}

export interface MarketItemDetail {
  item: MarketItem;
  descriptionMd: string;
  versions: MarketItemVersion[];
}

export interface MarketResolution {
  pluginId: string;
  version: string;
  digest: string;
  size: number;
  runtime: string;
  channel: string;
  manifest: Record<string, unknown>;
  authorization: Record<string, unknown>;
  keyId: string;
  blobs: Array<{ digest: string; size: number; downloadUrl: string; expiresAt: number }>;
}

export interface MarketUpdateResponse {
  items: Array<{
    pluginId: string;
    currentVersion: string;
    latestVersion: string;
    digest: string;
    size: number;
    channel: string;
    beta: boolean;
  }>;
  revoked: Array<Record<string, unknown>>;
  revocationSeq: number;
}

export interface MarketSubmission {
  id: number;
  pluginId: string;
  version: string;
  status: string;
  statusMessage?: string | null;
  releaseUrl: string;
  repoOwner: string;
  repoName: string;
  releaseTag?: string | null;
  commitSha?: string | null;
  assetName?: string | null;
  assetSize?: number | null;
  digest?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface MarketChallenge {
  pluginId: string;
  repoFullName: string;
  challenge: string;
  expiresAt: string;
  alreadyVerified: boolean;
  instructions: string;
}

interface ApiResp<T> {
  code: number;
  message?: string;
  data: T;
}

function unwrap<T>(resp: ApiResp<T>): T {
  if (resp.code !== 0) throw new Error(resp.message || 'plugin market request failed');
  return resp.data;
}

/** GET /api/v1/plugin-market/categories */
export async function listMarketCategories(): Promise<MarketCategory[]> {
  const resp = await fetchWithAuth<ApiResp<{ categories: MarketCategory[] }>>(
    '/api/v1/plugin-market/categories',
    { noAuth: true },
  );
  return unwrap(resp).categories ?? [];
}

/** GET /api/v1/plugin-market/items */
export async function listMarketItems(opts?: {
  category?: string;
  tag?: string;
  q?: string;
  runtime?: string;
  hostVersion?: string;
  cursor?: number;
  limit?: number;
}): Promise<{ items: MarketItem[]; nextCursor?: number | null; total: number }> {
  const q = new URLSearchParams();
  if (opts?.category) q.set('category', opts.category);
  if (opts?.tag) q.set('tag', opts.tag);
  if (opts?.q) q.set('q', opts.q);
  if (opts?.runtime) q.set('runtime', opts.runtime);
  if (opts?.hostVersion) q.set('hostVersion', opts.hostVersion);
  if (opts?.cursor !== undefined) q.set('cursor', String(opts.cursor));
  if (opts?.limit !== undefined) q.set('limit', String(opts.limit));
  const qs = q.toString();
  const resp = await fetchWithAuth<ApiResp<{ items: MarketItem[]; nextCursor?: number | null; total: number }>>(
    `/api/v1/plugin-market/items${qs ? `?${qs}` : ''}`,
    { noAuth: true },
  );
  return unwrap(resp);
}

/** GET /api/v1/plugin-market/items/{id} */
export async function getMarketItemDetail(pluginId: string): Promise<MarketItemDetail> {
  const resp = await fetchWithAuth<ApiResp<{ detail: MarketItemDetail }>>(
    `/api/v1/plugin-market/items/${encodeURIComponent(pluginId)}`,
    { noAuth: true },
  );
  return unwrap(resp).detail;
}

/** GET /api/v1/plugin-market/items/{id}/versions/{version}/resolve */
export async function resolveMarketVersion(
  pluginId: string,
  version: string,
  opts?: { channel?: string },
): Promise<MarketResolution> {
  const q = new URLSearchParams();
  if (opts?.channel) q.set('channel', opts.channel);
  const qs = q.toString();
  const resp = await fetchWithAuth<ApiResp<MarketResolution>>(
    `/api/v1/plugin-market/items/${encodeURIComponent(pluginId)}/versions/${encodeURIComponent(version)}/resolve${qs ? `?${qs}` : ''}`,
    { noAuth: true },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/updates */
export async function checkMarketUpdates(body: {
  items: Array<{ pluginId: string; version: string; digest?: string }>;
  channel?: string;
  hostVersion?: string;
  platform?: string;
}): Promise<MarketUpdateResponse> {
  const resp = await fetchWithAuth<ApiResp<MarketUpdateResponse>>(
    '/api/v1/plugin-market/updates',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      noAuth: true,
    },
  );
  return unwrap(resp);
}

/** GET /api/v1/plugin-market/revocations */
export async function listMarketRevocations(
  sinceSeq = 0,
): Promise<{ seq: number; records: Array<Record<string, unknown>> }> {
  const resp = await fetchWithAuth<ApiResp<{ seq: number; records: Array<Record<string, unknown>> }>>(
    `/api/v1/plugin-market/revocations?sinceSeq=${sinceSeq}`,
    { noAuth: true },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/sources/challenge */
export async function startSourceChallenge(pluginId: string, repoUrl: string): Promise<MarketChallenge> {
  const resp = await fetchWithAuth<ApiResp<MarketChallenge>>(
    '/api/v1/plugin-market/sources/challenge',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId, repoUrl }),
    },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/sources/verify */
export async function verifySource(
  pluginId: string,
  releaseUrl: string,
  challenge: string,
): Promise<{ pluginId: string; repoFullName: string; verified: boolean; alreadyVerified: boolean }> {
  const resp = await fetchWithAuth<ApiResp<{ pluginId: string; repoFullName: string; verified: boolean; alreadyVerified: boolean }>>(
    '/api/v1/plugin-market/sources/verify',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId, releaseUrl, challenge }),
    },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/submissions */
export async function submitMarketRelease(releaseUrl: string): Promise<{
  submissionId: number;
  pluginId: string;
  version: string;
  status: string;
  idempotent: boolean;
}> {
  const resp = await fetchWithAuth<ApiResp<{
    submissionId: number;
    pluginId: string;
    version: string;
    status: string;
    idempotent: boolean;
  }>>('/api/v1/plugin-market/submissions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ releaseUrl }),
  });
  return unwrap(resp);
}

/** GET /api/v1/plugin-market/me/submissions */
export async function listMySubmissions(): Promise<MarketSubmission[]> {
  const resp = await fetchWithAuth<ApiResp<{ items: MarketSubmission[] }>>(
    '/api/v1/plugin-market/me/submissions',
  );
  return unwrap(resp).items ?? [];
}

/** GET /api/v1/plugin-market/me/submissions/{id} */
export async function getMySubmission(id: number): Promise<MarketSubmission> {
  const resp = await fetchWithAuth<ApiResp<MarketSubmission>>(
    `/api/v1/plugin-market/me/submissions/${id}`,
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/submissions/{id}/withdraw */
export async function withdrawMySubmission(id: number, reason?: string): Promise<MarketSubmission> {
  const resp = await fetchWithAuth<ApiResp<MarketSubmission>>(
    `/api/v1/plugin-market/submissions/${id}/withdraw`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: reason ?? null }),
    },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/submissions/{id}/retry */
export async function retryMySubmission(id: number): Promise<MarketSubmission> {
  const resp = await fetchWithAuth<ApiResp<MarketSubmission>>(
    `/api/v1/plugin-market/submissions/${id}/retry`,
    { method: 'POST' },
  );
  return unwrap(resp);
}

/** POST /api/v1/plugin-market/items/{id}/reports */
export async function reportMarketVersion(
  pluginId: string,
  body: { version: string; digest: string; reason: string; evidence?: string },
): Promise<{ reportId: number }> {
  const resp = await fetchWithAuth<ApiResp<{ reportId: number }>>(
    `/api/v1/plugin-market/items/${encodeURIComponent(pluginId)}/reports`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  return unwrap(resp);
}

// ---------------------------------------------------------------------------
// 宿主命令（Rust）：按受信目录与密钥校验签名、摘要、撤销并受限安装
// ---------------------------------------------------------------------------

export interface MarketInstallResult {
  pluginId: string;
  version: string;
  digest: string;
  channel: string;
  installed: boolean;
}

/** 调用 Rust 宿主执行市场插件安装（页面只传 ID 与精确版本）。 */
export async function installMarketPlugin(
  pluginId: string,
  version: string,
  acceptedPermissions: string[] = [],
): Promise<MarketInstallResult> {
  return invoke<MarketInstallResult>('plugin_market_install', {
    request: { pluginId, version, acceptedPermissions },
  });
}

/** 同步撤销记录并在本地拒绝已撤销的已装插件（返回当前撤销序号）。 */
export async function syncMarketRevocations(): Promise<{ seq: number; blockedPluginIds: string[] }> {
  return invoke<{ seq: number; blockedPluginIds: string[] }>('plugin_market_sync_revocations');
}

export interface LocalInspectReport {
  passed: boolean;
  errors: string[];
  pluginId?: string;
  version?: string;
  name?: string;
  runtime?: string;
  permissions?: string[];
  workbenchId?: string;
  components?: string[];
  actions?: Array<{ id: string; kind: string }>;
  expectedAssetName?: string;
  expectedReleaseTag?: string;
  githubReleaseGuide?: string;
}

/** 本地 .a00pkg 自检（与平台冻结规范同口径，供作者发布前检查）。 */
export async function inspectLocalMarketPackage(packagePath: string): Promise<LocalInspectReport> {
  return invoke<LocalInspectReport>('plugin_market_inspect_package', { packagePath });
}

/** 初始化声明式受限工作台（无签名/未验证时宿主拒绝）。 */
export async function runDeclarativeWorkbench(request: {
  pluginId: string;
  actionId?: string;
  input?: Record<string, unknown>;
}): Promise<{ ok: boolean; result?: unknown }> {
  return invoke<{ ok: boolean; result?: unknown }>('plugin_market_run_workbench', { request });
}

// ---------------------------------------------------------------------------
// 声明式工作台运行时（隔离项目目录 + 宿主授权动作）
// ---------------------------------------------------------------------------

export interface MarketWorkbenchComponent {
  component: string;
  id?: string;
  props?: Record<string, unknown>;
}

export interface MarketWorkbenchPage {
  id: string;
  title: string;
  layout: MarketWorkbenchComponent[];
}

export interface MarketWorkbenchAction {
  id: string;
  label?: string;
  kind: string;
  input?: string[];
  output?: string[];
  permissions?: string[];
}

export interface MarketWorkbenchDeclaration {
  id: string;
  title: string;
  dataDir?: string | null;
  schemaVersion?: number;
  pages: MarketWorkbenchPage[];
  actions: MarketWorkbenchAction[];
  starterPrompts?: string[];
}

export interface WorkbenchProjectSummary {
  id: string;
  name: string;
  updatedAt: string;
}

export interface WorkbenchProject {
  id: string;
  name: string;
  createdAt?: string;
  updatedAt?: string;
  data: Record<string, unknown>;
}

export async function listLocalWorkbenchProjects(pluginId: string): Promise<{
  workbenchId: string;
  title: string;
  dataDir?: string | null;
  projects: WorkbenchProjectSummary[];
}> {
  return invoke('plugin_market_workbench_list_projects', { pluginId });
}

export async function createLocalWorkbenchProject(
  pluginId: string,
  name: string,
): Promise<WorkbenchProject> {
  return invoke('plugin_market_workbench_create_project', { pluginId, name });
}

export async function loadLocalWorkbenchProject(
  pluginId: string,
  projectId: string,
): Promise<WorkbenchProject> {
  return invoke('plugin_market_workbench_load_project', { pluginId, projectId });
}

export async function saveLocalWorkbenchProject(
  pluginId: string,
  projectId: string,
  data: Record<string, unknown>,
): Promise<WorkbenchProject> {
  return invoke('plugin_market_workbench_save_project', { pluginId, projectId, data });
}

export async function importLocalWorkbenchFile(
  pluginId: string,
  projectId: string,
  field: string,
  sourcePath: string,
): Promise<WorkbenchProject> {
  return invoke('plugin_market_workbench_import_file', {
    pluginId,
    projectId,
    field,
    sourcePath,
  });
}

export async function exportLocalWorkbenchFile(
  pluginId: string,
  projectId: string,
  destPath: string,
  format: string,
): Promise<{ writtenBytes: number; format: string }> {
  return invoke('plugin_market_workbench_export_file', {
    pluginId,
    projectId,
    destPath,
    format,
  });
}

export async function runWorkbenchAiAction(
  pluginId: string,
  actionId: string,
  inputText: string,
): Promise<{ actionId: string; kind: string; text: string; model: string; local: boolean }> {
  return invoke('plugin_market_workbench_ai_action', {
    request: { pluginId, actionId, inputText },
  });
}
