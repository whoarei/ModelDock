"""Bounded detail queries, streaming report exports and optional evaluation."""

import base64
import csv
import io
import json
import os
import re
from pathlib import Path

from . import store

CHUNK = 3 * 1024**2


def annotations(path, files, instance, mode):
    if instance["task"] != "classification" or mode != "batch" or not instance.get("labels"):
        raise ValueError("标注评估需要批量分类任务和已绑定类别文件的模型")
    names = [Path(p).name for p in files]
    if len(set(names)) != len(names):
        raise ValueError("标注评估要求输入图片文件名唯一")
    labels = {}
    with Path(path).open("r", encoding="utf-8-sig", newline="") as stream:
        rows = csv.reader(stream, strict=True)
        if next(rows, None) != ["filename", "class_id"]:
            raise ValueError("标注 CSV 表头应为 filename,class_id")
        for line in rows:
            if len(line) != 2 or not line[0] or line[0] in labels or not line[1].isdecimal():
                raise ValueError("标注 CSV 格式错误或包含重复文件名")
            if int(line[1]) >= len(instance["labels"]) or len(labels) >= len(names):
                raise ValueError("标注类别编号超出范围或包含额外图片")
            labels[line[0]] = int(line[1])
    if set(labels) != set(names):
        raise ValueError("标注 CSV 必须逐一匹配全部输入图片文件名")
    return labels


def rows(directory):
    path = directory / "results.jsonl"
    if path.exists():
        with path.open("rb") as stream:
            for line in stream:
                try:
                    yield json.loads(line)
                except (ValueError, UnicodeError):
                    if line.endswith(b"\n"):
                        raise ValueError("样本结果文件损坏，无法完整读取") from None
                    # A killed worker may leave a partial last record.
                    break


def summarize(directory, report):
    """Build a seek index once, outside the measured interval."""
    config = json.loads((directory / "task.json").read_text(encoding="utf-8"))
    truth = config.get("ground_truth")
    hit1 = hitk = evaluated = 0
    k = None
    index = []
    path = directory / "results.jsonl"
    if path.exists():
        with path.open("rb") as stream:
            while True:
                offset = stream.tell()
                line = stream.readline()
                if not line:
                    break
                row = json.loads(line)
                index.append([offset, row["status"], row["timings_ms"].get("sample_total_ms")])
                if truth and row["status"] == "succeeded":
                    ids = [v["class_id"] for v in row["prediction"]["top_k"]]
                    if k is not None and k != len(ids):
                        raise ValueError("分类结果的 Top-K 数量不一致，无法评估")
                    k = len(ids)
                    expected = truth[row["filename"]]
                    hit1 += expected == ids[0]
                    hitk += expected in ids
                    evaluated += 1
    store.write_json(directory / "index.json", index)
    if truth:
        report["evaluation"] = dict(
            schema="classification-evaluation/1",
            total=len(truth),
            evaluated=evaluated,
            excluded=len(truth) - evaluated,
            k=k,
            top1=hit1 / evaluated if evaluated else None,
            top_k=hitk / evaluated if evaluated else None,
            annotations_sha256=config["annotations_sha256"],
        )


def details(ident, *, limit=None, offset=0, search="", status="all", include_pending=False):
    value = store.job(ident)
    if limit is not None and (type(limit) is not int or not 0 <= limit <= 100):
        raise ValueError("分页大小应为 0–100")
    if type(offset) is not int or offset < 0 or status not in ("all", "failed", "succeeded"):
        raise ValueError("分页或筛选条件无效")
    directory = store.root() / "jobs" / ident
    records = []
    match_count = 0
    processed = 0
    timings = []
    index = directory / "index.json"
    if limit != 0 and limit is not None and index.is_file() and not search:
        summary = json.loads(index.read_text(encoding="utf-8"))
        timings = [ms for _, _, ms in summary if ms is not None]
        processed = len(summary)
        positions = [pos for pos, st, _ in summary if status in ("all", st)]
        match_count = len(positions)
        if positions:
            with (directory / "results.jsonl").open("rb") as stream:
                for pos in positions[offset : offset + limit]:
                    stream.seek(pos)
                    records.append(json.loads(stream.readline()))
    elif limit != 0:
        for row in rows(directory):
            processed += 1
            ms = row.get("timings_ms", {}).get("sample_total_ms")
            if ms is not None:
                timings.append(ms)
            if status not in ("all", row["status"]):
                continue
            if (
                search
                and search.casefold()
                not in (
                    row["filename"] + " " + json.dumps(row["prediction"], ensure_ascii=False)
                ).casefold()
            ):
                continue
            if match_count >= offset and (limit is None or len(records) < limit):
                records.append(row)
            match_count += 1
            if (
                limit is not None
                and len(records) == limit
                and not search
                and status == "all"
                and value["state"] not in store.TERMINAL
            ):
                # A running job has no final seek index yet. Do not scan the
                # remaining predictions every time the visible page refreshes.
                match_count = max(match_count, value.get("completed", 0))
                break
    # Workers append one record per input in order. Keep the remaining slots
    # visible only in the workbench, never in metrics, exports or stored rows.
    if (
        include_pending
        and limit
        and status == "all"
        and value.get("mode") == "batch"
        and processed < value["total"]
    ):
        if not search:
            match_count = value["total"]
        config = directory / "task.json"
        if (search or len(records) < limit) and config.is_file():
            from .video import describe

            manifest = json.loads(config.read_text(encoding="utf-8"))
            video = manifest.get("video")
            paths = manifest["paths"]

            def fields(i):
                return describe(video, i) if video else dict(filename=Path(paths[i]).name)

            indices = range(processed, value["total"])
            if search:
                matches = [
                    i for i in indices if search.casefold() in fields(i)["filename"].casefold()
                ]
                start = max(0, offset - match_count)
                match_count += len(matches)
                page = matches[start : start + limit - len(records)]
            else:
                start = max(offset, processed)
                page = range(start, min(offset + limit, value["total"]))
            for index in page:
                records.append(
                    dict(
                        sample_id=f"{index:06d}",
                        **fields(index),
                        status="pending",
                        prediction=None,
                        timings_ms={},
                    )
                )
    value["results"] = records
    if limit is not None:
        value.update(matched=match_count, offset=offset, timing_series=timings)
    logfile = directory / "worker.log"
    if logfile.exists():
        with logfile.open("rb") as f:
            f.seek(max(0, logfile.stat().st_size - 12000))
            value["logs"] = f.read().decode("utf-8", errors="replace")
    report = directory / "report.json"
    if report.exists():
        try:
            value["report"] = json.loads(report.read_text(encoding="utf-8"))
            if value["state"] in ("CANCELLED", "FAILED"):
                value["report"]["complete"] = False
        except (ValueError, OSError):
            value["report_warning"] = "报告不完整，已保留可读样本"
    return value


def write_export(ident, format, output):
    summary = details(ident, limit=0)
    for key in ("results", "matched", "offset", "timing_series"):
        summary.pop(key, None)
    data = rows(store.root() / "jobs" / ident)
    if format == "json":
        output.write(json.dumps(summary, ensure_ascii=False)[:-1] + ',"results":[')
        for index, row in enumerate(data):
            if index:
                output.write(",")
            json.dump(row, output, ensure_ascii=False, allow_nan=False)
        output.write("]}")
    elif format == "csv":
        output.write("\ufeff")
        writer = csv.writer(output)
        extra = (
            ["video_file", "frame_index", "timestamp_ms", "video_decode_ms", "reused_from"]
            if summary.get("video")
            else []
        )
        writer.writerow(
            [
                "sample_id",
                "filename",
                *extra,
                "status",
                "sample_total_ms",
                "inference_ms",
                "predictions",
                "error",
            ]
        )
        for row in data:
            times = row.get("timings_ms", {})
            writer.writerow(
                [
                    row["sample_id"],
                    row.get("filename"),
                    *(row.get(k) for k in extra),
                    row["status"],
                    times.get("sample_total_ms"),
                    times.get("inference_ms"),
                    json.dumps(row.get("prediction"), ensure_ascii=False),
                    (row.get("error") or {}).get("message", ""),
                ]
            )
    else:
        raise ValueError("仅支持 JSON / CSV")


def export(ident, format):
    output = io.StringIO()
    write_export(ident, format, output)
    return dict(filename="modeldock-" + ident[:8] + "." + format, content=output.getvalue())


def stage(ident, format):
    token = store.uid()
    path = store.root() / "exports" / token
    path.parent.mkdir(exist_ok=True)
    try:
        with path.open("x", encoding="utf-8", newline="") as f:
            write_export(ident, format, f)
        return dict(token=token, size=path.stat().st_size, sha256=store.digest(path))
    except Exception:
        path.unlink(missing_ok=True)
        raise


def chunk(token, offset=None):
    if not re.fullmatch("[0-9a-f]{32}", token):
        raise ValueError("导出标识无效")
    path = store.root() / "exports" / token
    if offset is None:
        path.unlink(missing_ok=True)
        return dict(ok=True)
    if type(offset) is not int or offset < 0:
        raise ValueError("无效导出位置")
    with path.open("rb") as f:
        f.seek(offset)
        return dict(data=base64.b64encode(f.read(CHUNK)).decode("ascii"))


def save(args, request):
    destination = Path(args["destination"])
    partial = destination.with_name("." + store.uid() + ".part")
    try:
        if args.get("node_id", "local") == "local":
            with partial.open("x", encoding="utf-8", newline="") as f:
                write_export(args["task_id"], args.get("format", "json"), f)
        else:
            info = request("stage_export", args)
            try:
                with partial.open("xb") as f:
                    while f.tell() < info["size"]:
                        value = request(
                            "export_chunk",
                            dict(node_id=args["node_id"], token=info["token"], offset=f.tell()),
                        )
                        block = base64.b64decode(value["data"], validate=True)
                        if not block:
                            raise ValueError("远程报告传输中断")
                        f.write(block)
                if store.digest(partial) != info["sha256"]:
                    raise ValueError("远程报告摘要不匹配")
            finally:
                request("close_export", dict(node_id=args["node_id"], token=info["token"]))
        os.replace(partial, destination)
        return dict(saved=True, path=str(destination))
    finally:
        partial.unlink(missing_ok=True)
