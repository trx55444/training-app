export const RESUME_KEY = "training_workout_resume";
const key = (id: number | string, account: string) => account ? `training_workout_${account}_${id}` : `training_workout_${id}`;
const resumeKey = (account: string) => account ? `${RESUME_KEY}_${account}` : RESUME_KEY;

export function accountKey(token: string): string {
  return /^v1\.([0-9a-f]{32})\.[A-Za-z0-9_-]+$/.exec(token)?.[1] || "";
}

export type Checkpoint = {
  sessionId: number | string; index: number; done: Record<string, any>;
  draft: any; restUntil: string | null; savedAt: string; items: any[];
};
export type SaveJob = { id: string; kind: "draft" | "advance" | "rest" | "exit" | "complete"; checkpoint: Checkpoint };
export type SyncState = { status: "saved" | "local" | "saving" | "offline" | "retry" | "conflict" | "login" | "storage"; pendingCommand: boolean };
type Cache = Checkpoint & { version: 2; revision: number; queue: SaveJob[] };

export function readWorkoutCache(id: number | string, account = ""): any {
  try { return JSON.parse(localStorage.getItem(key(id, account)) || "null"); } catch { return null; }
}
export function resumableWorkout(account = ""): Cache | null {
  try {
    const id = localStorage.getItem(resumeKey(account));
    const cache = id ? readWorkoutCache(id, account) : null;
    return cache?.version === 2 && cache.queue?.length && cache.items?.length ? cache : null;
  } catch { return null; }
}

// One durable, ordered outbox per session. A lost reply is retried with the same ID.
export class WorkoutSync {
  private queue: SaveJob[];
  private checkpointValue: Checkpoint;
  private revision: number;
  private running = false;
  private disposed = false;
  private paused = false;
  private pausedForAccess = false;
  private failureCount = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private abort: AbortController | null = null;
  private waiters = new Map<string, { resolve: (value: any) => void; reject: (error: any) => void }>();
  private state: SyncState;

  constructor(checkpoint: Checkpoint, revision: number, queue: SaveJob[],
    private send: (path: string, options: RequestInit) => Promise<any>,
    private changed: (state: SyncState) => void,
    private acknowledged: (job: SaveJob, result: any) => void,
    private account = "") {
    this.checkpointValue = checkpoint;
    this.revision = revision;
    this.queue = queue;
    this.state = { status: queue.length ? "local" : "saved", pendingCommand: this.hasCommand() };
    if (this.persist()) this.publish(this.state.status);
    window.addEventListener("online", this.online);
    window.addEventListener("offline", this.offline);
    document.addEventListener("visibilitychange", this.visible);
    window.addEventListener("pagehide", this.hidden);
    window.addEventListener("pageshow", this.online);
    if (queue.length) this.timer = setTimeout(() => void this.flush(), 0);
  }

  hasCommand() { return this.queue.some((job) => job.kind !== "draft"); }
  getStatus() { return this.state.status; }

  private publish(status: SyncState["status"]) {
    this.state = { status, pendingCommand: this.hasCommand() };
    if (!this.disposed) this.changed(this.state);
  }

  private persist() {
    try {
      // Set the pointer first: a failed cache write must not leave a new job
      // on disk after enqueue reports that it could not preserve the result.
      localStorage.setItem(resumeKey(this.account), String(this.checkpointValue.sessionId));
      localStorage.setItem(key(this.checkpointValue.sessionId, this.account), JSON.stringify({
        ...this.checkpointValue, version: 2, revision: this.revision, queue: this.queue,
      }));
      return true;
    } catch {
      this.publish("storage");
      return false;
    }
  }

  checkpoint(value: Checkpoint) {
    if (this.hasCommand()) return;
    const contents = ({ index, done, draft, restUntil }: Checkpoint) => JSON.stringify({ index, done, draft, restUntil });
    if (contents(value) === contents(this.checkpointValue)) return;
    if (this.paused) {
      this.checkpointValue = value;
      this.persist();
      return;
    }
    // Persist the job now; only its network request is debounced. Mobile can
    // discard a hidden tab without allowing the debounce callback to run.
    void this.enqueue("draft", value, true).catch(() => undefined);
  }

  enqueue(kind: SaveJob["kind"], checkpoint: Checkpoint, deferred = false) {
    if (this.hasCommand()) return Promise.reject(new Error("Zapis poprzedniej operacji jeszcze trwa"));
    if (this.paused) return Promise.reject(new Error("Najpierw rozwiaz problem zapisu"));
    const previousQueue = [...this.queue];
    const previousCheckpoint = this.checkpointValue;
    const job: SaveJob = { id: crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`, kind, checkpoint };
    // Coalesce queued drafts, but never replace the request already in flight.
    const tail = this.queue[this.queue.length - 1];
    if (kind === "draft" && tail?.kind === "draft" && (!this.running || this.queue.length > 1)) {
      this.queue.pop();
    }
    this.checkpointValue = checkpoint;
    this.queue.push(job);
    if (!this.persist()) {
      this.queue = previousQueue;
      this.checkpointValue = previousCheckpoint;
      return Promise.reject(new Error("Brak miejsca na lokalny zapis. Nie zamykaj tej karty."));
    }
    if (!this.queue.includes(tail) && tail) {
      this.waiters.get(tail.id)?.resolve({ superseded: true });
      this.waiters.delete(tail.id);
    }
    const pending = new Promise((resolve, reject) => this.waiters.set(job.id, { resolve, reject }));
    this.publish(navigator.onLine ? "local" : "offline");
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (deferred) this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, 700);
    else void this.flush();
    return pending;
  }

  retry() {
    if (this.paused || this.disposed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.flush();
  }

  // Renewing Cloudflare access can release only that pause. A revision conflict
  // or expired Training App account still requires its existing recovery flow.
  resumeAfterAccess() {
    if (this.pausedForAccess) { this.pausedForAccess = false; this.paused = false; }
    this.retry();
  }

  private online = () => this.retry();
  private offline = () => { if (this.queue.length || this.state.status === "local") this.publish("offline"); };
  private hidden = () => this.retry();
  private visible = () => this.retry();

  private async flush() {
    if (this.running || this.disposed || this.paused || !this.queue.length) return;
    if (!navigator.onLine) { this.failed(new Error("Brak polaczenia")); return; }
    this.running = true;
    this.publish("saving");
    const job = this.queue[0];
    this.abort = new AbortController();
    const timeout = setTimeout(() => this.abort?.abort(), 10000);
    try {
      const result = await this.send(`/api/workout-session/${job.kind === "complete" ? "complete" : "progress"}`, {
        method: "POST", signal: this.abort.signal,
        body: JSON.stringify({ session_id: job.checkpoint.sessionId, current_step_index: job.checkpoint.index,
          expected_revision: this.revision, request_id: job.id,
          progress: { done: job.checkpoint.done, currentStepIndex: job.checkpoint.index, draft: job.checkpoint.draft,
            restUntil: job.checkpoint.restUntil, savedAt: job.checkpoint.savedAt } }),
      });
      if (this.disposed) return;
      this.queue.shift();
      this.revision = Number(result.revision ?? this.revision);
      this.failureCount = 0;
      const durable = job.kind === "complete" ? this.clear() : this.persist();
      this.waiters.get(job.id)?.resolve(result);
      this.waiters.delete(job.id);
      this.acknowledged(job, result);
      if (durable) this.publish(this.queue.length || this.checkpointValue.savedAt !== job.checkpoint.savedAt ? "local" : "saved");
    } catch (error: any) {
      if (!this.disposed) this.failed(error);
    } finally {
      clearTimeout(timeout);
      this.abort = null;
      this.running = false;
    }
    if (!this.disposed && !this.paused && this.queue.length && !this.timer) void this.flush();
  }

  private failed(error: any) {
    const code = error.status;
    this.pausedForAccess = error.message === "ACCESS_EXPIRED";
    this.paused = Boolean(code && code >= 400 && code < 500 && code !== 408 && code !== 429) || error.message === "ACCESS_EXPIRED";
    this.publish(code === 401 || code === 403 || error.message === "ACCESS_EXPIRED" ? "login" : this.paused ? "conflict" : navigator.onLine ? "retry" : "offline");
    this.waiters.forEach(({ reject }) => reject(error));
    this.waiters.clear();
    if (!this.paused) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, Math.min(30000, 1000 * 2 ** this.failureCount++));
    }
  }

  archiveAndClear() {
    // Keep the conflicting local results before the user chooses the server copy.
    const cached = localStorage.getItem(key(this.checkpointValue.sessionId, this.account));
    if (cached) localStorage.setItem(`${key(this.checkpointValue.sessionId, this.account)}_conflict_${Date.now()}`, cached);
    this.clear();
  }
  clear() {
    try {
      localStorage.removeItem(key(this.checkpointValue.sessionId, this.account));
      if (localStorage.getItem(resumeKey(this.account)) === String(this.checkpointValue.sessionId)) localStorage.removeItem(resumeKey(this.account));
      return true;
    } catch { this.publish("storage"); return false; }
  }
  dispose() {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.abort?.abort();
    this.waiters.forEach(({ reject }) => reject(new Error("Karta zamknieta; zapis pozostaje lokalnie")));
    this.waiters.clear();
    window.removeEventListener("online", this.online);
    window.removeEventListener("offline", this.offline);
    document.removeEventListener("visibilitychange", this.visible);
    window.removeEventListener("pagehide", this.hidden);
    window.removeEventListener("pageshow", this.online);
  }
}
