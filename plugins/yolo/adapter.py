"""YOLO ONNX detection. All geometry uses pixels in the letterboxed input."""

import ast
import json

import numpy as np

from modeldock_sdk import PluginError
from modeldock_sdk.vision import OnnxVision


def fail(message):
    raise PluginError(message, "MODEL_LOAD_FAILED", "load")


def metadata_value(metadata, key):
    if key not in metadata:
        return None
    value = metadata[key]
    if len(value) > 1024 * 1024:
        fail(f"ONNX 元数据 {key} 过长")
    try:
        return json.loads(value)
    except ValueError:
        try:
            # Ultralytics also serializes integer-keyed Python dicts and tuples.
            return ast.literal_eval(value)
        except (SyntaxError, ValueError, RecursionError):
            fail(f"ONNX 元数据 {key} 格式无效")


def class_info(metadata):
    names = metadata_value(metadata, "names")
    count = metadata_value(metadata, "nc")
    if count is not None and (type(count) is not int or count < 1):
        fail("ONNX 类别数 nc 无效")
    if names is None:
        return count, None
    if isinstance(names, dict):
        mapping = {str(k): v for k, v in names.items()}
        if any(str(i) not in mapping for i in range(len(names))):
            fail("ONNX 类别编号必须从 0 开始连续排列")
        names = [mapping[str(i)] for i in range(len(names))]
    if (
        not isinstance(names, (tuple, list))
        or not names
        or any(not isinstance(s, str) or not s.strip() or "\n" in s or "\r" in s for s in names)
    ):
        fail("ONNX 类别名称无效")
    if count is not None and count != len(names):
        fail("ONNX 类别数与类别名称不一致")
    return len(names), [name.strip() for name in names]


def image_size(shape, metadata):
    if len(shape) != 4 or any(
        isinstance(dim, int) and dim != expected for dim, expected in zip(shape, (1, 3))
    ):
        fail("只接受 batch=1 的 RGB NCHW 图像输入")
    size = shape[2:]
    if not all(isinstance(d, int) for d in size):
        hint = metadata_value(metadata, "imgsz")
        if type(hint) is int:
            hint = [hint, hint]
        if not isinstance(hint, (list, tuple)) or len(hint) != 2:
            fail("动态输入缺少有效的 imgsz，请导出固定尺寸或提供高、宽元数据")
        size = [d if isinstance(d, int) else hint[i] for i, d in enumerate(size)]
    if any(type(d) is not int or d <= 0 for d in size):
        fail("模型输入高度和宽度必须为正整数")
    return size


class Plugin(OnnxVision):
    def load(self, context, model, instance):
        try:
            super().load(context, model, instance)
        except Exception as exc:
            if (
                instance.get("execution", {}).get("profile_id") == "onnx-directml"
                and "fallback to CPU EP" in str(exc)
            ):
                raise PluginError(
                    "此权重有算子需要 CPU，当前 DirectML 方案禁止回退。"
                    "请在插件管理中切换至 onnx-cpu 后重新导入。",
                    "PROVIDER_UNAVAILABLE",
                    "load",
                ) from exc
            raise

    def validate_io(self, instance):
        self.info = None
        if self.model.get("extensions", {}).get("modeldock", {}).get("legacy"):
            return super().validate_io(instance)

        inputs, outputs = self.session.get_inputs(), self.session.get_outputs()
        if len(inputs) != 1 or inputs[0].type != "tensor(float)":
            fail("YOLO 检测需要单个 float32 图像输入")
        if len(outputs) != 1 or outputs[0].type != "tensor(float)":
            fail("需要单个 float32 检测输出 [1,4+C,N] 或 [1,N,6]，不支持多输出模型")
        metadata = self.session.get_modelmeta().custom_metadata_map
        if metadata.get("task", "detect") != "detect":
            fail("ONNX 任务类型不是目标检测")
        self.input_name = inputs[0].name
        size = image_size(inputs[0].shape, metadata)
        self.config = dict(self.config, input_size=size)
        count, names = class_info(metadata)
        shape = outputs[0].shape
        if len(shape) != 3 or isinstance(shape[0], int) and shape[0] != 1:
            fail("YOLO 输出必须为 [1,4+C,N] 或 [1,N,6]")
        if not all(isinstance(d, int) for d in shape[1:]):
            probe = np.zeros((1, 3, *size), np.float32)
            shape = self.session.run(None, {self.input_name: probe})[0].shape
            if len(shape) != 3 or shape[0] != 1:
                fail("动态检测输出必须为 [1,4+C,N] 或 [1,N,6]")
        channels, last = shape[1:]
        if last == 6:
            if channels == 6 and count in (None, 2):
                fail("输出 [1,6,6] 存在歧义，请调整导出候选数")
            model_id = "end_to_end"
        else:
            if channels < 5 or last < 1 or (channels > last >= 5 and count != channels - 4):
                fail("无法识别输出，请使用 [1,4+C,N] 或 [1,N,6] 检测导出")
            if count is not None and count != channels - 4:
                fail("类别数与通用检测输出通道数不一致")
            count = channels - 4
            model_id = "detect"
        if not instance.get("inspect_only") and model_id != self.model["id"]:
            fail("所选检测格式与权重不一致，请重新识别权重")
        if count is not None:
            self.check_classes(count)
        self.labels = self.labels or names
        self.info = dict(
            schema_version="1", model_id=model_id, input_size=size, class_count=count, labels=names
        )

    def describe(self, context):
        data = super().describe(context)
        if self.info:
            data["extensions"] = {"modeldock": {"weight_info": self.info}}
        return data

    def postprocess(self, outputs, sample, params, context):
        if not self.info:
            return super().postprocess(outputs, sample, params, context)
        if self.config["external_nms"]:
            if outputs.ndim != 3 or outputs.shape[1] != 4 + self.info["class_count"]:
                raise PluginError("检测输出通道数变化", "INVALID_PREDICTION", scope="sample")
            return super().postprocess(outputs, sample, params, context)

        if outputs.ndim != 3 or outputs.shape[0] != 1 or outputs.shape[2] != 6:
            raise PluginError("端到端输出必须为 [1,N,6]", "INVALID_PREDICTION", scope="sample")
        rows = outputs[0]
        if not np.isfinite(rows).all() or np.any((rows[:, 4] < 0) | (rows[:, 4] > 1)):
            raise PluginError("检测值非有限或置信度超出 0–1", "INVALID_PREDICTION", scope="sample")
        # Ignore zero-padded slots even at confidence=0. These rows are already final.
        rows = rows[(rows[:, 4] > 0) & (rows[:, 4] >= params["confidence"])]
        ids = rows[:, 5]
        count = self.info["class_count"] or (len(self.labels) if self.labels else None)
        if np.any(ids < 0) or np.any(ids != np.floor(ids)) or np.any(ids >= (count or 2**63)):
            raise PluginError("端到端检测类别编号无效", "INVALID_PREDICTION", scope="sample")
        return dict(
            result_schema=self.model["result_schema"],
            sample_id=sample.sample_id,
            task=self.model["task"],
            image_size=self.size,
            detections=self.detections(
                rows[:, :4], rows[:, 4], ids.astype(np.int64), params, apply_nms=False
            ),
        )
