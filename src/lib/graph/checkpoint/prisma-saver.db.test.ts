import "server-only";

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PrismaCheckpointSaver } from "./prisma-saver";
import {
  HAS_DB,
  ORG_A,
  ORG_B,
  GRAPH_KEY,
  GRAPH_VERSION,
  cfg,
  checkpointWith,
  countRows,
  metaWith,
  resolveCheckpointReader,
  seedOrgs,
  threadFor,
  type CheckpointScopedReader,
} from "./prisma-saver.db.fixture";

/**
 * THE SAVER CONFORMANCE SUITE, AGAINST A REAL POSTGRES.
 *
 * DEFECT_LOG C-20 is the class where "a raw-database primitive ships with ZERO
 * real-database executions" — every layer mocks the client, every gate is green,
 * and the first real execution is in production. A checkpoint saver is that
 * shape exactly: it is nothing but database round-trips, and a mocked `tx` will
 * cheerfully "return" whatever a unit test says. So every claim below is a
 * MEASUREMENT against a database.
 *
 * WHAT IS PROVEN HERE
 *  1. put → getTuple round-trip, including parent linkage and metadata.
 *  2. Newest-first `getTuple` with no explicit checkpoint id.
 *  3. `list` semantics: ordering, `limit`, exclusive `before`, metadata `filter`.
 *  4. Namespace partitioning: `checkpoint_ns` "" and "sub" are separate lanes on
 *     ONE thread id, and neither leaks into the other.
 *  5. Graph-version partitioning: the saver refuses a thread id written by
 *     another graph or another version (the schema's stated intent for
 *     `graphVersion`), and a v2 thread id is a different string, so it cannot
 *     find v1 state even if the refusal were removed.
 *  6. The `list` scan ceiling: it THROWS on an overrun instead of truncating,
 *     and the `take` arithmetic that decides whether an overrun is even
 *     reachable. Proven by lowering the ceiling, so the branch has real
 *     executions without seeding ten thousand rows (C-20).
 *  7. Pending writes: stored, read back in order, ordinary indices IDEMPOTENT,
 *     special negative indices OVERWRITING — the reference saver's semantics.
 *  8. The tenancy pair: the org-prefix TRIPWIRE throws at the saver boundary,
 *     and RLS — the wall underneath it — hides org B's checkpoint rows from an
 *     org-A-scoped transaction even when the query names the EXACT thread id.
 *  9. `deleteThread` throws.
 *
 * FIXTURE DISCIPLINE: run-scoped ids, nothing is ever deleted, every assertion
 * is scoped to this run's own orgs — a crashed run cannot collide with the next.
 */

const saver = new PrismaCheckpointSaver({ graphKey: GRAPH_KEY, graphVersion: GRAPH_VERSION });

beforeAll(async () => {
  if (!HAS_DB) return;
  await seedOrgs();
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — round trip", () => {
  it("puts and gets a checkpoint back byte-for-byte, with parent linkage", async () => {
    const thread = threadFor(ORG_A, "roundtrip");
    const first = checkpointWith({ trail: ["a"], count: 1 });
    const firstConfig = await saver.put(cfg(ORG_A, thread), first, metaWith(0));
    expect(firstConfig.configurable?.checkpoint_id).toBe(first.id);
    // orgId must survive on the returned config — LangGraph feeds it straight
    // back into putWrites/getTuple, and losing it would throw one step later.
    expect(firstConfig.configurable?.orgId).toBe(ORG_A);

    const second = checkpointWith({ trail: ["a", "b"], count: 2 });
    await saver.put(firstConfig, second, metaWith(1, { note: "second" }));

    const tuple = await saver.getTuple(cfg(ORG_A, thread, { checkpoint_id: second.id }));
    expect(tuple?.checkpoint.id).toBe(second.id);
    expect(tuple?.checkpoint.channel_values).toEqual({ trail: ["a", "b"], count: 2 });
    expect(tuple?.metadata?.step).toBe(1);
    expect((tuple?.metadata as Record<string, unknown> | undefined)?.note).toBe("second");
    // The parent link is what makes a checkpoint chain walkable.
    expect(tuple?.parentConfig?.configurable?.checkpoint_id).toBe(first.id);
    expect(tuple?.parentConfig?.configurable?.orgId).toBe(ORG_A);
  });

  it("returns the NEWEST checkpoint when no checkpoint_id is named", async () => {
    const thread = threadFor(ORG_A, "newest");
    const a = checkpointWith({ n: 1 });
    const cfgA = await saver.put(cfg(ORG_A, thread), a, metaWith(0));
    const b = checkpointWith({ n: 2 });
    await saver.put(cfgA, b, metaWith(1));

    const tuple = await saver.getTuple(cfg(ORG_A, thread));
    expect(tuple?.checkpoint.id).toBe(b.id);
    expect(tuple?.checkpoint.channel_values).toEqual({ n: 2 });
  });

  it("returns undefined for a thread that has never been written", async () => {
    expect(await saver.getTuple(cfg(ORG_A, threadFor(ORG_A, "never-written")))).toBeUndefined();
  });

  it("re-putting the same checkpoint id REPLACES rather than duplicating", async () => {
    const thread = threadFor(ORG_A, "reput");
    const c = checkpointWith({ v: "first" });
    await saver.put(cfg(ORG_A, thread), c, metaWith(0));
    await saver.put(cfg(ORG_A, thread), { ...c, channel_values: { v: "second" } }, metaWith(0));

    expect((await countRows(ORG_A, thread)).checkpoints).toBe(1);
    const tuple = await saver.getTuple(cfg(ORG_A, thread));
    expect(tuple?.checkpoint.channel_values).toEqual({ v: "second" });
  });
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — list semantics", () => {
  it("lists newest-first and honours limit, exclusive before, and metadata filter", async () => {
    const thread = threadFor(ORG_A, "listing");
    const ids: string[] = [];
    let current = cfg(ORG_A, thread);
    for (let step = 0; step < 4; step += 1) {
      const c = checkpointWith({ step });
      ids.push(c.id);
      current = await saver.put(current, c, metaWith(step, { lane: step % 2 === 0 ? "even" : "odd" }));
    }
    const collect = async (options?: Parameters<typeof saver.list>[1]) => {
      const out: string[] = [];
      for await (const t of saver.list(cfg(ORG_A, thread), options)) out.push(t.checkpoint.id);
      return out;
    };

    const newestFirst = [...ids].reverse();
    expect(await collect()).toEqual(newestFirst);
    expect(await collect({ limit: 2 })).toEqual(newestFirst.slice(0, 2));
    // `before` is EXCLUSIVE: ids[2] itself must not appear.
    expect(await collect({ before: cfg(ORG_A, thread, { checkpoint_id: ids[2] }) })).toEqual([
      ids[1],
      ids[0],
    ]);
    // A metadata filter is applied AFTER deserialization, and limit AFTER that.
    expect(await collect({ filter: { lane: "even" } })).toEqual([ids[2], ids[0]]);
    expect(await collect({ filter: { lane: "even" }, limit: 1 })).toEqual([ids[2]]);
    expect(await collect({ filter: { lane: "nonexistent" } })).toEqual([]);
  });

  it("keeps checkpoint namespaces in separate lanes on ONE thread id", async () => {
    const thread = threadFor(ORG_A, "namespaces");
    const root = checkpointWith({ where: "root" });
    await saver.put(cfg(ORG_A, thread), root, metaWith(0));
    const sub = checkpointWith({ where: "sub" });
    await saver.put(cfg(ORG_A, thread, { checkpoint_ns: "sub" }), sub, metaWith(0));

    expect((await saver.getTuple(cfg(ORG_A, thread)))?.checkpoint.id).toBe(root.id);
    expect(
      (await saver.getTuple(cfg(ORG_A, thread, { checkpoint_ns: "sub" })))?.checkpoint.id
    ).toBe(sub.id);

    const rootIds: string[] = [];
    for await (const t of saver.list(cfg(ORG_A, thread))) rootIds.push(t.checkpoint.id);
    const subIds: string[] = [];
    for await (const t of saver.list(cfg(ORG_A, thread, { checkpoint_ns: "sub" }))) {
      subIds.push(t.checkpoint.id);
    }
    expect(rootIds).toEqual([root.id]);
    expect(subIds).toEqual([sub.id]);
  });
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — the list scan ceiling", () => {
  /**
   * DEFECT_LOG C-20 is the class where a database-facing guard ships having
   * never once executed. Seeding 10 001 checkpoints to prove one `if` is a cost
   * nobody would pay, so `listScanCeiling` is injectable and these cases lower
   * it to 3 and 4 against a 4-checkpoint thread. The production default is
   * untouched; what is proven is the branch, and the `take` arithmetic that
   * decides whether the branch can be reached at all.
   */
  const thread = threadFor(ORG_A, "ceiling");
  const drain = async (s: PrismaCheckpointSaver, options?: Parameters<typeof s.list>[1]) => {
    const out: string[] = [];
    for await (const t of s.list(cfg(ORG_A, thread), options)) out.push(t.checkpoint.id);
    return out;
  };

  beforeAll(async () => {
    let current = cfg(ORG_A, thread);
    for (let step = 0; step < 4; step += 1) {
      current = await saver.put(current, checkpointWith({ step }), metaWith(step, { lane: "x" }));
    }
    expect((await countRows(ORG_A, thread)).checkpoints).toBe(4);
  });

  it("THROWS rather than truncating when an unlimited list overruns the ceiling", async () => {
    const tiny = new PrismaCheckpointSaver({
      graphKey: GRAPH_KEY,
      graphVersion: GRAPH_VERSION,
      listScanCeiling: 3,
    });
    // take = ceiling + 1 = 4 rows fetched, 4 > 3 ⇒ throw. A silently short list
    // would read as "there is no more history", which is the lie to avoid.
    await expect(drain(tiny)).rejects.toThrow(/scan exceeded 3 rows for thread/);
  });

  it("THROWS on an overrun even when a limit is set, IF a metadata filter is present", async () => {
    const tiny = new PrismaCheckpointSaver({
      graphKey: GRAPH_KEY,
      graphVersion: GRAPH_VERSION,
      listScanCeiling: 3,
    });
    // A filter cannot be pushed into SQL, so the limit cannot become the `take`
    // — the scan is ceiling-bounded and therefore overruns. This is the case a
    // caller is most likely to believe is cheap.
    await expect(drain(tiny, { filter: { lane: "x" }, limit: 1 })).rejects.toThrow(
      /scan exceeded 3 rows/
    );
  });

  it("does NOT throw when the limit itself bounds the query below the ceiling", async () => {
    const tiny = new PrismaCheckpointSaver({
      graphKey: GRAPH_KEY,
      graphVersion: GRAPH_VERSION,
      listScanCeiling: 3,
    });
    // No filter + a limit ⇒ take = limit = 2, so only 2 rows are ever fetched.
    expect(await drain(tiny, { limit: 2 })).toHaveLength(2);
  });

  it("permits a scan sitting exactly ON the ceiling — the throw is strictly greater-than", async () => {
    const exact = new PrismaCheckpointSaver({
      graphKey: GRAPH_KEY,
      graphVersion: GRAPH_VERSION,
      listScanCeiling: 4,
    });
    expect(await drain(exact)).toHaveLength(4);
  });

  it("rejects a nonsensical ceiling at construction", () => {
    for (const bad of [0, -1, 2.5, Number.NaN]) {
      expect(
        () =>
          new PrismaCheckpointSaver({
            graphKey: GRAPH_KEY,
            graphVersion: GRAPH_VERSION,
            listScanCeiling: bad,
          })
      ).toThrow(/listScanCeiling must be a positive integer/);
    }
  });
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — pending writes", () => {
  it("stores writes, reads them back in order, and is idempotent on ordinary indices", async () => {
    const thread = threadFor(ORG_A, "writes");
    const c = checkpointWith({ n: 0 });
    const at = await saver.put(cfg(ORG_A, thread), c, metaWith(0));

    await saver.putWrites(at, [["alpha", { v: 1 }], ["beta", { v: 2 }]], "task-1");
    // A re-executed task writing the SAME (taskId, idx) must not replace what is
    // already stored — the reference saver's rule for non-negative indices.
    await saver.putWrites(at, [["alpha", { v: 999 }]], "task-1");

    const tuple = await saver.getTuple(at);
    expect(tuple?.pendingWrites).toEqual([
      ["task-1", "alpha", { v: 1 }],
      ["task-1", "beta", { v: 2 }],
    ]);
    expect((await countRows(ORG_A, thread)).writes).toBe(2);
  });

  it("OVERWRITES special channels, which occupy fixed negative indices", async () => {
    const thread = threadFor(ORG_A, "special-writes");
    const c = checkpointWith({ n: 0 });
    const at = await saver.put(cfg(ORG_A, thread), c, metaWith(0));

    await saver.putWrites(at, [["__resume__", "first-answer"]], "task-1");
    await saver.putWrites(at, [["__resume__", "second-answer"]], "task-1");

    const tuple = await saver.getTuple(at);
    expect(tuple?.pendingWrites).toEqual([["task-1", "__resume__", "second-answer"]]);
    expect((await countRows(ORG_A, thread)).writes).toBe(1);
  });

  it("refuses a write with no checkpoint_id (there is nothing to attach it to)", async () => {
    const thread = threadFor(ORG_A, "orphan-write");
    await expect(
      saver.putWrites(cfg(ORG_A, thread), [["alpha", 1]], "task-1")
    ).rejects.toThrow(/checkpoint_id is required/);
  });
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — the pins that refuse work", () => {
  it("throws when the thread id's org prefix disagrees with the scoped org", async () => {
    const threadB = threadFor(ORG_B, "tripwire");
    await expect(saver.getTuple(cfg(ORG_A, threadB))).rejects.toThrow(
      /org prefix .* does not match the scoped org/
    );
    await expect(
      saver.put(cfg(ORG_A, threadB), checkpointWith({ x: 1 }), metaWith(0))
    ).rejects.toThrow(/org prefix .* does not match the scoped org/);
  });

  it("requires orgId and thread_id on the config", async () => {
    await expect(saver.getTuple({ configurable: { thread_id: threadFor(ORG_A, "x") } })).rejects.toThrow(
      /configurable.orgId is required/
    );
    await expect(saver.getTuple({ configurable: { orgId: ORG_A } })).rejects.toThrow(
      /configurable.thread_id is required/
    );
  });

  it("refuses a thread id written by another graph VERSION — a v2 saver cannot see v1 state", async () => {
    const v1Thread = threadFor(ORG_A, "versioned", "1.0.0");
    const c = checkpointWith({ era: "v1" });
    await saver.put(cfg(ORG_A, v1Thread), c, metaWith(0));

    const v2 = new PrismaCheckpointSaver({ graphKey: GRAPH_KEY, graphVersion: "2.0.0" });
    // (i) the refusal: handed the literal v1 thread id, the v2 saver throws.
    await expect(v2.getTuple(cfg(ORG_A, v1Thread))).rejects.toThrow(/refusing thread/);
    // (ii) the partition underneath it: a v2 thread id for the SAME scope key is
    // a different string, so v1's state is not merely refused — it is not there.
    const v2Thread = threadFor(ORG_A, "versioned", "2.0.0");
    expect(v2Thread).not.toBe(v1Thread);
    expect(await v2.getTuple(cfg(ORG_A, v2Thread))).toBeUndefined();
  });

  it("refuses a thread id written by another GRAPH", async () => {
    const other = new PrismaCheckpointSaver({ graphKey: "someOtherGraph", graphVersion: GRAPH_VERSION });
    await expect(other.getTuple(cfg(ORG_A, threadFor(ORG_A, "x")))).rejects.toThrow(
      /refusing thread/
    );
  });

  it("deleteThread THROWS — retention is the cron's job, not an unscoped delete", async () => {
    await expect(saver.deleteThread(threadFor(ORG_A, "doomed"))).rejects.toThrow(
      /not supported: the signature carries no orgId/
    );
  });
});

describe.skipIf(!HAS_DB)("PrismaCheckpointSaver — tenancy, measured", () => {
  let reader: CheckpointScopedReader | null = null;
  const threadB = threadFor(ORG_B, "cross-tenant");
  let idB = "";
  let idA = "";

  beforeAll(async () => {
    // Org B writes a checkpoint AND a pending write on its own thread.
    const cp = checkpointWith({ secret: "org-B-deliberation" });
    idB = cp.id;
    const at = await saver.put(cfg(ORG_B, threadB), cp, metaWith(0));
    await saver.putWrites(at, [["orgBchannel", { v: 1 }]], "task-b");
    // Org A writes one too, so a probe that returns nothing at all cannot pass.
    const cpA = checkpointWith({ note: "org-A" });
    idA = cpA.id;
    await saver.put(cfg(ORG_A, threadFor(ORG_A, "cross-tenant")), cpA, metaWith(0));
    reader = await resolveCheckpointReader();
  });

  afterAll(async () => {
    await reader?.close();
  });

  it("org A cannot read org B's checkpoint rows given the EXACT thread id", async () => {
    // The tripwire in the saver refuses this call before RLS is even consulted,
    // which is why the wall itself must be probed at the SQL level below.
    expect(reader, "no NOBYPASSRLS connection available — set RLS_APP_DATABASE_URL").not.toBeNull();
    if (!reader) return;

    // Scoped to org B: the rows are there (proves the probe can see anything).
    expect(await reader.idsForThread(ORG_B, threadB)).toEqual([idB]);
    expect(await reader.writeChannels(ORG_B, threadB)).toEqual(["orgBchannel"]);
    // Scoped to org A, naming org B's EXACT thread id: nothing.
    expect(await reader.idsForThread(ORG_A, threadB)).toEqual([]);
    expect(await reader.writeChannels(ORG_A, threadB)).toEqual([]);
    // …and org A still sees its own, so the empty result above is isolation and
    // not a broken query.
    expect(await reader.idsForThread(ORG_A, threadFor(ORG_A, "cross-tenant"))).toEqual([idA]);
  });

  it("names the connection the tenancy claim was proven on", async () => {
    expect(reader).not.toBeNull();
    // Printed so a reader of CI output can see WHICH role proved it — a probe on
    // a bypassing role would pass against a table with no policy at all.
    expect(reader?.label).toMatch(/rls_app connection|withOrg on DATABASE_URL/);
  });
});
