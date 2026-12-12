import zod from "zod";
import { AssistantMessageBlockSchema } from "./common";

/**
 * Sequenced stream deltas (docs/issues/stream-deltas). A streaming assistant
 * message used to be re-sent whole on every token; past a few hundred KB that
 * is most of the traffic. A client that subscribes to `chat.stream.delta`
 * instead receives numbered changes per message and rebuilds the snapshot.
 */

export const StreamDeltaOpSchema = zod.discriminatedUnion("op", [
  /** The whole message: the first delta of a stream, or a resync. */
  zod.object({ op: zod.literal("reset"), blocks: zod.array(AssistantMessageBlockSchema) }),
  /** Replace (or add, at the end) one block. */
  zod.object({ op: zod.literal("set"), index: zod.number().int().nonnegative(), block: AssistantMessageBlockSchema }),
  /** Append text to a string field of one block (`path` is e.g. ["content"] or ["tool_call", "response"]). */
  zod.object({
    op: zod.literal("append"),
    index: zod.number().int().nonnegative(),
    path: zod.array(zod.string()).min(1).max(2),
    text: zod.string(),
  }),
  /** Drop blocks from `length` on. */
  zod.object({ op: zod.literal("truncate"), length: zod.number().int().nonnegative() }),
]);

export type StreamDeltaOp = zod.infer<typeof StreamDeltaOpSchema>;
type Block = Record<string, unknown>;

/** True when `next` is `prev` with text appended to exactly one string field (one level of nesting). */
function findAppend(prev: Block, next: Block): { path: Array<string>; text: string } | null {
  let found: { path: Array<string>; text: string } | null = null;
  for (const key of new Set([...Object.keys(prev), ...Object.keys(next)])) {
    const before = prev[key];
    const after = next[key];
    if (Object.is(before, after)) {
      continue;
    }
    if (found) {
      return null;
    }
    if (typeof before === "string" && typeof after === "string" && after.startsWith(before)) {
      found = { path: [key], text: after.slice(before.length) };
      continue;
    }
    if (
      before &&
      after &&
      typeof before === "object" &&
      typeof after === "object" &&
      !Array.isArray(before) &&
      !Array.isArray(after)
    ) {
      const nested = findAppend(before as Block, after as Block);
      if (nested && nested.path.length === 1) {
        found = { path: [key, ...nested.path], text: nested.text };
        continue;
      }
    }
    return null;
  }
  return found;
}

/**
 * Previous state of one stream for diffing: each block's JSON (to skip
 * unchanged blocks cheaply) and a detached copy (to find appends).
 */
export interface StreamDiffState {
  json: Array<string>;
  blocks: Array<Block>;
}

export function diffStreamBlocks(
  prev: StreamDiffState | null,
  next: ReadonlyArray<unknown>,
): { ops: Array<StreamDeltaOp>; state: StreamDiffState } {
  const json = next.map((block) => JSON.stringify(block));
  if (!prev) {
    const blocks = json.map((item) => JSON.parse(item) as Block);
    return {
      ops: [{ op: "reset", blocks: blocks as Array<zod.infer<typeof AssistantMessageBlockSchema>> }],
      state: { json, blocks },
    };
  }
  const ops: Array<StreamDeltaOp> = [];
  const blocks = prev.blocks.slice(0, next.length);
  if (next.length < prev.json.length) {
    ops.push({ op: "truncate", length: next.length });
  }
  for (let index = 0; index < next.length; index += 1) {
    if (prev.json[index] === json[index]) {
      continue;
    }
    const detached = JSON.parse(json[index]!) as Block;
    const append = index < prev.blocks.length ? findAppend(prev.blocks[index]!, detached) : null;
    ops.push(
      append
        ? { op: "append", index, path: append.path, text: append.text }
        : { op: "set", index, block: detached as zod.infer<typeof AssistantMessageBlockSchema> },
    );
    blocks[index] = detached;
  }
  return { ops, state: { json, blocks } };
}

/** Applies ops to a snapshot; changed blocks are copied, unchanged ones shared. */
export function applyStreamDelta<B>(blocks: ReadonlyArray<B>, ops: ReadonlyArray<StreamDeltaOp>): Array<B> {
  let result = blocks.slice();
  for (const op of ops) {
    if (op.op === "reset") {
      result = op.blocks.map((block) => ({ ...block })) as Array<B>;
    } else if (op.op === "truncate") {
      result = result.slice(0, op.length);
    } else if (op.op === "set") {
      if (op.index > result.length) {
        throw new Error(`Stream delta gap: set at ${op.index} on ${result.length} blocks`);
      }
      result[op.index] = { ...op.block } as B;
    } else {
      const current = result[op.index] as Block | undefined;
      if (!current) {
        throw new Error(`Stream delta gap: append at ${op.index} on ${result.length} blocks`);
      }
      const [first, second] = op.path as [string, string | undefined];
      if (second === undefined) {
        result[op.index] = { ...current, [first]: `${(current[first] as string | undefined) ?? ""}${op.text}` } as B;
      } else {
        const inner = (current[first] as Block | undefined) ?? {};
        result[op.index] = {
          ...current,
          [first]: { ...inner, [second]: `${(inner[second] as string | undefined) ?? ""}${op.text}` },
        } as B;
      }
    }
  }
  return result;
}
