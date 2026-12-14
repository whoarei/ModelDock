import { ImageOff, Loader2 } from "lucide-react";
import { timecode, type Result } from "../types";
import type { BatchImage } from "../hooks/useBatchImages";
import { number } from "../charts";

export function ImageTile({
  image,
  url,
  record,
  selected,
  pending,
  error,
  onClick,
}: {
  image: BatchImage;
  url?: string | null;
  record?: Result;
  selected: boolean;
  pending: string;
  error?: string;
  onClick: () => void;
}) {
  const caption =
    image.timestamp_ms == null ? image.filename : timecode(image.timestamp_ms);
  const prediction = record?.prediction;
  const failed = !!error || record?.status === "failed";
  const label = failed
    ? "推理失败"
    : prediction
      ? (prediction.top_k?.[0]?.label ??
        (prediction.detections?.length || 0) + " 个目标")
      : pending || "未推理";
  return (
    <button
      className="image-tile"
      aria-label={caption + "，" + label}
      aria-pressed={selected}
      title={
        error ||
        record?.error?.message ||
        (image.frame_index != null
          ? image.video_file + " · 帧 " + image.frame_index + " · " + caption
          : image.path || image.filename)
      }
      onClick={onClick}
    >
      <span className="tile-thumbnail">
        {url ? (
          <img src={url} alt={image.filename} />
        ) : url === undefined ? (
          <Loader2 className="spin" size={18} />
        ) : (
          <ImageOff size={22} />
        )}
        {pending && <Loader2 className="tile-busy spin" size={18} />}
      </span>
      <strong>{caption}</strong>
      <span
        className={
          "tile-caption" +
          (failed ? " danger-text" : prediction ? " predicted" : "")
        }
      >
        <span>{label}</span>
        {record?.reused_from && <small>已复用</small>}
        {record?.timings_ms.sample_total_ms != null && (
          <small>{number(record.timings_ms.sample_total_ms)} ms</small>
        )}
      </span>
    </button>
  );
}
