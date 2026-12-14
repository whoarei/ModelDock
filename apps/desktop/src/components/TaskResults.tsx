import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  FileText,
  Square,
  Loader2,
  Download,
  Image as ImageIcon,
} from "lucide-react";
import { api, exportTask } from "../api";
import { Performance, number } from "../charts";
import { Badge } from "./Status";
import { terminal, stateLabel } from "../types";
import { type useTask, pageSize } from "../hooks/useTask";
import VirtualGallery, { waiting } from "./VirtualGallery";
import { timecode } from "../types";
import type { BatchImage, useBatchImages } from "../hooks/useBatchImages";
import Viewer from "../Viewer";

interface Props {
  batch: ReturnType<typeof useBatchImages>;
  task: ReturnType<typeof useTask>;
  nodeId: string;
  perform: (name: string, action: () => Promise<unknown>) => Promise<void>;
  handleError: (error: unknown) => void;
}
export default function TaskResults({
  task,
  batch,
  nodeId,
  perform,
  handleError,
}: Props) {
  const [sampleId, setSampleId] = useState(""),
    [view, setView] = useState("preview");
  const {
    detail,
    resultSearch,
    resultFilter,
    setResultFilter,
    setResultSearch,
    offset,
    setOffset,
  } = task;
  const [pinned, setPinned] = useState<{
    row: BatchImage;
    url?: string | null;
  }>();
  const gallery = detail ? detail.mode === "batch" : batch.enabled;
  const importing = gallery && !task.taskId;
  const panel = useRef<HTMLDivElement>(null);
  const matching = useMemo(
    () =>
      importing
        ? !resultSearch && resultFilter === "all"
          ? batch.images
          : batch.images.filter((image) => {
              const result =
                batch.previews[image.sample_id]?.task?.results?.[0];
              if (resultFilter !== "all" && result?.status !== resultFilter)
                return false;
              return (
                !resultSearch ||
                (
                  image.filename +
                  " " +
                  JSON.stringify(result?.prediction ?? "")
                )
                  .toLowerCase()
                  .includes(resultSearch.toLowerCase())
              );
            })
        : [],
    [importing, batch.images, batch.previews, resultFilter, resultSearch],
  );
  const taskRows: BatchImage[] = importing ? matching : detail?.results || [];
  const count = importing
    ? matching.length
    : (detail?.matched ?? taskRows.length);
  const selected =
    taskRows.find((r) => r.sample_id === sampleId) ||
    (gallery ? pinned?.row : undefined) ||
    taskRows.find((r) => r.status === "succeeded") ||
    (importing ? undefined : taskRows.find((r) => r.status !== "pending"));
  useEffect(() => {
    if (!gallery || !detail || !selected) return;
    if (selected !== pinned?.row) {
      setPinned({ row: selected });
      setSampleId(selected.sample_id);
    } else if (
      selected.status === "pending" &&
      Number(selected.sample_id) < detail.completed
    ) {
      let live = true;
      api("task_detail", {
        task_id: detail.id,
        node_id: nodeId,
        offset: Number(selected.sample_id),
        limit: 1,
      })
        .then((t) => {
          if (live && t.results?.[0]) setPinned({ row: t.results[0] });
        })
        .catch((e) => {
          if (live) handleError(e);
        });
      return () => {
        live = false;
      };
    }
  }, [gallery, detail, selected]);
  const preview = selected && batch.previews[selected.sample_id];
  const selectedRecord =
    selected?.status === "pending"
      ? (preview?.task?.results?.[0] ?? null)
      : (selected ?? null);
  const running = detail && !terminal.has(detail.state);
  useEffect(() => {
    setSampleId("");
    setPinned(undefined);
  }, [batch.images, batch.configuration]);

  useEffect(() => {
    if (importing && batch.images.length && batch.inputNode === "local") {
      panel.current
        ?.querySelector(".image-grid")
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [batch.images, importing, batch.inputNode]);

  useEffect(() => {
    if (gallery && sampleId && view === "preview") {
      panel.current
        ?.querySelector(".viewer-panel")
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [gallery, sampleId, view]);

  return (
    <div ref={panel} className="workbench-results">
      <div className="results-topline">
        <div className="tabs">
          <button
            className={view === "preview" ? "active" : ""}
            onClick={() => setView("preview")}
          >
            效果预览
          </button>
          <button
            className={view === "performance" ? "active" : ""}
            onClick={() => setView("performance")}
          >
            性能分析
          </button>
        </div>
        {detail ? (
          <div className="task-actions">
            <Badge state={detail.state} />
            {!terminal.has(detail.state) && (
              <button
                className="button small-button"
                onClick={() =>
                  perform("停止测试", () =>
                    api("cancel_task", {
                      node_id: nodeId,
                      task_id: detail.id,
                    }),
                  )
                }
              >
                <Square size={12} />
                停止
              </button>
            )}
          </div>
        ) : (
          <span className="muted">
            {gallery ? "尚未开始批量测试" : "尚未开始测试"}
          </span>
        )}
      </div>
      {detail && !terminal.has(detail.state) && (
        <div className="task-progress">
          <div>
            <Loader2 size={15} className="spin" />
            <span>
              {detail.phase === "warmup"
                ? "预热中"
                : detail.phase === "artifacts"
                  ? "生成预览与报告"
                  : stateLabel[detail.state]}{" "}
              · {detail.completed} / {detail.total}
            </span>
            <b>
              {Math.round((detail.completed / Math.max(detail.total, 1)) * 100)}
              %
            </b>
          </div>
          <div className="progress-track">
            <i
              style={{
                width: `${(detail.completed / Math.max(detail.total, 1)) * 100}%`,
              }}
            />
          </div>
        </div>
      )}
      {view === "preview" ? (
        <Viewer
          key={(preview?.task?.id || detail?.id || "") + selected?.sample_id}
          task={preview?.task || detail}
          record={selectedRecord}
          gallery={gallery}
          thumbnail={pinned?.url}
          filename={
            selected?.timestamp_ms == null
              ? selected?.filename
              : timecode(selected.timestamp_ms)
          }
          pending={selected && waiting(selected, batch, !!running)}
          error={preview?.error}
          nodeId={nodeId}
          onError={handleError}
        />
      ) : (
        <Performance task={detail} />
      )}
      {detail?.report_warning && (
        <div className="alert warning">{detail.report_warning}</div>
      )}
      {detail?.error && (
        <div className="alert error">
          <AlertCircle size={16} />
          {detail.error}
        </div>
      )}
      <section className="panel result-table-panel">
        <div className="panel-title">
          <div className="title-with-icon">
            {gallery ? <ImageIcon size={17} /> : <FileText size={17} />}
            <h3>{gallery ? "图片列表" : "样本结果"}</h3>
            <span className="count-pill">{count}</span>
          </div>
          <div className="export-actions">
            <button
              disabled={!detail?.completed}
              onClick={() =>
                detail &&
                exportTask(detail.id, nodeId, "csv").catch(handleError)
              }
            >
              <Download size={14} />
              CSV
            </button>
            <button
              disabled={!detail}
              onClick={() =>
                detail &&
                exportTask(detail.id, nodeId, "json").catch(handleError)
              }
            >
              JSON
            </button>
          </div>
        </div>
        <div className="table-toolbar">
          <div className="search-field">
            <input
              aria-label={gallery ? "搜索图片" : "搜索样本"}
              placeholder="搜索文件或预测类别…"
              value={resultSearch}
              onChange={(e) => setResultSearch(e.target.value)}
            />
          </div>
          <select
            aria-label="结果状态"
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value)}
          >
            <option value="all">全部状态</option>
            <option value="succeeded">成功</option>
            <option value="failed">失败</option>
          </select>
        </div>
        {!gallery && count > pageSize && (
          <div className="result-pages">
            <button
              className="button small-button"
              disabled={!offset}
              onClick={() => {
                setOffset(Math.max(0, offset - pageSize));
                setSampleId("");
              }}
            >
              上一页
            </button>
            <span>
              {offset + 1}–{Math.min(offset + pageSize, count)} / {count}
            </span>
            <button
              className="button small-button"
              disabled={offset + pageSize >= count}
              onClick={() => {
                setOffset(offset + pageSize);
                setSampleId("");
              }}
            >
              下一页
            </button>
          </div>
        )}
        {gallery && count > 0 ? (
          <VirtualGallery
            task={task}
            batch={batch}
            rows={taskRows}
            count={count}
            selected={selected}
            onSelect={(row, url) => {
              setSampleId(row.sample_id);
              setPinned({ row, url });
              setView("preview");
            }}
          />
        ) : taskRows.length ? (
          <div className="table-scroll samples-scroll">
            <table>
              <thead>
                <tr>
                  <th>文件名称</th>
                  <th>预测结果</th>
                  <th>处理耗时</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {taskRows.map((row) => (
                  <tr
                    key={row.sample_id}
                    className={
                      selectedRecord?.sample_id === row.sample_id
                        ? "selected-row"
                        : ""
                    }
                    onClick={() => {
                      setSampleId(row.sample_id);
                      setView("preview");
                    }}
                  >
                    <td>
                      <div className="file-cell">
                        <ImageIcon size={15} />
                        <span>{row.filename}</span>
                        <small>#{Number(row.sample_id) + 1}</small>
                      </div>
                    </td>
                    <td>
                      {row.prediction ? (
                        row.prediction.top_k
                          ?.slice(0, 1)
                          .map((i) => i.label)
                          .join("") ||
                        `${row.prediction.detections?.length || 0} 个目标`
                      ) : (
                        <span
                          className="danger-text"
                          title={row.error?.message}
                        >
                          处理失败
                        </span>
                      )}
                    </td>
                    <td className="mono">
                      {number(row.timings_ms.sample_total_ms)} <small>ms</small>
                    </td>
                    <td>
                      <span
                        className={
                          "result-status " +
                          (row.status === "succeeded" ? "" : "failed")
                        }
                      >
                        <i />
                        {row.status === "succeeded" ? "成功" : "失败"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-empty">
            <ImageIcon size={23} />
            <span>
              {gallery
                ? batch.error ||
                  (batch.loading || (task.taskId && !detail)
                    ? "正在读取图片…"
                    : resultSearch || resultFilter !== "all"
                      ? "没有符合筛选条件的图片"
                      : batch.configuration.video
                        ? "选择视频后，在这里浏览采样帧"
                        : "选择图片或目录后，缩略图将显示在这里")
                : running
                  ? "正在执行测试，完成后汇总样本结果"
                  : resultSearch || resultFilter !== "all"
                    ? "没有符合筛选条件的结果"
                    : "运行测试后，样本结果将显示在这里"}
            </span>
          </div>
        )}
      </section>
      {detail?.logs && (
        <details className="panel task-logs">
          <summary>查看运行日志</summary>
          <pre>{detail.logs}</pre>
        </details>
      )}
    </div>
  );
}
