import pytest

from conftest import finish
from modeldock import remote, store, tasks
from modeldock.cli import api


def test_edit_and_retry_use_separate_label_snapshots(environment, fixtures, tmp_path):
    model = api(
        "create_model",
        dict(
            plugin_id="efficientnet",
            model_id="efficientnet_b0",
            name="Original",
            weight_path=str(fixtures / "color-classifier.onnx"),
            labels_path=str(fixtures / "classification-labels.txt"),
            parameters={"top_k": 2},
        ),
    )
    ident = model["id"]
    request = dict(model_instance_id=ident, paths=[str(fixtures / "red.png")], mode="single")
    first = finish(api("start_task", request)["id"])
    assert first["state"] == "SUCCEEDED"
    changes = dict(id=ident, name="  新名称  ", revision=0)
    path = tmp_path / "labels.txt"
    for invalid in ("a\n\nb", "only one"):
        path.write_text(invalid, encoding="utf-8")
        with pytest.raises(ValueError, match="类别"):
            api("update_model", dict(changes, labels_path=str(path)))
        assert store.get("model", ident) == model
    path.write_text("红\n蓝", encoding="utf-8-sig")
    edited = api("update_model", dict(changes, labels_path=str(path)))
    assert edited["name"] == "新名称"
    assert edited["weight"] == model["weight"] and edited["id"] == ident
    assert edited["state"] == "ready" and edited["revision"] == 1
    with pytest.raises(ValueError, match="已变化"):
        api("update_model", changes)
    with pytest.raises(ValueError, match="已变化"):
        api("start_task", dict(request, model_revision=0))
    result = finish(api("start_task", dict(request, model_revision=1))["id"])
    assert result["results"][0]["prediction"]["top_k"][0]["label"] == "红"
    assert result["report"]["labels_sha256"] == edited["label_artifact"]["sha256"]
    retry = finish(api("retry_task", dict(task_id=first["id"]))["id"])
    assert retry["model_name"] == "Original"
    assert retry["results"][0]["prediction"]["top_k"][0]["label"] == "red"
    assert retry["report"]["labels_sha256"] == first["report"]["labels_sha256"]
    removed = api("update_model", dict(changes, revision=1, labels_path=""))
    assert removed["state"] == "ready"
    assert removed["labels"] is None and removed["label_artifact"] is None


def test_rename_without_environment_and_restore_embedded_labels(environment, fixtures, monkeypatch):
    model = api(
        "create_model",
        dict(
            plugin_id="yolo",
            model_id="end_to_end",
            weight_path=str(fixtures / "end-to-end.onnx"),
        ),
    )
    ident = model["id"]
    with monkeypatch.context() as patch:
        patch.setattr(tasks, "validation_environment", lambda _: pytest.fail("unexpected reload"))
        with pytest.raises(ValueError, match="名称"):
            api("update_model", dict(id=ident, name="  "))
        renamed = api("update_model", dict(id=ident, name="检测"))
        assert renamed == dict(model, name="检测", revision=1)
    args = dict(id=ident, name="检测", revision=1)
    custom = api("update_model", dict(args, labels_path=str(fixtures / "detection-labels.txt")))
    assert custom["labels"] == ["person", "car"]
    restored = api("update_model", dict(args, revision=2, labels_path=""))
    assert restored["labels"] == ["行人", "汽车"] and restored["label_artifact"] is None


def test_label_validation_cannot_overwrite_a_concurrent_rename(environment, fixtures, monkeypatch):
    model = api(
        "create_model",
        dict(
            plugin_id="yolo",
            model_id="detect",
            weight_path=str(fixtures / "detection-fixture.onnx"),
        ),
    )
    ident = model["id"]
    validate = tasks.run_validation

    def rename_during_validation(*args):
        api("update_model", dict(id=ident, name="另一窗口的名称"))
        return validate(*args)

    monkeypatch.setattr(tasks, "run_validation", rename_during_validation)
    with pytest.raises(ValueError, match="已变化"):
        api(
            "update_model",
            dict(id=ident, name="待验证", labels_path=str(fixtures / "detection-labels.txt")),
        )
    assert store.get("model", ident) == dict(model, name="另一窗口的名称", revision=1)


def test_remote_edit_uploads_only_new_local_labels(monkeypatch):
    monkeypatch.setattr(remote, "node", lambda ident: {"id": ident})
    monkeypatch.setattr(remote, "upload", lambda node, path: "/uploaded/" + path)
    monkeypatch.setattr(remote, "rpc", lambda node, command, args, timeout: args)
    args = dict(node_id="ssh", id="model", name="检测")
    local = api("update_model", dict(args, source="local", labels_path="names.txt"))
    assert local["labels_path"] == "/uploaded/names.txt"
    existing = api("update_model", dict(args, source="remote", labels_path="/data/classes.txt"))
    assert existing["labels_path"] == "/data/classes.txt"
    assert "labels_path" not in api("update_model", dict(args, source="local"))
    assert api("update_model", dict(args, source="local", labels_path=""))["labels_path"] == ""
