import argparse
import contextlib
import importlib
import importlib.metadata
import json
import hashlib
import os
import platform
import sys
import time
from pathlib import Path

import numpy as np
from modeldock_sdk import Context, PluginError, Sample, StagedPlugin, validate_prediction
from modeldock_sdk.manifest import inside


def load(descriptor, context, overrides=None, threads=1):
    from jsonschema import validate

    package, instance = descriptor["plugin"], dict(descriptor["instance"])
    model = dict(next(m for m in package["manifest"]["models"] if m["id"] == instance["model_id"]))
    model["config_data"] = json.loads(
        inside(package["path"], model["config"]).read_text(encoding="utf-8-sig")
    )
    schema = json.loads(
        inside(package["path"], model["parameter_schema"]).read_text(encoding="utf-8-sig")
    )
    params = {
        key: value["default"]
        for key, value in schema.get("properties", {}).items()
        if "default" in value
    }
    params.update(instance.get("parameters", {}))
    params.update(overrides or {})
    try:
        validate(params, schema)
    except Exception as exc:
        raise PluginError(
            "参数不符合模型约定：" + str(exc).splitlines()[0],
            "INVALID_PARAMETERS",
            "load",
        ) from exc
    instance.update(
        weight_path=instance["weight"]["path"],
        effective_parameters=params,
        execution=dict(threads=threads, profile_id=descriptor["installation"]["profile_id"]),
    )
    sys.path.insert(0, package["path"])
    module, name = package["manifest"]["entrypoint"].split(":")
    plugin = getattr(importlib.import_module(module), name)()
    timing_mode = model.get("capabilities", {}).get("timing_mode", "predict_total")
    if timing_mode == "staged" and not isinstance(plugin, StagedPlugin):
        raise ValueError("声明 staged 计时的插件必须继承 StagedPlugin")
    for method in ("load", "predict", "close"):
        if not callable(getattr(plugin, method, None)):
            raise ValueError("插件缺少接口：" + method)
    try:
        plugin.load(context, model, instance)
    except BaseException:
        try:
            plugin.close()
        except Exception:
            pass
        raise
    return plugin, model, instance, params


def validate_model(path):
    from modeldock_sdk.metadata import collect_model_metadata

    descriptor = json.loads(Path(path).read_text(encoding="utf-8"))
    context = Context("validation", os.environ.get("MODELDOCK_NODE_ID", "local"), Path(path).parent)
    with contextlib.redirect_stdout(sys.stderr):
        plugin, model, instance, params = load(descriptor, context)
        try:
            metadata = dict(
                parameters=params, task=model["task"], **collect_model_metadata(plugin, context)
            )
        finally:
            plugin.close()
    print(json.dumps(metadata, ensure_ascii=False, allow_nan=False))


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def publish(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def run(ident, frame_source=None):
    directory = Path(os.environ["MODELDOCK_DATA_DIR"]) / "jobs" / ident

    def progress(**fields):
        # Only the controller may transition a job. Each line is one complete event.
        with (directory / "progress.jsonl").open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(dict(protocol="worker/1", **fields), allow_nan=False) + "\n")

    progress(pid=os.getpid())
    config = json.loads((directory / "task.json").read_text(encoding="utf-8"))
    context = Context(ident, config["node_id"], directory)
    frames = frame_source(config, directory) if frame_source else None
    plugin = None
    records = []
    failures = 0
    fatal = None
    cancelled = False
    loaded = 0
    params = {}
    loop_started = None
    processing_wall = 0
    try:
        context.raise_if_cancelled()
        if digest(config["instance"]["weight"]["path"]) != config["instance"]["weight"]["sha256"]:
            raise ValueError("权重文件发生变化")
        start = time.perf_counter_ns()
        plugin, model, instance, params = load(
            config, context, config.get("parameters"), config["threads"]
        )
        loaded = (time.perf_counter_ns() - start) / 1e6
        progress(phase="warmup", load_ms=loaded)
        context.phase = "warmup"
        for index in range(config["warmup"]):
            context.raise_if_cancelled()
            value = config["inputs"][index % len(config["inputs"])]
            sample = Sample(str(index).zfill(6), Path(value["path"]), value["sha256"])
            try:
                plugin.predict(sample, params, context)
            except PluginError as exc:
                if exc.scope != "sample":
                    raise
        context.phase = "measurement"
        progress(phase="measurement")
        loop_started = time.perf_counter_ns()
        last_update = 0
        try:
            for index in range(config["iterations"]):
                context.raise_if_cancelled()
                fields, reused = {}, None
                if frames is not None:
                    value, fields, reused = next(frames)
                else:
                    value = config["inputs"][index % len(config["inputs"])]
                    fields["filename"] = Path(value["path"]).name
                record = dict(
                    record_schema="sample-result/1",
                    task_id=ident,
                    sample_id=str(index).zfill(6),
                    status="failed",
                    prediction=None,
                    error=None,
                    timings_ms={},
                    **fields,
                )
                if reused is not None:
                    record.update(
                        status="succeeded",
                        prediction=reused["prediction"],
                        reused_from=reused["task_id"],
                    )
                else:
                    sample = Sample(record["sample_id"], Path(value["path"]), value["sha256"])
                    try:
                        context.timings = {}
                        start = time.perf_counter_ns()
                        prediction = plugin.predict(sample, params, context)
                        elapsed = (time.perf_counter_ns() - start) / 1e6
                        validate_prediction(
                            prediction,
                            model,
                            sample,
                            instance.get("labels"),
                            context.artifacts.registry,
                        )
                        if (
                            sample.sample_id in context.image_sizes
                            and prediction["image_size"] != context.image_sizes[sample.sample_id]
                        ):
                            raise PluginError(
                                "结果尺寸与原图不一致",
                                "INVALID_PREDICTION",
                                "validate",
                                "sample",
                            )
                        timings = dict(
                            decode_ms=None,
                            preprocess_ms=None,
                            inference_ms=None,
                            postprocess_ms=None,
                            sample_total_ms=elapsed,
                        )
                        if model.get("capabilities", {}).get("timing_mode") == "staged":
                            timings.update(context.timings)
                        record.update(status="succeeded", prediction=prediction, timings_ms=timings)
                    except PluginError as exc:
                        if exc.code == "CANCELLED":
                            raise
                        record["error"] = exc.as_dict()
                        if exc.scope != "sample":
                            raise
                # Keep only the small timing/index projection in memory.
                # Persist before publishing the completed count. Forced cancellation
                # must retain every sample already shown as completed in the UI.
                with (directory / "results.jsonl").open("a", encoding="utf-8") as output:
                    if "video_decode_ms" in record:
                        record["timings_ms"]["video_decode_ms"] = record["video_decode_ms"]
                    output.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
                records.append({k: record[k] for k in ("status", "sample_id", "timings_ms")})
                failures += record["status"] != "succeeded"
                if time.monotonic() - last_update > 0.2:
                    progress(completed=len(records), failed=failures)
                    last_update = time.monotonic()
        finally:
            processing_wall = (time.perf_counter_ns() - loop_started) / 1e6
    except PluginError as exc:
        if exc.code == "CANCELLED":
            cancelled = True
        else:
            fatal = exc.as_dict()
    except Exception as exc:
        import traceback

        traceback.print_exc()
        fatal = dict(
            code="PLUGIN_EXECUTION_FAILED",
            message=str(exc),
            phase="execute",
            scope="task",
            retryable=False,
        )
    finally:
        if frames is not None:
            try:
                frames.close()
            except Exception as exc:
                fatal = dict(code="INPUT_CHANGED", message=str(exc), phase="finalize")
        if plugin:
            try:
                plugin.close()
            except Exception as exc:
                context.log("warning", "资源释放失败", dict(message=str(exc)))
    try:
        if digest(config["instance"]["weight"]["path"]) != config["instance"]["weight"]["sha256"]:
            fatal = dict(code="WEIGHT_CHANGED", message="测试期间权重发生变化", phase="finalize")
    except Exception as exc:
        fatal = dict(code="WEIGHT_CHANGED", message=str(exc), phase="finalize")
    success = [r for r in records if r["status"] == "succeeded"]
    metrics = dict(
        count=len(success),
        failed=len(records) - len(success),
        processing_wall_ms=processing_wall,
        load_ms=loaded,
        throughput=len(success) / (processing_wall / 1000) if processing_wall else 0,
        stages={},
    )
    for field in (
        "sample_total_ms",
        "decode_ms",
        "preprocess_ms",
        "inference_ms",
        "postprocess_ms",
        *(("video_decode_ms",) if frame_source else ()),
    ):
        values = [r["timings_ms"][field] for r in success if r["timings_ms"].get(field) is not None]
        metrics["stages"][field] = (
            dict(
                mean=float(np.mean(values)),
                p50=float(np.percentile(values, 50)),
                p95=float(np.percentile(values, 95)),
            )
            if values
            else None
        )
    artifacts_start = time.perf_counter_ns()
    preview_dir = directory / "previews"
    preview_dir.mkdir(exist_ok=True)
    if records:
        progress(phase="artifacts", completed=len(records), failed=metrics["failed"])
    for record in () if frame_source else records:
        if (directory / "cancel").exists():
            cancelled = True
            break
        if record["status"] != "succeeded":
            continue
        try:
            value = config["inputs"][int(record["sample_id"]) % len(config["inputs"])]
            image = context.read_image(Sample(record["sample_id"], Path(value["path"])))
            image.thumbnail((2048, 2048))
            image.save(preview_dir / (record["sample_id"] + ".jpg"), quality=88)
        except Exception as exc:
            context.log("warning", "预览生成失败", dict(message=str(exc)))
    metrics["artifact_write_ms"] = (time.perf_counter_ns() - artifacts_start) / 1e6
    dependencies = {}
    verification_started = time.perf_counter_ns()
    try:
        if not frame_source and any(
            digest(item["path"]) != item["sha256"] for item in config["inputs"]
        ):
            raise ValueError("测试期间输入文件发生变化")
    except Exception as exc:
        fatal = dict(
            code="INPUT_CHANGED",
            message="输入文件验证失败：" + str(exc),
            phase="finalize",
            scope="task",
            retryable=False,
        )
    metrics["input_verification_ms"] = (time.perf_counter_ns() - verification_started) / 1e6
    for distribution in importlib.metadata.distributions():
        name = distribution.metadata.get("Name")
        if name:
            dependencies[name] = distribution.version
    cancelled = cancelled or (directory / "cancel").exists()
    report = dict(
        version="0.1.0",
        task_id=ident,
        parameters=params,
        model_configuration=config.get("model_configuration"),
        input_tensors=config["instance"].get("validation", {}).get("inputs", []),
        providers=config["instance"].get("validation", {}).get("providers"),
        model_name=config["instance"]["name"],
        model_id=config["instance"]["model_id"],
        plugin_version=config["plugin"]["manifest"]["version"],
        plugin_digest=config["plugin"]["digest"],
        weight_sha256=config["instance"]["weight"]["sha256"],
        labels_sha256=(config["instance"].get("label_artifact") or {}).get("sha256"),
        input_manifest_digest=config.get("input_manifest_digest"),
        unique_inputs=len(config["inputs"]),
        iterations=config["iterations"],
        warmup=config["warmup"],
        batch_size=1,
        threads=config["threads"],
        precision="model-defined",
        input_dtype=(config["instance"].get("validation", {}).get("inputs") or [{}])[0].get(
            "dtype",
            (config["instance"].get("validation", {}).get("inputs") or [{}])[0].get(
                "type", "plugin-defined"
            ),
        ),
        environment_fingerprint=config["installation"]["fingerprint"],
        profile=config["installation"]["profile_id"],
        system=platform.platform(),
        python=sys.version.split()[0],
        dependencies=dependencies,
        metrics=metrics,
        resources=[],
        artifacts=list(context.artifacts.registry.values()),
        percentile_method="linear",
        mode="pipeline",
        processing_window="Prediction, result validation and record bookkeeping; excludes loading, warmup, previews and network",
        input_cache="OS file cache; decoded on each execution",
        complete=not cancelled and fatal is None and len(records) == config["iterations"],
        fatal_error=fatal,
    )
    if frame_source:
        report["video"] = {k: v for k, v in config["video"].items() if k not in ("frames", "stamp")}
        report["reused_frames"] = len(config["reuse"])
        report["unique_inputs"] = config["iterations"]
        report["processing_window"] = "Frame extraction, prediction and result bookkeeping"
        report["input_cache"] = "One temporary PNG. Reused predictions excluded from latency."
        metrics["throughput"] = (
            sum(bool(r["timings_ms"]) for r in success) / (processing_wall / 1000)
            if processing_wall
            else 0
        )
    publish(directory / "report.json", report)
    if (directory / "cancel").exists():
        cancelled = True
    state = (
        "CANCELLED"
        if cancelled
        else "FAILED"
        if fatal or not success
        else "PARTIAL_FAILED"
        if len(success) != len(records)
        else "SUCCEEDED"
    )
    publish(
        directory / "outcome.json",
        dict(
            protocol="worker/1",
            state=state,
            phase="finished",
            completed=len(records),
            failed=metrics["failed"],
            metrics=metrics,
            finished_at=time.time(),
            error=fatal["message"] if fatal else None,
        ),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--validate")
    group.add_argument("--task")
    args = parser.parse_args()
    if args.validate:
        validate_model(args.validate)
    else:
        run(args.task)
