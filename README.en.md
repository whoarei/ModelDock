# ModelDock

[简体中文](README.md) | **English**

## Overview

ModelDock is a plugin-based Windows desktop tool for testing models locally or on Linux nodes over SSH. Manage models and runtime environments, test image classification and object detection, inspect results, and compare performance in one interface.

> **Upgrading from 0.3.0 or earlier**　Version 0.4.0 uses a new update signing key. Close the application and run the [0.4.0 Windows x64 installer](https://github.com/whoarei/ModelDock/releases/download/v0.4.0/ModelDock_0.4.0_x64-setup.exe) manually once. You can then use in-app updates again.

## Features

- **Local and remote testing**: Run models locally or on SSH Linux nodes, upload images, and retrieve results.
- **Model plugins**: Includes ONNX classification, YOLO detection, and timm image classification plugins, with a searchable pretrained configuration catalog and model family filters for timm.
- **Isolated environments**: Uses uv to isolate Python environments by node and plugin, with plugin ZIP import and environment installation, repair, and removal.
- **Flexible weight import**: Import local files, HTTP/HTTPS direct links, or official timm pretrained weights, with download progress, cancellation, retries, and optional SHA-256 verification.
- **Multiple test modes**: Select image files or folders and ModelDock automatically chooses single-image or batch testing based on the image count. Separate modes support video and performance testing after warmup. Queue, cancel, and rerun tasks with the same configuration.
- **Visual results**: Switch between original and annotated images, link detection boxes with result lists, filter by class and confidence, zoom and pan, and export PNG results.
- **Performance analysis and comparison**: Inspect per-sample latency, distributions, P50/P95, throughput, stage timings, and process memory samples; compare test conditions.
- **History and reports**: Save model, input, and environment summaries, inspect per-item errors, and export JSON/CSV reports.
- **In-app updates**: Check for stable releases, verify update signatures, and install while preserving models, plugin environments, and test history.

On Windows x64, EfficientNet, YOLO and ResNet ONNX plugins offer CPU and DirectML GPU profiles. Linux SSH nodes and timm use CPU. All profiles use batch size 1. Revalidate instances after switching profiles.

Batch classification accepts a UTF-8 CSV headed `filename,class_id`. Match each unique input filename to a zero-based class index from the model labels. Performance and JSON reports show Top-1 and Top-K accuracy on successful samples and the number excluded. Detection mAP is not supported.

Video mode accepts a video file when FFmpeg and FFprobe are on PATH on the machines that read the video. Sample by time, frame interval, uniform count or every frame. Scroll through thumbnails and click to infer a frame. Compatible single-frame results are reused in batch runs. Keep the original video for history previews.

## Screenshots

Captured from the application's development preview. Test models use synthetic weights to demonstrate the interface and workflow; results and timings do not represent real model accuracy or performance. The interface shown is in Chinese.

### Test workbench

Configure test inputs and inspect detection boxes alongside the result list.

![Test workbench: input configuration, detection boxes, and results](docs/screenshots/workbench.png)

### Model management

Use the pencil icon on a model card to rename the instance or add, replace, or remove its label file. Changes to labels are saved only after validation. Retrying a task uses its original name and labels. Import a new instance to use different weights.

![Model management: classification and detection model instances](docs/screenshots/model-management.png)

### Plugin management

Inspect supported models and runtime profiles, and prepare and maintain isolated environments.

![Plugin management: supported models and isolated runtime environments](docs/screenshots/plugin-management.png)

### Performance analysis

Inspect latency statistics, distributions, and stage timings after warmup.

![Performance analysis: latency distribution, statistics, and stage timings](docs/screenshots/performance.png)
