import { Film } from "lucide-react";
import { pickFiles } from "../api";
import { timecode, type Sampling, type VideoInfo } from "../types";

export default function VideoInput({
  path,
  setPath,
  options,
  setOptions,
  info,
  count,
  remote,
  upload,
  onError,
}: {
  path: string;
  setPath: (path: string) => void;
  options: Sampling;
  setOptions: (options: Sampling) => void;
  info?: VideoInfo;
  count?: number;
  remote: boolean;
  upload: boolean;
  onError: (e: unknown) => void;
}) {
  async function choose() {
    const [file] = await pickFiles({
      extensions: ["mp4", "mov", "avi", "mkv", "webm", "m4v"],
    });
    if (file) {
      setPath(file);
      setOptions({ ...options, start: 0, end: undefined });
    }
  }
  return (
    <>
      {remote ? (
        <label className="field">
          <span>远端视频路径</span>
          <input
            value={path}
            placeholder="/data/demo.mp4"
            onChange={(e) => setPath(e.target.value)}
          />
        </label>
      ) : (
        <button
          className="upload-zone"
          title={path}
          onClick={() => choose().catch(onError)}
        >
          <div>
            <Film size={21} />
          </div>
          <strong>{path ? path.split(/[\\/]/).pop() : "选择视频文件"}</strong>
          <span>MP4、MOV、AVI、MKV、WEBM、M4V</span>
        </button>
      )}
      {upload && (
        <p className="config-note">
          首次推理时将视频上传到所选节点，后续复用该文件。
        </p>
      )}
      {info && (
        <div className="video-info">
          <strong>
            {timecode(info.duration_us / 1000)} · {info.width} × {info.height}
          </strong>
          <span>
            {info.fps.toFixed(2)} FPS · 共 {info.total} 帧
          </span>
          <b>已选 {count} 帧</b>
        </div>
      )}
      <label className="field">
        <span>抽帧方式</span>
        <select
          value={options.method}
          onChange={(e) =>
            setOptions({
              ...options,
              method: e.target.value as Sampling["method"],
              value: (
                { fps: 1, stride: 10, uniform: 100, all: 1 } as Record<
                  string,
                  number
                >
              )[e.target.value],
            })
          }
        >
          <option value="fps">每秒抽取</option>
          <option value="stride">间隔抽帧</option>
          <option value="uniform">均匀抽取</option>
          <option value="all">全部帧</option>
        </select>
      </label>
      {options.method !== "all" && (
        <label className="field">
          <span>
            {options.method === "fps"
              ? "每秒帧数"
              : options.method === "uniform"
                ? "抽取总帧数"
                : "每 N 帧取一帧"}
          </span>
          <input
            type="number"
            min={1}
            value={options.value || ""}
            onChange={(e) =>
              setOptions({ ...options, value: Number(e.target.value) })
            }
          />
        </label>
      )}
      <div className="two-fields">
        <label className="field">
          <span>开始时间（秒）</span>
          <input
            type="number"
            step="0.1"
            min={0}
            value={options.start}
            onChange={(e) =>
              setOptions({ ...options, start: Number(e.target.value) })
            }
          />
        </label>
        <label className="field">
          <span>结束时间（秒）</span>
          <input
            type="number"
            step="0.1"
            min={0}
            placeholder="视频末尾"
            value={options.end ?? ""}
            onChange={(e) =>
              setOptions({
                ...options,
                end: e.target.value ? Number(e.target.value) : undefined,
              })
            }
          />
        </label>
      </div>
      <p className="config-note">
        历史预览需要原视频。开始测试会复用当前配置下已完成的单帧结果。
      </p>
    </>
  );
}
