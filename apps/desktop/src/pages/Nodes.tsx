import { api } from "../api";
import {
  CheckCircle2,
  RefreshCw,
  Cpu,
  ArrowRight,
  Trash2,
  Fingerprint,
  Network,
} from "lucide-react";
import { Badge } from "../components/Status";
import type { Node, Snapshot } from "../types";
interface Props {
  nodeId: string;
  busy: string;
  perform: (name: string, action: () => Promise<unknown>) => Promise<void>;
  snapshot: Snapshot | null;
  nodes: Node[];
  setNodeId: (id: string) => void;
  setPage: (page: "workbench") => void;
  setNotice: (msg: string) => void;
  setFingerprints: (items: NonNullable<Node["scanned_keys"]>) => void;
  setFingerprintNode: (node: Node) => void;
  setModal: (name: "fingerprint") => void;
}
export default function Nodes({
  nodeId,
  busy,
  perform,
  snapshot,
  nodes,
  setNodeId,
  setPage,
  setNotice,
  setFingerprints,
  setFingerprintNode,
  setModal,
}: Props) {
  return (
    <div className="node-grid">
      <section className="panel node-card">
        <div className="node-card-heading">
          <div className="node-icon">
            <Cpu size={25} />
          </div>
          <Badge state="online" />
        </div>
        <h3>本机</h3>
        <p>
          Local ·{" "}
          {nodeId === "local" ? snapshot?.node.platform : "Windows / Linux"}
        </p>
        <div className="node-description">
          使用当前电脑已配置的运行方案
          运行模型。环境由应用管理，模型与结果保存在用户目录。
        </div>
        <button
          className="button wide"
          disabled={!!busy}
          onClick={() => setNodeId("local")}
        >
          {nodeId === "local" ? (
            <CheckCircle2 size={15} />
          ) : (
            <ArrowRight size={15} />
          )}{" "}
          {nodeId === "local" ? "当前节点" : "切换到本机"}
        </button>
      </section>
      {nodes
        .filter((n) => n.kind === "ssh")
        .map((n) => (
          <section className="panel node-card" key={n.id}>
            <div className="node-card-heading">
              <div className="node-icon remote">
                <Network size={25} />
              </div>
              <Badge state={n.status || "unconfigured"} />
            </div>
            <h3>{n.name}</h3>
            <p className="mono">
              {n.user}@{n.host}:{n.port}
            </p>
            <div className="node-description">
              Linux · SSH / SFTP
              <br />
              {n.trusted ? "主机指纹已核对" : "首次连接前，请核对主机指纹"}
            </div>
            {n.last_error && (
              <p className="danger-text small-text">{n.last_error}</p>
            )}
            <div className="node-card-actions">
              {!n.trusted ? (
                <button
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    perform("扫描主机指纹", async () => {
                      setFingerprints(await api("scan_node", { id: n.id }));
                      setFingerprintNode(n);
                      setModal("fingerprint");
                    })
                  }
                >
                  <Fingerprint size={15} />
                  核对指纹
                </button>
              ) : (
                <button
                  className="button"
                  disabled={!!busy}
                  onClick={() =>
                    perform("连接并部署节点", async () => {
                      await api("connect_node", { id: n.id });
                      setNotice("远程节点已通过连接与后台任务检查");
                    })
                  }
                >
                  <RefreshCw size={15} />
                  检查并部署
                </button>
              )}
              <button
                className="button primary"
                disabled={!!busy || n.status !== "online"}
                onClick={() => {
                  setNodeId(n.id);
                  setPage("workbench");
                }}
              >
                使用节点
              </button>
              <button
                className="icon-button"
                title="移除连接（不删除远端数据）"
                disabled={!!busy}
                onClick={() =>
                  perform("移除连接", async () => {
                    await api("remove_node", { id: n.id });
                    if (nodeId === n.id) setNodeId("local");
                  })
                }
              >
                <Trash2 size={15} />
              </button>
            </div>
          </section>
        ))}
    </div>
  );
}
