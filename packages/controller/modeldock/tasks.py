import hashlib
import sqlite3
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

from . import store, results
from .results import details as details, export as export

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp", ".tif", ".tiff"}


def read_labels(path):
    if not path:
        return None, None
    artifact = store.cached_file(path)
    try:
        lines = Path(artifact["path"]).read_text(encoding="utf-8-sig").splitlines()
    except UnicodeDecodeError as exc:
        raise ValueError("类别文件必须使用 UTF-8 编码") from exc
    if not lines or any(not line.strip() for line in lines):
        raise ValueError("类别文件不能为空或含空行")
    return [line.strip() for line in lines], artifact


def create_model(args, *, inspect_only=False):
    plugin = store.get("plugin", args["plugin_id"])
    installation = store.get("installation", args["plugin_id"])
    if (
        not plugin
        or not installation
        or installation["state"] != "ready"
        or installation["plugin_digest"] != plugin["digest"]
    ):
        raise ValueError("请先准备当前插件版本的运行环境")
    model = next((m for m in plugin["manifest"]["models"] if m["id"] == args["model_id"]), None)
    if model is None:
        raise ValueError("插件未声明此模型")
    if inspect_only and model.get("extensions", {}).get("modeldock", {}).get("weight_info") != "1":
        raise ValueError("此配置不支持自动识别")
    weight = store.cached_file(args["weight_path"])
    if args.get("weight_sha256") and args["weight_sha256"] != weight["sha256"]:
        raise ValueError("识别后权重发生变化，请重新选择文件")
    if Path(weight["path"]).suffix.lstrip(".").lower() not in model["weight_formats"]:
        raise ValueError("权重格式与支持模型不一致")
    labels, label_artifact = read_labels(args.get("labels_path"))
    value = dict(
        id=store.uid(),
        name=args.get("name", "").strip() or model["name"],
        plugin_id=plugin["id"],
        model_id=model["id"],
        task=model["task"],
        weight=weight,
        labels=labels,
        label_artifact=label_artifact,
        parameters=args.get("parameters", {}),
        state="validating",
        created_at=time.time(),
    )
    if inspect_only:
        value["inspect_only"] = True
        validation = run_validation(value, plugin, installation)
        return dict(validation=validation, sha256=weight["sha256"])
    store.put("model", value["id"], value)
    return validate_model(value, plugin, installation)


def run_validation(value, plugin, installation):
    descriptor = store.root() / "staging" / (store.uid() + ".json")
    descriptor.parent.mkdir(parents=True, exist_ok=True)
    descriptor.write_text(
        json.dumps(
            dict(plugin=plugin, installation=installation, instance=value),
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    try:
        result = store.run_process(
            [
                installation["python"],
                "-m",
                "modeldock_worker",
                "--validate",
                str(descriptor),
            ],
            env=store.child_environment(),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        if result.returncode:
            raise ValueError((result.stderr or result.stdout or "模型加载失败")[-4000:])
        validation = json.loads(result.stdout)
        models = {m["id"]: m for m in plugin["manifest"]["models"]}
        spec = models[value["model_id"]]
        if spec.get("extensions", {}).get("modeldock", {}).get("weight_info") == "1":
            info = validation.get("extensions", {}).get("modeldock", {}).get("weight_info", {})
            target = models.get(info.get("model_id"), {})
            common = target.get("extensions", {}).get("modeldock", {})
            if (
                info.get("schema_version") != "1"
                or common.get("weight_info") != "1"
                or common.get("legacy")
                or target["task"] != spec["task"]
                or Path(value["weight"]["path"]).suffix[1:].lower() not in target["weight_formats"]
                or (not value.get("inspect_only") and target["id"] != spec["id"])
            ):
                raise ValueError("插件未返回匹配的权重识别信息")
            if not value.get("label_artifact"):
                value["labels"] = info.get("labels")
        return validation
    finally:
        descriptor.unlink(missing_ok=True)


def validate_model(original, plugin, installation, *, edited=None):
    value = dict(original if edited is None else edited)
    try:
        validation = run_validation(value, plugin, installation)
        value.update(
            state="ready",
            validation=validation,
            validation_fingerprint=installation["fingerprint"],
            plugin_digest=plugin["digest"],
        )
        value.pop("error", None)
    except Exception as exc:
        if edited is not None:
            detail = str(exc).strip().splitlines()
            reason = detail[-1] if detail else type(exc).__name__
            raise ValueError(f"模型验证失败，未保存修改：{reason}") from exc
        value.update(state="invalid", error=str(exc))
    return save_model(original, value, installation, editing=edited is not None)


def save_model(original, value, installation=None, *, editing=False):
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        current = db.execute(
            "SELECT value FROM items WHERE kind='model' AND id=?", (original["id"],)
        ).fetchone()
        if not current:
            raise ValueError("模型实例已删除")
        if json.loads(current[0]) != original:
            raise ValueError("模型实例已变化，请刷新后重试")
        if installation:
            row = db.execute(
                "SELECT value FROM items WHERE kind='installation' AND id=?", (value["plugin_id"],)
            ).fetchone()
            active = json.loads(row[0]) if row else {}
            if (
                active.get("state") != "ready"
                or active.get("fingerprint") != installation["fingerprint"]
            ):
                if editing:
                    raise ValueError("验证期间环境发生变化，请重新保存")
                value.update(state="invalid", error="验证期间环境发生变化，请重新验证")
        db.execute(
            "UPDATE items SET value=? WHERE kind='model' AND id=?",
            (json.dumps(value, ensure_ascii=False), value["id"]),
        )
    return value


def validation_environment(instance):
    plugin = store.get("plugin", instance["plugin_id"])
    installation = store.get("installation", instance["plugin_id"])
    if (
        not plugin
        or not installation
        or installation["state"] != "ready"
        or installation["plugin_digest"] != plugin["digest"]
    ):
        raise ValueError("当前插件环境未就绪")
    spec = next((m for m in plugin["manifest"]["models"] if m["id"] == instance["model_id"]), None)
    if (
        not spec
        or spec["task"] != instance["task"]
        or Path(instance["weight"]["path"]).suffix[1:].lower() not in spec["weight_formats"]
    ):
        raise ValueError("当前插件不再兼容此实例，请重新导入")
    if store.digest(instance["weight"]["path"]) != instance["weight"]["sha256"]:
        raise ValueError("权重文件发生变化，请重新导入")
    return plugin, installation


def revalidate(ident):
    instance = store.get("model", ident)
    if not instance:
        raise ValueError("模型实例不存在")
    return validate_model(instance, *validation_environment(instance))


def update_model(args):
    instance = store.get("model", args["id"])
    if not instance:
        raise ValueError("模型实例不存在")
    if instance["state"] == "validating":
        raise ValueError("模型正在验证，请稍后重试")
    revision = instance.get("revision", 0)
    if args.get("revision", 0) != revision:
        raise ValueError("模型实例已变化，请重新打开编辑窗口")
    name = args.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("实例名称不能为空")
    edited = dict(instance, name=name.strip(), revision=revision + 1)
    # Omission keeps the mapping. An empty path restores the plugin's defaults.
    if "labels_path" not in args:
        return save_model(instance, edited)
    path = args["labels_path"]
    if not isinstance(path, str):
        raise ValueError("类别文件路径无效")
    edited["labels"], edited["label_artifact"] = read_labels(path)
    return validate_model(instance, *validation_environment(instance), edited=edited)


def image_paths(paths):
    files = []
    for value in paths:
        path = Path(value).resolve()
        if path.is_dir():
            files.extend(
                p
                for p in sorted(path.rglob("*"))
                if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES
            )
        elif path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES:
            files.append(path)
        else:
            raise ValueError("图片或目录不存在，或图片格式不支持")
    files = list(dict.fromkeys(str(p) for p in files))
    if not files or len(files) > 10000:
        raise ValueError("请选择 1 至 10000 张图片")
    return files


def start(args, *, expected_inputs=None, ground_truth=None, instance_snapshot=None):
    instance = instance_snapshot or store.get("model", args["model_instance_id"])
    if not instance or instance["state"] != "ready":
        raise ValueError("请选择已通过加载验证的模型实例")
    if "model_revision" in args and args["model_revision"] != instance.get("revision", 0):
        raise ValueError("模型实例已变化，请刷新后重新提交任务")
    plugin = store.get("plugin", instance["plugin_id"])
    installation = store.get("installation", instance["plugin_id"])
    if (
        not installation
        or installation["state"] != "ready"
        or installation["plugin_digest"] != plugin["digest"]
    ):
        raise ValueError("当前插件环境未就绪")
    if (
        instance.get("validation_fingerprint") != installation["fingerprint"]
        or instance.get("plugin_digest") != plugin["digest"]
    ):
        raise ValueError("模型验证已过期，请在模型管理中重新验证")
    video = None
    if args.get("video") is not None:
        from .video import plan, source

        path = source(args["paths"])
        files = [str(path)]
        video = plan(path, args["video"])
        if args.get("mode") == "benchmark" or args.get("annotations_path"):
            raise ValueError("视频不支持性能循环或图片标注")
    else:
        files = image_paths(args.get("paths", []))
    mode = args.get("mode", "batch")
    if mode not in ("single", "batch", "benchmark"):
        raise ValueError("不支持的测试模式")
    count = len(video["frames"]) if video else len(files)
    if mode == "single" and count != 1:
        raise ValueError("单图模式只能选择一张图片")
    iterations = int(args.get("iterations", 100)) if mode == "benchmark" else count
    warmup = int(args.get("warmup", 10)) if mode == "benchmark" else 0
    if not video and (not 1 <= iterations <= 10000 or not 0 <= warmup <= 10000):
        raise ValueError("执行次数应为 1–10000，预热次数应为 0–10000")
    threads = int(args.get("threads", 1))
    if not 1 <= threads <= 64:
        raise ValueError("线程数应为 1–64")
    ident = args.get("task_id") or store.uid()
    if (
        not isinstance(ident, str)
        or len(ident) != 32
        or any(c not in "0123456789abcdef" for c in ident)
    ):
        raise ValueError("任务标识无效")
    supported = next(
        (m for m in plugin["manifest"]["models"] if m["id"] == instance["model_id"]), None
    )
    if supported is None:
        raise ValueError("当前插件不再支持此模型，请重新导入兼容的模型实例")
    model_configuration = json.loads(
        (Path(plugin["path"]) / supported["config"]).read_text(encoding="utf-8-sig")
    )
    if supported.get("extensions", {}).get("modeldock", {}).get("weight_info") == "1":
        info = instance["validation"]["extensions"]["modeldock"]["weight_info"]
        model_configuration["input_size"] = info["input_size"]
    inputs = [dict(path=p, sha256=video["sha256"] if video else store.digest(p)) for p in files]
    if expected_inputs is not None and inputs != expected_inputs:
        raise ValueError("输入文件已变化，无法按原配置重测")
    config = dict(
        node_id=os.environ.get("MODELDOCK_NODE_ID", "local"),
        inputs=inputs,
        input_manifest_digest=hashlib.sha256(
            json.dumps(inputs, sort_keys=True).encode()
        ).hexdigest(),
        instance=instance,
        plugin=plugin,
        installation=installation,
        model_configuration=model_configuration,
        paths=files,
        mode=mode,
        iterations=iterations,
        warmup=warmup,
        threads=threads,
        parameters=args.get("parameters", {}),
        timeout_seconds=min(max(int(args.get("timeout_seconds", 3600)), 10), 86400),
    )
    if video:
        from .video import reusable

        config["video"] = video
        config["input_manifest_digest"] = hashlib.sha256(
            json.dumps([inputs, video["frames"]]).encode()
        ).hexdigest()
        config["reuse"] = reusable(config, args.get("reuse", {}))
    if args.get("annotations_path"):
        ground_truth = results.annotations(args["annotations_path"], files, instance, mode)
    if ground_truth:
        config["ground_truth"] = ground_truth
        config["annotations_sha256"] = hashlib.sha256(
            json.dumps(ground_truth, sort_keys=True).encode()
        ).hexdigest()
    config_digest = hashlib.sha256(
        json.dumps(config, sort_keys=True, ensure_ascii=False).encode()
    ).hexdigest()
    try:
        existing = store.job(ident)
    except ValueError:
        existing = None
    if existing:
        if existing["config_digest"] != config_digest:
            raise ValueError("任务标识已关联其他配置")
        return existing
    value = dict(
        id=ident,
        state="QUEUED",
        plugin_id=instance["plugin_id"],
        model_id=instance["id"],
        model_name=instance["name"],
        task=instance["task"],
        mode=mode,
        total=iterations,
        completed=0,
        failed=0,
        created_at=time.time(),
        config_digest=config_digest,
        environment_fingerprint=installation["fingerprint"],
        retry_of=args.get("retry_of"),
        node_id=os.environ.get("MODELDOCK_NODE_ID", "local"),
    )
    if video:
        value["video"] = {k: v for k, v in video.items() if k not in ("frames", "stamp")}
    try:
        store.new_job(value)
    except sqlite3.IntegrityError:
        existing = store.job(ident)
        if existing["config_digest"] != config_digest:
            raise ValueError("任务标识已关联其他配置")
        return existing
    try:
        directory = store.root() / "jobs" / ident
        directory.mkdir(parents=True, exist_ok=True)
        store.write_json(directory / "task.json", config)
        child = store.spawn_controller("supervise", ident)
        from .resources import process_birth

        store.update_job(
            ident,
            expected={"state": "QUEUED", "supervisor_pid": None},
            supervisor_pid=child.pid,
            supervisor_birth=process_birth(child.pid),
        )
    except Exception as exc:
        store.update_job(ident, state="FAILED", error=str(exc))
        raise
    return value


def retry(ident, task_id=None, sample_id=None):
    original = store.job(ident)
    if original["state"] not in store.TERMINAL:
        raise ValueError("任务尚未结束")
    config = json.loads((store.root() / "jobs" / ident / "task.json").read_text(encoding="utf-8"))
    active = store.get("installation", original["plugin_id"])
    if not active or active.get("fingerprint") != config["installation"]["fingerprint"]:
        raise ValueError("运行环境已变化，无法按原配置重测；请在工作台新建测试")
    if not store.get("model", original["model_id"]):
        raise ValueError("原模型实例已删除，请重新导入")
    if not config.get("inputs"):
        raise ValueError("原任务缺少输入快照，请新建测试")
    if sample_id is not None:
        # A stopped batch may still have unprocessed images. Reuse its exact
        # settings and input digest, without evaluating the whole annotation CSV.
        if (
            config["mode"] != "batch"
            or not isinstance(sample_id, str)
            or len(sample_id) != 6
            or not sample_id.isdecimal()
        ):
            raise ValueError("批量图片标识无效")
        index = int(sample_id)
        if config.get("video"):
            config["video"]["options"]["sample"] = sample_id
        else:
            if index >= len(config["inputs"]):
                raise ValueError("批量图片标识无效")
            config["inputs"] = [config["inputs"][index]]
            config["paths"] = [config["paths"][index]]
        config["mode"] = "single"
        config.pop("ground_truth", None)
    return start(
        dict(
            model_instance_id=original["model_id"],
            paths=config["paths"],
            mode=config["mode"],
            iterations=config["iterations"],
            warmup=config["warmup"],
            threads=config["threads"],
            parameters=config["parameters"],
            timeout_seconds=config["timeout_seconds"],
            retry_of=ident,
            video=config.get("video", {}).get("options"),
            task_id=task_id,
        ),
        expected_inputs=config["inputs"],
        ground_truth=config.get("ground_truth"),
        instance_snapshot=config["instance"],
    )


def cancel(ident):
    value = store.job(ident)
    if value["state"] in store.TERMINAL:
        return value
    directory = store.root() / "jobs" / ident
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "cancel").touch()
    return store.update_job(ident, state="CANCEL_REQUESTED")


def supervise(ident):
    from .recovery import reconcile
    from .resources import process_birth

    directory = store.root() / "jobs" / ident
    store.update_job(ident, supervisor_pid=os.getpid(), supervisor_birth=process_birth(os.getpid()))
    delay = 0.1
    next_check = 0
    while not store.claim(ident):
        if store.job(ident)["state"] in store.TERMINAL:
            return
        if time.monotonic() >= next_check:
            reconcile()
            next_check = time.monotonic() + 3
        time.sleep(delay)
        delay = min(delay * 1.5, 1.5)
    process = None
    try:
        config = json.loads((directory / "task.json").read_text(encoding="utf-8"))
        if (directory / "cancel").exists():
            store.update_job(ident, state="CANCELLED", finished_at=time.time())
            return
        for item in config["inputs"]:
            if (directory / "cancel").exists():
                store.update_job(ident, state="CANCELLED", finished_at=time.time())
                return
            if config.get("video"):
                from .video import verify

                verify(Path(item["path"]), config["video"])
            elif store.digest(item["path"]) != item["sha256"]:
                raise ValueError("输入文件已变化，任务已停止")
        env = store.child_environment()
        with (directory / "worker.log").open("wb") as output:
            process = subprocess.Popen(
                [
                    config["installation"]["python"],
                    "-m",
                    "modeldock.worker_host",
                    ident,
                ],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=output,
                start_new_session=sys.platform != "win32",
                creationflags=(subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW)
                if sys.platform == "win32"
                else 0,
            )
            from .channel import WorkerChannel

            store.update_job(ident, worker_pid=process.pid, worker_birth=process_birth(process.pid))
            channel = WorkerChannel(ident, directory)
            start_time = time.monotonic()
            cancel_time = None
            resource_samples = []
            last_sample = 0
            while process.poll() is None:
                channel.drain()
                if (directory / "cancel").exists():
                    cancel_time = cancel_time or time.monotonic()
                if time.monotonic() - start_time > config["timeout_seconds"]:
                    raise TimeoutError("测试任务超时")
                if cancel_time and time.monotonic() - cancel_time > 5:
                    terminate(process)
                    store.update_job(ident, state="CANCELLED", finished_at=time.time())
                    return
                if channel.pid and time.monotonic() - last_sample >= 0.5:
                    from .resources import rss_mb

                    rss = rss_mb(channel.pid)
                    if rss is not None:
                        resource_samples.append(
                            dict(elapsed=time.monotonic() - start_time, rss_mb=rss)
                        )
                        if len(resource_samples) > 3600:
                            resource_samples = resource_samples[::2]
                        store.update_job(ident, resources=resource_samples)
                    last_sample = time.monotonic()
                time.sleep(0.2)
        channel.drain()
        if process.returncode == 0 and (directory / "outcome.json").is_file():
            channel.finish()
        if store.job(ident)["state"] not in store.TERMINAL:
            store.update_job(
                ident,
                state="CANCELLED" if (directory / "cancel").exists() else "FAILED",
                error="工作进程异常退出，请查看日志",
                finished_at=time.time(),
            )
    except Exception as exc:
        if process and process.poll() is None:
            terminate(process)
        store.update_job(ident, state="FAILED", error=str(exc), finished_at=time.time())
    finally:
        (directory / "video-frame.png").unlink(missing_ok=True)


def terminate(process):
    if process.poll() is not None:
        return
    if sys.platform == "win32":
        store.run_process(
            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
            capture_output=True,
            timeout=15,
        )
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.wait(timeout=15)
