import { useEffect, useRef, useState } from "react";
import { api, type StartRequest } from "../api";
import { retryTask, submitTask } from "../services/tasks";
import { terminal, type Task, type Result, type VideoInfo } from "../types";

export interface BatchImage extends Result {
  path?: string;
}
interface Preview {
  task?: Task;
  error?: string;
}
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Resolve directories and overlapping paths once for both the gallery and submission.
export function useImageFiles(paths: string[] | undefined, inputNode: string) {
  const [selection, setSelection] = useState<{
    inputs: string[];
    node: string;
    paths: string[];
    images: BatchImage[];
    error?: string;
  }>();
  useEffect(() => {
    setSelection(undefined);
    if (!paths?.length) return;
    let live = true;
    const timer = setTimeout(
      async () => {
        try {
          const files = await api("list_images", { node_id: inputNode, paths });
          if (live)
            setSelection({
              inputs: paths,
              node: inputNode,
              paths: files.map((file) => file.path),
              images: files.map((file, index) => ({
                ...file,
                sample_id: String(index).padStart(6, "0"),
                status: "pending",
                prediction: null,
                timings_ms: {},
              })),
            });
        } catch (e) {
          if (live)
            setSelection({
              inputs: paths,
              node: inputNode,
              paths: [],
              images: [],
              error: message(e),
            });
        }
      },
      inputNode === "local" ? 0 : 400,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [paths, inputNode]);
  return selection && selection.inputs === paths && selection.node === inputNode
    ? selection
    : undefined;
}

export function useBatchImages(
  request: StartRequest,
  taskId: string,
  images?: BatchImage[],
) {
  const { paths, mode, source, node_id, model_instance_id } = request;
  const { video } = request;
  const [info, setInfo] = useState<VideoInfo>();
  const inputNode = source === "local" ? "local" : node_id;
  const [frames, setFrames] = useState<BatchImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const pending = useRef(new Set<string>());

  useEffect(() => {
    setFrames([]);
    setInfo(undefined);
    setError("");
    const enabled = !!video && !!paths.length && !taskId;
    setLoading(enabled);
    if (!enabled) return;
    let live = true;
    const timer = setTimeout(
      async () => {
        try {
          const { frames, ...metadata } = await api("video_info", {
            node_id: inputNode,
            paths,
            video,
          });
          if (!live) return;
          setInfo(metadata);
          setFrames(
            frames.map(([number, us], index) => ({
              path: paths[0],
              sample_id: String(index).padStart(6, "0"),
              filename: "frame-" + String(number).padStart(6, "0") + ".png",
              timestamp_ms: us / 1000,
              frame_index: number,
              video_file: metadata.name,
              status: "pending",
              prediction: null,
              timings_ms: {},
            })),
          );
        } catch (e) {
          if (live) setError(message(e));
        } finally {
          if (live) setLoading(false);
        }
      },
      source === "remote" ? 400 : 180,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [inputNode, paths, source, taskId, video]);

  // Each import/configuration owns its requests. Late responses from a previous
  // model or node must never populate a reused sample number.
  useEffect(() => {
    setPreviews({});
    return () => {
      pending.current = new Set();
    };
  }, [request, taskId]);

  async function infer(image: BatchImage) {
    const id = image.sample_id;
    const active = pending.current;
    if (active.has(id) || previews[id]?.task?.results?.length) return;
    active.add(id);
    let task = previews[id]?.task;
    function update(value: Preview) {
      if (active === pending.current)
        setPreviews((prev) => ({ ...prev, [id]: value }));
    }
    try {
      update({ task });
      if (!task) {
        if (taskId) task = await retryTask(node_id, taskId, id);
        else {
          if (!model_instance_id) throw new Error("请先选择已就绪的模型实例");
          if (!image.path) throw new Error("图片路径无效");
          task = await submitTask({
            ...request,
            paths: [image.path],
            mode: "single",
            video: video && { ...video, sha256: info?.sha256, sample: id },
            warmup: 0,
            iterations: 1,
          });
        }
      }
      while (active === pending.current) {
        update({ task });
        task = await api("task_detail", {
          node_id,
          task_id: task.id,
          limit: 1,
        });
        if (terminal.has(task.state)) {
          if (!task.results?.length) {
            update({ error: task.error || "推理未完成，请点击重试" });
          } else {
            update({ task });
          }
          return;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, node_id === "local" ? 450 : 1500),
        );
      }
    } catch (e) {
      update({ task, error: message(e) });
    } finally {
      active.delete(id);
    }
  }

  return {
    images: images ?? frames,
    info,
    loading,
    error,
    previews,
    infer,
    inputNode,
    configuration: request,
    enabled: mode === "batch",
  };
}
