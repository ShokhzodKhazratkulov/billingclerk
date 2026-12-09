import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { requireMemberSession, requireSession } from "@/lib/require-auth";
import { canAccessOffice } from "@/lib/office-access";
import { MemberAccessLanding } from "@/components/member-access-landing";
import { productPageTitle } from "@/brand/identity";

export const metadata: Metadata = { title: productPageTitle("Driver access") };

export default async function DriverPage() {
  const org = await requireMemberSession();
  if (org instanceof NextResponse) {
    if (org.status === 401) redirect("/login");
    const session = await requireSession();
    if (session instanceof NextResponse) redirect("/login");
    return <MemberAccessLanding email={session.user.email} isDriver={false} />;
  }
  if (canAccessOffice(org.role)) redirect("/");
  return <MemberAccessLanding email={org.email} isDriver={org.role === "driver"} />;
}
