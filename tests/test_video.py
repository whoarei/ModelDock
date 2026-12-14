import base64
import csv
import io
import json
import shutil
import sqlite3

import pytest
from conftest import finish, wait_for
from modeldock import store, video
from modeldock.cli import api
from PIL import Image

pytestmark = pytest.mark.skipif(
    not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="FFmpeg tools required"
)


@pytest.fixture
def clip(tmp_path):
    path = tmp_path / "测试 video.mp4"
    store.run_process(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x180:rate=10:duration=6",
            "-c:v",
            "mpeg4",
            "-bf",
            "2",
            str(path),
        ],
        check=True,
    )
    return path


def test_index_sampling_and_cache(clip, tmp_path, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    args = dict(paths=[str(clip)], video={})
    info = api("video_info", args)
    assert info["total"] == 60
    assert info["frames"] == [[i * 10, i * 1000000] for i in range(6)]
    assert video.plan(clip, dict(method="stride", value=4, start=1, end=2))["frames"] == [
        [10, 1000000],
        [14, 1400000],
        [18, 1800000],
    ]
    assert video.plan(clip, dict(method="uniform", value=2))["frames"] == [[0, 0], [59, 5900000]]
    full = video.plan(clip, dict(method="all"))["frames"]
    assert len(full) == 60
    for bad in (
        dict(method="stride", value=0),
        dict(start=7),
        dict(end=0),
        dict(sample="000006"),
        dict(sha256="bad"),
    ):
        with pytest.raises(ValueError):
            video.plan(clip, bad)
    # Random access and grouped extraction must return the very same frame.
    sequential = list(video.decode(clip, full))
    sparse = list(video.decode(clip, [full[i] for i in [7, 13, 47, 59]]))
    assert sparse == [sequential[i] for i in [7, 13, 47, 59]]
    thumb_request = dict(args, sample_ids=["000004", "000002"])
    urls = api("video_thumbnails", thumb_request)
    assert urls[0] != urls[1]
    assert Image.open(io.BytesIO(base64.b64decode(urls[0].split(",")[1]))).size == (256, 144)
    with monkeypatch.context() as patch:
        patch.setattr(video, "decode", lambda *args: pytest.fail("cache miss"))
        assert api("video_thumbnails", thumb_request) == urls
    monkeypatch.setattr(video, "CACHE_LIMIT", 32000)
    api("video_thumbnails", dict(args, sample_ids=["000005"]))
    with sqlite3.connect(tmp_path / "video-thumbs.sqlite") as db:
        assert db.execute("select coalesce(sum(length(png)),0) from thumbs").fetchone()[0] <= 32000
    assert not list(tmp_path.rglob("*.png"))


def test_video_inference_reuse_history_export(classifier, clip):
    args = dict(
        paths=[str(clip)],
        mode="batch",
        model_instance_id=classifier["id"],
        video=dict(method="fps", value=1),
    )
    single = finish(
        api("start_task", dict(args, mode="single", video=dict(args["video"], sample="000002")))[
            "id"
        ]
    )
    assert single["state"] == "SUCCEEDED"
    assert single["results"][0]["frame_index"] == 20
    job = api("start_task", dict(args, reuse={"000002": single["id"], "000003": single["id"]}))
    ident = job["id"]
    d = api("task_detail", dict(task_id=ident, limit=2, offset=3, include_pending=True))
    assert d["matched"] == 6 and d["results"][1]["frame_index"] == 40
    d = finish(ident)
    assert d["state"] == "SUCCEEDED", d.get("logs")
    assert d["report"]["reused_frames"] == 1
    assert [r["timestamp_ms"] for r in d["results"]] == [0, 1000, 2000, 3000, 4000, 5000]
    assert d["results"][2]["prediction"]["sample_id"] == "000002"
    assert d["results"][2]["reused_from"] == single["id"]
    assert "reused_from" not in d["results"][3]
    assert d["results"][3]["video_decode_ms"] > 0
    assert api("video_time", dict(task_id=ident, timestamp_ms=2100)) == 3
    for t in (single, job):
        folder = store.root() / "jobs" / t["id"]
        assert not (folder / "video-frame.png").exists()
        assert not list((folder / "previews").glob("*"))
    request = dict(task_id=ident, sample_id="000002")
    assert (
        api("preview", request)["url"]
        == api("preview", dict(task_id=single["id"], sample_id="000000"))["url"]
    )
    assert api("thumbnails", dict(task_id=ident, sample_ids=["000004"]))[0].startswith(
        "data:image/png"
    )
    csv_text = api("export", dict(task_id=ident, format="csv"))["content"]
    rows = list(csv.DictReader(io.StringIO(csv_text.lstrip("\ufeff"))))
    assert rows[2]["frame_index"] == "20" and rows[2]["video_file"] == clip.name
    data = json.loads(api("export", dict(task_id=ident))["content"])
    assert data["results"][2]["timestamp_ms"] == 2000
    retry = finish(api("retry_task", request)["id"])
    assert retry["state"] == "SUCCEEDED" and retry["results"][0]["frame_index"] == 20
    clip.write_bytes(b"changed")
    with pytest.raises(ValueError, match="变化"):
        api("preview", request)
    clip.unlink()
    with pytest.raises(ValueError, match="不存在"):
        api("preview", request)
    assert api("task_detail", dict(task_id=ident, limit=1))["matched"] == 6


def test_video_cancellation_removes_frame(detector, clip):
    job = api(
        "start_task",
        dict(
            paths=[str(clip)],
            mode="batch",
            model_instance_id=detector["id"],
            video={"method": "all"},
        ),
    )
    ident = job["id"]
    wait_for(lambda: store.job(ident), lambda j: j["completed"] > 0)
    api("cancel_task", dict(task_id=ident))
    result = finish(ident)
    assert result["state"] == "CANCELLED"
    assert result["results"][0]["prediction"]["task"] == "detection"
    assert not (store.root() / "jobs" / ident / "video-frame.png").exists()
