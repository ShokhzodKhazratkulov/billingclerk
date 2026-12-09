/**
 * The single indirection every Payments row uses to open a load's payment
 * history. It lives in its own module (not payments-board.tsx) so the row
 * components can call it without importing the board back — that cycle would
 * evaluate the board's exports as undefined at module-load time.
 */
export function requestPaymentHistory(openHistory: (loadId: string) => void, loadId: string): void {
  openHistory(loadId);
}
