import json
import os
import shutil
import sys
import time

import pytest
from conftest import ROOT, finish, wait_for
from modeldock import plugins, recovery, results, store
from modeldock.cli import api


def test_prepare_spawn_failure_is_rolled_back(tmp_path, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    plugins.register(ROOT / "plugins/resnet")

    def fail(*args):
        raise OSError("cannot launch")

    monkeypatch.setattr(store, "spawn_controller", fail)
    with pytest.raises(OSError):
        plugins.install("resnet", "onnx-cpu")
    assert store.get("installation", "resnet")["state"] == "failed"
    assert api("update_readiness", {})["ready"]


def test_unowned_operations_expire_and_stale_recovery_cannot_overwrite(tmp_path, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    operation = dict(
        id="a", state="preparing", operation_id=store.uid(), started_at=time.time() - 60
    )
    store.put("installation", "a", operation)
    store.put("installation", "b", dict(operation, id="b", state="uninstalling"))
    with store.connect() as db:
        job = dict(id=store.uid(), state="QUEUED", created_at=time.time() - 60)
        db.execute("INSERT INTO jobs VALUES(?,?,?)", (job["id"], "QUEUED", json.dumps(job)))
    recovery.reconcile()
    assert api("update_readiness", {})["ready"]
    assert store.job(job["id"])["state"] == "FAILED"
    assert store.get("installation", "b")["state"] == "failed"
    new = dict(operation, operation_id=store.uid())
    store.put("installation", "a", new)
    assert not plugins.rollback(operation, "expired")
    assert store.get("installation", "a") == new


def test_frozen_manifest_while_waiting(classifier, fixtures, tmp_path):
    image = tmp_path / "input.png"
    shutil.copyfile(fixtures / "red.png", image)
    original = api(
        "start_task", dict(model_instance_id=classifier["id"], paths=[str(image)], mode="single")
    )
    assert finish(original["id"])["state"] == "SUCCEEDED"
    blocker = api(
        "start_task",
        dict(
            model_instance_id=classifier["id"],
            paths=[str(fixtures / "red.png")],
            mode="benchmark",
            iterations=10000,
        ),
    )
    try:
        retry = api("retry_task", dict(task_id=original["id"]))
        assert store.job(retry["id"])["state"] == "QUEUED"
        shutil.copyfile(fixtures / "blue.png", image)
    finally:
        api("cancel_task", dict(task_id=blocker["id"]))
        finish(blocker["id"])
    outcome = finish(retry["id"])
    assert outcome["state"] == "FAILED" and "输入文件已变化" in outcome["error"]


def test_results_survive_damaged_tail_and_report(tmp_path, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    ident = store.uid()
    with store.connect() as db:
        db.execute(
            "INSERT INTO jobs VALUES(?,?,?)",
            (ident, "FAILED", json.dumps(dict(id=ident, state="FAILED", completed=1))),
        )
    directory = tmp_path / "jobs" / ident
    directory.mkdir(parents=True)
    (directory / "results.jsonl").write_bytes(
        b'{"sample_id":"000000","status":"failed","prediction":null}\n{"x":"\xe4'
    )
    (directory / "report.json").write_text('{"bad":')
    detail = api("task_detail", dict(task_id=ident))
    assert detail["report_warning"] and len(detail["results"]) == 1


def test_resnet_batch_accuracy_paging_validation_and_export(environment, fixtures, tmp_path):
    api("install_plugin", dict(plugin_id="resnet", profile_id="onnx-cpu"))
    installation = wait_for(
        lambda: store.get("installation", "resnet"),
        lambda i: i["state"] != "preparing",
        timeout=240,
    )
    assert installation["state"] == "ready", installation
    args = dict(
        plugin_id="resnet",
        model_id="resnet18",
        labels_path=str(fixtures / "classification-labels.txt"),
        parameters={"top_k": 2},
    )
    bad = api("create_model", dict(args, weight_path=str(fixtures / "detection-fixture.onnx")))
    assert bad["state"] == "invalid"
    model = api("create_model", dict(args, weight_path=str(fixtures / "color-classifier.onnx")))
    assert model["state"] == "ready"
    truth = tmp_path / "truth.csv"
    truth.write_text("filename,class_id\nred.png,1\nblue.png,1\nbroken.jpg,0\n")
    request = dict(
        task_id=store.uid(),
        model_instance_id=model["id"],
        mode="batch",
        annotations_path=str(truth),
        paths=[str(fixtures / f) for f in ("red.png", "blue.png", "broken.jpg")],
    )
    store.put("model", model["id"], dict(model, validation_fingerprint="stale"))
    snapshot = api("state", {})
    assert next(m for m in snapshot["models"] if m["id"] == model["id"])["state"] == "stale"
    with pytest.raises(ValueError, match="验证已过期"):
        api("start_task", request)
    assert api("revalidate_model", dict(id=model["id"]))["state"] == "ready"
    ident = api("start_task", request)["id"]
    detail = finish(ident)
    assert detail["state"] == "PARTIAL_FAILED", detail
    assert detail.get("sample_pid")
    evaluation = detail["report"]["evaluation"]
    assert evaluation["top1"] == 0.5 and evaluation["top_k"] == 1
    assert evaluation["excluded"] == 1 and evaluation["evaluated"] == 2
    page = api("task_detail", dict(task_id=ident, offset=1, limit=1))
    assert len(page["timing_series"]) == 2 and page["matched"] == 3
    assert page["results"][0]["prediction"]["top_k"][0]["label"] == "blue"
    assert api("task_detail", dict(task_id=ident, limit=1, search="red.png"))["matched"] == 1
    assert api("task_detail", dict(task_id=ident, limit=1, status="failed"))["matched"] == 1
    assert (
        finish(api("retry_task", dict(task_id=ident))["id"])["report"]["evaluation"] == evaluation
    )
    path = tmp_path / "report.json"
    api("export", dict(task_id=ident, destination=str(path)))
    assert json.loads(path.read_text(encoding="utf-8"))["results"] == detail["results"]
    truth.write_text("filename,class_id\nred.png,0\nred.png,1\n")
    with pytest.raises(ValueError, match="重复"):
        api("start_task", request)


def test_large_export_is_chunked(tmp_path, monkeypatch):
    import base64

    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    ident = store.uid()
    with store.connect() as db:
        db.execute(
            "INSERT INTO jobs VALUES(?,?,?)",
            (ident, "SUCCEEDED", json.dumps(dict(id=ident, state="SUCCEEDED"))),
        )
    directory = tmp_path / "jobs" / ident
    directory.mkdir(parents=True)
    with (directory / "results.jsonl").open("w", encoding="utf-8") as output:
        for n in range(1024):
            output.write(
                json.dumps(
                    dict(
                        sample_id=str(n),
                        filename="a.png",
                        status="succeeded",
                        prediction={"data": "A" * 65536},
                    )
                )
                + "\n"
            )
    assert len(results.details(ident, limit=3, offset=1010)["results"]) == 3
    info = results.stage(ident, "json")
    assert info["size"] > 64 * 1024**2
    total = 0
    while total < info["size"]:
        block = base64.b64decode(results.chunk(info["token"], total)["data"])
        assert 0 < len(block) <= results.CHUNK
        total += len(block)
    assert total == info["size"]
    results.chunk(info["token"])
    assert not (tmp_path / "exports" / info["token"]).exists()


@pytest.mark.skipif(
    sys.platform != "win32" or not os.getenv("MODELDOCK_TEST_DIRECTML"),
    reason="requires Windows DirectML adapter",
)
def test_directml_profile(tmp_path, fixtures, monkeypatch):
    monkeypatch.setenv("MODELDOCK_DATA_DIR", str(tmp_path))
    plugins.register(ROOT / "plugins/resnet")
    plugins.install("resnet", "onnx-directml")
    installed = wait_for(
        lambda: store.get("installation", "resnet"),
        lambda i: i["state"] != "preparing",
        timeout=240,
    )
    assert installed["state"] == "ready", installed
    instance = api(
        "create_model",
        dict(
            plugin_id="resnet",
            model_id="resnet50",
            weight_path=str(fixtures / "color-classifier.onnx"),
            parameters={"top_k": 2},
        ),
    )
    assert instance["state"] == "ready", instance
    task = api(
        "start_task",
        dict(
            model_instance_id=instance["id"],
            paths=[str(fixtures / "red.png")],
            mode="benchmark",
            iterations=4,
            warmup=1,
        ),
    )
    final = finish(task["id"])
    assert final["state"] == "SUCCEEDED", final
    assert final["report"]["providers"][0] == "DmlExecutionProvider"
    assert final["results"][0]["prediction"]["top_k"][0]["class_id"] == 0
    assert final["resources"] and final["sample_pid"]


@pytest.mark.parametrize("version,plugin", [("0.1.0", "efficientnet"), ("0.1.1", "timm")])
def test_pre_channel_sdk_validation_and_task_loop(version, plugin, classifier, fixtures, tmp_path):
    # Load the original SDK wheel ahead of the current installation. No network
    # or replacement of the plugin's working interpreter is needed.
    wheel = ROOT / "plugins" / plugin / "vendor" / f"modeldock_sdk-{version}-py3-none-any.whl"
    installation = store.get("installation", "efficientnet")
    ident = store.uid()
    directory = tmp_path / "jobs" / ident
    directory.mkdir(parents=True)
    image = fixtures / "red.png"
    cfg = dict(
        plugin=store.get("plugin", "efficientnet"),
        instance=classifier,
        installation=installation,
        node_id="local",
        threads=1,
        warmup=0,
        iterations=1,
        parameters={},
        inputs=[dict(path=str(image), sha256=store.digest(image))],
    )
    descriptor = directory / "task.json"
    store.write_json(descriptor, cfg)
    env = store.child_environment()
    env["MODELDOCK_DATA_DIR"] = str(tmp_path)
    env["PYTHONPATH"] = os.pathsep.join([str(wheel), env["PYTHONPATH"]])

    def run(*cmd):
        proc = store.run_process(
            [installation["python"], *cmd],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=45,
        )
        assert proc.returncode == 0, proc.stderr
        return proc.stdout

    assert (
        run("-c", "import importlib.metadata as m;print(m.version('modeldock-sdk'))").strip()
        == version
    )
    metadata = json.loads(run("-m", "modeldock_worker", "--validate", str(descriptor)))
    assert metadata["providers"] == ["CPUExecutionProvider"]
    cfg["instance"]["validation"] = metadata
    store.write_json(descriptor, cfg)
    run("-m", "modeldock.worker_host", ident)
    assert list(results.rows(directory))[0]["prediction"]["top_k"][0]["label"] == "red"
    assert json.loads((directory / "outcome.json").read_text())["state"] == "SUCCEEDED"
    assert not (tmp_path / "app.sqlite").exists()


def test_catalog_cache_and_plugin_version_guard(environment):
    plugins = api("state", {})["plugins"]
    known = {p["id"]: p["digest"] for p in plugins}
    cached = api("state", dict(known_plugins=known))["plugins"]
    assert all(p["cached"] and "manifest" not in p for p in cached)
    with pytest.raises(ValueError, match="插件包已变化"):
        api(
            "install_plugin",
            dict(plugin_id="efficientnet", profile_id="onnx-cpu", plugin_digest="stale"),
        )
