/**
 * Reassignment guard shared by every operations transport.
 *
 * A workflow row becomes operational evidence as soon as the driver advances
 * beyond Assigned. Repointing that row to another driver would make the audit
 * trail claim that the new driver performed the old driver's commands. The
 * ordinary assignment surface therefore permits reconciliation only while the
 * workflow is still untouched. A future mid-route transfer must be an explicit
 * audited command with its own handoff semantics.
 */
export function workflowReassignmentDecision(input: {
  currentDriverId: string | null;
  nextDriverId: string | null;
  workflowState: string | null;
}):
  | { allowed: true; reconcileAssignedWorkflow: boolean }
  | { allowed: false; reason: string } {
  if (input.currentDriverId === input.nextDriverId) {
    return { allowed: true, reconcileAssignedWorkflow: false };
  }
  if (!input.workflowState) {
    return { allowed: true, reconcileAssignedWorkflow: false };
  }
  if (input.workflowState === "Assigned") {
    return { allowed: true, reconcileAssignedWorkflow: true };
  }
  return {
    allowed: false,
    reason:
      "This driver has already started the load. Use an explicit transfer workflow instead of rewriting the assignment history.",
  };
}
