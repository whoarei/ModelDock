import { Badge } from "./components/Status";
import Models from "./pages/Models";
import { EditModelForm, LabelsField } from "./components/ModelFields";
import Plugins from "./pages/Plugins";
import Nodes from "./pages/Nodes";
import HistoryView from "./pages/HistoryView";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import WindowControls from "./components/WindowControls";
import {
  LayoutDashboard,
  Boxes,
  Puzzle,
  Server,
  History,
  Plus,
  Play,
  Upload,
  FolderOpen,
  Image as ImageIcon,
  CheckCircle2,
  AlertCircle,
  Loader2,
  X,
  RefreshCw,
  Activity,
  Cpu,
  HelpCircle,
  ArrowRight,
  Fingerprint,
  ChevronRight,
  SlidersHorizontal,
} from "lucide-react";
import { useNode } from "./hooks/useNode";
import { useTask } from "./hooks/useTask";
import { submitTask } from "./services/tasks";
import VideoInput from "./components/VideoInput";
import { useBatchImages, useImageFiles } from "./hooks/useBatchImages";
import { api, pickFiles } from "./api";
import { number } from "./charts";
import TaskResults from "./components/TaskResults";
import AppUpdates from "./AppUpdates";
import WeightDownload from "./WeightDownload";
import ModelChooser from "./ModelChooser";
import { APP_VERSION } from "./updater";
import type {
  Sampling,
  Params,
  Model,
  ModelSpec,
  Snapshot,
  Task,
  Node,
} from "./types";
import { imageSize, importableModels, terminal } from "./types";
import { useWeightInfo } from "./hooks/useWeightInfo";

type Page = "workbench" | "models" | "plugins" | "nodes" | "history";
const navigation = [
  ["workbench", "测试工作台", LayoutDashboard],
  ["models", "模型管理", Boxes],
  ["plugins", "插件管理", Puzzle],
  ["nodes", "运行节点", Server],
  ["history", "测试记录", History],
] as const;
const basename = (value: string) => value.split(/[\\/]/).pop() || value;
const desktop = isTauri();
function defaults(spec: ModelSpec | undefined): Params {
  return Object.fromEntries(
    Object.entries(spec?.parameter_schema_data?.properties || {})
      .filter(([, v]) => v.default !== undefined)
      .map(([key, v]) => [key, v.default]),
  );
}
function Logo() {
  return (
    <svg viewBox="0 0 36 36" className="brand-mark" aria-hidden="true">
      <rect width="36" height="36" rx="10" fill="#123e41" />
      <path d="M18 5 27 10 18 15 9 10Z" fill="#58ddcf" />
      <path d="M9 10 18 15 18 25 9 20Z" fill="#21b6a7" />
      <path d="M27 10 18 15 18 25 27 20Z" fill="#098f86" />
      <path
        d="M6 23v5c0 2 1 3 3 3h18c2 0 3-1 3-3v-5"
        stroke="#75e4d6"
        strokeWidth="3"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}
function ParamsFields({
  spec,
  value,
  onChange,
  disabledKeys = [],
}: {
  spec: ModelSpec | undefined;
  value: Params;
  onChange: (p: Params) => void;
  disabledKeys?: string[];
}) {
  return (
    <>
      {Object.entries(spec?.parameter_schema_data?.properties || {}).map(
        ([key, field]) => (
          <label className="field" key={key}>
            <span>{field.title || key}</span>
            {field.enum ? (
              <select
                disabled={disabledKeys.includes(key)}
                value={String(value[key] ?? field.default ?? "")}
                onChange={(e) =>
                  onChange({
                    ...value,
                    [key]: field.enum.find(
                      (v: any) => String(v) === e.target.value,
                    ),
                  })
                }
              >
                {field.enum.map((v: any) => (
                  <option key={String(v)} value={String(v)}>
                    {String(v)}
                  </option>
                ))}
              </select>
            ) : field.type === "boolean" ? (
              <input
                disabled={disabledKeys.includes(key)}
                type="checkbox"
                checked={Boolean(value[key] ?? field.default)}
                onChange={(e) =>
                  onChange({ ...value, [key]: e.target.checked })
                }
              />
            ) : field.type === "object" ? (
              <textarea
                disabled={disabledKeys.includes(key)}
                defaultValue={JSON.stringify(value[key] ?? field.default ?? {})}
                onBlur={(e) => {
                  try {
                    onChange({ ...value, [key]: JSON.parse(e.target.value) });
                  } catch {
                    e.target.setCustomValidity("请输入有效 JSON");
                  }
                }}
              />
            ) : (
              <input
                disabled={disabledKeys.includes(key)}
                type={
                  ["number", "integer"].includes(field.type) ? "number" : "text"
                }
                min={field.minimum}
                max={field.maximum}
                step={
                  field.type === "integer"
                    ? 1
                    : field.type === "number"
                      ? 0.01
                      : undefined
                }
                value={String(value[key] ?? field.default ?? "")}
                onChange={(e) =>
                  onChange({
                    ...value,
                    [key]: ["number", "integer"].includes(field.type)
                      ? Number(e.target.value)
                      : e.target.value,
                  })
                }
              />
            )}
          </label>
        ),
      )}
    </>
  );
}

export default function App() {
  const [page, setPage] = useState<Page>("workbench");
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(""),
    [modal, setModal] = useState<
      null | "model" | "editModel" | "node" | "help" | "fingerprint" | "compare"
    >(null);
  const [editingModel, setEditingModel] = useState<Model | null>(null);
  const [modelDownloading, setModelDownloading] = useState(false);
  function closeModal() {
    if (!busy || modelDownloading) {
      if (modal === "editModel") setError("");
      setModal(null);
    }
  }
  const [selectedModel, setSelectedModel] = useState(""),
    [paths, setPaths] = useState<string[]>([]),
    [remotePaths, setRemotePaths] = useState(""),
    [inputSource, setSource] = useState("local"),
    [videoPath, setVideoPath] = useState(""),
    [sampling, setSampling] = useState<Sampling>({
      method: "fps",
      value: 1,
      start: 0,
    }),
    [annotations, setAnnotations] = useState(""),
    [testMode, setTestMode] = useState("images"),
    [iterations, setIterations] = useState(100),
    [warmup, setWarmup] = useState(10),
    [threads, setThreads] = useState(1),
    [params, setParams] = useState<Params>({});
  const [modelPlugin, setModelPlugin] = useState(""),
    [modelType, setModelType] = useState(""),
    [modelName, setModelName] = useState(""),
    [weight, setWeight] = useState(""),
    [labels, setLabels] = useState(""),
    [modelParams, setModelParams] = useState<Params>({}),
    [modelSource, setModelSource] = useState("local");
  const [nodeForm, setNodeForm] = useState({
      name: "",
      host: "",
      user: "",
      port: 22,
      key_path: "",
      work_root: "~/.local/share/modeldock",
    }),
    [fingerprintNode, setFingerprintNode] = useState<Node | null>(null),
    [fingerprints, setFingerprints] = useState<
      { type: string; fingerprint: string }[]
    >([]),
    [compareIds, setCompareIds] = useState<string[]>([]),
    [comparison, setComparison] = useState<Task[]>([]);
  const handleError = (value: unknown) =>
    setError(value instanceof Error ? value.message : String(value));
  const { nodeId, setNodeId, nodes, snapshot, refresh } = useNode(handleError);
  const taskQuery = useTask(nodeId, handleError);
  const { setTaskId } = taskQuery;
  const source = nodeId === "local" ? "local" : inputSource;
  async function perform(name: string, action: () => Promise<unknown>) {
    setBusy(name);
    setError("");
    try {
      await action();
      await refresh();
    } catch (e) {
      handleError(e);
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    setError("");
    setTaskId("");
    setSource("local");
    setPaths([]);
    setRemotePaths("");
    setVideoPath("");
    setAnnotations("");
    setCompareIds([]);
    setComparison([]);
  }, [nodeId]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [busy, modelDownloading, modal]);
  const models = snapshot?.models || [],
    plugins = snapshot?.plugins || [],
    tasks = snapshot?.tasks || [],
    installations = snapshot?.installations || [];
  const readyForPlugin = (id: string) =>
    installations.some(
      (i) =>
        i.id === id &&
        i.state === "ready" &&
        i.plugin_digest === plugins.find((p) => p.id === id)?.digest,
    );
  const canRunModel = (model: Snapshot["models"][number]) =>
    model.state === "ready" &&
    readyForPlugin(model.plugin_id) &&
    model.validation_fingerprint ===
      installations.find((i) => i.id === model.plugin_id)?.fingerprint &&
    model.plugin_digest ===
      plugins.find((p) => p.id === model.plugin_id)?.digest &&
    !!plugins
      .find((p) => p.id === model.plugin_id)
      ?.manifest.models.some((m) => m.id === model.model_id);
  const readyModels = models.filter(canRunModel),
    currentModel = models.find((m) => m.id === selectedModel),
    currentPlugin = plugins.find((p) => p.id === currentModel?.plugin_id),
    spec = currentPlugin?.manifest.models.find(
      (m) => m.id === currentModel?.model_id,
    );
  const formPlugin = plugins.find((p) => p.id === modelPlugin);
  const choices = importableModels(formPlugin);
  const preferred = choices.find((m) => m.id === modelType);
  const weightSource = ["url", "pretrained"].includes(modelSource)
    ? "remote"
    : modelSource;
  const inspection = useWeightInfo(
    modal === "model" &&
      readyForPlugin(modelPlugin) &&
      preferred?.extensions?.modeldock?.weight_info === "1",
    nodeId,
    modelPlugin,
    formPlugin?.digest,
    modelType,
    weightSource,
    weight,
  );
  const detected = inspection.info;
  const formSpec = choices.find(
    (m) => m.id === (detected?.model_id || modelType),
  );
  useEffect(() => {
    if (inspection.enabled) {
      setModelParams((previous) => {
        const next = defaults(formSpec);
        for (const key of Object.keys(next)) {
          if (key in previous) next[key] = previous[key];
        }
        return next;
      });
    }
  }, [inspection.enabled, formSpec?.id]);
  const providers =
    currentModel?.validation?.providers ||
    currentPlugin?.manifest.runtime_profiles.find(
      (p) =>
        p.id ===
        installations.find((i) => i.id === currentPlugin.id)?.profile_id,
    )?.providers ||
    [];
  const engineName = providers.some((p) => p.endsWith("ExecutionProvider"))
    ? "ONNX Runtime"
    : providers.includes("PyTorchCPU")
      ? "PyTorch"
      : currentModel
        ? "Python 插件"
        : "待选择模型";
  const deviceName = providers.includes("DmlExecutionProvider")
    ? "GPU · DirectML"
    : providers.includes("CUDAExecutionProvider")
      ? "CUDA"
      : providers.includes("CPUExecutionProvider") ||
          providers.includes("PyTorchCPU")
        ? "CPU"
        : currentModel
          ? "插件设备"
          : "未选择模型";
  useEffect(() => {
    if (!readyModels.some((m) => m.id === selectedModel))
      setSelectedModel(readyModels[0]?.id || "");
  }, [readyModels.map((m) => m.id).join("|"), selectedModel]);
  useEffect(() => {
    setParams({
      ...defaults(spec),
      ...(currentModel?.validation?.parameters ||
        currentModel?.parameters ||
        {}),
    });
  }, [selectedModel, spec?.id]);
  const completedTasks = tasks.filter((t) => terminal.has(t.state));
  const recent = completedTasks.find(
    (t) => t.metrics?.stages.sample_total_ms,
  )?.metrics;
  const activeNode = nodes.find((n) => n.id === nodeId);
  async function chooseInputs(directory = false) {
    const files = await pickFiles({
      multiple: true,
      directory,
      extensions: ["png", "jpg", "jpeg", "bmp", "webp", "tif", "tiff"],
    });
    if (files.length) setPaths(files);
  }
  function openModel() {
    const plugin = plugins.find((p) => readyForPlugin(p.id)) || plugins[0];
    if (plugin) {
      setModelPlugin(plugin.id);
      const first = importableModels(plugin)[0];
      setModelType(first?.id || "");
      setModelParams(defaults(first));
    }
    setModelName("");
    setWeight("");
    setLabels("");
    setModelSource("local");
    setModal("model");
  }
  async function createModel() {
    if (!formSpec || (inspection.enabled && !detected)) return;
    await perform("验证并导入模型", async () => {
      const value = await api("create_model", {
        node_id: nodeId,
        plugin_id: modelPlugin,
        model_id: formSpec.id,
        weight_sha256: inspection.current?.sha256,
        name: modelName,
        weight_path: weight,
        labels_path: labels,
        parameters: modelParams,
        source: weightSource,
      });
      if (value.state !== "ready")
        throw new Error(value.error || "模型验证失败");
      setSelectedModel(value.id);
      setNotice("模型加载验证通过");
      setModal(null);
    });
  }
  const video = testMode === "video" ? sampling : undefined;
  const inputs = useMemo(
    () =>
      video
        ? [videoPath.trim()].filter(Boolean)
        : source === "remote"
          ? remotePaths
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean)
          : paths,
    [source, remotePaths, paths, video, videoPath],
  );
  const selection = useImageFiles(
    testMode === "images" ? inputs : undefined,
    source === "local" ? "local" : nodeId,
  );
  const imageCount = selection?.images.length ?? 0;
  const mode =
    testMode === "benchmark"
      ? "benchmark"
      : video || imageCount > 1
        ? "batch"
        : "single";
  const imageSummary = imageCount === 1 ? "单图测试" : "批量测试";
  useEffect(() => {
    setAnnotations("");
  }, [selectedModel, currentModel?.revision, inputs, testMode, source]);
  const taskPaths = selection?.paths ?? inputs;
  const request = useMemo(
    () => ({
      node_id: nodeId,
      model_instance_id: selectedModel,
      model_revision: currentModel?.revision ?? 0,
      paths: taskPaths,
      video,
      mode,
      iterations,
      warmup,
      threads,
      parameters: params,
      source,
    }),
    [
      nodeId,
      selectedModel,
      currentModel?.revision,
      taskPaths,
      video,
      mode,
      iterations,
      warmup,
      threads,
      params,
      source,
    ],
  );
  const currentRequest = useRef(request);
  currentRequest.current = request;
  useEffect(() => {
    setTaskId("");
  }, [request]);
  const batch = useBatchImages(request, taskQuery.taskId, selection?.images);

  const videoInfo = batch.info ?? taskQuery.detail?.video;
  const reusableFrames = Object.fromEntries(
    Object.entries(batch.previews).flatMap(([id, p]) =>
      p.task?.state === "SUCCEEDED" ? [[id, p.task.id]] : [],
    ),
  );
  async function startTask(retest = false) {
    await perform("提交测试", async () => {
      const value = await submitTask({
        ...request,
        video: video && { ...video, sha256: videoInfo?.sha256 },
        reuse: video && !retest ? reusableFrames : undefined,
        annotations_path:
          mode === "batch" &&
          !video &&
          currentModel?.task === "classification" &&
          annotations
            ? annotations
            : undefined,
      });
      if (currentRequest.current !== request) return;
      setTaskId(value.id);
      setNotice("测试任务已提交");
    });
  }
  async function inspect(task: Task) {
    setTaskId(task.id);
    setPage("workbench");
  }
  async function compare() {
    await perform("加载对比结果", async () => {
      setComparison(
        await Promise.all(
          compareIds.map((task_id) =>
            api("task_detail", { node_id: nodeId, task_id, limit: 0 }),
          ),
        ),
      );
      setModal("compare");
    });
  }
  function setPlugin(id: string) {
    setWeight("");
    setLabels("");
    setModelSource("local");
    setModelPlugin(id);
    const p = plugins.find((p) => p.id === id);
    if (p) {
      const first = importableModels(p)[0];
      setModelType(first?.id || "");
      setModelParams(defaults(first));
    }
  }

  return (
    <div className={desktop ? "app-shell desktop" : "app-shell"}>
      <aside className="sidebar">
        <div
          className="brand"
          data-tauri-drag-region={desktop ? "deep" : undefined}
        >
          <Logo />
          <div>
            <strong>ModelDock</strong>
            <span>模型坞</span>
          </div>
        </div>
        <div className="nav-caption">工作空间</div>
        <nav>
          {navigation.map(([key, label, Icon]) => (
            <button
              key={key}
              className={page === key ? "active" : ""}
              aria-label={label}
              onClick={() => setPage(key)}
            >
              <Icon size={18} />
              {label}
              {key === "models" && models.length > 0 && (
                <span>{models.length}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-tip">
          <div className="tip-icon">
            <Puzzle size={18} />
          </div>
          <strong>模型能力，按需接入</strong>
          <p>
            Python 插件独立运行
            <br />
            本机与远程使用同一协议
          </p>
        </div>
        <AppUpdates appBusy={!!busy} onBusyChange={setBusy} />
        <button className="sidebar-help" onClick={() => setModal("help")}>
          <HelpCircle size={17} />
          使用说明<small>v{APP_VERSION}</small>
        </button>
      </aside>
      <div className="main-shell">
        <header
          className="topbar"
          data-tauri-drag-region={desktop ? "deep" : undefined}
        >
          <div className="breadcrumb">
            工作空间
            <ChevronRight size={14} />
            <strong>{navigation.find((n) => n[0] === page)?.[1]}</strong>
          </div>
          <div className="topbar-right">
            <span className="local-indicator">
              <i />
              {nodeId === "local" ? "本机运行" : "SSH 远程"}
            </span>
            <button
              className="icon-button"
              title="刷新"
              onClick={() => refresh()}
            >
              <RefreshCw size={17} />
            </button>
            {desktop ? (
              <WindowControls onError={handleError} />
            ) : (
              <span className="avatar">M</span>
            )}
          </div>
        </header>
        <main>
          {error && (
            <div className="alert error" role="alert">
              <AlertCircle size={18} />
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label="关闭错误">
                <X size={16} />
              </button>
            </div>
          )}
          {notice && (
            <div className="alert success" role="status">
              <CheckCircle2 size={18} />
              <span>{notice}</span>
              <button onClick={() => setNotice("")} aria-label="关闭通知">
                <X size={16} />
              </button>
            </div>
          )}
          <div className="page-heading">
            <div>
              <div className="eyebrow">
                MODELDOCK /{" "}
                {nodeId === "local" ? "LOCAL WORKSPACE" : "REMOTE WORKSPACE"}
              </div>
              <h1>
                {page === "workbench"
                  ? "模型测试工作台"
                  : navigation.find((n) => n[0] === page)?.[1]}
              </h1>
              <p>
                {
                  {
                    workbench: "连接模型与数据，查看每一次推理的真实结果。",
                    models: "管理模型权重、类别映射与经过验证的配置。",
                    plugins:
                      "用 Python 扩展模型能力，每个插件拥有独立运行环境。",
                    nodes: "把同一套模型测试流程，带到你的远程算力上。",
                    history: "保留测试条件与结果，让每一次比较都有据可依。",
                  }[page]
                }
              </p>
            </div>
            <div className="heading-actions">
              {page === "models" ? (
                <button
                  className="button primary"
                  onClick={openModel}
                  disabled={!plugins.length}
                >
                  <Plus size={17} />
                  导入模型
                </button>
              ) : page === "plugins" ? (
                <button
                  className="button primary"
                  disabled={!!busy}
                  onClick={() =>
                    perform("导入插件", async () => {
                      const files = await pickFiles({ extensions: ["zip"] });
                      if (files[0]) {
                        await api("import_plugin", { path: files[0] });
                        setNotice("插件已导入本机目录，可安装到所选节点");
                      }
                    })
                  }
                >
                  <Plus size={17} />
                  导入插件包
                </button>
              ) : page === "nodes" ? (
                <button
                  className="button primary"
                  onClick={() => {
                    setNodeForm({
                      name: "",
                      host: "",
                      user: "",
                      port: 22,
                      key_path: "",
                      work_root: "~/.local/share/modeldock",
                    });
                    setModal("node");
                  }}
                >
                  <Plus size={17} />
                  添加 SSH 节点
                </button>
              ) : page === "history" ? (
                <button
                  className="button"
                  onClick={compare}
                  disabled={compareIds.length < 2 || !!busy}
                >
                  <Activity size={17} />
                  对比所选 ({compareIds.length})
                </button>
              ) : (
                <button
                  className="button"
                  onClick={openModel}
                  disabled={!plugins.length}
                >
                  <Plus size={17} />
                  导入模型
                </button>
              )}
            </div>
          </div>
          <div className="node-strip">
            <div>
              <Server size={16} />
              <span>运行节点</span>
              <select
                aria-label="运行节点"
                disabled={!!busy}
                value={nodeId}
                onChange={(e) => setNodeId(e.target.value)}
              >
                {nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                    {n.kind === "ssh" ? " · SSH" : " · Local"}
                  </option>
                ))}
              </select>
              <span className="strip-divider" />
              <span className="platform-tag">
                {snapshot?.node.platform || "未连接"}
              </span>
              <span className="cpu-provider">
                <Cpu size={14} />
                {deviceName}
              </span>
            </div>
            <button onClick={() => setPage("nodes")}>
              管理节点
              <ArrowRight size={14} />
            </button>
          </div>
          {!snapshot && (
            <div className="connecting">
              <Loader2 className="spin" size={19} />
              <span>正在连接运行节点…</span>
              <button className="text-button" onClick={() => void refresh()}>
                重试
              </button>
            </div>
          )}

          {page === "workbench" && (
            <>
              <div className="kpi-grid">
                <div className="kpi">
                  <div>
                    <span>可用模型</span>
                    <Boxes size={17} />
                  </div>
                  <strong>
                    {readyModels.length}
                    <small>/ {models.length} 个实例</small>
                  </strong>
                  <p>已通过加载检查</p>
                </div>
                <div className="kpi">
                  <div>
                    <span>测试记录</span>
                    <History size={17} />
                  </div>
                  <strong>
                    {tasks.length}
                    <small>次测试</small>
                  </strong>
                  <p>
                    {tasks.filter((t) => !terminal.has(t.state)).length}{" "}
                    个任务正在进行
                  </p>
                </div>
                <div className="kpi">
                  <div>
                    <span>最近平均处理耗时</span>
                    <Activity size={17} />
                  </div>
                  <strong>
                    {number(recent?.stages.sample_total_ms?.mean)}
                    <small>ms</small>
                  </strong>
                  <p>预热不计入统计</p>
                </div>
                <div className="kpi">
                  <div>
                    <span>运行后端</span>
                    <Cpu size={17} />
                  </div>
                  <strong className="backend-name">{engineName}</strong>
                  <p>
                    <i className="status-dot" />
                    {providers.join(" · ") || "运行后端由模型插件提供"}
                  </p>
                </div>
              </div>
              <div className="workbench-grid">
                <section className="panel test-config">
                  <div className="panel-title">
                    <div className="title-with-icon">
                      <SlidersHorizontal size={17} />
                      <h3>测试配置</h3>
                    </div>
                    <span>01</span>
                  </div>
                  <div className="config-content">
                    <label className="field">
                      <span>
                        模型实例
                        <button className="text-button" onClick={openModel}>
                          添加
                        </button>
                      </span>
                      <select
                        aria-label="模型实例"
                        value={selectedModel}
                        onChange={(e) => setSelectedModel(e.target.value)}
                      >
                        <option value="">选择模型实例</option>
                        {readyModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {currentModel && (
                      <div className="model-mini">
                        <div className="model-mini-icon">
                          <Boxes size={18} />
                        </div>
                        <div>
                          <strong>{spec?.name || currentModel.model_id}</strong>
                          <span>
                            {engineName} ·{" "}
                            {currentModel.task === "classification"
                              ? "图像分类"
                              : "目标检测"}
                          </span>
                        </div>
                        <CheckCircle2 size={15} />
                      </div>
                    )}
                    <div className="field">
                      <span>测试模式</span>
                      <div className="segmented">
                        {[
                          ["images", "图片"],
                          ["video", "视频"],
                          ["benchmark", "性能"],
                        ].map(([id, label]) => (
                          <button
                            key={id}
                            className={testMode === id ? "selected" : ""}
                            aria-pressed={testMode === id}
                            onClick={() => setTestMode(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {nodeId !== "local" && (
                      <label className="field">
                        <span>输入来源</span>
                        <select
                          value={source}
                          onChange={(e) => {
                            setSource(e.target.value);
                            setVideoPath("");
                          }}
                        >
                          <option value="local">
                            {video ? "上传本机视频" : "上传本机图片"}
                          </option>
                          <option value="remote">远端已有路径</option>
                        </select>
                      </label>
                    )}
                    {video ? (
                      <VideoInput
                        path={videoPath}
                        setPath={setVideoPath}
                        options={video}
                        setOptions={setSampling}
                        info={videoInfo}
                        count={
                          batch.info
                            ? batch.images.length
                            : taskQuery.detail?.total
                        }
                        remote={source === "remote"}
                        upload={nodeId !== "local" && source === "local"}
                        onError={handleError}
                      />
                    ) : source === "remote" ? (
                      <label className="field">
                        <span>远端图片或目录 · 每行一个</span>
                        <textarea
                          placeholder="/data/images"
                          value={remotePaths}
                          onChange={(e) => setRemotePaths(e.target.value)}
                        />
                      </label>
                    ) : (
                      <>
                        <button
                          className="upload-zone"
                          onClick={() => chooseInputs().catch(handleError)}
                        >
                          <div>
                            <Upload size={21} />
                          </div>
                          <strong>
                            {imageCount
                              ? `已选择 ${imageCount} 张图片`
                              : paths.length && testMode === "benchmark"
                                ? `已选择 ${paths.length} 个输入`
                                : "选择测试图片（可多选）"}
                          </strong>
                          <span>
                            {imageCount
                              ? `${imageSummary} · 点击重新选择`
                              : "PNG、JPG、BMP、WEBP、TIFF"}
                          </span>
                        </button>
                        <button
                          className="button subtle wide"
                          onClick={() => chooseInputs(true).catch(handleError)}
                        >
                          <FolderOpen size={15} />
                          选择图片目录
                        </button>
                        {paths.length > 0 && (
                          <div className="file-chips">
                            {paths.slice(0, 3).map((p, i) => (
                              <span key={p}>
                                <ImageIcon size={12} />
                                {basename(p)}
                                <button
                                  aria-label="移除图片"
                                  onClick={() =>
                                    setPaths(
                                      paths.filter((_, index) => index !== i),
                                    )
                                  }
                                >
                                  <X size={12} />
                                </button>
                              </span>
                            ))}
                            {paths.length > 3 && (
                              <small>另有 {paths.length - 3} 个输入</small>
                            )}
                          </div>
                        )}
                      </>
                    )}
                    {testMode === "images" &&
                      inputs.length > 0 &&
                      (!selection ? (
                        <p className="config-note">正在读取图片…</p>
                      ) : selection.error ? (
                        <div className="alert error" role="alert">
                          {selection.error}
                        </div>
                      ) : (
                        source === "remote" && (
                          <p className="config-note">
                            {imageSummary} · 共 {imageCount} 张图片
                          </p>
                        )
                      ))}
                    {mode === "batch" &&
                      !video &&
                      currentModel?.task === "classification" && (
                        <div className="field">
                          <span>分类标注 · 可选</span>
                          <button
                            className="button subtle"
                            disabled={!currentModel.labels?.length || !!busy}
                            onClick={async () => {
                              try {
                                const [file] = await pickFiles({
                                  extensions: ["csv"],
                                });
                                if (file) setAnnotations(file);
                              } catch (e) {
                                handleError(e);
                              }
                            }}
                          >
                            {annotations
                              ? basename(annotations)
                              : "选择本机标注 CSV"}
                          </button>
                          {annotations && (
                            <button
                              className="text-button"
                              onClick={() => setAnnotations("")}
                            >
                              移除标注
                            </button>
                          )}
                          <small>
                            {currentModel.labels?.length
                              ? "表头 filename,class_id，类别从 0 开始。每张图片一行，文件名须唯一。"
                              : "评估前请先导入带类别文件的模型。"}
                          </small>
                        </div>
                      )}
                    <div className="config-divider" />
                    <div className="mini-heading">
                      模型参数
                      <span>
                        {imageSize(
                          currentModel?.validation?.extensions?.modeldock
                            ?.weight_info?.input_size ??
                            spec?.config_data?.input_size,
                        )}
                      </span>
                    </div>
                    <ParamsFields
                      spec={spec}
                      value={params}
                      onChange={setParams}
                    />
                    <details className="advanced">
                      <summary>高级测试设置</summary>
                      <label className="field">
                        <span>推理线程数</span>
                        <input
                          type="number"
                          min="1"
                          max="64"
                          value={threads}
                          onChange={(e) => setThreads(Number(e.target.value))}
                        />
                      </label>
                      {mode === "benchmark" && (
                        <div className="two-fields">
                          <label className="field">
                            <span>正式次数</span>
                            <input
                              type="number"
                              min="1"
                              max="10000"
                              value={iterations}
                              onChange={(e) =>
                                setIterations(Number(e.target.value))
                              }
                            />
                          </label>
                          <label className="field">
                            <span>预热次数</span>
                            <input
                              type="number"
                              min="0"
                              max="10000"
                              value={warmup}
                              onChange={(e) =>
                                setWarmup(Number(e.target.value))
                              }
                            />
                          </label>
                        </div>
                      )}
                    </details>
                    <button
                      className="button primary wide run-button"
                      disabled={
                        !!busy ||
                        !selectedModel ||
                        !inputs.length ||
                        (testMode === "images" && !imageCount) ||
                        (!!video && (!videoInfo || batch.loading))
                      }
                      onClick={() => startTask()}
                    >
                      {busy === "提交测试" ? (
                        <Loader2 className="spin" size={17} />
                      ) : (
                        <Play size={17} />
                      )}
                      {video && taskQuery.detail?.video
                        ? "重新测试"
                        : "开始测试"}
                    </button>
                    {video &&
                      Object.keys(reusableFrames).length > 0 &&
                      batch.info && (
                        <button
                          className="button subtle wide"
                          disabled={!!busy}
                          onClick={() => startTask(true)}
                        >
                          重新测试全部帧
                        </button>
                      )}
                    <p className="config-note">
                      模型在所选节点运行，测试配置随结果保存。
                    </p>
                  </div>
                </section>
                <TaskResults
                  key={nodeId + taskQuery.taskId}
                  task={taskQuery}
                  batch={batch}
                  nodeId={nodeId}
                  perform={perform}
                  handleError={handleError}
                />
              </div>
            </>
          )}

          {page === "models" && (
            <Models
              key={nodeId}
              nodeId={nodeId}
              busy={busy}
              perform={perform}
              models={models}
              plugins={plugins}
              canRunModel={canRunModel}
              readyForPlugin={readyForPlugin}
              openModel={openModel}
              editModel={(model) => {
                setError("");
                setEditingModel(model);
                setModal("editModel");
              }}
              setPage={setPage}
              setSelectedModel={setSelectedModel}
              setError={setError}
            />
          )}

          {page === "plugins" && (
            <Plugins
              key={nodeId}
              nodeId={nodeId}
              busy={busy}
              perform={perform}
              snapshot={snapshot}
              plugins={plugins}
              installations={installations}
            />
          )}

          {page === "nodes" && (
            <Nodes
              key={nodeId}
              nodeId={nodeId}
              busy={busy}
              perform={perform}
              snapshot={snapshot}
              nodes={nodes}
              setNodeId={setNodeId}
              setPage={setPage}
              setNotice={setNotice}
              setFingerprints={setFingerprints}
              setFingerprintNode={setFingerprintNode}
              setModal={setModal}
            />
          )}

          {page === "history" && (
            <HistoryView
              key={nodeId}
              nodeId={nodeId}
              busy={busy}
              perform={perform}
              tasks={tasks}
              activeNode={activeNode}
              compareIds={compareIds}
              setCompareIds={setCompareIds}
              setPage={setPage}
              inspect={inspect}
            />
          )}
          <footer className="app-footer">
            <span>ModelDock {APP_VERSION}</span>
            <span>
              <i className="status-dot" />
              {nodeId === "local" ? "本机执行" : "SSH 加密连接"} ·
              每个插件独立运行环境
            </span>
            <span>{snapshot?.node.platform || "等待连接"}</span>
          </footer>
        </main>
      </div>
      {busy && (
        <div className="busy-indicator" role="status">
          <Loader2 className="spin" size={17} />
          {busy}…
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <section
            className={"modal " + (modal === "compare" ? "compare-modal" : "")}
            role="dialog"
            aria-modal="true"
            aria-label={
              {
                model: "导入模型",
                editModel: "编辑模型实例",
                node: "添加 SSH 节点",
                help: "使用说明",
                fingerprint: "核对主机指纹",
                compare: "测试结果对比",
              }[modal]
            }
          >
            <div className="modal-heading">
              <h2>
                {
                  {
                    model: "导入模型",
                    editModel: "编辑模型实例",
                    node: "添加 SSH 节点",
                    help: "开始使用 ModelDock",
                    fingerprint: "核对 SSH 主机指纹",
                    compare: "测试结果对比",
                  }[modal]
                }
              </h2>
              <button
                className="icon-button"
                aria-label="关闭对话框"
                disabled={!!busy && !modelDownloading}
                onClick={closeModal}
              >
                <X size={19} />
              </button>
            </div>
            {error && (
              <div className="alert error" role="alert">
                <AlertCircle size={16} />
                <span>{error}</span>
              </div>
            )}
            {modal === "editModel" && editingModel && (
              <EditModelForm
                model={editingModel}
                remote={nodeId !== "local"}
                ready={readyForPlugin(editingModel.plugin_id)}
                busy={!!busy}
                onCancel={closeModal}
                onError={handleError}
                onSave={(name, labelsPath, source) =>
                  perform(
                    labelsPath === undefined ? "保存模型" : "验证并保存模型",
                    async () => {
                      await api("update_model", {
                        node_id: nodeId,
                        id: editingModel.id,
                        revision: editingModel.revision ?? 0,
                        name,
                        labels_path: labelsPath,
                        source,
                      });
                      setNotice("模型实例已更新");
                      setModal(null);
                    },
                  )
                }
              />
            )}
            {modal === "model" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createModel();
                }}
              >
                <p className="muted">
                  选择插件支持的模型，导入权重并执行一次加载检查。
                </p>
                <div
                  className={
                    "two-fields " +
                    (choices.length > 20 ? "catalog-fields" : "")
                  }
                >
                  <label className="field">
                    <span>模型插件</span>
                    <select
                      aria-label="模型插件"
                      disabled={!!busy}
                      value={modelPlugin}
                      onChange={(e) => setPlugin(e.target.value)}
                    >
                      {plugins.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.manifest.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ModelChooser
                    key={modelPlugin}
                    models={choices}
                    value={detected?.model_id || modelType}
                    disabled={!!busy || !!detected}
                    onChange={(id) => {
                      if (["url", "pretrained"].includes(modelSource)) {
                        setWeight("");
                        setLabels("");
                      }
                      setModelType(id);
                      const next = formPlugin?.manifest.models.find(
                        (m) => m.id === id,
                      );
                      setModelParams({
                        ...defaults(next),
                        ...(modelSource === "pretrained"
                          ? next?.extensions?.modeldock?.pretrained?.parameters
                          : {}),
                      });
                    }}
                  />
                </div>
                {!readyForPlugin(modelPlugin) && (
                  <div className="alert warning">
                    <AlertCircle size={16} />
                    <span>请先在插件管理中准备此插件的运行环境。</span>
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => {
                        setModal(null);
                        setPage("plugins");
                      }}
                    >
                      前往插件管理
                    </button>
                  </div>
                )}
                <label className="field">
                  <span>实例名称</span>
                  <input
                    aria-label="实例名称"
                    placeholder="例如：产品分类 · v1"
                    value={modelName}
                    onChange={(e) => setModelName(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>权重来源</span>
                  <select
                    aria-label="权重来源"
                    disabled={!!busy}
                    value={modelSource}
                    onChange={(e) => {
                      setModelSource(e.target.value);
                      if (e.target.value === "pretrained")
                        setModelParams({
                          ...modelParams,
                          ...formSpec?.extensions?.modeldock?.pretrained
                            ?.parameters,
                        });
                      setWeight("");
                      setLabels("");
                    }}
                  >
                    <option value="local">
                      {nodeId === "local" ? "本机文件" : "上传本机文件"}
                    </option>
                    {nodeId !== "local" && (
                      <option value="remote">远端已有路径</option>
                    )}
                    <option value="url">URL 下载</option>
                    {formSpec?.extensions?.modeldock?.pretrained && (
                      <option value="pretrained">官方预训练权重</option>
                    )}
                  </select>
                </label>
                {["url", "pretrained"].includes(modelSource) ? (
                  <WeightDownload
                    key={`${nodeId}:${modelPlugin}:${modelType}:${modelSource}`}
                    nodeId={nodeId}
                    pluginId={modelPlugin}
                    modelId={modelType}
                    pretrained={modelSource === "pretrained"}
                    onFile={(path, labelPath) => {
                      setWeight(path);
                      if (labelPath) setLabels(labelPath);
                    }}
                    onBusy={(message) => {
                      setModelDownloading(!!message);
                      setBusy(message);
                    }}
                  />
                ) : (
                  <label className="field">
                    <span>
                      {(formSpec?.weight_formats || ["onnx"])
                        .join(" / ")
                        .toUpperCase()}{" "}
                      权重文件
                    </span>
                    <div className="path-input">
                      <input
                        required
                        aria-label="权重文件"
                        placeholder={
                          modelSource === "remote"
                            ? "/data/model.onnx"
                            : "选择 .onnx 文件"
                        }
                        value={weight}
                        onChange={(e) => setWeight(e.target.value)}
                      />
                      {modelSource === "local" && (
                        <button
                          type="button"
                          aria-label="选择权重文件"
                          onClick={() =>
                            pickFiles({
                              extensions: formSpec?.weight_formats || ["onnx"],
                            })
                              .then((p) => p[0] && setWeight(p[0]))
                              .catch(handleError)
                          }
                        >
                          <FolderOpen size={17} />
                        </button>
                      )}
                    </div>
                  </label>
                )}
                {inspection.enabled && (
                  <div className="weight-info" role="status">
                    {!weight ? (
                      "选择权重后自动识别检测格式、输入尺寸与类别。"
                    ) : inspection.needsUpload ? (
                      <button
                        type="button"
                        className="button"
                        onClick={inspection.start}
                      >
                        上传到当前节点并识别
                      </button>
                    ) : inspection.current?.error ? (
                      <>
                        <span className="danger-text">
                          {inspection.current.error}
                        </span>{" "}
                        <button
                          type="button"
                          className="button"
                          onClick={inspection.start}
                        >
                          重新识别
                        </button>
                      </>
                    ) : detected ? (
                      <>
                        <strong>已识别为{formSpec?.name}</strong>
                        <div>
                          输入 {imageSize(detected.input_size)}（宽 × 高） ·{" "}
                          {detected.class_count
                            ? detected.class_count + " 个类别"
                            : "类别数未知"}
                        </div>
                        <div>
                          输入{" "}
                          {inspection.current?.validation?.inputs?.[0]?.dtype} [
                          {inspection.current?.validation?.inputs?.[0]?.shape
                            .map((d) => d ?? "?")
                            .join(", ")}
                          ] · 输出{" "}
                          {inspection.current?.validation?.outputs?.[0]?.dtype}{" "}
                          [
                          {inspection.current?.validation?.outputs?.[0]?.shape
                            .map((d) => d ?? "?")
                            .join(", ")}
                          ]
                        </div>
                        {detected.labels ? (
                          <div>
                            内置类别 · {detected.labels.slice(0, 6).join("、")}
                            {detected.labels.length > 6 ? "…" : ""}
                          </div>
                        ) : (
                          <div>未找到类别名称，可提供类别文件或使用编号。</div>
                        )}
                      </>
                    ) : (
                      "正在识别权重…"
                    )}
                  </div>
                )}
                {formSpec?.extensions?.modeldock?.pretrained &&
                  modelSource === "pretrained" && (
                    <p className="muted small-text">
                      {formSpec.extensions.modeldock!.pretrained!.label_set ||
                        "预训练权重"}{" "}
                      · 权重许可：
                      {formSpec.extensions.modeldock!.pretrained!.license}
                      。不同权重的使用条件以发布方为准。
                    </p>
                  )}
                <LabelsField
                  value={labels}
                  onChange={setLabels}
                  onError={handleError}
                  remote={nodeId !== "local" && modelSource !== "local"}
                  placeholder={
                    nodeId !== "local" && modelSource !== "local"
                      ? "/data/labels.txt（可选）"
                      : detected?.labels
                        ? "可选，覆盖权重内置的类别名称"
                        : "未提供时使用类别编号"
                  }
                />
                <div className="two-fields">
                  <ParamsFields
                    spec={formSpec}
                    value={modelParams}
                    disabledKeys={
                      modelSource === "pretrained"
                        ? Object.keys(
                            formSpec?.extensions?.modeldock?.pretrained
                              ?.parameters || {},
                          )
                        : []
                    }
                    onChange={setModelParams}
                  />
                </div>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="button"
                    disabled={!!busy && !modelDownloading}
                    onClick={closeModal}
                  >
                    取消
                  </button>
                  <button
                    className="button primary"
                    type="submit"
                    disabled={
                      !!busy ||
                      !weight ||
                      !formSpec ||
                      !readyForPlugin(modelPlugin) ||
                      (inspection.enabled && !detected)
                    }
                  >
                    {busy ? (
                      <Loader2 className="spin" size={16} />
                    ) : (
                      <CheckCircle2 size={16} />
                    )}
                    验证并导入
                  </button>
                </div>
              </form>
            )}
            {modal === "node" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  perform("保存节点", async () => {
                    await api("add_node", nodeForm);
                    setModal(null);
                    setNotice("节点已添加，请核对主机指纹");
                  });
                }}
              >
                <p className="muted">
                  节点需要 Linux x86_64、Python
                  3.11+，并允许用户级后台进程。使用密钥文件或系统 SSH agent
                  认证。
                </p>
                <label className="field">
                  <span>节点名称</span>
                  <input
                    aria-label="节点名称"
                    placeholder="例如：实验室 GPU 主机"
                    value={nodeForm.name}
                    onChange={(e) =>
                      setNodeForm({ ...nodeForm, name: e.target.value })
                    }
                  />
                </label>
                <div className="host-fields">
                  <label className="field">
                    <span>主机地址</span>
                    <input
                      required
                      aria-label="主机地址"
                      value={nodeForm.host}
                      onChange={(e) =>
                        setNodeForm({ ...nodeForm, host: e.target.value })
                      }
                    />
                  </label>
                  <label className="field">
                    <span>端口</span>
                    <input
                      required
                      type="number"
                      min="1"
                      max="65535"
                      value={nodeForm.port}
                      onChange={(e) =>
                        setNodeForm({
                          ...nodeForm,
                          port: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>
                <label className="field">
                  <span>SSH 用户</span>
                  <input
                    required
                    aria-label="SSH 用户"
                    value={nodeForm.user}
                    onChange={(e) =>
                      setNodeForm({ ...nodeForm, user: e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>
                    私钥文件 <small>可选，留空使用 SSH agent</small>
                  </span>
                  <input
                    placeholder="私钥只由系统 SSH 读取，不上传"
                    value={nodeForm.key_path}
                    onChange={(e) =>
                      setNodeForm({ ...nodeForm, key_path: e.target.value })
                    }
                  />
                </label>
                <label className="field">
                  <span>远端工作目录</span>
                  <input
                    required
                    value={nodeForm.work_root}
                    onChange={(e) =>
                      setNodeForm({ ...nodeForm, work_root: e.target.value })
                    }
                  />
                </label>
                <div className="modal-footer">
                  <button
                    type="button"
                    className="button"
                    onClick={() => setModal(null)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="button primary"
                    disabled={!!busy}
                  >
                    <Plus size={16} />
                    添加节点
                  </button>
                </div>
              </form>
            )}
            {modal === "fingerprint" && fingerprintNode && (
              <>
                <p className="muted">
                  请通过可信渠道核对 {fingerprintNode?.host}{" "}
                  的主机指纹。应用会严格验证后续连接中的主机密钥。
                </p>
                {fingerprints.map((f) => (
                  <div className="fingerprint" key={f.fingerprint}>
                    <span>{f.type}</span>
                    <code>{f.fingerprint}</code>
                  </div>
                ))}
                <div className="modal-footer">
                  <button className="button" onClick={() => setModal(null)}>
                    取消
                  </button>
                  <button
                    className="button primary"
                    disabled={!!busy}
                    onClick={() =>
                      perform("保存主机指纹", async () => {
                        await api("trust_node", {
                          id: fingerprintNode.id,
                          fingerprints: fingerprints.map((f) => f.fingerprint),
                        });
                        setModal(null);
                        setNotice("主机指纹已保存，可检查并部署节点");
                      })
                    }
                  >
                    <Fingerprint size={16} />
                    已核对，信任这些指纹
                  </button>
                </div>
              </>
            )}
            {modal === "compare" && (
              <>
                <p className="muted">
                  不同权重、输入清单、参数或环境的结果不代表相同条件下的比较。
                </p>
                <div className="comparison-grid">
                  {comparison.map((task) => (
                    <section className="panel" key={task.id}>
                      <h3>{task.model_name}</h3>
                      <Badge state={task.state} />
                      <strong className="comparison-number">
                        {number(task.metrics?.stages.sample_total_ms?.mean)}
                        <small> ms</small>
                      </strong>
                      <dl className="conditions">
                        <dt>P95</dt>
                        <dd>
                          {number(task.metrics?.stages.sample_total_ms?.p95)} ms
                        </dd>
                        <dt>吞吐量</dt>
                        <dd>{number(task.metrics?.throughput)} 张/秒</dd>
                        <dt>成功 / 失败</dt>
                        <dd>
                          {task.metrics?.count} / {task.metrics?.failed}
                        </dd>
                        <dt>预热 / 正式</dt>
                        <dd>
                          {task.report?.warmup} / {task.report?.iterations}
                        </dd>
                        <dt>线程</dt>
                        <dd>{task.report?.threads}</dd>
                        <dt>权重摘要</dt>
                        <dd className="mono">
                          {task.report?.weight_sha256?.slice(0, 12)}
                        </dd>
                        <dt>输入摘要</dt>
                        <dd className="mono">
                          {task.report?.input_manifest_digest?.slice(0, 12)}
                        </dd>
                        <dt>环境</dt>
                        <dd className="mono">
                          {task.report?.environment_fingerprint?.slice(0, 12)}
                        </dd>
                      </dl>
                    </section>
                  ))}
                </div>
                {new Set(
                  comparison.map((t) =>
                    JSON.stringify([
                      t.report?.input_manifest_digest,
                      t.report?.threads,
                      t.report?.iterations,
                      t.report?.warmup,
                      t.report?.parameters,
                      t.report?.environment_fingerprint,
                    ]),
                  ),
                ).size > 1 && (
                  <div className="alert warning">
                    <AlertCircle size={17} />
                    检测到测试条件不同，请结合配置差异解读结果。
                  </div>
                )}
              </>
            )}
            {modal === "help" && (
              <div className="help-content">
                <div className="help-step">
                  <b>01</b>
                  <div>
                    <h3>准备插件环境</h3>
                    <p>
                      在插件管理中安装参考插件，uv 会按锁文件准备 Python
                      与依赖。
                    </p>
                  </div>
                </div>
                <div className="help-step">
                  <b>02</b>
                  <div>
                    <h3>导入你的模型</h3>
                    <p>
                      分类模型采用 RGB 中心裁剪和标准归一化。选择 YOLO 的 ONNX
                      权重后，插件会识别通用或端到端检测格式、输入尺寸和类别信息。可用类别文件覆盖内置名称。
                    </p>
                  </div>
                </div>
                <div className="help-step">
                  <b>03</b>
                  <div>
                    <h3>运行与查看</h3>
                    <p>
                      在“图片”中选择一张、多张图片或目录，工作台会按图片数量自动切换单图和批量测试。点击缩略图推理，使用方向键切换。视频抽帧需要
                      FFmpeg 和 FFprobe，历史预览需保留原视频。
                    </p>
                  </div>
                </div>
                <div className="help-note">
                  参考插件使用 batch=1。Windows ONNX 插件可选择
                  DirectML，默认使用 CPU。批量分类可导入 CSV 标注评估 Top-1 和
                  Top-K。SSH 节点需要 OpenSSH 客户端。
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
