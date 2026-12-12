"""Controller side of the local, append-only worker/1 channel."""

import json
import time

from . import store, results


class WorkerChannel:
    def __init__(self, ident, directory):
        self.ident = ident
        self.directory = directory
        self.offset = 0
        self.pid = None

    def drain(self):
        path = self.directory / "progress.jsonl"
        if not path.exists():
            return
        changes = {}
        with path.open("rb") as stream:
            stream.seek(self.offset)
            for line in stream:
                if not line.endswith(b"\n"):
                    break
                event = json.loads(line)
                if event.pop("protocol", None) != "worker/1":
                    raise ValueError("不支持的 Worker 协议")
                if "pid" in event:
                    self.pid = int(event["pid"])
                    changes["sample_pid"] = self.pid
                if event.get("phase") == "warmup":
                    changes["state"] = "RUNNING"
                for key in ("phase", "load_ms", "completed", "failed"):
                    if key in event:
                        changes[key] = event[key]
                self.offset += len(line)
        if changes:
            store.update_job(self.ident, **changes)

    def finish(self):
        result = json.loads((self.directory / "outcome.json").read_text(encoding="utf-8"))
        if result.get("protocol") != "worker/1" or result.get("state") not in store.TERMINAL:
            raise ValueError("无效的 Worker 终态")
        changes = {
            key: result[key]
            for key in ("state", "phase", "completed", "failed", "metrics", "error")
        }
        if (self.directory / "cancel").exists():
            changes["state"] = "CANCELLED"
        report_path = self.directory / "report.json"
        report = json.loads(report_path.read_text(encoding="utf-8"))
        if report["task_id"] != self.ident:
            raise ValueError("报告与任务不匹配")
        job = store.job(self.ident)
        report["resources"] = job.get("resources", [])
        report["sample_pid"] = job.get("sample_pid")
        if changes["state"] in ("FAILED", "CANCELLED"):
            report["complete"] = False
        results.summarize(self.directory, report)
        if (self.directory / "cancel").exists():
            changes["state"] = "CANCELLED"
            report["complete"] = False
        store.write_json(report_path, report)
        store.update_job(self.ident, finished_at=time.time(), **changes)
