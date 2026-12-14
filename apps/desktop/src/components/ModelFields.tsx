import { useState } from "react";
import { CheckCircle2, FolderOpen, Loader2 } from "lucide-react";
import { pickFiles } from "../api";
import type { Model } from "../types";

export function LabelsField({
  value,
  onChange,
  onError,
  remote,
  placeholder,
  required = false,
  disabled = false,
}: {
  value: string;
  onChange: (path: string) => void;
  onError: (error: unknown) => void;
  remote: boolean;
  placeholder: string;
  required?: boolean;
  disabled?: boolean;
}) {
  return (
    <label className="field">
      <span>
        类别文件 <small>{!required && "可选 · "}UTF-8，每行一个类别</small>
      </span>
      <div className="path-input">
        <input
          aria-label="类别文件"
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          required={required}
          onChange={(e) => onChange(e.target.value)}
        />
        {!remote && (
          <button
            type="button"
            aria-label="选择类别文件"
            disabled={disabled}
            onClick={() =>
              pickFiles({ extensions: ["txt"] })
                .then((p) => p[0] && onChange(p[0]))
                .catch(onError)
            }
          >
            <FolderOpen size={17} />
          </button>
        )}
      </div>
    </label>
  );
}

export function EditModelForm({
  model,
  remote,
  ready,
  busy,
  onCancel,
  onError,
  onSave,
}: {
  model: Model;
  remote: boolean;
  ready: boolean;
  busy: boolean;
  onCancel: () => void;
  onError: (error: unknown) => void;
  onSave: (
    name: string,
    labelsPath: string | undefined,
    source: string,
  ) => void;
}) {
  const [name, setName] = useState(model.name);
  const [mapping, setMapping] = useState("keep");
  const [path, setPath] = useState("");
  const file = mapping === "local" || mapping === "remote";
  const custom = !!model.label_artifact;
  const embedded = model.validation?.extensions?.modeldock?.weight_info?.labels;
  const canSave =
    !busy &&
    !!name.trim() &&
    (mapping === "keep"
      ? name.trim() !== model.name
      : ready && (!file || !!path.trim()));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave)
          onSave(
            name.trim(),
            mapping === "keep" ? undefined : file ? path.trim() : "",
            mapping === "remote" ? "remote" : "local",
          );
      }}
    >
      <div className="weight-info">
        <strong>{model.weight.path.split(/[\\/]/).pop()}</strong>
        <div>
          {model.plugin_id} · {model.model_id} · SHA-256{" "}
          {model.weight.sha256.slice(0, 12)}…
        </div>
      </div>
      <label className="field">
        <span>实例名称</span>
        <input
          autoFocus
          required
          disabled={busy}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="field">
        <span>类别映射</span>
        <select
          aria-label="类别映射"
          disabled={busy || !ready}
          value={mapping}
          onChange={(event) => {
            setMapping(event.target.value);
            setPath("");
          }}
        >
          <option value="keep">
            保持不变 ·{" "}
            {custom
              ? model.label_artifact?.path.split(/[\\/]/).pop()
              : embedded
                ? "权重内置类别"
                : "使用类别编号"}
          </option>
          <option value="local">
            {custom ? "替换" : "添加"}类别文件{remote && "（上传本机文件）"}
          </option>
          {remote && <option value="remote">使用远端类别文件</option>}
          {custom && (
            <option value="remove">
              移除类别文件 · {embedded ? "恢复权重内置类别" : "使用类别编号"}
            </option>
          )}
        </select>
      </label>
      {file && (
        <LabelsField
          value={path}
          onChange={setPath}
          onError={onError}
          remote={mapping === "remote"}
          placeholder={
            mapping === "remote"
              ? "/data/labels.txt"
              : "选择类别文件或输入本机路径"
          }
          required
          disabled={busy}
        />
      )}
      <p className="muted">
        {!ready
          ? "当前插件环境未就绪，仅可修改实例名称。"
          : mapping === "keep"
            ? "修改名称不会影响历史测试记录。"
            : "类别映射验证通过后才会保存。历史任务仍按原配置重测。"}
      </p>
      <div className="modal-footer">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={onCancel}
        >
          取消
        </button>
        <button className="button primary" type="submit" disabled={!canSave}>
          {busy ? (
            <Loader2 className="spin" size={16} />
          ) : (
            <CheckCircle2 size={16} />
          )}
          {mapping === "keep" ? "保存" : "验证并保存"}
        </button>
      </div>
    </form>
  );
}
