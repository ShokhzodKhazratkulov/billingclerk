import type { NewLoadPrefill } from "@/lib/duplicate-load";

export const NEW_LOAD_EVENT = "bc:new-load";
export const NEW_LOAD_CREATED_EVENT = "bc:new-load-created";
export const NEW_LOAD_CANCELLED_EVENT = "bc:new-load-cancelled";

export function requestNewLoad(prefill?: NewLoadPrefill): void {
  window.dispatchEvent(new CustomEvent<NewLoadPrefill | undefined>(NEW_LOAD_EVENT, { detail: prefill }));
}

export function announceNewLoadCreated(loadId: string): void {
  window.dispatchEvent(new CustomEvent<{ loadId: string }>(NEW_LOAD_CREATED_EVENT, {
    detail: { loadId },
  }));
}

export function announceNewLoadCancelled(): void {
  window.dispatchEvent(new Event(NEW_LOAD_CANCELLED_EVENT));
}
