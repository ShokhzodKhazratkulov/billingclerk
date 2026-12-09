"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/kit/confirm";
import { toast } from "@/components/kit/toast";

/** Guard this inspector's dismissals and same-tab links, without intercepting new-tab evidence. */
export function useLoadDrawerNavigation({ dirty, saving, onClose }: { dirty: boolean; saving: boolean; onClose: () => void }) {
  const router = useRouter();
  const confirm = useConfirm();
  React.useEffect(() => {
    if (!dirty && !saving) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, saving]);

  const mayLeave = async () => {
    if (saving) { toast.warning("Wait for the current change to finish saving."); return false; }
    return !dirty || await confirm({ title: "Discard unsaved field changes?", body: "Changes saved earlier will be kept. Unsaved edits will be discarded.", confirmLabel: "Discard" });
  };
  const requestClose = async () => { if (await mayLeave()) onClose(); };
  const onLinkClickCapture: React.MouseEventHandler<HTMLDivElement> = (event) => {
    if ((!dirty && !saving) || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!anchor || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
    const target = new URL(anchor.href, window.location.href);
    if (target.origin !== window.location.origin || (target.pathname === window.location.pathname && target.search === window.location.search)) return;
    event.preventDefault();
    event.stopPropagation();
    void mayLeave().then((allowed) => { if (allowed) router.push(`${target.pathname}${target.search}${target.hash}`); });
  };
  return { requestClose, onLinkClickCapture };
}
