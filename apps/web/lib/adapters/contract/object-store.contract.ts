import { expect, it } from "vitest";
import type { ObjectStore } from "../types";

export function objectStoreContract(target: () => ObjectStore): void {
  it("round-trips put, get, list and delete", async () => {
    const store = target();
    const dir = `contract/${crypto.randomUUID()}`;
    const body = new TextEncoder().encode("hello object");
    await store.put({ key: `${dir}/a.txt`, body, contentType: "text/plain" });
    await store.put({ key: `${dir}/b.txt`, body });
    const got = await store.get(`${dir}/a.txt`);
    expect(new TextDecoder().decode(got?.body)).toBe("hello object");
    expect(got?.contentType).toContain("text/plain");
    expect(await store.list(`${dir}/`)).toEqual([`${dir}/a.txt`, `${dir}/b.txt`]);
    await store.delete(`${dir}/a.txt`);
    await store.delete(`${dir}/b.txt`);
    expect(await store.get(`${dir}/a.txt`)).toBeNull();
    expect(await store.list(`${dir}/`)).toEqual([]);
  });
  it("delete of a missing key succeeds; get of a missing key is null", async () => {
    const store = target();
    const key = `contract/${crypto.randomUUID()}/missing.txt`;
    await expect(store.delete(key)).resolves.toBeUndefined();
    expect(await store.get(key)).toBeNull();
  });
  it("rejects path traversal and absolute keys", async () => {
    const store = target();
    const body = new Uint8Array([1]);
    await expect(store.put({ key: "../escape", body })).rejects.toThrow();
    await expect(store.put({ key: "/abs", body })).rejects.toThrow();
    await expect(store.put({ key: "a//b", body })).rejects.toThrow();
  });
}
