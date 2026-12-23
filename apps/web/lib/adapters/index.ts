// The only module app code may import from the adapters folder (enforced by tests/tools/adapter-boundary.test.ts).
export * from "./types";
export { assertAdapterConfig, createAdapters, getAdapters, type AdapterSet } from "./registry";
