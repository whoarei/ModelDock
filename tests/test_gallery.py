import base64
import io
import json
import shutil

import pytest
from PIL import Image
from conftest import finish
from modeldock import store, thumbnails
from modeldock.cli import api


def test_input_gallery_order_size_and_broken_images(fixtures, tmp_path):
    folder = tmp_path / "图片"
    folder.mkdir()
    shutil.copy(fixtures / "red.png", folder / "first.PNG")
    shutil.copy(fixtures / "broken.jpg", folder / "bad.jpg")
    (folder / "nested").mkdir()
    shutil.copy(fixtures / "blue.png", folder / "nested" / "first.PNG")
    (folder / "ignored.txt").touch()
    images = api("list_images", dict(paths=[str(folder / "first.PNG"), str(folder)]))
    assert [item["filename"] for item in images] == ["first.PNG", "bad.jpg", "first.PNG"]
    paths = [item["path"] for item in images]
    urls = api("thumbnails", dict(paths=paths))
    assert urls[1] is None
    for index, size in [(0, (256, 171)), (2, (171, 256))]:
        with Image.open(io.BytesIO(base64.b64decode(urls[index].split(",")[1]))) as image:
            assert image.size == size
    with pytest.raises(ValueError):
        api("thumbnails", dict(paths=paths * 17))
    with pytest.raises(ValueError):
        api("thumbnails", dict(paths=[str(folder / "ignored.txt")]))


def test_gallery_pending_rows_are_not_results(tmp_path, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    ident = store.uid()
    task = dict(id=ident, state="CANCELLED", mode="batch", total=60, completed=1)
    with store.connect() as db:
        db.execute("INSERT INTO jobs VALUES(?,?,?)", (ident, task["state"], json.dumps(task)))
    folder = tmp_path / "jobs" / ident
    folder.mkdir(parents=True)
    store.write_json(folder / "task.json", {"paths": [f"{i}.png" for i in range(60)]})
    record = dict(
        sample_id="000000", filename="0.png", status="failed", prediction=None, timings_ms={}
    )
    (folder / "results.jsonl").write_text(json.dumps(record) + "\n")
    args = dict(task_id=ident, include_pending=True, limit=50)
    page = api("task_detail", args)
    assert page["matched"] == 60 and len(page["results"]) == 50
    assert page["results"][0] == record
    assert page["results"][1]["status"] == "pending"
    last = api("task_detail", dict(args, offset=50))
    assert len(last["results"]) == 10 and last["results"][0]["sample_id"] == "000050"
    assert api("task_detail", dict(args, search="56.png"))["results"][0]["sample_id"] == "000056"
    assert api("task_detail", dict(args, status="failed"))["results"] == [record]
    assert api("task_detail", dict(task_id=ident))["results"] == [record]
    assert json.loads(api("export", dict(task_id=ident))["content"])["results"] == [record]


def test_isolated_thumbnail_decoder_and_single_retry(classifier, fixtures, tmp_path, monkeypatch):
    paths = [str(fixtures / name) for name in ("red.png", "blue.png")]
    truth = tmp_path / "truth.csv"
    truth.write_text("filename,class_id\nred.png,0\nblue.png,1\n")
    batch = api(
        "start_task",
        dict(
            model_instance_id=classifier["id"],
            paths=paths,
            mode="batch",
            annotations_path=str(truth),
        ),
    )
    assert finish(batch["id"])["state"] == "SUCCEEDED"

    def missing_pillow(paths):
        raise ImportError()

    monkeypatch.setattr(thumbnails, "render", missing_pillow)
    urls = api("thumbnails", dict(task_id=batch["id"], sample_ids=["000001", "000000"]))
    assert all(url.startswith("data:image/jpeg;base64,") for url in urls)
    with pytest.raises(ValueError):
        api("thumbnails", dict(task_id=batch["id"], sample_ids=["000002"]))
    one = api("retry_task", dict(task_id=batch["id"], sample_id="000001"))
    result = finish(one["id"])
    assert result["state"] == "SUCCEEDED" and result["mode"] == "single"
    assert len(result["results"]) == 1 and result["results"][0]["filename"] == "blue.png"
    assert "evaluation" not in result["report"]
