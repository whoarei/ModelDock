import { useState } from "react";
import { api } from "../api";
import { Boxes, Plus, ArrowRight, Pencil, Trash2 } from "lucide-react";
import { Empty, Badge } from "../components/Status";
import type { Plugin, Model } from "../types";
import { imageSize } from "../types";
interface Props {
  nodeId: string;
  busy: string;
  perform: (name: string, action: () => Promise<unknown>) => Promise<void>;
  models: Model[];
  plugins: Plugin[];
  canRunModel: (model: Model) => boolean;
  readyForPlugin: (id: string) => boolean;
  openModel: () => void;
  editModel: (model: Model) => void;
  setPage: (page: "workbench") => void;
  setSelectedModel: (id: string) => void;
  setError: (value: string) => void;
}
export default function Models({
  nodeId,
  busy,
  perform,
  models,
  plugins,
  canRunModel,
  readyForPlugin,
  openModel,
  editModel,
  setPage,
  setSelectedModel,
  setError,
}: Props) {
  const [search, setSearch] = useState("");
  return (
    <>
      <div className="list-toolbar">
        <div className="search-field">
          <input
            aria-label="搜索模型"
            placeholder="搜索模型名称…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <span>{models.length} 个模型实例</span>
      </div>
      {models.length ? (
        <div className="model-grid">
          {models
            .filter((m) => m.name.toLowerCase().includes(search.toLowerCase()))
            .map((model) => (
              <section className="panel model-card" key={model.id}>
                <div className="model-card-top">
                  <div className={"model-type-icon " + model.task}>
                    <Boxes size={23} />
                  </div>
                  <Badge
                    state={
                      model.state === "ready" && !canRunModel(model)
                        ? readyForPlugin(model.plugin_id)
                          ? "stale"
                          : "unavailable"
                        : model.state
                    }
                  />
                </div>
                <h3>{model.name}</h3>
                <p>
                  {plugins
                    .find((p) => p.id === model.plugin_id)
                    ?.manifest.models.find((m) => m.id === model.model_id)
                    ?.name || model.model_id}{" "}
                  · {model.task === "classification" ? "图像分类" : "目标检测"}
                </p>
                <dl>
                  {model.validation?.extensions?.modeldock?.weight_info && (
                    <>
                      <dt>输入尺寸</dt>
                      <dd>
                        {imageSize(
                          model.validation.extensions.modeldock.weight_info
                            .input_size,
                        )}
                      </dd>
                    </>
                  )}
                  <dt>权重大小</dt>
                  <dd>{(model.weight.size / 1024 / 1024).toFixed(2)} MB</dd>
                  <dt>类别映射</dt>
                  <dd title={model.labels?.slice(0, 30).join("、")}>
                    {model.labels
                      ? model.labels.length + " 个类别"
                      : model.validation?.extensions?.modeldock?.weight_info
                            ?.class_count
                        ? model.validation.extensions.modeldock.weight_info
                            .class_count + " 类 · 编号"
                        : "使用类别编号"}
                  </dd>
                  <dt>SHA-256</dt>
                  <dd className="mono">{model.weight.sha256.slice(0, 12)}…</dd>
                </dl>
                {model.error && (
                  <p className="danger-text small-text">{model.error}</p>
                )}
                <div className="card-actions">
                  {readyForPlugin(model.plugin_id) &&
                    !canRunModel(model) &&
                    model.state !== "validating" && (
                      <button
                        className="button"
                        disabled={!!busy}
                        onClick={() =>
                          perform("验证模型", async () => {
                            const updated = await api("revalidate_model", {
                              node_id: nodeId,
                              id: model.id,
                            });
                            if (updated.state !== "ready")
                              setError(updated.error || "验证失败");
                          })
                        }
                      >
                        重新验证
                      </button>
                    )}
                  <button
                    className="button primary"
                    disabled={!canRunModel(model)}
                    onClick={() => {
                      setSelectedModel(model.id);
                      setPage("workbench");
                    }}
                  >
                    开始测试
                    <ArrowRight size={15} />
                  </button>
                  <button
                    className="icon-button"
                    title="编辑模型实例"
                    aria-label="编辑模型实例"
                    disabled={!!busy || model.state === "validating"}
                    onClick={() => editModel(model)}
                  >
                    <Pencil size={16} />
                  </button>
                  <button
                    className="icon-button"
                    title="删除模型实例（保留权重缓存）"
                    disabled={!!busy}
                    onClick={() =>
                      perform("删除模型", () =>
                        api("delete_model", {
                          node_id: nodeId,
                          id: model.id,
                        }),
                      )
                    }
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              </section>
            ))}
        </div>
      ) : (
        <section className="panel">
          <Empty
            title="添加你的第一个模型"
            description="先准备插件运行环境，再导入与支持模型匹配的权重。"
            action={
              <button className="button primary" onClick={openModel}>
                <Plus size={16} />
                导入模型
              </button>
            }
          />
        </section>
      )}
    </>
  );
}
