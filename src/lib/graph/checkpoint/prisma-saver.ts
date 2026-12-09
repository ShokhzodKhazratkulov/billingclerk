import "server-only";

import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  WRITES_IDX_MAP,
  copyCheckpoint,
  getCheckpointId,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointPendingWrite,
  type CheckpointTuple,
  type PendingWrite,
} from "@langchain/langgraph-checkpoint";
import { withOrg } from "../../with-org";
import { parseGraphThreadId } from "../thread-id";

/**
 * AN RLS-NATIVE CHECKPOINT SAVER FOR `InboxCheckpoint` / `InboxCheckpointWrite`.
 *
 * READ `docs/INBOX_CONTRACT.md` §0 FIRST, because it is the reason this file is
 * allowed to be as small as it is:
 *
 *   > LangGraph's checkpointer is NOT exactly-once — it has no idempotency key,
 *   > no CAS against domain state, and no honest `Unknown` terminal. The command
 *   > ledger is never redundant.
 *
 * A checkpoint records what a graph was THINKING. It does not record what
 * happened to the money. Nothing in this file may ever be cited as evidence that
 * an effect did or did not commit; `InboxCommand` is the row that survives the
 * window between an irreversible side effect and the write that remembers it.
 * This saver's whole job is to lose no *deliberation*, and to be incapable of
 * showing one tenant another's.
 *
 * FIVE DESIGN DECISIONS, EACH WITH ITS REASON
 *
 * 1. **Every statement runs inside `withOrg`.** RLS is the wall: the policies on
 *    both tables are `FORCE`d and keyed on the `app.current_org` GUC, so a query
 *    that forgets its `orgId` filter returns zero rows rather than another
 *    tenant's. The `where: { orgId }` filters below stay as defense in depth
 *    (repo standard), never as the isolation mechanism.
 *
 * 2. **The thread id's org prefix is asserted against the GUC org on every
 *    call.** That is the TRIPWIRE, not the wall (`thread-id.ts` explains why).
 *    Without it, a thread id built for org A and passed under org B's config
 *    would read as "no checkpoint exists" and the graph would silently restart
 *    from nothing — a data-shaped bug wearing a cold-start's clothes. It throws.
 *
 *    ⚠️ **AND THE TRIPWIRE'S LIMIT, STATED PLAINLY, BECAUSE IT IS EASY TO
 *    OVERREAD.** It proves one thing only: that the thread id and the config
 *    name the SAME org. It cannot tell whether that org is the caller's. An
 *    attacker who supplies BOTH halves — `configurable.orgId = victimOrg` and a
 *    thread id built for `victimOrg` — passes the tripwire, and then `withOrg`
 *    faithfully sets the GUC to the victim's org and RLS faithfully shows them
 *    the victim's rows. RLS is a wall between TENANTS, not a check on who you
 *    claim to be. Therefore: **`configurable.orgId` MUST be derived from the
 *    authenticated session** (`requireOrgSession` / the resolved membership),
 *    never from a request body, a query parameter, a job payload, or anything
 *    else a client can influence. That is the caller's obligation and this file
 *    cannot discharge it — the wall here is the caller's honesty. R10 wires the
 *    first real callers; each one must be able to name the session it read the
 *    org from. (DEFECT_LOG C-6 / the client-supplied-pointer IDOR class.)
 *
 * 3. **The saver is PINNED to one `(graphKey, graphVersion)`.** A thread id
 *    naming a different graph or version is refused, which is
 *    `prisma/schema.prisma`'s stated intent for `graphVersion` ("a redeployed
 *    graph can refuse a checkpoint it did not write") made structural. One saver
 *    instance therefore serves exactly one compiled graph.
 *
 * 4. **Whole-checkpoint single-row serialization**, not the reference saver's
 *    blob-splitting per channel (the schema comment says so, and this is the
 *    code that honours it): far less code, zero raw SQL — which is DEFECT_LOG
 *    C-20's standing prevention applied by construction, since there is no raw
 *    primitive here whose first real execution could be in production.
 *
 * 5. **`deleteThread` throws.** See the method.
 *
 * NOT DECIDED HERE, AND DELIBERATELY SO: how a graph run is scheduled, leased,
 * or made idempotent. R9 is a quarantined install — no production graph, no
 * wiring into the tick, no UI.
 *
 * ⚠️ NESTING: each method opens its OWN `withOrg` transaction, because LangGraph
 * calls the checkpointer at arbitrary points during a superstep. A caller must
 * therefore never run a graph *inside* an outer `withOrg` transaction — that
 * would nest interactive transactions on the pool. R10 owns that boundary.
 *
 * ⚠️ DURABILITY: this saver only stores what it is HANDED. LangGraph's default
 * durability is `"async"`, under which the loop advances past a superstep whose
 * checkpoint write is still in flight, so a process death mid-run loses it. Runs
 * must go through `invokeGraphDurably` (`src/lib/graph/invoke.ts`), which pins
 * `durability: "sync"`. No amount of correctness here substitutes for that pin.
 */

export interface PrismaCheckpointSaverPin {
  /** Matches `InboxItem.graphKey` / `InboxCheckpoint.graphKey`, and the thread id's `g:` segment. */
  graphKey: string;
  /** Matches `InboxCheckpoint.graphVersion`, and the thread id's leading `v` segment. */
  graphVersion: string;
  /**
   * Override for `LIST_SCAN_CEILING`. EXISTS SO THE CEILING'S THROW HAS REAL
   * EXECUTIONS: seeding 10 001 checkpoints in a test to prove one `if` is a cost
   * nobody pays, so the test lowers the ceiling instead and the production
   * default stays where it is. Untuned in production code — DEFECT_LOG C-20 is
   * exactly the class where a guard ships having never once run.
   */
  listScanCeiling?: number;
}

/**
 * Ceiling on rows examined by one `list()` call, and the boundary THROWS rather
 * than truncating: a silently short list reads as "there is no more history",
 * which is the kind of comfortable lie the inbox contract exists to forbid.
 *
 * WHAT ACTUALLY TRIPS IT. `scope()` requires a `thread_id`, so `list` is always
 * scoped to ONE thread within one org — this is not a whole-org scan. The real
 * trigger is a single long-lived thread that has accumulated more than the
 * ceiling in checkpoints (one row per superstep, so a long or often-resumed run)
 * and is listed either without a `limit` or with a metadata `filter`, which
 * cannot be pushed into SQL because the metadata is a serialized blob.
 */
const LIST_SCAN_CEILING = 10_000;

/**
 * Normalize a serializer output into the exact shape Prisma's `Bytes` column
 * accepts (`Uint8Array<ArrayBuffer>`, i.e. NOT `SharedArrayBuffer`-backed).
 *
 * This copies rather than casts, deliberately. A cast would also paper over a
 * `Uint8Array` that is a VIEW onto a larger buffer (non-zero `byteOffset`, or a
 * `byteLength` shorter than the buffer) — a shape that reads as correct in
 * memory and can silently persist the wrong bytes. One allocation per checkpoint
 * on a path that already round-trips JSON is not the cost worth arguing about.
 */
function toStorableBytes(value: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(value.byteLength);
  out.set(value);
  return out;
}

/** Rows a `getTuple`/`list` needs; keeps the two read paths on one shape. */
type CheckpointRow = {
  threadId: string;
  checkpointNs: string;
  checkpointId: string;
  parentCheckpointId: string | null;
  serdeType: string;
  checkpointBytes: Uint8Array;
  metadataBytes: Uint8Array;
};

interface Scope {
  orgId: string;
  threadId: string;
  checkpointNs: string;
}

export class PrismaCheckpointSaver extends BaseCheckpointSaver {
  readonly graphKey: string;
  readonly graphVersion: string;
  readonly listScanCeiling: number;

  constructor(pin: PrismaCheckpointSaverPin) {
    super();
    if (!pin?.graphKey || !pin?.graphVersion) {
      throw new Error("PrismaCheckpointSaver: graphKey and graphVersion are required");
    }
    this.graphKey = pin.graphKey;
    this.graphVersion = pin.graphVersion;
    const ceiling = pin.listScanCeiling ?? LIST_SCAN_CEILING;
    if (!Number.isInteger(ceiling) || ceiling < 1) {
      throw new Error(
        `PrismaCheckpointSaver: listScanCeiling must be a positive integer; got ${String(ceiling)}`
      );
    }
    this.listScanCeiling = ceiling;
  }

  /**
   * Resolve `(orgId, thread_id, checkpoint_ns)` from a `RunnableConfig`, and
   * enforce every invariant that must hold before a single row is touched.
   * `orgId` is ALWAYS required — an unscoped call has no honest behaviour.
   */
  private scope(config: RunnableConfig): Scope {
    const configurable = config.configurable ?? {};
    const orgId: unknown = configurable.orgId;
    if (typeof orgId !== "string" || orgId.length === 0) {
      throw new Error(
        'PrismaCheckpointSaver: config.configurable.orgId is required (a string). ' +
          "Every checkpoint row is tenant-scoped; there is no org-less read or write."
      );
    }
    const threadId: unknown = configurable.thread_id;
    if (typeof threadId !== "string" || threadId.length === 0) {
      throw new Error(
        'PrismaCheckpointSaver: config.configurable.thread_id is required (a string). ' +
          "Pass it as { configurable: { thread_id, orgId } } when invoking the graph."
      );
    }
    const parts = parseGraphThreadId(threadId);
    // THE TRIPWIRE. RLS would already hide org B's rows from an org-A-scoped
    // transaction; this turns that silent miss into a loud, attributable throw.
    if (parts.orgId !== orgId) {
      throw new Error(
        `PrismaCheckpointSaver: thread_id org prefix ${JSON.stringify(parts.orgId)} does not match ` +
          `the scoped org ${JSON.stringify(orgId)} — refusing to touch checkpoint state. ` +
          "This is a caller bug: a thread id built for one tenant was passed under another's config."
      );
    }
    if (parts.graphName !== this.graphKey || parts.graphVersion !== this.graphVersion) {
      throw new Error(
        `PrismaCheckpointSaver(${this.graphKey}@${this.graphVersion}): refusing thread ` +
          `${JSON.stringify(threadId)} written by ${parts.graphName}@${parts.graphVersion}.`
      );
    }
    const ns: unknown = configurable.checkpoint_ns;
    return {
      orgId,
      threadId,
      checkpointNs: typeof ns === "string" ? ns : "",
    };
  }

  /** Config identifying one checkpoint, with `orgId` preserved for the next call. */
  private configFor(config: RunnableConfig, scope: Scope, checkpointId: string): RunnableConfig {
    return {
      ...config,
      configurable: {
        ...config.configurable,
        orgId: scope.orgId,
        thread_id: scope.threadId,
        checkpoint_ns: scope.checkpointNs,
        checkpoint_id: checkpointId,
      },
    };
  }

  private async toTuple(
    config: RunnableConfig,
    scope: Scope,
    row: CheckpointRow,
    pendingWrites: CheckpointPendingWrite[]
  ): Promise<CheckpointTuple> {
    const checkpoint: Checkpoint = await this.serde.loadsTyped(row.serdeType, row.checkpointBytes);
    // These tables were created EMPTY at R2 with no LangGraph dependency
    // installed, so they have never held a pre-v4 checkpoint and the reference
    // saver's `_migratePendingSends` back-compat path is deliberately absent.
    // If one ever appears, say so instead of silently reconstructing state from
    // a shape this saver has never been tested against.
    if (typeof checkpoint?.v === "number" && checkpoint.v < 4) {
      throw new Error(
        `PrismaCheckpointSaver: checkpoint ${row.checkpointId} has format v${checkpoint.v}; ` +
          "these tables were created empty and this saver implements no pre-v4 migration."
      );
    }
    const tuple: CheckpointTuple = {
      config: this.configFor(config, scope, row.checkpointId),
      checkpoint,
      metadata: await this.serde.loadsTyped(row.serdeType, row.metadataBytes),
      pendingWrites,
    };
    if (row.parentCheckpointId != null) {
      tuple.parentConfig = this.configFor(config, scope, row.parentCheckpointId);
    }
    return tuple;
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const scope = this.scope(config);
    const requestedId = getCheckpointId(config);
    const found = await withOrg(scope.orgId, async (tx) => {
      const row = requestedId
        ? await tx.inboxCheckpoint.findUnique({
            where: {
              orgId_threadId_checkpointNs_checkpointId: {
                orgId: scope.orgId,
                threadId: scope.threadId,
                checkpointNs: scope.checkpointNs,
                checkpointId: requestedId,
              },
            },
          })
        : // No id requested ⇒ the LATEST checkpoint on the thread. Ordered by
          // checkpointId (uuid6, monotonic and lexicographically sortable), which
          // is the reference saver's own ordering — NOT by createdAt, whose
          // millisecond granularity can tie and whose index exists for the
          // retention prune walk.
          await tx.inboxCheckpoint.findFirst({
            where: {
              orgId: scope.orgId,
              threadId: scope.threadId,
              checkpointNs: scope.checkpointNs,
            },
            orderBy: { checkpointId: "desc" },
          });
      if (!row) return null;
      const writes = await tx.inboxCheckpointWrite.findMany({
        where: {
          orgId: scope.orgId,
          threadId: scope.threadId,
          checkpointNs: scope.checkpointNs,
          checkpointId: row.checkpointId,
        },
        orderBy: [{ taskId: "asc" }, { idx: "asc" }],
      });
      return { row, writes };
    });
    if (!found) return undefined;
    return this.toTuple(config, scope, found.row, await this.loadWrites(found.writes));
  }

  private async loadWrites(
    rows: { taskId: string; channel: string; serdeType: string; valueBytes: Uint8Array }[]
  ): Promise<CheckpointPendingWrite[]> {
    return Promise.all(
      rows.map(
        async (w) =>
          [w.taskId, w.channel, await this.serde.loadsTyped(w.serdeType, w.valueBytes)] as const
      )
    ).then((entries) => entries.map((e) => [e[0], e[1], e[2]] as CheckpointPendingWrite));
  }

  /**
   * Newest-first, matching the reference saver's semantics exactly:
   * `before` is EXCLUSIVE on `checkpoint_id`, `filter` is equality over metadata
   * keys, `limit` is applied AFTER filtering.
   *
   * The rows are read inside one `withOrg` transaction and deserialized after it
   * closes — an async generator must not hold an interactive transaction open
   * across a `yield`, where the consumer decides when (or whether) to resume.
   */
  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions
  ): AsyncGenerator<CheckpointTuple> {
    const scope = this.scope(config);
    const before = options?.before?.configurable?.checkpoint_id;
    const pinnedId = config.configurable?.checkpoint_id;
    const filter = options?.filter;
    let remaining = options?.limit;

    const rows = await withOrg(scope.orgId, (tx) =>
      tx.inboxCheckpoint.findMany({
        where: {
          orgId: scope.orgId,
          threadId: scope.threadId,
          checkpointNs: scope.checkpointNs,
          ...(typeof pinnedId === "string" ? { checkpointId: pinnedId } : {}),
          ...(typeof before === "string" ? { checkpointId: { lt: before } } : {}),
        },
        orderBy: { checkpointId: "desc" },
        // A metadata filter cannot be pushed into SQL (metadata is a blob), so
        // the DB-level take is only sound when there is no filter.
        ...(filter === undefined && remaining !== undefined
          ? { take: Math.max(remaining, 0) }
          : { take: this.listScanCeiling + 1 }),
      })
    );
    if (rows.length > this.listScanCeiling) {
      throw new Error(
        `PrismaCheckpointSaver.list: scan exceeded ${this.listScanCeiling} rows for thread ` +
          `${JSON.stringify(scope.threadId)}. Narrow the query rather than trusting a truncated list.`
      );
    }

    for (const row of rows) {
      if (remaining !== undefined && remaining <= 0) return;
      const metadata: CheckpointMetadata = await this.serde.loadsTyped(
        row.serdeType,
        row.metadataBytes
      );
      if (
        filter &&
        !Object.entries(filter).every(
          ([key, value]) => (metadata as Record<string, unknown>)[key] === value
        )
      ) {
        continue;
      }
      if (remaining !== undefined) remaining -= 1;
      const writes = await withOrg(scope.orgId, (tx) =>
        tx.inboxCheckpointWrite.findMany({
          where: {
            orgId: scope.orgId,
            threadId: scope.threadId,
            checkpointNs: scope.checkpointNs,
            checkpointId: row.checkpointId,
          },
          orderBy: [{ taskId: "asc" }, { idx: "asc" }],
        })
      );
      yield this.toTuple(config, scope, row, await this.loadWrites(writes));
    }
  }

  /**
   * The abstract signature's fourth parameter, `newVersions`, is DECLINED here
   * (as it is in the reference `MemorySaver`): this saver stores the WHOLE
   * checkpoint in one row, and `checkpoint.channel_versions` already carries
   * every version. It exists for savers that split blobs per channel.
   */
  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata
  ): Promise<RunnableConfig> {
    const scope = this.scope(config);
    const [serdeType, rawCheckpoint] = await this.serde.dumpsTyped(copyCheckpoint(checkpoint));
    const [metadataSerdeType, rawMetadata] = await this.serde.dumpsTyped(metadata);
    const checkpointBytes = toStorableBytes(rawCheckpoint);
    const metadataBytes = toStorableBytes(rawMetadata);
    if (metadataSerdeType !== serdeType) {
      // One `serdeType` column covers both blobs; if the serializer ever types
      // them differently, storing one type would silently mis-decode the other.
      throw new Error(
        `PrismaCheckpointSaver: serde typed checkpoint as ${serdeType} but metadata as ` +
          `${metadataSerdeType}; the row carries a single serdeType.`
      );
    }
    const parentId = config.configurable?.checkpoint_id;
    const parentCheckpointId = typeof parentId === "string" ? parentId : null;
    const key = {
      orgId: scope.orgId,
      threadId: scope.threadId,
      checkpointNs: scope.checkpointNs,
      checkpointId: checkpoint.id,
    };
    await withOrg(scope.orgId, (tx) =>
      tx.inboxCheckpoint.upsert({
        where: { orgId_threadId_checkpointNs_checkpointId: key },
        create: {
          ...key,
          parentCheckpointId,
          graphKey: this.graphKey,
          graphVersion: this.graphVersion,
          serdeType,
          checkpointBytes,
          metadataBytes,
        },
        // A re-`put` of the same checkpoint id is a rewrite of the same
        // deliberation, not a second one (LangGraph does this on `updateState`).
        update: { parentCheckpointId, serdeType, checkpointBytes, metadataBytes },
      })
    );
    return this.configFor(config, scope, checkpoint.id);
  }

  /**
   * Pending channel writes for a checkpoint.
   *
   * Index semantics are the reference saver's, verbatim: special channels
   * (`__error__`, `__scheduled__`, `__interrupt__`, `__resume__`) take the fixed
   * NEGATIVE indices in `WRITES_IDX_MAP` and OVERWRITE, while ordinary writes
   * take their position in the array and are IDEMPOTENT — a re-executed task
   * writing the same (taskId, idx) must not replace what is already stored. That
   * asymmetry is why this is an upsert with a conditional `update` rather than a
   * `createMany({ skipDuplicates })`.
   */
  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string): Promise<void> {
    const scope = this.scope(config);
    const checkpointId = config.configurable?.checkpoint_id;
    if (typeof checkpointId !== "string" || checkpointId.length === 0) {
      throw new Error(
        'PrismaCheckpointSaver.putWrites: config.configurable.checkpoint_id is required.'
      );
    }
    if (!taskId) throw new Error("PrismaCheckpointSaver.putWrites: taskId is required");

    const prepared = await Promise.all(
      writes.map(async ([channel, value], position) => {
        const [serdeType, rawValue] = await this.serde.dumpsTyped(value);
        const idx = WRITES_IDX_MAP[channel] ?? position;
        return { channel, serdeType, valueBytes: toStorableBytes(rawValue), idx };
      })
    );

    await withOrg(scope.orgId, async (tx) => {
      for (const w of prepared) {
        const key = {
          orgId: scope.orgId,
          threadId: scope.threadId,
          checkpointNs: scope.checkpointNs,
          checkpointId,
          taskId,
          idx: w.idx,
        };
        await tx.inboxCheckpointWrite.upsert({
          where: { orgId_threadId_checkpointNs_checkpointId_taskId_idx: key },
          create: { ...key, channel: w.channel, serdeType: w.serdeType, valueBytes: w.valueBytes },
          update:
            w.idx < 0
              ? { channel: w.channel, serdeType: w.serdeType, valueBytes: w.valueBytes }
              : {},
        });
      }
    });
  }

  /**
   * THROWS, ALWAYS — and that is the design, not an unimplemented stub.
   *
   * `BaseCheckpointSaver.deleteThread(threadId)` takes a bare thread id with NO
   * config, therefore no `orgId`, therefore no GUC to scope a `withOrg`
   * transaction to. The only way to honour this signature would be an unscoped
   * delete — the exact shape of a cross-tenant destructive write, and one that
   * would be issued by whichever caller happened to hold a thread id.
   *
   * Deletion of checkpoint history belongs to the RETENTION CRON, which walks
   * `@@index([orgId, createdAt])` inside `withOrg` on an explicit org and an
   * explicit age. It is not implemented here and is not part of R9.
   */
  async deleteThread(threadId: string): Promise<never> {
    throw new Error(
      `PrismaCheckpointSaver.deleteThread(${JSON.stringify(threadId)}) is not supported: the ` +
        "signature carries no orgId, so honouring it would mean an unscoped cross-tenant delete. " +
        "Checkpoint retention is owned by the retention cron, which deletes inside withOrg by age."
    );
  }
}
