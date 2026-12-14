"""Start the locked SDK worker, bridging the two pre-channel SDK releases."""

import importlib.metadata
import json
import os
import runpy
import sys
from pathlib import Path


def main():
    version = importlib.metadata.version("modeldock-sdk")
    sys.argv = ["modeldock_worker", "--task", sys.argv[1]]
    worker = (
        Path(os.environ["MODELDOCK_RESOURCES"])
        / "packages/python-sdk/src/modeldock_worker/__main__.py"
    )
    task = Path(os.environ["MODELDOCK_DATA_DIR"]) / "jobs" / sys.argv[-1] / "task.json"
    if json.loads(task.read_text(encoding="utf-8")).get("video"):
        from .video import worker_frames

        # Keep locked plugin environments unchanged. Only the bundled task loop
        # consumes the controller's temporary file iterator.
        runpy.run_path(str(worker))["run"](sys.argv[-1], worker_frames)
    elif version in ("0.1.0", "0.1.1"):
        # Keep the plugin's SDK, adapter, dependencies and validation entry point.
        # Only replace the legacy task loop which rewrites already published rows.
        runpy.run_path(str(worker), run_name="__main__")
    else:
        runpy.run_module("modeldock_worker", run_name="__main__")


if __name__ == "__main__":
    main()
