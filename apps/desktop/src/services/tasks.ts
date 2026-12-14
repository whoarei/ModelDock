import { api, type StartRequest } from "../api";
import type { Task } from "../types";

// Keep the same key across ambiguous transport failures without storing user paths.
const pending = new Map<string, string>();
async function submit(
  node: string,
  request: unknown,
  send: (id: string) => Promise<Task>,
) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(request)),
  );
  const hash = Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  // Several thumbnails can be submitted on the same node at once.
  const key = "modeldock:pending:" + node + ":" + hash;
  let saved = pending.get(key);
  try {
    saved = localStorage.getItem(key) ?? saved;
  } catch {
    /* storage unavailable */
  }
  const id = saved || crypto.randomUUID().replaceAll("-", "");
  pending.set(key, id);
  try {
    localStorage.setItem(key, id);
  } catch {
    /* in-memory fallback */
  }
  const task = saved
    ? await api("task_detail", { node_id: node, task_id: id, limit: 0 }).catch(
        () => send(id),
      )
    : await send(id);
  pending.delete(key);
  try {
    localStorage.removeItem(key);
  } catch {
    /* in-memory fallback */
  }
  return task;
}
export function submitTask(request: StartRequest) {
  return submit(request.node_id, request, (id) =>
    api("start_task", { ...request, task_id: id }),
  );
}
export function retryTask(
  node_id: string,
  task_id: string,
  sample_id?: string,
) {
  return submit(node_id, { task_id, sample_id }, (id) =>
    api("retry_task", { node_id, task_id, sample_id, new_task_id: id }),
  );
}
