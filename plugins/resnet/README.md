# ResNet ONNX 图像分类

ResNet-18、34、50、101 和 152 共享一套 ImageNet 输入约定。单张 RGB 图按短边 256 双三次缩放，中心裁剪至 224×224，按配置标准化后输入 float32 NCHW。首个输出应为 [1, C] 的 logits。导入校验检查输入输出形状、类别数和 Top-K，无法仅凭张量形状确认网络深度。使用训练时的类别顺序，每行一个标签。

Windows 和 Linux 的默认方案为 onnx-cpu。Windows x64 可选择 onnx-directml，在默认 DirectML 设备上执行。模型、驱动或算子不兼容时请显式切换回 CPU 并重新验证。此插件不附带权重。合成测试图仅验证协议与流程。
