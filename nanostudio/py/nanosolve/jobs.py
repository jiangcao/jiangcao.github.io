"""Background solver jobs for the local server (one at a time, in submission order)."""
from __future__ import annotations

import queue
import secrets
import threading
import time
import traceback

from .kp.params import ModelError


class Cancelled(Exception):
    pass


class Jobs:
    def __init__(self, keep=20, max_pending=4, keep_exports=2):
        self.jobs = {}
        self.keep_exports = keep_exports     # finished jobs whose matrices stay available for export
        self.order = []
        self.keep = keep
        self.q = queue.Queue()
        self.lock = threading.Lock()
        self.max_pending = max_pending
        threading.Thread(target=self._worker, daemon=True, name="nanosolve-worker").start()
        threading.Thread(target=self._warm_up, daemon=True, name="nanosolve-warmup").start()

    def submit(self, request):
        """Queue a validated request; returns the job id, or None when the queue is full."""
        with self.lock:
            pending = sum(1 for j in self.jobs.values() if j["state"] in ("queued", "running"))
        if pending >= self.max_pending:
            return None
        jid = secrets.token_hex(8)          # unguessable job ids
        job = dict(id=jid, state="queued", log=[], created=time.time(), result=None, error=None,
                   cancel=False, request=request, progress=None)
        with self.lock:
            self.jobs[jid] = job
            self.order.append(jid)
            while len(self.order) > self.keep:
                self.jobs.pop(self.order.pop(0), None)
        self.q.put(jid)
        return jid

    def view(self, jid, since=0):
        job = self.jobs.get(jid)
        if job is None:
            return None
        out = {k: job[k] for k in ("id", "state", "error", "progress")}
        out["log"] = job["log"][since:]
        out["log_size"] = len(job["log"])
        out["queue"] = sum(1 for j in self.jobs.values() if j["state"] == "queued")
        if job["state"] == "done":
            out["result"] = job["result"]
        return out

    def export(self, jid, point):
        """npz bytes of the Hamiltonian and overlap matrices of a finished job's bias point.

        Raises KeyError (no such job, or its matrices are no longer kept) or IndexError."""
        from .export import npz_bytes

        job = self.jobs.get(jid)
        snap = job.get("export") if job else None
        if snap is None:
            raise KeyError(jid)
        if not 0 <= point < len(snap["potentials"]):
            raise IndexError(point)
        return npz_bytes(snap, point)

    def cancel(self, jid):
        job = self.jobs.get(jid)
        if job and job["state"] in ("queued", "running"):
            job["cancel"] = True
            if job["state"] == "queued":
                job["state"] = "cancelled"
            return True
        return False

    def _worker(self):
        from .scsp import simulate

        while True:
            jid = self.q.get()
            job = self.jobs.get(jid)
            if job is None or job["state"] != "queued":
                continue
            job["state"] = "running"
            t0 = time.time()

            def progress(msg, **info):
                if job["cancel"]:
                    raise Cancelled()
                job["log"].append(f"{time.time() - t0:6.1f} s  {msg}")
                job["progress"] = info or job["progress"]

            try:
                req = job.pop("request")
                kept = {}
                result = simulate(req["model"], req.get("materials"), progress=progress, mesh=req.get("mesh"),
                                  keep=kept, **(req.get("settings") or {}))
                job["result"] = result
                with self.lock:
                    job["export"] = kept.get("export")
                    done = [j for j in (self.jobs.get(i) for i in self.order) if j and j.get("export") is not None]
                    for old in done[:-self.keep_exports]:
                        old["export"] = None
                job["state"] = "done"
                job["log"].append(f"{time.time() - t0:6.1f} s  done")
            except Cancelled:
                job["state"] = "cancelled"
            except (ModelError, ValueError) as e:
                job["state"] = "error"
                job["error"] = str(e)
            except Exception as e:  # pragma: no cover - reported to the app
                job["state"] = "error"
                job["error"] = f"internal solver error ({type(e).__name__}); details are in the server log"
                traceback.print_exc()        # server side only: no paths or internals to the client

    def _warm_up(self):
        """Import and run the numerical kernels once, so the first real solve does not pay for it."""
        try:
            from .fermi import fd_half, fd_minus_half
            from .kp.models import kane8

            fd_half(0.0)
            fd_minus_half(0.0)
            kane8(1.42, 28.8, 0.34, 0.067, 6.98, 2.06, 2.93).bands_at([[0, 0, 0]])
        except Exception:  # pragma: no cover
            pass
