import "server-only";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { requireMemberSession } from "@/lib/require-auth";
import { canAccessOffice } from "@/lib/office-access";
import { safeNext } from "@/lib/safe-next";

/** Run in each office page before rendering or reading data; layouts are reused. */
export async function requireOfficePage() {
  const org = await requireMemberSession();
  if (org instanceof NextResponse) {
    if (org.status === 401) {
      const next = safeNext((await headers()).get("x-haulspan-return-to"));
      redirect(next !== "/" ? `/login?${new URLSearchParams({ next })}` : "/login");
    }
    redirect("/driver");
  }
  if (!canAccessOffice(org.role)) redirect("/driver");
  return org;
}
