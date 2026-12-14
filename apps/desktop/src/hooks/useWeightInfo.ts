import { useEffect, useState } from "react";
import { api } from "../api";
import type { Validation } from "../types";

type Inspection = {
  key: string;
  validation?: Validation;
  sha256?: string;
  error?: string;
};

export function useWeightInfo(
  enabled: boolean,
  nodeId: string,
  pluginId: string,
  digest: string | undefined,
  modelId: string,
  source: string,
  path: string,
) {
  const key =
    enabled && path
      ? JSON.stringify([nodeId, pluginId, digest, modelId, source, path])
      : "";
  const [upload, setUpload] = useState("");
  const [result, setResult] = useState<Inspection>();
  const [attempt, retry] = useState(0);
  const needsUpload =
    nodeId !== "local" && source === "local" && upload !== key;
  useEffect(() => {
    setResult(undefined);
    if (!key) setUpload("");
    if (!key || needsUpload) return;
    let stale = false;
    const timer = setTimeout(() => {
      api("inspect_model", {
        node_id: nodeId,
        plugin_id: pluginId,
        model_id: modelId,
        source,
        weight_path: path,
      })
        .then((data) => {
          if (!stale) setResult({ key, ...data });
        })
        .catch((error) => {
          if (!stale)
            setResult({ key, error: String(error).trim().split("\n").pop() });
        });
    }, 350);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key, needsUpload, attempt]);
  const current = key && result?.key === key ? result : undefined;
  return {
    enabled,
    needsUpload,
    current,
    info: current?.validation?.extensions?.modeldock?.weight_info,
    start: () => {
      setUpload(key);
      retry((n) => n + 1);
    },
  };
}
