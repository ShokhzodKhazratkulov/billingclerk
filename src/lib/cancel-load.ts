export function cancelLoadConfirmCopy(loadNumber: string) {
  return {
    title: `Cancel load ${loadNumber}?`,
    body: "This stops dispatch and billing for this load. The cancellation remains in history.",
    confirmLabel: "Cancel load",
  };
}

export async function applyStatusChange(
  nextStatus: string,
  loadNumber: string,
  confirm: (copy: ReturnType<typeof cancelLoadConfirmCopy>) => Promise<boolean>,
  onChange: (status: string) => void
): Promise<boolean> {
  if (nextStatus === "Cancelled" && !(await confirm(cancelLoadConfirmCopy(loadNumber)))) return false;
  onChange(nextStatus);
  return true;
}
