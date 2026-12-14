export type Params = Record<string, string | number | boolean | object>;
export interface ModelSpec {
  weight_formats?: string[];
  id: string;
  name: string;
  task: string;
  parameter_schema: string;
  parameter_schema_data?: { properties: Record<string, any> };
  config_data?: { input_size: number[] };
  capabilities?: { timing_mode: string };
  extensions?: {
    modeldock?: {
      weight_info?: "1";
      legacy?: boolean;
      family?: string;
      pretrained?: {
        parameters?: Params;
        label_set?: string;
        license?: string;
        homepage?: string;
      };
    };
  };
}
export interface Plugin {
  id: string;
  digest: string;
  path: string;
  manifest: {
    name: string;
    version: string;
    models: ModelSpec[];
    runtime_profiles: {
      id: string;
      providers: string[];
      platforms: string[];
    }[];
  };
}
export interface Installation {
  plugin_digest: string;
  id: string;
  state: string;
  profile_id: string;
  python_version?: string;
  fingerprint?: string;
  error?: string;
  last_error?: string;
  logs?: string;
}
export interface WeightInfo {
  model_id: string;
  input_size: [number, number];
  labels?: string[] | null;
  class_count?: number | null;
}
export interface Validation {
  parameters: Params;
  providers?: string[] | null;
  inputs?: { shape: (string | number | null)[]; dtype: string }[];
  outputs?: { shape: (string | number | null)[]; dtype: string }[];
  extensions?: { modeldock?: { weight_info?: WeightInfo } };
}
export function importableModels(plugin?: Plugin) {
  return (
    plugin?.manifest.models.filter((m) => !m.extensions?.modeldock?.legacy) ||
    []
  );
}
export function imageSize(size?: number[]) {
  return size?.length === 2 ? `${size[1]} × ${size[0]}` : "—";
}
export interface Model {
  id: string;
  revision?: number;
  name: string;
  plugin_id: string;
  model_id: string;
  task: string;
  state: string;
  parameters: Params;
  labels?: string[];
  label_artifact?: { path: string; sha256: string; size: number } | null;
  validation_fingerprint?: string;
  plugin_digest?: string;
  weight: { sha256: string; size: number; path: string };
  error?: string;
  validation?: Validation;
}
export interface Node {
  id: string;
  name: string;
  kind: string;
  host?: string;
  user?: string;
  port?: number;
  trusted?: boolean;
  status?: string;
  last_error?: string;
  scanned_keys?: { type: string; fingerprint: string }[];
}
export interface Stage {
  mean: number;
  p50: number;
  p95: number;
}
export interface Metrics {
  count: number;
  failed: number;
  throughput: number;
  load_ms: number;
  processing_wall_ms: number;
  stages: Record<string, Stage | null>;
}
export interface PredictionItem {
  class_id: number;
  label: string;
  score: number;
  bbox_xyxy?: number[];
}
export interface Prediction {
  artifacts?: { artifact_id: string; title: string; media_type: string }[];
  task: string;
  image_size: { width: number; height: number };
  top_k?: PredictionItem[];
  detections?: PredictionItem[];
}
export type Sampling = {
  method: "fps" | "stride" | "uniform" | "all";
  value: number;
  start: number;
  end?: number;
  sha256?: string;
  sample?: string;
};
export interface VideoInfo {
  name: string;
  duration_us: number;
  fps: number;
  width: number;
  height: number;
  total: number;
  sha256: string;
  options: Sampling;
}
export function timecode(ms: number) {
  const timestamp = Math.round(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(timestamp / 3600000);
  return (
    (h ? pad(h) + ":" : "") +
    pad(Math.floor(timestamp / 60000) % 60) +
    ":" +
    pad(Math.floor(timestamp / 1000) % 60) +
    "." +
    String(timestamp % 1000).padStart(3, "0")
  );
}
export interface Result {
  timestamp_ms?: number;
  frame_index?: number;
  video_file?: string;
  reused_from?: string;
  sample_id: string;
  filename: string;
  status: string;
  prediction: Prediction | null;
  error?: { message: string };
  timings_ms: Record<string, number | null>;
}
export interface Task {
  video?: VideoInfo;
  id: string;
  state: string;
  mode: string;
  model_id: string;
  model_name: string;
  task: string;
  total: number;
  completed: number;
  failed: number;
  created_at: number;
  started_at?: number;
  finished_at?: number;
  phase?: string;
  error?: string;
  metrics?: Metrics;
  results?: Result[];
  timing_series?: number[];
  matched?: number;
  offset?: number;
  report_warning?: string;
  logs?: string;
  report?: Record<string, any>;
  resources?: { rss_mb: number; elapsed: number }[];
}
export interface Snapshot {
  version: string;
  node: {
    id: string;
    name: string;
    platform: string;
    cpu: string;
    data_dir: string;
  };
  nodes: Node[];
  builtin_updates?: string[];
  plugins: Plugin[];
  installations: Installation[];
  models: Model[];
  tasks: Task[];
}
export const terminal = new Set([
  "SUCCEEDED",
  "FAILED",
  "PARTIAL_FAILED",
  "CANCELLED",
]);
export const stateLabel: Record<string, string> = {
  unavailable: "环境或模型未就绪",
  outdated: "需要更新",
  stale: "待重新验证",
  uninstalling: "卸载中",
  QUEUED: "排队中",
  PREPARING: "准备中",
  RUNNING: "运行中",
  CANCEL_REQUESTED: "正在停止",
  SUCCEEDED: "已完成",
  FAILED: "失败",
  PARTIAL_FAILED: "部分失败",
  CANCELLED: "已取消",
  ready: "已就绪",
  preparing: "准备环境",
  failed: "准备失败",
  invalid: "加载失败",
  validating: "检查中",
  online: "在线",
  unconfigured: "未配置",
  trusted: "指纹已信任",
  unreachable: "不可达",
};

export interface DownloadState {
  id: string;
  state:
    | "queued"
    | "downloading"
    | "cancelling"
    | "succeeded"
    | "failed"
    | "cancelled";
  received: number;
  total: number | null;
  filename: string;
  path?: string;
  sha256?: string;
  verified?: boolean;
  error?: string;
  labels_path?: string;
}
