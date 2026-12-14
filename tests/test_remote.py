import asyncio
import shutil
import sys
import threading
import time
import asyncssh
import pytest
from modeldock.cli import api
from conftest import wait_for


@pytest.mark.skipif(
    sys.platform != "linux" or not shutil.which("ssh-keyscan"),
    reason="Linux loopback SSH integration",
)
def test_ssh_deploy_upload_and_disconnected_task(
    environment, fixtures, tmp_path, file_server, timm_runtime
):
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=loop.run_forever, daemon=True)
    thread.start()
    key = asyncssh.generate_private_key("ssh-ed25519")

    class Server(asyncssh.SSHServer):
        def begin_auth(self, username):
            return False

    async def execute(process):
        child = await asyncio.create_subprocess_shell(
            process.command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        text = await process.stdin.read()
        stdout, stderr = await child.communicate(text.encode())
        process.stdout.write(stdout.decode(errors="replace"))
        process.stderr.write(stderr.decode(errors="replace"))
        process.exit(child.returncode)

    async def start(port):
        return await asyncssh.create_server(
            Server,
            "127.0.0.1",
            port,
            server_host_keys=[key],
            process_factory=execute,
            sftp_factory=asyncssh.SFTPServer,
        )

    listener = asyncio.run_coroutine_threadsafe(start(0), loop).result(10)
    port = listener.get_port()
    try:
        node = api(
            "add_node",
            dict(
                name="Loopback SSH",
                host="127.0.0.1",
                port=port,
                user="tester",
                work_root=str(tmp_path / "remote-node"),
            ),
        )
        with pytest.raises(ValueError, match="指纹"):
            api("connect_node", dict(id=node["id"]))
        keys = api("scan_node", dict(id=node["id"]))
        api("trust_node", dict(id=node["id"], fingerprints=[k["fingerprint"] for k in keys]))
        connected = api("connect_node", dict(id=node["id"]))
        assert (
            connected["status"] == "online"
            and connected["capabilities"]["platform"] == "linux-x86_64"
        )
        api(
            "install_plugin",
            dict(node_id=node["id"], plugin_id="efficientnet", profile_id="onnx-cpu"),
        )

        def installation():
            state = api("state", dict(node_id=node["id"]))
            return next(i for i in state["installations"] if i["id"] == "efficientnet")

        value = wait_for(installation, lambda i: i["state"] != "preparing", timeout=240)
        assert value["state"] == "ready", value
        model = api(
            "create_model",
            dict(
                node_id=node["id"],
                source="local",
                plugin_id="efficientnet",
                model_id="efficientnet_b0",
                name="Remote color classifier",
                weight_path=str(fixtures / "color-classifier.onnx"),
                labels_path=str(fixtures / "classification-labels.txt"),
                parameters={"top_k": 2},
            ),
        )
        assert model["state"] == "ready", model
        changes = dict(node_id=node["id"], id=model["id"], name="远端分类")
        labels = tmp_path / "custom.txt"
        labels.write_text("红\n蓝", encoding="utf-8")
        edited = api("update_model", dict(changes, source="local", labels_path=str(labels)))
        assert edited["labels"] == ["红", "蓝"] and edited["weight"] == model["weight"]
        restored = api(
            "update_model",
            dict(
                changes,
                source="remote",
                revision=edited["revision"],
                labels_path=model["label_artifact"]["path"],
            ),
        )
        assert restored["labels"] == model["labels"]
        api("install_plugin", dict(node_id=node["id"], plugin_id="resnet", profile_id="onnx-cpu"))
        assert (
            wait_for(
                lambda: next(
                    i
                    for i in api("state", dict(node_id=node["id"]))["installations"]
                    if i["id"] == "resnet"
                ),
                lambda i: i["state"] != "preparing",
                timeout=240,
            )["state"]
            == "ready"
        )
        spec = dict(
            node_id=node["id"],
            source="local",
            plugin_id="resnet",
            model_id="resnet18",
            labels_path=str(fixtures / "classification-labels.txt"),
            parameters={"top_k": 2},
        )
        bad = api("create_model", dict(spec, weight_path=str(fixtures / "detection-fixture.onnx")))
        assert bad["state"] == "invalid"
        net = api("create_model", dict(spec, weight_path=str(fixtures / "color-classifier.onnx")))
        assert net["state"] == "ready"
        truth = tmp_path / "truth.csv"
        truth.write_text("filename,class_id\nred.png,0\nblue.png,1\n")
        request = dict(
            node_id=node["id"],
            source="local",
            model_instance_id=net["id"],
            paths=[str(fixtures / "red.png"), str(fixtures / "blue.png")],
            mode="batch",
            annotations_path=str(truth),
        )
        run = api("start_task", request)
        query = dict(task_id=run["id"], node_id=node["id"])
        finished = wait_for(
            lambda: api("task_detail", dict(query, limit=1, offset=1)),
            lambda t: t["state"] == "SUCCEEDED",
            timeout=90,
        )
        assert finished["matched"] == 2 and finished["results"][0]["filename"] == "blue.png"
        assert finished["report"]["evaluation"]["top1"] == 1
        thumbs = api("thumbnails", dict(query, sample_ids=["000001"]))
        assert thumbs[0].startswith("data:image/jpeg;base64,")
        remote_inputs = dict(node_id=node["id"], paths=[str(tmp_path / "remote-node" / "uploads")])
        files = api("list_images", remote_inputs)
        assert {item["filename"] for item in files} == {"red.png", "blue.png"}
        assert api("thumbnails", dict(node_id=node["id"], paths=[files[0]["path"]]))[0]
        if shutil.which("ffmpeg") and shutil.which("ffprobe"):
            from modeldock import store

            clip = tmp_path / "small clip.mp4"
            store.run_process(
                [
                    "ffmpeg",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=s=160x90:rate=5:duration=2",
                    "-c:v",
                    "mpeg4",
                    str(clip),
                ],
                check=True,
            )
            video_args = dict(
                node_id=node["id"], paths=[str(clip)], video={"method": "fps", "value": 1}
            )
            video_job = api(
                "start_task",
                dict(video_args, source="local", mode="batch", model_instance_id=net["id"]),
            )
            video_query = dict(node_id=node["id"], task_id=video_job["id"])
            completed = wait_for(
                lambda: api("task_detail", dict(video_query, limit=2)),
                lambda t: t["state"] == "SUCCEEDED",
                timeout=90,
            )
            assert completed["results"][1]["timestamp_ms"] == 1000
            assert api("preview", dict(video_query, sample_id="000001"))["url"].startswith(
                "data:image/png"
            )
            uploaded = next((tmp_path / "remote-node" / "uploads").rglob(clip.name))
            indexed = api("video_info", dict(video_args, paths=[str(uploaded)]))
            assert indexed["total"] == 10
            assert api(
                "video_thumbnails", dict(video_args, paths=[str(uploaded)], sample_ids=["000000"])
            )[0]
        target = tmp_path / "remote-report.json"
        api("export", dict(query, destination=str(target)))
        import json

        assert len(json.loads(target.read_text(encoding="utf-8"))["results"]) == 2
        # URL downloads execute on the node and their cached path is imported
        # directly, without the local-file SFTP upload route.
        from pathlib import Path
        import hashlib

        base_url, files = file_server
        files["payload"] = (fixtures / "color-classifier.onnx").read_bytes()
        downloading = api(
            "start_download",
            dict(
                node_id=node["id"],
                plugin_id="efficientnet",
                model_id="efficientnet_b0",
                url=base_url + "/model.onnx",
                sha256=hashlib.sha256(files["payload"]).hexdigest(),
            ),
        )
        downloaded = wait_for(
            lambda: api("download_status", dict(node_id=node["id"], id=downloading["id"])),
            lambda d: d["state"] in {"succeeded", "failed", "cancelled"},
        )
        assert downloaded["state"] == "succeeded", downloaded
        assert Path(downloaded["path"]).is_relative_to(tmp_path / "remote-node")
        assert not Path(downloaded["path"]).is_relative_to(environment)
        imported = api(
            "create_model",
            dict(
                node_id=node["id"],
                source="remote",
                plugin_id="efficientnet",
                model_id="efficientnet_b0",
                weight_path=downloaded["path"],
                parameters={"top_k": 2},
            ),
        )
        assert imported["state"] == "ready", imported
        api("install_plugin", dict(node_id=node["id"], plugin_id="yolo", profile_id="onnx-cpu"))
        remote_yolo = wait_for(
            lambda: next(
                i
                for i in api("state", dict(node_id=node["id"]))["installations"]
                if i["id"] == "yolo"
            ),
            lambda i: i["state"] != "preparing",
            timeout=240,
        )
        assert remote_yolo["state"] == "ready", remote_yolo
        weights = dict(
            node_id=node["id"],
            source="local",
            plugin_id="yolo",
            model_id="detect",
            weight_path=str(fixtures / "end-to-end.onnx"),
        )
        preview = api("inspect_model", dict(weights))
        info = preview["validation"]["extensions"]["modeldock"]["weight_info"]
        assert info["model_id"] == "end_to_end"
        detector = api(
            "create_model",
            dict(weights, model_id=info["model_id"], weight_sha256=preview["sha256"]),
        )
        assert detector["state"] == "ready", detector
        job = api(
            "start_task",
            dict(
                node_id=node["id"],
                source="local",
                model_instance_id=detector["id"],
                paths=[str(fixtures / "red.png")],
                mode="single",
            ),
        )
        result = wait_for(
            lambda: api("task_detail", dict(node_id=node["id"], task_id=job["id"])),
            lambda t: t["state"] in ("SUCCEEDED", "FAILED"),
            timeout=90,
        )
        assert result["results"][0]["prediction"]["detections"][0]["label"] == "汽车"
        api("install_plugin", dict(node_id=node["id"], plugin_id="timm", profile_id="torch-cpu"))
        remote_timm = wait_for(
            lambda: next(
                i
                for i in api("state", dict(node_id=node["id"]))["installations"]
                if i["id"] == "timm"
            ),
            lambda i: i["state"] != "preparing",
            timeout=900,
        )
        assert remote_timm["state"] == "ready", remote_timm
        timm_catalog = next(p for p in api("state", {})["plugins"] if p["id"] == "timm")
        timm_spec = next(
            m
            for m in timm_catalog["manifest"]["models"]
            if m["name"] == "mobilenetv3_small_050.lamb_in1k"
        )
        _, timm_files = timm_runtime
        timm_model = api(
            "create_model",
            dict(
                node_id=node["id"],
                source="local",
                plugin_id="timm",
                model_id=timm_spec["id"],
                weight_path=str(timm_files / "timm-classifier.safetensors"),
                labels_path=str(timm_files / "timm-labels.txt"),
                parameters=dict(num_classes=3, top_k=2),
            ),
        )
        assert timm_model["state"] == "ready", timm_model
        timm_task = api(
            "start_task",
            dict(
                node_id=node["id"],
                source="local",
                model_instance_id=timm_model["id"],
                paths=[str(fixtures / "red.png")],
                mode="single",
            ),
        )
        timm_result = wait_for(
            lambda: api("task_detail", dict(node_id=node["id"], task_id=timm_task["id"])),
            lambda t: t["state"] in {"SUCCEEDED", "FAILED", "CANCELLED", "PARTIAL_FAILED"},
            timeout=120,
        )
        assert timm_result["state"] == "SUCCEEDED", timm_result
        assert timm_result["results"][0]["prediction"]["top_k"][0]["label"] == "green"
        job = api(
            "start_task",
            dict(
                node_id=node["id"],
                source="local",
                model_instance_id=model["id"],
                paths=[str(fixtures / "red.png")],
                mode="benchmark",
                iterations=120,
                warmup=1,
            ),
        )
        # Each control request already closes its SSH session. Remove the listener
        # as well: the detached node supervisor must continue without any transport.
        listener.close()
        asyncio.run_coroutine_threadsafe(listener.wait_closed(), loop).result(10)
        time.sleep(0.8)
        listener = asyncio.run_coroutine_threadsafe(start(port), loop).result(10)
        result = wait_for(
            lambda: api("task_detail", dict(node_id=node["id"], task_id=job["id"])),
            lambda t: t["state"] in {"SUCCEEDED", "FAILED", "PARTIAL_FAILED", "CANCELLED"},
            timeout=90,
        )
        assert result["state"] == "SUCCEEDED", result
        assert result["completed"] == 120 and result["report"]["iterations"] == 120
        assert result["node_id"] == node["id"]
        assert result["results"][0]["prediction"]["top_k"][0]["label"] == "red"
        preview = api("preview", dict(node_id=node["id"], task_id=job["id"], sample_id="000000"))
        assert preview["url"].startswith("data:image/jpeg;base64,")
    finally:
        listener.close()
        asyncio.run_coroutine_threadsafe(listener.wait_closed(), loop).result(10)
        loop.call_soon_threadsafe(loop.stop)
        thread.join(5)
        loop.close()
