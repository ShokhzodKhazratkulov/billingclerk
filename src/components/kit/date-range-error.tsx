"use client";

import { Button } from "@/components/kit/button";

export function DateRangeError({ onClear }: { onClear: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
    <span>To date must be on or after From date. Enter valid dates to see results.</span>
    <Button variant="outline" size="sm" onClick={onClear}>Clear dates</Button>
  </div>;
}
