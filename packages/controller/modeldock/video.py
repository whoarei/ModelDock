"""Video indexing, bounded frame decoding and the node-local thumbnail cache."""

import base64
import hashlib
import json
import shutil
import sqlite3
import subprocess
import time
from bisect import bisect_left
from contextlib import closing
from pathlib import Path

from . import store

SUFFIXES = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}
CACHE_LIMIT = 512 * 1024**2
MAX_FRAMES = 250_000


def tool(name):
    path = shutil.which(name)
    if not path:
        raise ValueError("视频功能需要在此节点安装 FFmpeg 和 FFprobe 并加入 PATH")
    return path


def source(paths):
    if len(paths) != 1:
        raise ValueError("请选择一个视频文件")
    path = Path(paths[0]).resolve()
    if path.suffix.lower() not in SUFFIXES or not path.is_file():
        raise ValueError("视频不存在或格式不支持，请检查原视频路径")
    return path


def signature(path):
    stat = path.stat()
    return [stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns]


def probe(path):
    # Inspect packet presentation times instead of decoding all video frames.
    tool("ffmpeg")
    stamp = signature(path)
    key = hashlib.sha256(str(path).encode()).hexdigest()
    folder = store.root() / "video-index"
    folder.mkdir(parents=True, exist_ok=True)
    index = folder / (key + ".json")
    if index.exists():
        data = json.loads(index.read_text(encoding="utf-8"))
        if data["stamp"] == stamp:
            return data
    process = store.run_process(
        [
            tool("ffprobe"),
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-select_streams",
            "V:0",
            "-show_entries",
            "stream=width,height,start_time,duration,avg_frame_rate:packet=pts_time,flags:format=duration,start_time",
            "-of",
            "compact=p=1:nk=0",
            str(path),
        ],
        capture_output=True,
        timeout=150,
    )
    if process.returncode:
        raise ValueError("视频无法解析，请检查文件和编码")
    stream, container, pts = {}, {}, []
    for line in process.stdout.decode("utf-8", "replace").splitlines():
        kind, *fields = line.split("|")
        values = dict(part.split("=", 1) for part in fields if "=" in part)
        if kind == "stream":
            stream = values
        elif kind == "format":
            container = values
        elif kind == "packet" and "D" not in values.get("flags", ""):
            if values.get("pts_time", "N/A") == "N/A":
                raise ValueError("视频缺少帧时间戳，请转码后再导入")
            pts.append(round(float(values["pts_time"]) * 1e6))
    if not pts or not stream:
        raise ValueError("未找到可解码的视频流")
    pts.sort()
    if len(set(pts)) != len(pts):
        raise ValueError("视频帧时间戳重复，请转码后再导入")
    start = container.get("start_time", "N/A")
    origin = pts[0] if start == "N/A" else round(float(start) * 1e6)
    times = [p - origin for p in pts if p >= origin]
    if not times:
        raise ValueError("没有有效的视频帧")
    rate = stream.get("avg_frame_rate", "0/1").split("/")
    fps = float(rate[0]) / (float(rate[-1]) or 1)
    duration = stream.get("duration", "N/A")
    if duration == "N/A":
        duration = container.get("duration", "N/A")
    end = round(float(duration) * 1e6) if duration != "N/A" else 0
    if end <= times[-1]:
        end = times[-1] + round(1e6 / (fps or 25))
    data = dict(
        stamp=stamp,
        name=path.name,
        width=int(stream["width"]),
        height=int(stream["height"]),
        duration_us=end,
        fps=fps,
        total=len(times),
        times=times,
        sha256=store.digest(path),
    )
    if signature(path) != stamp:
        raise ValueError("索引期间视频发生变化，请重新导入")
    store.write_json(index, data)
    return data


def plan(path, options):
    meta = probe(path)
    times = meta.pop("times")
    if options.get("sha256") and options["sha256"] != meta["sha256"]:
        raise ValueError("原视频发生变化，请重新导入")
    start = round(float(options.get("start", 0)) * 1e6)
    end = (
        round(float(options["end"]) * 1e6)
        if options.get("end") is not None
        else meta["duration_us"]
    )
    if not 0 <= start < end <= meta["duration_us"]:
        raise ValueError("请选择有效的起止时间（秒）")
    lo, hi = bisect_left(times, start), bisect_left(times, end)
    method = options.get("method", "fps")
    n = options.get("value", 1)
    if method != "all" and (type(n) is not int or not 1 <= n <= MAX_FRAMES):
        raise ValueError(f"抽帧参数应为 1 至 {MAX_FRAMES} 的整数")
    if method == "fps":
        chosen = []
        tick = 0
        for i in range(lo, hi):
            elapsed = (times[i] - start) * n
            if elapsed >= tick * 1_000_000:
                chosen.append(i)
                tick = elapsed // 1_000_000 + 1
    elif method == "uniform":
        count = min(n, hi - lo)
        chosen = [lo + round(j * (hi - lo - 1) / max(1, count - 1)) for j in range(count)]
    elif method in ("stride", "all"):
        chosen = range(lo, hi, n if method == "stride" else 1)
    else:
        raise ValueError("未知抽帧方式")
    if not chosen or len(chosen) > MAX_FRAMES:
        raise ValueError(f"所选范围应包含 1 至 {MAX_FRAMES} 个采样帧，请调整时间范围或间隔")
    if "sample" in options:
        chosen = [chosen[position(options["sample"], len(chosen))]]
    return dict(meta, options=options, frames=[[i, times[i]] for i in chosen])


def position(value, count):
    if (
        not isinstance(value, str)
        or len(value) != 6
        or not value.isdecimal()
        or int(value) >= count
    ):
        raise ValueError("视频帧标识无效")
    return int(value)


def describe(video, index):
    number, us = video["frames"][index]
    return dict(
        filename=f"frame-{number:06d}.png",
        video_file=video["name"],
        frame_index=number,
        timestamp_ms=us / 1000,
    )


def verify(path, video):
    if not path.is_file():
        raise ValueError("原视频不存在，请恢复原文件后预览")
    if signature(path) != video["stamp"] and store.digest(path) != video["sha256"]:
        raise ValueError("原视频已变化，无法还原该次预览")


def read_png(stream):
    header = stream.read(8)
    if header != b"\x89PNG\r\n\x1a\n":
        raise ValueError("视频帧解码失败")
    data = bytearray(header)
    while True:
        chunk = stream.read(8)
        size = int.from_bytes(chunk[:4], "big") + 4
        if len(chunk) != 8 or len(data) + size > 256 * 1024**2:
            raise ValueError("视频帧过大或数据不完整")
        data.extend(chunk)
        data.extend(stream.read(size))
        if chunk[4:] == b"IEND":
            return data


def decode(path, frames, edge=0):
    """Seek once per nearby group. Pipe back one PNG at a time, with backpressure."""
    first = 0
    while first < len(frames):
        last = first + 1
        while (
            last < len(frames)
            and last - first < 256
            and frames[last][1] - frames[last - 1][1] <= 3_000_000
        ):
            last += 1
        group = frames[first:last]
        base, us = group[0]
        # A key packet can precede B-frames with earlier presentation times.
        # Seek with preroll, then trim by presentation time before counting frames.
        seek_us = max(0, us - 2_000_000)
        filters = [f"trim=start={(us-seek_us)/1e6:.6f}"]
        if group[-1][0] - base + 1 != len(group):
            filters.append("select='" + "+".join(f"eq(n,{n - base})" for n, _ in group) + "'")
        if edge:
            filters.append(
                f"scale='min({edge},iw)':'min({edge},ih)':force_original_aspect_ratio=decrease"
            )
        cmd = [
            tool("ffmpeg"),
            "-nostdin",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-ss",
            f"{seek_us / 1e6:.6f}",
            "-i",
            str(path),
            "-map",
            "0:V:0",
            "-an",
            "-sn",
            "-threads",
            "1",
            "-fps_mode",
            "passthrough",
        ]
        if filters:
            cmd.extend(["-vf", ",".join(filters)])
        cmd.extend(
            [
                "-frames:v",
                str(len(group)),
                "-pix_fmt",
                "rgb24",
                "-c:v",
                "png",
                "-compression_level",
                "2" if edge else "0",
                "-f",
                "image2pipe",
                "pipe:1",
            ]
        )
        with subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ) as proc:
            try:
                for _ in group:
                    yield read_png(proc.stdout)
            finally:
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
        first = last


def as_url(data):
    return "data:image/png;base64," + base64.b64encode(data).decode()


def preview(path, video, sample):
    verify(path, video)
    frame = video["frames"][position(sample, len(video["frames"]))]
    with closing(decode(path, [frame], 2048)) as stream:
        return dict(url=as_url(next(stream)))


def thumbnails(path, video, samples):
    verify(path, video)
    if not 1 <= len(samples) <= 50:
        raise ValueError("每次可读取 1 至 50 张缩略图")
    frames = [video["frames"][position(s, len(video["frames"]))] for s in samples]
    sha = video["sha256"]
    found = {}
    with closing(sqlite3.connect(store.root() / "video-thumbs.sqlite", timeout=20)) as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS thumbs(sha TEXT, pts INTEGER, used INTEGER, png BLOB, PRIMARY KEY(sha,pts))"
        )
        db.execute("CREATE INDEX IF NOT EXISTS recent ON thumbs(used)")
        with db:
            for _, pts in frames:
                row = db.execute(
                    "SELECT png FROM thumbs WHERE sha=? AND pts=?", (sha, pts)
                ).fetchone()
                if row:
                    found[pts] = row[0]
                    db.execute(
                        "UPDATE thumbs SET used=? WHERE sha=? AND pts=?", (time.time_ns(), sha, pts)
                    )
        missing = sorted({(n, pts) for n, pts in frames if pts not in found})
        if missing:
            for (_, pts), data in zip(missing, decode(path, missing, 256), strict=True):
                found[pts] = data
            with db:
                db.executemany(
                    "INSERT OR REPLACE INTO thumbs VALUES(?,?,?,?)",
                    [(sha, t, time.time_ns(), found[t]) for _, t in missing],
                )
                size = db.execute("SELECT SUM(length(png)) FROM thumbs").fetchone()[0]
                while size > CACHE_LIMIT:
                    rows = db.execute(
                        "SELECT rowid,length(png) FROM thumbs ORDER BY used LIMIT 32"
                    ).fetchall()
                    db.executemany("DELETE FROM thumbs WHERE rowid=?", [(key,) for key, _ in rows])
                    size -= sum(length for _, length in rows)
    return [as_url(found[t]) for _, t in frames]


def worker_frames(config, directory):
    video = config["video"]
    path = Path(config["paths"][0])
    temporary = directory / "video-frame.png"
    reuse = config.get("reuse", {})
    frames = [f for i, f in enumerate(video["frames"]) if str(i) not in reuse]
    with closing(decode(path, frames)) as stream:
        try:
            for i in range(config["iterations"]):
                fields = describe(video, i)
                if str(i) in reuse:
                    yield None, fields, reuse[str(i)]
                    continue
                started = time.perf_counter()
                data = next(stream)
                temporary.write_bytes(data)
                fields["video_decode_ms"] = (time.perf_counter() - started) * 1000
                yield (
                    dict(path=str(temporary), sha256=hashlib.sha256(data).hexdigest()),
                    fields,
                    None,
                )
                temporary.unlink(missing_ok=True)
        finally:
            temporary.unlink(missing_ok=True)
            verify(path, video)


def reusable(config, requested):
    """Accept only successful previews of the same source, frame and execution settings."""
    from .results import rows

    matches = {}
    for sample, ident in requested.items():
        index = position(sample, config["iterations"])
        job = store.job(ident)
        if job["state"] != "SUCCEEDED" or not job.get("video") or job["mode"] != "single":
            continue
        folder = store.root() / "jobs" / job["id"]
        original = json.loads((folder / "task.json").read_text(encoding="utf-8"))
        if (
            original["video"]["frames"] != [config["video"]["frames"][index]]
            or any(
                original[k] != config[k]
                for k in ("inputs", "instance", "parameters", "threads", "model_configuration")
            )
            or original["installation"]["fingerprint"] != config["installation"]["fingerprint"]
            or original["plugin"]["digest"] != config["plugin"]["digest"]
        ):
            continue
        row = next(rows(folder), None)
        if row and row["status"] == "succeeded" and not row["prediction"].get("artifacts"):
            matches[str(index)] = dict(
                task_id=ident, prediction=dict(row["prediction"], sample_id=sample)
            )
    return matches
