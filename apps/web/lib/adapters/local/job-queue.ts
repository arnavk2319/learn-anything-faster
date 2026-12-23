// In-memory JobQueue. Process-local and lost on restart: the Postgres-backed runner is T-141.
import { randomUUID } from "node:crypto";
import { EnqueueJobSchema, type EnqueueJobInput, type Job, type JobQueue } from "../types";

export class MemoryJobQueue implements JobQueue {
  private byKey = new Map<string, Job>();
  private pending: Job[] = [];
  private claimed = new Set<string>();

  async enqueue(input: EnqueueJobInput) {
    const parsed = EnqueueJobSchema.parse(input);
    const existing = this.byKey.get(parsed.idempotencyKey);
    if (existing) return { job: existing, created: false };
    const job: Job = { id: randomUUID(), ...parsed };
    this.byKey.set(job.idempotencyKey, job);
    this.pending.push(job);
    return { job, created: true };
  }

  async claimNext() {
    const job = this.pending.shift() ?? null;
    if (job) this.claimed.add(job.id);
    return job;
  }

  async complete(id: string) {
    if (!this.claimed.delete(id)) throw new Error(`job ${id} is not claimed`);
  }
}
