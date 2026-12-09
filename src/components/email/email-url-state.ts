"use client";

import { useCallback, useEffect, useRef } from "react";
import { GMAIL_INPUT_LIMITS } from "@/lib/gmail/types";

const MAX_URL_PAGE_TOKENS = 8;
const DATE_DAY = /^\d{4}-\d{2}-\d{2}$/;

export interface EmailAppliedSearch {
  text: string;
  exactMatch: boolean;
  from?: string;
  to?: string;
}

export interface EmailUrlHydration {
  accountId: string | null;
  labelId: string;
  search: EmailAppliedSearch;
  pageTokens: (string | null)[];
  threadId: string | null;
  splitView: boolean;
}

export interface EmailUrlSnapshot {
  accountId: string | null;
  labelId: string;
  search: EmailAppliedSearch;
  pageTokens: (string | null)[];
  threadId: string | null;
  splitView: boolean;
}

function boundedParam(
  params: URLSearchParams,
  name: string,
  limit: number
): string | null {
  const value = params.get(name);
  return value && value.length <= limit ? value : null;
}

function dateParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name);
  return value && DATE_DAY.test(value) ? value : undefined;
}

export function parseEmailUrl(url: URL): EmailUrlHydration {
  const { searchParams } = url;
  const accountId = boundedParam(
    searchParams,
    "account",
    GMAIL_INPUT_LIMITS.id
  );
  const labelId =
    boundedParam(searchParams, "folder", GMAIL_INPUT_LIMITS.labelId) ?? "INBOX";
  const text = (searchParams.get("q") ?? "").slice(
    0,
    GMAIL_INPUT_LIMITS.searchQuery
  );
  const pageTokens = searchParams
    .getAll("page_token")
    .filter(
      (token) =>
        token.length > 0 && token.length <= GMAIL_INPUT_LIMITS.pageToken
    )
    .slice(-MAX_URL_PAGE_TOKENS);
  const candidateThreadId = boundedParam(
    searchParams,
    "thread_id",
    GMAIL_INPUT_LIMITS.id
  );

  return {
    accountId,
    labelId,
    search: {
      text,
      exactMatch: searchParams.get("exact") === "1",
      from: dateParam(searchParams, "from"),
      to: dateParam(searchParams, "to"),
    },
    pageTokens: [null, ...pageTokens],
    threadId: accountId ? candidateThreadId : null,
    splitView: searchParams.get("split") !== "0",
  };
}

function setOrDelete(
  params: URLSearchParams,
  name: string,
  value?: string | null
) {
  if (value) params.set(name, value);
  else params.delete(name);
}

export function emailUrlHref(url: URL, state: EmailUrlSnapshot): string {
  const { searchParams } = url;
  setOrDelete(searchParams, "account", state.accountId);
  setOrDelete(
    searchParams,
    "folder",
    state.labelId === "INBOX" ? null : state.labelId
  );
  setOrDelete(searchParams, "q", state.search.text);
  setOrDelete(searchParams, "exact", state.search.exactMatch ? "1" : null);
  setOrDelete(searchParams, "from", state.search.from);
  setOrDelete(searchParams, "to", state.search.to);
  searchParams.delete("page_token");
  for (const token of state.pageTokens.slice(1).slice(-MAX_URL_PAGE_TOKENS)) {
    if (token) searchParams.append("page_token", token);
  }
  setOrDelete(searchParams, "thread_id", state.threadId);
  setOrDelete(searchParams, "split", state.splitView ? null : "0");
  return `${url.pathname}${url.search}${url.hash}`;
}

export function useEmailUrlSync({
  snapshot,
  onHydrate,
  enabled,
}: {
  snapshot: EmailUrlSnapshot;
  onHydrate: (state: EmailUrlHydration) => void;
  enabled: boolean;
}) {
  const { accountId, labelId, pageTokens, search, splitView, threadId } =
    snapshot;
  const hydrated = useRef(false);
  const skipNextWrite = useRef(false);
  const historyMode = useRef<"push" | "replace">("replace");

  const hydrateFromLocation = useCallback(() => {
    historyMode.current = "replace";
    hydrated.current = true;
    skipNextWrite.current = true;
    onHydrate(parseEmailUrl(new URL(window.location.href)));
  }, [onHydrate]);

  useEffect(() => {
    hydrateFromLocation();
    window.addEventListener("popstate", hydrateFromLocation);
    return () => window.removeEventListener("popstate", hydrateFromLocation);
  }, [hydrateFromLocation]);

  useEffect(() => {
    if (!hydrated.current) return;
    if (skipNextWrite.current) {
      skipNextWrite.current = false;
      return;
    }
    if (!enabled) return;
    const currentUrl = new URL(window.location.href);
    const currentHref = `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`;
    const nextHref = emailUrlHref(currentUrl, {
      accountId,
      labelId,
      pageTokens,
      search,
      splitView,
      threadId,
    });
    const mode = historyMode.current;
    historyMode.current = "replace";
    if (nextHref === currentHref) return;
    window.history[mode === "push" ? "pushState" : "replaceState"](
      null,
      "",
      nextHref
    );
  }, [
    enabled,
    accountId,
    labelId,
    pageTokens,
    search,
    splitView,
    threadId,
  ]);

  const pushNextState = useCallback(() => {
    historyMode.current = "push";
  }, []);
  const replaceNextState = useCallback(() => {
    historyMode.current = "replace";
  }, []);

  return { pushNextState, replaceNextState };
}
