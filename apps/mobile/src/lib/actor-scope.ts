/**
 * WHICH SIGNED-IN ACTOR A DURABLE STORE BELONGS TO.
 *
 * THE DEFECT THIS EXISTS FOR. `trip-outbox-store.ts` and `operations-outbox.ts`
 * already key their kv-store documents by `orgId` + `userId` and refuse to read
 * or write without a scope. Three siblings did not: the driver outbox
 * (`billingclerk.driver.outbox.v1`), the inspection store
 * (`billingclerk.offline.store.v2`) and the PTI store
 * (`billingclerk.pti.store.v1`) were DEVICE-GLOBAL. A workspace switch was
 * gated on the backlog those stores hold, but SIGN-OUT was not gated at all —
 * so a driver could sign out with a queued COD attestation, hand the phone to
 * the next driver, and that driver's session would drain the first driver's
 * commands under the second driver's cookie.
 *
 * WHY THE SCOPE IS AMBIENT RATHER THAN A PARAMETER. The trip outbox threads its
 * scope through every call because it has a handful of callers. These three do
 * not: `inspection/repository.ts` alone exposes ~40 entry points that screens
 * call directly, and threading a scope through them would push the change into
 * files this store layer does not own — a shape that historically produces the
 * C-17 failure (the fix lands in the helper and never reaches the caller). The
 * device has exactly ONE signed-in actor at a time, the stores are already
 * module singletons with a module-level write queue, so the actor is bound once
 * where it is known (`app-provider`, via `useActorScopeBinding`) and every
 * read/write resolves it here. `requireActorScope` throws when it is absent,
 * which is the same refusal `storageKey` in `trip-outbox-store.ts` makes.
 */

export interface ActorScope {
  userId: string;
  orgId: string;
}

let boundScope: ActorScope | null = null;

/**
 * Bind the actor every durable store belongs to, or clear it on sign-out.
 *
 * Copies rather than retaining the caller's object: the provider builds this
 * from render state, and a store read minutes later must not observe a mutation
 * the provider never intended to publish.
 */
export function bindActorScope(scope: ActorScope | null): void {
  boundScope =
    scope && scope.userId && scope.orgId
      ? { userId: scope.userId, orgId: scope.orgId }
      : null;
}

export function currentActorScope(): ActorScope | null {
  return boundScope;
}

export function sameActor(
  left: ActorScope | null,
  right: ActorScope | null
): boolean {
  if (!left || !right) return false;
  return left.userId === right.userId && left.orgId === right.orgId;
}

/**
 * The bound actor, or a refusal naming the store that asked.
 *
 * `subject` is the driver-facing noun ("Saved driver commands"), so the message
 * a wedged queue surfaces through `sync-isolation` says WHICH store could not
 * resolve an owner rather than a bare "no scope".
 */
export function requireActorScope(subject: string): ActorScope {
  if (!boundScope) {
    // Phrased so the SUBJECT'S NUMBER cannot make it ungrammatical. The
    // sentence used to be `${subject} require ...`, which read correctly for
    // "Saved driver commands" and "Saved inspection reports" and produced
    // "Saved inspection work require an authenticated organization scope." for
    // the third — a driver-facing string, surfaced through `sync-isolation`.
    // A hardcoded "requires" would simply have moved the error onto the two
    // plural subjects; this form is correct for all of them.
    throw new Error(
      `${subject} cannot be opened without an authenticated organization scope.`
    );
  }
  return boundScope;
}

/** The per-actor storage key for a store whose unscoped key was `base`. */
export function actorScopedKey(base: string, scope: ActorScope): string {
  return `${base}:${encodeURIComponent(scope.orgId)}:${encodeURIComponent(scope.userId)}`;
}

/** The subset of `expo-sqlite/kv-store` the adoption below needs. */
export interface ActorScopeStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/**
 * MIGRATION (one-shot, per device, per store).
 *
 * An install that upgrades into this build already has a DEVICE-GLOBAL document
 * holding real queued work — a signed inspection, a COD attestation, a PTI
 * submission. Reading only the scoped key would make all of it vanish on the
 * first launch after the update with no error anywhere, which is the exact
 * failure mode the stores' "keep the app installed and contact support" refusals
 * exist to prevent.
 *
 * So: the FIRST actor to read after the upgrade ADOPTS the global document, and
 * the global key is then deleted so no second actor can ever adopt it again.
 * That is the only safe assignment available — the global document records no
 * owner, and the only actor we can attribute it to is the one signed in on the
 * device that wrote it. The delete is what makes it exactly-once; without it the
 * next user on the same device would inherit the same backlog, which is the
 * defect this whole module removes.
 *
 * Runs inside each store's serialized mutation queue, so the copy and the delete
 * cannot interleave with a concurrent write to either key.
 *
 * Returns the raw document at `scopedKey` (adopted or already there), or null.
 */
export async function adoptUnscopedDocument(
  storage: ActorScopeStorage,
  unscopedKey: string,
  scopedKey: string
): Promise<string | null> {
  const scoped = await storage.getItem(scopedKey);
  if (scoped !== null) return scoped;
  const unscoped = await storage.getItem(unscopedKey);
  if (unscoped === null) return null;
  await storage.setItem(scopedKey, unscoped);
  await storage.removeItem(unscopedKey);
  return unscoped;
}
