import numpy as np
import onnx
import pytest
from onnx import helper, numpy_helper
from modeldock.cli import api, has_builtin_update
from modeldock_sdk import PluginError, validate_model_metadata
from conftest import finish


def spec(path, model_id="detect", **extra):
    return dict(plugin_id="yolo", model_id=model_id, weight_path=str(path), **extra)


def test_old_installations_get_update(environment):
    assert has_builtin_update(dict(id="yolo", version="0.1.1", cached=True))
    assert not has_builtin_update(dict(id="yolo", manifest=dict(version="0.2.0")))
    assert not has_builtin_update(dict(id="yolo", manifest=dict(version="0.10.0")))


def test_unsupported_signatures(environment, fixtures, tmp_path):
    with pytest.raises(ValueError, match="检测输出|YOLO 输出"):
        api("inspect_model", spec(fixtures / "color-classifier.onnx"))
    graph = onnx.load(fixtures / "end-to-end.onnx")
    graph.graph.output.append(graph.graph.input[0])
    path = tmp_path / "multi.onnx"
    onnx.save(graph, path)
    with pytest.raises(ValueError, match="多输出"):
        api("inspect_model", spec(path))
    labels = tmp_path / "labels.txt"
    labels.write_text("only one", encoding="utf8")
    invalid = api(
        "create_model", spec(fixtures / "end-to-end.onnx", "end_to_end", labels_path=str(labels))
    )
    assert invalid["state"] == "invalid" and "类别文件数量" in invalid["error"]


def run(model, fixtures, **parameters):
    assert model["state"] == "ready", model
    job = api(
        "start_task",
        dict(
            model_instance_id=model["id"],
            paths=[str(fixtures / "red.png")],
            mode="single",
            parameters=parameters,
        ),
    )
    return finish(job["id"])


def test_inspect_and_import_end_to_end(environment, fixtures):
    args = spec(fixtures / "end-to-end.onnx")
    before = len(api("state", {})["models"])
    preview = api("inspect_model", args)
    assert len(api("state", {})["models"]) == before
    meta = preview["validation"]
    assert meta["inputs"][0]["shape"] == [1, 3, 320, 480]
    assert meta["outputs"][0]["shape"] == [1, 3, 6]
    info = meta["extensions"]["modeldock"]["weight_info"]
    assert info == dict(
        schema_version="1",
        model_id="end_to_end",
        input_size=[320, 480],
        class_count=2,
        labels=["行人", "汽车"],
    )
    assert api("create_model", args)["state"] == "invalid"
    args.update(model_id=info["model_id"], weight_sha256=preview["sha256"])
    with pytest.raises(ValueError, match="权重发生变化"):
        api("create_model", dict(args, weight_path=str(fixtures / "detection-fixture.onnx")))
    model = api("create_model", args)
    assert model["labels"] == ["行人", "汽车"]
    assert "iou" not in model["validation"]["parameters"]
    model = api("revalidate_model", dict(id=model["id"]))
    result = run(model, fixtures, confidence=0)
    assert result["state"] == "SUCCEEDED", result
    assert result["report"]["model_configuration"]["input_size"] == [320, 480]
    detections = result["results"][0]["prediction"]["detections"]
    assert [d["score"] for d in detections] == pytest.approx([0.9, 0.8])
    assert detections[0]["label"] == "汽车"
    assert detections[0]["bbox_xyxy"] == [120, 80, 600, 400]
    custom = api("create_model", dict(args, labels_path=str(fixtures / "detection-labels.txt")))
    assert custom["labels"] == ["person", "car"]
    limited = run(custom, fixtures, max_detections=1)["results"][0]["prediction"]["detections"]
    assert len(limited) == 1 and limited[0]["label"] == "car"


def test_raw_dynamic_and_legacy(environment, fixtures, tmp_path):
    graph = onnx.load(fixtures / "detection-fixture.onnx")
    for i in [2, 3]:
        graph.graph.input[0].type.tensor_type.shape.dim[i].dim_param = f"d{i}"
    path = tmp_path / "dynamic.onnx"
    onnx.save(graph, path)
    with pytest.raises(ValueError, match="imgsz"):
        api("inspect_model", spec(path))
    helper.set_model_props(graph, {"imgsz": "[480, 960]", "names": '{"1":"car","0":"person"}'})
    onnx.save(graph, path)
    meta = api("inspect_model", spec(path, "end_to_end"))["validation"]
    info = meta["extensions"]["modeldock"]["weight_info"]
    assert info["model_id"] == "detect" and info["input_size"] == [480, 960]
    model = api("create_model", spec(path))
    result = run(model, fixtures)
    assert result["state"] == "SUCCEEDED", result
    rows = result["results"][0]["prediction"]["detections"]
    assert [d["label"] for d in rows] == ["person", "car"]
    assert rows[0]["bbox_xyxy"] == pytest.approx([160 / 3, 160 / 0.75, 480, 640])
    legacy = api("create_model", spec(fixtures / "detection-fixture.onnx", "yolov8s"))
    assert legacy["state"] == "ready" and legacy["labels"] is None
    assert api("revalidate_model", dict(id=legacy["id"]))["state"] == "ready"


def test_end_to_end_no_names_and_bad_ids(environment, fixtures, tmp_path):
    graph = onnx.load(fixtures / "end-to-end.onnx")
    helper.set_model_props(graph, {})
    path = tmp_path / "unnamed.onnx"
    onnx.save(graph, path)
    model = api("create_model", spec(path, "end_to_end"))
    assert model["validation"]["extensions"]["modeldock"]["weight_info"]["class_count"] is None
    result = run(model, fixtures, confidence=0.85)
    rows = result["results"][0]["prediction"]["detections"]
    assert len(rows) == 1 and rows[0]["label"] == "1"
    tensor = graph.graph.node[0].attribute[0].t
    data = numpy_helper.to_array(tensor).copy()
    data[0, 0, 5] = np.float32(0.5)
    tensor.CopyFrom(numpy_helper.from_array(data))
    onnx.save(graph, path)
    bad = run(api("create_model", spec(path, "end_to_end")), fixtures)
    assert bad["state"] == "FAILED"
    assert "类别编号" in bad["results"][0]["error"]["message"]


@pytest.mark.parametrize(
    "props",
    [
        {"names": "['only']"},
        {"names": "{2:'gap'}"},
        {"task": "pose"},
        {"nc": "-1"},
        {"names": "__import__('os').getcwd()"},
    ],
)
def test_bad_metadata(environment, fixtures, tmp_path, props):
    graph = onnx.load(fixtures / "detection-fixture.onnx")
    helper.set_model_props(graph, props)
    path = tmp_path / "bad.onnx"
    onnx.save(graph, path)
    assert api("create_model", spec(path))["state"] == "invalid"


def test_invalid_weight_info():
    info = dict(schema_version="1", model_id="m", input_size=[0, 480])
    with pytest.raises(PluginError, match="input_size"):
        validate_model_metadata(
            dict(schema_version="1", extensions={"modeldock": {"weight_info": info}})
        )
