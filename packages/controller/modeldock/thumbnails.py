"""Generate a bounded page of input thumbnails outside the inference worker."""

import base64
import io
import json
import sys
from pathlib import Path


def render(paths):
    from PIL import Image, ImageOps

    urls = []
    for path in paths:
        try:
            if not Path(path).is_file():
                urls.append(None)
                continue
            with Image.open(path) as image:
                image.thumbnail((256, 256))
                output = io.BytesIO()
                ImageOps.exif_transpose(image).convert("RGB").save(output, "JPEG", quality=80)
                urls.append(
                    "data:image/jpeg;base64," + base64.b64encode(output.getvalue()).decode()
                )
        except Exception:
            # Keep unreadable images selectable so inference can report the actual error.
            urls.append(None)
    return urls


def thumbnails(args):
    from . import store
    from .tasks import IMAGE_SUFFIXES

    ident = args.get("task_id")
    items = args["sample_ids"] if ident else args["paths"]
    if not isinstance(items, list) or not 1 <= len(items) <= 50:
        raise ValueError("每次可读取 1 至 50 张缩略图")
    if ident:
        job = store.job(ident)
        directory = store.root() / "jobs" / job["id"]
        config = json.loads((directory / "task.json").read_text(encoding="utf-8"))
        if config.get("video"):
            from . import video

            return video.thumbnails(Path(config["paths"][0]), config["video"], items)
        paths = []
        for sample_id in items:
            if (
                not isinstance(sample_id, str)
                or len(sample_id) != 6
                or not sample_id.isdecimal()
                or int(sample_id) >= len(config["paths"])
            ):
                raise ValueError("样本标识无效")
            preview = directory / "previews" / (sample_id + ".jpg")
            paths.append(str(preview) if preview.is_file() else config["paths"][int(sample_id)])
    else:
        paths = items
    if any(Path(p).suffix.lower() not in IMAGE_SUFFIXES for p in paths):
        raise ValueError("图片格式不支持")

    try:
        return render(paths)
    except ImportError:
        # Packaged and SSH controllers run on a standard-library interpreter.
        # Use Pillow from a prepared SDK environment in a separate process.
        for env in store.all_items("installation"):
            if env["state"] == "ready" and Path(env["python"]).is_file():
                output = store.command_output(
                    [env["python"], "-I", __file__],
                    input=json.dumps(paths).encode(),
                    timeout=120,
                )
                return json.loads(output)
        return browser_images(paths)


def browser_images(paths):
    """Allow browsing common formats before the first SDK environment is installed."""
    urls = []
    budget = 32 * 1024**2
    for path in map(Path, paths):
        url = None
        try:
            if path.is_file() and path.stat().st_size <= budget:
                with path.open("rb") as stream:
                    data = stream.read(budget + 1)
                if len(data) > budget:
                    urls.append(None)
                    continue
                for magic, mime in (
                    (b"\xff\xd8\xff", "jpeg"),
                    (b"\x89PNG\r\n\x1a\n", "png"),
                    (b"BM", "bmp"),
                    (b"RIFF", "webp"),
                ):
                    if data.startswith(magic) and (mime != "webp" or data[8:12] == b"WEBP"):
                        url = f"data:image/{mime};base64," + base64.b64encode(data).decode()
                        budget -= len(data)
                        break
        except OSError:
            pass
        urls.append(url)
    return urls


if __name__ == "__main__":
    print(json.dumps(render(json.load(sys.stdin))))
