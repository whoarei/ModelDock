import { useEffect, useState } from "react";
import { api } from "../api";
import type { Task } from "../types";
import { terminal } from "../types";

export const pageSize = 50;
export function useTask(nodeId: string, onError: (error: unknown) => void) {
  const [taskId, select] = useState("");
  const [detail, setDetail] = useState<Task | null>(null);
  const [resultSearch, search] = useState("");
  const [resultFilter, filter] = useState("all");
  const [offset, setOffset] = useState(0);
  function setTaskId(id: string) {
    select(id);
    search("");
    filter("all");
    setOffset(0);
  }
  useEffect(() => {
    if (!taskId) {
      setDetail(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const t = await api("task_detail", {
          task_id: taskId,
          node_id: nodeId,
          offset,
          limit: pageSize,
          status: resultFilter,
          search: resultSearch,
          include_pending: true,
        });
        if (!live) return;
        setDetail(t);
        if (terminal.has(t.state)) return;
      } catch (e) {
        if (live) onError(e);
      }
      if (live) timer = setTimeout(poll, nodeId === "local" ? 1200 : 4000);
    }
    timer = setTimeout(poll, resultSearch ? 180 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [nodeId, taskId, resultSearch, resultFilter, offset]);
  return {
    taskId,
    setTaskId,
    detail: detail?.id === taskId ? detail : null,
    resultSearch,
    resultFilter,
    offset,
    setOffset,
    setResultFilter: (v: string) => {
      filter(v);
      setOffset(0);
    },
    setResultSearch: (v: string) => {
      search(v);
      setOffset(0);
    },
  };
}
