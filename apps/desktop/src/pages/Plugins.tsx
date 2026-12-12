import { useState } from "react";
import { api } from "../api";
import { Puzzle, Loader2, RefreshCw, Cpu } from "lucide-react";
import { Empty, Badge } from "../components/Status";
import type { Plugin, Snapshot, Installation } from "../types";
interface Props {
  nodeId: string;
  busy: string;
  perform: (name: string, action: () => Promise<unknown>) => Promise<void>;
  snapshot: Snapshot | null;
  plugins: Plugin[];
  installations: Installation[];
}
export default function Plugins({
  nodeId,
  busy,
  perform,
  snapshot,
  plugins,
  installations,
}: Props) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  return (
    <>
      <div className="section-caption">
        <Puzzle size={16} />
        <span>
          支持模型由插件声明。每个节点、每个插件拥有一个独立的运行环境。
        </span>
      </div>
      <div className="plugin-grid">
        {plugins.map((plugin) => {
          const installation = installations.find((i) => i.id === plugin.id);
          const profiles = plugin.manifest.runtime_profiles.filter(
            (profile) =>
              !profile.platforms ||
              profile.platforms.includes(snapshot?.node.platform || ""),
          );
          const selected =
            profiles.find((p) => p.id === choices[plugin.id]) ||
            profiles.find((p) => p.id === installation?.profile_id) ||
            profiles[0];
          const maintaining =
            installation?.state === "preparing" ||
            installation?.state === "uninstalling";
          const environmentState =
            installation?.state === "ready" &&
            installation.plugin_digest !== plugin.digest
              ? "outdated"
              : installation?.state;
          return (
            <section className="panel plugin-card" key={plugin.id}>
              <div className="plugin-card-heading">
                <div className="plugin-icon">
                  <Puzzle size={23} />
                </div>
                <div>
                  <h3>{plugin.manifest.name}</h3>
                  <p>v{plugin.manifest.version} · Python 插件</p>
                </div>
                {installation ? (
                  <Badge state={environmentState || installation.state} />
                ) : (
                  <span className="badge neutral">未安装</span>
                )}
              </div>
              <div className="supported-label">支持的模型</div>
              <div className="model-tags">
                {plugin.manifest.models.slice(0, 8).map((m) => (
                  <span key={m.id}>{m.name}</span>
                ))}
                {plugin.manifest.models.length > 8 && (
                  <span>
                    共 {plugin.manifest.models.length} 个配置 · 导入时搜索
                  </span>
                )}
              </div>
              <div className="plugin-runtime">
                <Cpu size={16} />
                <span>运行方案</span>
                {profiles.length > 1 ? (
                  <select
                    aria-label={plugin.manifest.name + "运行方案"}
                    value={selected?.id}
                    disabled={!!busy || maintaining}
                    onChange={(e) =>
                      setChoices({ ...choices, [plugin.id]: e.target.value })
                    }
                  >
                    {profiles.map((p) => (
                      <option value={p.id} key={p.id}>
                        {p.id}
                        {installation?.profile_id === p.id &&
                        installation.state === "ready"
                          ? " · 当前"
                          : ""}
                      </option>
                    ))}
                  </select>
                ) : (
                  <strong>{selected?.id || "平台不支持"}</strong>
                )}
                <span className="runtime-python">
                  {installation?.python_version || "Python · uv 管理"}
                </span>
              </div>
              {snapshot?.builtin_updates?.includes(plugin.id) && (
                <button
                  className="text-button"
                  disabled={!!busy || maintaining}
                  onClick={() =>
                    perform("更新内置插件", () =>
                      api("restore_builtin", {
                        node_id: nodeId,
                        plugin_id: plugin.id,
                      }),
                    )
                  }
                >
                  更新内置插件 · 完成后请重新准备环境
                </button>
              )}
              {selected?.providers.includes("DmlExecutionProvider") && (
                <p className="muted small-text">
                  Windows GPU · DirectML
                  默认设备。模型不兼容时会报告错误。切换后需重新验证模型。
                </p>
              )}
              {(installation?.error || installation?.last_error) && (
                <p className="danger-text small-text">
                  {installation.error || installation.last_error}
                </p>
              )}
              <div className="card-actions">
                <button
                  className={
                    "button " +
                    (installation?.state === "ready" ? "" : "primary")
                  }
                  disabled={!!busy || maintaining || !selected}
                  onClick={() =>
                    perform("准备插件环境", () =>
                      api("install_plugin", {
                        node_id: nodeId,
                        plugin_id: plugin.id,
                        profile_id: selected.id,
                        plugin_digest: plugin.digest,
                      }),
                    )
                  }
                >
                  {installation?.state === "preparing" ? (
                    <Loader2 size={16} className="spin" />
                  ) : (
                    <RefreshCw size={16} />
                  )}{" "}
                  {installation?.state === "ready"
                    ? installation.profile_id === selected?.id
                      ? "修复运行环境"
                      : "切换运行方案"
                    : installation?.state === "preparing"
                      ? "正在准备…"
                      : "准备运行环境"}
                </button>
                {installation?.state === "ready" && (
                  <button
                    className="button subtle"
                    onClick={() =>
                      perform("卸载插件环境", () =>
                        api("uninstall_plugin", {
                          node_id: nodeId,
                          plugin_id: plugin.id,
                        }),
                      )
                    }
                  >
                    卸载环境
                  </button>
                )}
                <span className="muted small-text">
                  {plugin.manifest.models.length} 个模型
                </span>
              </div>
              {installation?.logs && (
                <details className="install-logs">
                  <summary>
                    安装日志{" "}
                    {installation.state === "preparing" ? "· 持续更新" : ""}
                  </summary>
                  <pre>{installation.logs}</pre>
                </details>
              )}
            </section>
          );
        })}
      </div>
      {!plugins.length && snapshot && (
        <section className="panel">
          <Empty
            icon={Puzzle}
            title="没有可用插件"
            description="导入包含 manifest.json、代码和锁文件的插件 ZIP 包。"
          />
        </section>
      )}
    </>
  );
}
