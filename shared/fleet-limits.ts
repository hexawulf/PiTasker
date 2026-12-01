// Fleet limits shared by the hub and the agent. No imports: the agent bundle
// (dist/agent.mjs) must stay self-contained, so nothing here may pull in zod.

/** The hub refuses an agent snapshot larger than this (JSON bytes). */
export const SNAPSHOT_MAX_BYTES = 1024 * 1024;
