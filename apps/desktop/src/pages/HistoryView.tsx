import { number } from "../charts";
import { retryTask } from "../services/tasks";
import { History, ArrowRight, ChevronRight } from "lucide-react";
import { Empty, Badge } from "../components/Status";
import type { Node, Task } from "../types";
import { terminal } from "../types";
interface Props {
  nodeId: string;
  busy: string;
  perform: (name: string, action: () => Promise<unknown>) => Promise<void>;
  tasks: Task[];
  activeNode?: Node;
  compareIds: string[];
  setCompareIds: (ids: string[]) => void;
  setPage: (page: "workbench") => void;
  inspect: (task: Task) => void;
}
export default function HistoryView({
  nodeId,
  busy,
  perform,
  tasks,
  activeNode,
  compareIds,
  setCompareIds,
  setPage,
  inspect,
}: Props) {
  const date = (value: number) =>
    new Intl.DateTimeFormat("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "Asia/Shanghai",
    }).format(value * 1000);

  return (
    <section className="panel">
      <div className="panel-title">
        <h3>测试记录</h3>
        <span>最近 100 次 · {activeNode?.name}</span>
      </div>
      {tasks.length ? (
        <div className="table-scroll">
          <table className="history-table">
            <thead>
              <tr>
                <th></th>
                <th>模型 / 任务</th>
                <th>模式</th>
                <th>样本</th>
                <th>平均耗时</th>
                <th>状态</th>
                <th>创建时间</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((task) => (
                <tr key={task.id}>
                  <td>
                    <input
                      aria-label={
                        "对比 " + task.model_name + " " + task.id.slice(0, 6)
                      }
                      type="checkbox"
                      disabled={!terminal.has(task.state)}
                      checked={compareIds.includes(task.id)}
                      onChange={(e) =>
                        setCompareIds(
                          e.target.checked
                            ? [...compareIds.slice(-2), task.id]
                            : compareIds.filter((id) => id !== task.id),
                        )
                      }
                    />
                  </td>
                  <td>
                    <strong>{task.model_name}</strong>
                    <small className="row-subtitle mono">
                      {task.id.slice(0, 10)}
                    </small>
                  </td>
                  <td>
                    {task.video
                      ? task.mode === "single"
                        ? "视频单帧"
                        : "视频批量"
                      : task.mode === "benchmark"
                        ? "性能"
                        : task.mode === "single"
                          ? "单图"
                          : "批量"}
                  </td>
                  <td>
                    {task.completed} / {task.total}
                  </td>
                  <td className="mono">
                    {number(task.metrics?.stages.sample_total_ms?.mean)} ms
                  </td>
                  <td>
                    <Badge state={task.state} />
                  </td>
                  <td>{date(task.created_at)}</td>
                  <td>
                    <button
                      className="text-button"
                      onClick={() => inspect(task)}
                    >
                      查看
                      <ChevronRight size={14} />
                    </button>
                    {terminal.has(task.state) && (
                      <button
                        className="text-button retry-button"
                        disabled={!!busy}
                        onClick={() =>
                          perform("按配置重测", async () => {
                            const value = await retryTask(nodeId, task.id);
                            inspect(value);
                          })
                        }
                      >
                        重测
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty
          icon={History}
          title="还没有测试记录"
          description="完成一次测试后，配置、样本结果和性能统计会保存在这里。"
          action={
            <button className="button" onClick={() => setPage("workbench")}>
              前往工作台
              <ArrowRight size={15} />
            </button>
          }
        />
      )}
    </section>
  );
}
