import { expect, it } from "vitest";
import type { JobQueue } from "../types";

export function jobQueueContract(target: () => JobQueue): void {
  it("enqueues idempotently: the same key twice yields one job", async () => {
    const q = target();
    const key = crypto.randomUUID();
    const first = await q.enqueue({ name: "send-invite", payload: { n: 1 }, idempotencyKey: key });
    const second = await q.enqueue({ name: "send-invite", payload: { n: 2 }, idempotencyKey: key });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    const claimed = [];
    for (let j = await q.claimNext(); j; j = await q.claimNext()) claimed.push(j);
    expect(claimed.filter((j) => j.idempotencyKey === key)).toHaveLength(1);
  });
  it("hands a job out once and completes it", async () => {
    const q = target();
    const { job } = await q.enqueue({ name: "x", idempotencyKey: crypto.randomUUID() });
    const claimed = await q.claimNext();
    expect(claimed?.id).toBe(job.id);
    expect(await q.claimNext()).toBeNull();
    await expect(q.complete(job.id)).resolves.toBeUndefined();
    await expect(q.complete(job.id)).rejects.toThrow();
  });
  it("rejects a job without an idempotency key", async () => {
    const q = target();
    // @ts-expect-error deliberately missing field to prove runtime validation
    await expect(q.enqueue({ name: "x" })).rejects.toThrow();
  });
}
