import { invoke, isTauri } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";

import type {
  Model,
  Validation,
  Node,
  Params,
  Task,
  Snapshot,
  Plugin,
  DownloadState,
  VideoInfo,
  Sampling,
} from "./types";
type Target = { node_id: string };
type ByTask = Target & { task_id: string };
type ByPlugin = Target & { plugin_id: string };
type DownloadId = Target & { id: string };
export type StartRequest = Target & {
  model_instance_id: string;
  model_revision?: number;
  paths: string[];
  source: string;
  mode: string;
  iterations: number;
  warmup: number;
  threads: number;
  parameters: Params;
  annotations_path?: string;
  video?: Sampling;
  reuse?: Record<string, string>;
};
type StateResponse = Omit<Snapshot, "plugins"> & {
  plugins: (Plugin | { id: string; digest: string; cached: true })[];
};
type Commands = {
  state: [Target & { known_plugins?: Record<string, string> }, StateResponse];
  start_task: [StartRequest & { task_id: string }, Task];
  retry_task: [ByTask & { new_task_id: string; sample_id?: string }, Task];
  list_images: [
    Target & { paths: string[] },
    { path: string; filename: string }[],
  ];
  video_info: [
    Target & { paths: string[]; video: Sampling },
    VideoInfo & { frames: [number, number][] },
  ];
  video_thumbnails: [
    Target & { paths: string[]; video: Sampling; sample_ids: string[] },
    string[],
  ];
  video_time: [ByTask & { timestamp_ms: number }, number];
  thumbnails: [
    (Target & { paths: string[] }) | (ByTask & { sample_ids: string[] }),
    (string | null)[],
  ];
  task_detail: [
    ByTask & {
      limit: number;
      offset?: number;
      status?: string;
      search?: string;
      include_pending?: boolean;
    },
    Task,
  ];
  cancel_task: [ByTask, Task];
  preview: [
    ByTask & { sample_id?: string; artifact_id?: string },
    { url: string },
  ];
  inspect_model: [
    ByPlugin & { model_id: string; weight_path: string; source: string },
    { validation: Validation; sha256: string },
  ];
  create_model: [
    ByPlugin & {
      model_id: string;
      name: string;
      weight_path: string;
      weight_sha256?: string;
      labels_path: string;
      parameters: Params;
      source: string;
    },
    Model,
  ];
  update_model: [
    Target & {
      id: string;
      revision: number;
      name: string;
      labels_path?: string;
      source: string;
    },
    Model,
  ];
  revalidate_model: [Target & { id: string }, Model];
  delete_model: [Target & { id: string }, unknown];
  install_plugin: [
    ByPlugin & { profile_id: string; plugin_digest: string },
    unknown,
  ];
  uninstall_plugin: [ByPlugin, unknown];
  restore_builtin: [ByPlugin, unknown];
  import_plugin: [{ path: string }, unknown];
  export: [
    ByTask & { format: string; destination: string },
    { saved: boolean },
  ];
  stage_export: [ByTask & { format: string }, { token: string; size: number }];
  export_chunk: [Target & { token: string; offset: number }, { data: string }];
  close_export: [Target & { token: string }, unknown];
  add_node: [
    {
      name: string;
      host: string;
      user: string;
      port: number;
      key_path: string;
      work_root: string;
    },
    Node,
  ];
  scan_node: [{ id: string }, NonNullable<Node["scanned_keys"]>];
  connect_node: [{ id: string }, Node];
  trust_node: [{ id: string; fingerprints: string[] }, Node];
  remove_node: [{ id: string }, unknown];
  start_download: [
    ByPlugin & {
      model_id: string;
      url: string;
      filename: string;
      sha256: string;
      pretrained: boolean;
    },
    DownloadState,
    VideoInfo,
    Sampling,
  ];
  download_status: [DownloadId, DownloadState];
  cancel_download: [DownloadId, DownloadState];
  update_readiness: [Target, { ready: boolean; reason: string }];
};
export async function api<K extends keyof Commands>(
  command: K,
  args: Commands[K][0],
): Promise<Commands[K][1]> {
  const response = isTauri()
    ? await invoke<{
        ok: boolean;
        data: Commands[K][1];
        error?: { message: string };
      }>("api", { command, args })
    : await (
        await fetch("/api", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ command, args }),
        })
      ).json();
  if (!response.ok) throw new Error(response.error?.message || "操作失败");
  return response.data;
}

export async function pickFiles(
  options: {
    multiple?: boolean;
    directory?: boolean;
    extensions?: string[];
  } = {},
): Promise<string[]> {
  if (isTauri()) {
    const value = await open({
      multiple: options.multiple || false,
      directory: options.directory || false,
      filters:
        !options.directory && options.extensions
          ? [{ name: "文件", extensions: options.extensions }]
          : undefined,
    });
    return value ? (Array.isArray(value) ? value : [value]) : [];
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = options.multiple || options.directory || false;
    if (options.directory) input.webkitdirectory = true;
    if (options.extensions)
      input.accept = options.extensions.map((e) => "." + e).join(",");
    input.style.display = "none";
    document.body.append(input);
    input.addEventListener(
      "cancel",
      () => {
        input.remove();
        resolve([]);
      },
      { once: true },
    );
    input.onchange = async () => {
      try {
        const paths: string[] = [];
        for (const file of Array.from(input.files || [])) {
          if (
            options.directory &&
            options.extensions &&
            !options.extensions.some((ext) =>
              file.name.toLowerCase().endsWith("." + ext),
            )
          )
            continue;
          const response = await (
            await fetch("/api/upload?name=" + encodeURIComponent(file.name), {
              method: "POST",
              body: file,
            })
          ).json();
          if (!response.ok) throw new Error(response.error.message);
          paths.push(response.data.path);
        }
        if (options.directory && !paths.length)
          throw new Error("目录中没有支持的图片");
        resolve(paths);
      } catch (error) {
        reject(error);
      } finally {
        input.remove();
      }
    };
    input.click();
  });
}

export async function saveBlob(blob: Blob, name: string) {
  if (isTauri()) {
    const path = await save({ defaultPath: name });
    if (!path) return;
    await invoke("write_file", {
      path,
      bytes: Array.from(new Uint8Array(await blob.arrayBuffer())),
    });
  } else {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function exportTask(
  taskId: string,
  nodeId: string,
  format: string,
) {
  const filename = "modeldock-" + taskId.slice(0, 8) + "." + format;
  const request = { task_id: taskId, node_id: nodeId, format };
  if (isTauri()) {
    const destination = await save({ defaultPath: filename });
    if (destination) await api("export", { ...request, destination });
    return;
  }
  const staged = await api("stage_export", request);
  const handle = { node_id: nodeId, token: staged.token };
  try {
    const chunks: BlobPart[] = [];
    let offset = 0;
    while (offset < staged.size) {
      const { data } = await api("export_chunk", { ...handle, offset });
      const chunk = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      if (!chunk.length) throw new Error("导出文件不完整");
      chunks.push(chunk);
      offset += chunk.length;
    }
    await saveBlob(
      new Blob(chunks, {
        type: format === "csv" ? "text/csv;charset=utf-8" : "application/json",
      }),
      filename,
    );
  } finally {
    await api("close_export", handle);
  }
}
