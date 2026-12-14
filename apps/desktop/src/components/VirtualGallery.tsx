import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LocateFixed, ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "../api";
import type { BatchImage, useBatchImages } from "../hooks/useBatchImages";
import type { useTask } from "../hooks/useTask";
import { terminal, timecode } from "../types";
import { ImageTile } from "./ImageTile";

type Batch = ReturnType<typeof useBatchImages>;
type Query = ReturnType<typeof useTask>;
const tileHeight = (size: number) => Math.round(size * 0.69) + 71;

export function waiting(image: BatchImage, batch: Batch, active: boolean) {
  if (image.status !== "pending") return "";
  const single = batch.previews[image.sample_id];
  if (single?.error || single?.task?.results?.length) return "";
  if (single) return single.task?.state === "QUEUED" ? "排队中" : "推理中";
  return active ? "等待批量推理" : "";
}

function useThumbnails(batch: Batch, taskId: string, rows: BatchImage[]) {
  const { configuration: config, inputNode, info } = batch;
  const cache = useRef(new Map<string, string | null>());
  const queue = useRef(Promise.resolve());
  const [, redraw] = useState(0);
  const [error, setError] = useState("");
  const keys = JSON.stringify(
    rows.map((r) => (taskId || info ? r.sample_id : r.path)),
  );
  useEffect(() => {
    cache.current.clear();
  }, [taskId, info, batch.images]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      // Only one decoder request at a time. Skip any queued windows already scrolled past.
      queue.current = queue.current
        .then(async () => {
          if (!live) return;
          const map = cache.current;
          const items: string[] = JSON.parse(keys);
          const missing = items.filter((k) => !map.has(k));
          for (const key of items) {
            if (map.has(key)) {
              const value = map.get(key)!;
              map.delete(key);
              map.set(key, value);
            }
          }
          setError("");
          if (!missing.length) return;
          const values = taskId
            ? await api("thumbnails", {
                node_id: config.node_id,
                task_id: taskId,
                sample_ids: missing,
              })
            : info
              ? await api("video_thumbnails", {
                  node_id: inputNode,
                  paths: config.paths,
                  video: { ...info.options, sha256: info.sha256 },
                  sample_ids: missing,
                })
              : await api("thumbnails", { node_id: inputNode, paths: missing });
          if (!live) return;
          missing.forEach((k, i) => map.set(k, values[i]));
          let bytes = 0;
          for (const url of map.values()) bytes += (url?.length || 0) * 2;
          for (const [key, url] of map) {
            if (bytes <= 128 * 1024 ** 2 && map.size <= 400) break;
            if (!items.includes(key)) {
              map.delete(key);
              bytes -= (url?.length || 0) * 2;
            }
          }
          redraw((i) => i + 1);
        })
        .catch((e) => {
          if (live) setError(e instanceof Error ? e.message : String(e));
        });
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [keys, taskId, config.node_id, config.paths, info, inputNode]);
  return {
    error,
    get: (row: BatchImage) =>
      cache.current.get(taskId || info ? row.sample_id : row.path!),
  };
}

export default function VirtualGallery({
  batch,
  task,
  rows,
  count,
  selected,
  onSelect,
}: {
  batch: Batch;
  task: Query;
  rows: BatchImage[];
  count: number;
  selected?: BatchImage;
  onSelect: (row: BatchImage, url?: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [size, setSize] = useState(138);
  const [top, setTop] = useState(0);
  const rowHeight = tileHeight(size);
  const [jump, setJump] = useState("");
  const [jumpError, setJumpError] = useState("");
  const [target, setTarget] = useState<number>();
  const { detail, taskId, resultSearch, resultFilter, setOffset } = task;
  const video = detail?.video || batch.info;
  const filtered = !!resultSearch || resultFilter !== "all";
  const columns = Math.max(
    1,
    Math.min(10, Math.floor((width - 20) / (size + 12))),
  );
  const lines = Math.ceil(count / columns);
  const first = Math.min(lines - 1, Math.floor(top / rowHeight));
  const from = Math.max(0, first - 1) * columns;
  const end = Math.min(count, (first + 4) * columns);
  const offset = detail?.offset || 0;
  const at = (index: number) => rows[index - offset];
  const indices = Array.from(
    { length: Math.max(0, end - from) },
    (_, i) => i + from,
  );
  const visible = indices.map(at).filter(Boolean);
  const thumbs = useThumbnails(batch, taskId, visible);
  const position =
    selected && filtered
      ? rows.findIndex((r) => r.sample_id === selected.sample_id)
      : -1;
  const current =
    selected && !filtered
      ? Number(selected.sample_id)
      : position < 0
        ? -1
        : offset + position;
  const running = !!detail && !terminal.has(detail.state);
  const seekVersion = useRef(0);

  useLayoutEffect(() => {
    const el = box.current!;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    function resize(e: WheelEvent) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const next = Math.max(
        100,
        Math.min(240, size + (e.deltaY > 0 ? -16 : 16)),
      );
      const cols = Math.max(
        1,
        Math.min(10, Math.floor((el.clientWidth - 20) / (next + 12))),
      );
      const anchor = Math.floor(el.scrollTop / rowHeight) * columns;
      setSize(next);
      requestAnimationFrame(() => {
        el.scrollTop = Math.floor(anchor / cols) * tileHeight(next);
      });
    }
    el.addEventListener("wheel", resize, { passive: false });
    return () => {
      observer.disconnect();
      el.removeEventListener("wheel", resize);
    };
  }, [size, columns]);

  useLayoutEffect(() => {
    box.current!.scrollTop = 0;
    setTop(0);
    setTarget(undefined);
    seekVersion.current++;
  }, [resultSearch, resultFilter, batch.images]);

  useEffect(() => {
    if (!taskId || (from >= offset && end <= offset + rows.length)) return;
    const timer = setTimeout(() => setOffset(from), 100);
    return () => clearTimeout(timer);
  }, [from, end, offset, taskId, rows.length, setOffset]);

  function select(row: BatchImage) {
    seekVersion.current++;
    setTarget(undefined);
    if (row.status === "pending" && !running) void batch.infer(row);
    onSelect(row, thumbs.get(row));
  }
  function go(index: number, choose = true) {
    if (index < 0 || index >= count) return;
    const el = box.current!;
    const y = Math.floor(index / columns) * rowHeight;
    if (y < el.scrollTop || y + rowHeight > el.scrollTop + el.clientHeight)
      el.scrollTop = Math.max(0, y - rowHeight / 2);
    if (choose) {
      const row = at(index);
      if (row) select(row);
      else setTarget(index);
    }
  }
  useEffect(() => {
    if (target === undefined) return;
    const row = at(target);
    if (row) select(row);
  }, [target, rows, offset]);

  async function seek() {
    const version = ++seekVersion.current;
    const parts = jump.trim().split(":");
    if (!/^(?:\d+:){0,2}\d+(?:\.\d+)?$/.test(jump.trim())) {
      setJumpError("请输入秒数或分:秒");
      return;
    }
    const ms = parts.reduce((a, b) => a * 60 + Number(b), 0) * 1000;
    if (!video || ms >= video.duration_us / 1000) {
      setJumpError("超出视频时长");
      return;
    }
    setJumpError("");
    try {
      const n = taskId
        ? await api("video_time", {
            node_id: batch.configuration.node_id,
            task_id: taskId,
            timestamp_ms: ms,
          })
        : rows.findIndex((row) => row.timestamp_ms! >= ms);
      if (version === seekVersion.current) go(n < 0 ? count - 1 : n);
    } catch (e) {
      setJumpError(String(e));
    }
  }

  const stamp = at(first * columns)?.timestamp_ms;
  return (
    <>
      <div className="gallery-controls">
        <span className="gallery-position">
          {first * columns + 1} / {count}
          {stamp != null && " · " + timecode(stamp)}
        </span>
        {video && !filtered && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void seek();
            }}
          >
            <input
              aria-label="跳转时间"
              placeholder="分:秒"
              value={jump}
              onChange={(e) => setJump(e.target.value)}
            />
            <button type="submit">跳转</button>
          </form>
        )}
        <button
          aria-label="上一张"
          title="上一张"
          disabled={current <= 0}
          onClick={() => go(current - 1)}
        >
          <ChevronLeft size={15} />
        </button>
        <button
          aria-label="定位当前图片"
          title="定位当前图片"
          disabled={current < 0 || filtered}
          onClick={() => go(current, false)}
        >
          <LocateFixed size={15} />
        </button>
        <button
          aria-label="下一张"
          title="下一张"
          disabled={current >= count - 1}
          onClick={() => go(current + 1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
      {(thumbs.error || jumpError) && (
        <div className="alert error">{jumpError || thumbs.error}</div>
      )}
      <div
        className="image-grid"
        ref={box}
        tabIndex={0}
        aria-label="滚动浏览图片"
        style={{ height: Math.min(356, lines * rowHeight + 4) }}
        onScroll={(e) => setTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          const step = (
            {
              ArrowRight: 1,
              ArrowLeft: -1,
              ArrowDown: columns,
              ArrowUp: -columns,
            } as Record<string, number>
          )[e.key];
          if (step) {
            e.preventDefault();
            go(current < 0 ? first * columns : current + step);
          }
        }}
      >
        <div style={{ height: lines * rowHeight, position: "relative" }}>
          <div
            className="gallery-window"
            style={{
              top: Math.floor(from / columns) * rowHeight,
              gridAutoRows: rowHeight - 12,
              ["--thumb-height" as string]: rowHeight - 70 + "px",
              gridTemplateColumns: "repeat(" + columns + ",minmax(0,1fr))",
            }}
          >
            {indices.map((index) => {
              const row = at(index);
              if (!row) return <div className="tile-placeholder" key={index} />;
              const single = batch.previews[row.sample_id];
              return (
                <ImageTile
                  key={index}
                  image={row}
                  url={thumbs.get(row)}
                  selected={selected?.sample_id === row.sample_id}
                  record={
                    row.status === "pending" ? single?.task?.results?.[0] : row
                  }
                  pending={waiting(row, batch, running)}
                  error={single?.error}
                  onClick={() => select(row)}
                />
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
}
