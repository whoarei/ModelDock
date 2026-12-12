"""ImageNet-style ResNet ONNX classifier with explicit preprocessing."""

from modeldock_sdk.vision import OnnxVision


class Plugin(OnnxVision):
    """Single RGB input, one logits vector per image."""
