"""Build the pinned SDK wheel, vendor it, then create/check runtime lockfiles."""

import argparse
import os
import shutil
import subprocess
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--lock", action="store_true")
    args = parser.parse_args()
    env = os.environ.copy()
    env["SOURCE_DATE_EPOCH"] = "1704067200"
    subprocess.run(
        [
            "uv",
            "build",
            "--package",
            "modeldock-sdk",
            "--wheel",
            "--out-dir",
            str(ROOT / "dist"),
        ],
        cwd=ROOT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        env=env,
        check=True,
    )
    version = tomllib.loads((ROOT / "packages/python-sdk/pyproject.toml").read_text())["project"][
        "version"
    ]
    source = ROOT / f"dist/modeldock_sdk-{version}-py3-none-any.whl"
    for plugin in sorted((ROOT / "plugins").iterdir()):
        for project_path in sorted(plugin.glob("runtime/*/pyproject.toml")):
            project = tomllib.loads(project_path.read_text())
            pinned = project["tool"]["uv"]["sources"]["modeldock-sdk"]["path"]
            if Path(pinned).name != source.name:
                print(f"Preserving {plugin.name}'s existing SDK pin: {Path(pinned).name}")
                continue
            target = plugin / "vendor"
            target.mkdir(exist_ok=True)
            shutil.copyfile(source, target / source.name)
            if args.lock:
                subprocess.run(
                    ["uv", "lock", "--project", str(project_path.parent),
                     "--refresh-package", "modeldock-sdk", "--upgrade-package", "modeldock-sdk"],
                    cwd=ROOT, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )


if __name__ == "__main__":
    main()
