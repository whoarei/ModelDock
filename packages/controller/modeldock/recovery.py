import os
import signal
import subprocess
import sys
import time
from . import store
from .resources import process_birth


START_TIMEOUT = 30


def abandoned(item, prefix, timestamp):
    started = item.get(timestamp)
    if started is None:
        return False
    age = time.time() - started
    pid = item.get(prefix + "_pid")
    if not pid:
        return age >= START_TIMEOUT
    if age < 3:
        return False
    birth = process_birth(pid)
    return birth != "unknown" and (
        not birth or item.get(prefix + "_birth") not in (None, "unknown", birth)
    )


def reconcile():
    for task in store.active_jobs():
        if not abandoned(task, "supervisor", "created_at"):
            continue
        worker = task.get("worker_pid")
        expected = task.get("worker_birth")
        if worker and expected not in (None, "unknown") and process_birth(worker) == expected:
            try:
                if sys.platform == "win32":
                    store.run_process(
                        ["taskkill", "/PID", str(worker), "/T", "/F"],
                        capture_output=True,
                        timeout=15,
                    )
                else:
                    os.killpg(worker, signal.SIGKILL)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                pass
        if task.get("video"):
            (store.root() / "jobs" / task["id"] / "video-frame.png").unlink(missing_ok=True)
        cancelled = (store.root() / "jobs" / task["id"] / "cancel").exists()
        store.update_job(
            task["id"],
            expected={
                key: task.get(key) for key in ("state", "supervisor_pid", "supervisor_birth")
            },
            state="CANCELLED" if cancelled else "FAILED",
            error="任务监督进程已中断；可查看已保存结果并创建重试任务",
            finished_at=time.time(),
        )
    from .plugins import rollback

    for installation in store.all_items("installation"):
        if installation["state"] in ("preparing", "uninstalling") and abandoned(
            installation, "prepare", "started_at"
        ):
            rollback(installation, "环境操作进程中断，请重试")
