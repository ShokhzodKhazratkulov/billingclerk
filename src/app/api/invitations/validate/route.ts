/**
 * Pre-signup token check for the /accept-invite landing page (P2.5, BUG 3 fix).
 *
 * Unauthenticated by design: the caller has no account yet (that's the point of
 * accepting an invite). It reveals only whether a token is currently acceptable,
 * and nothing about WHO or WHICH org beyond the invited email — so the accept
 * page can show a clean "this link is expired / already used / not valid"
 * message BEFORE bouncing the user through a full Google OAuth round-trip that
 * would otherwise dead-end in an opaque auth error.
 *
 * GET ?token=...  →  { state: "valid" | "used" | "expired" | "invalid", email? }
 *
 * No write, no session, no PII beyond the invited email (which the holder of the
 * link already knows). Rate-limited implicitly by the token's unguessability
 * (32 random bytes); an attacker probing tokens learns only valid/invalid, same
 * as the signup flow already leaks.
 */
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/db";

export async function GET(request: NextRequest) {
  const token = new URL(request.url).searchParams.get("token");
  if (!token) {
    return NextResponse.json({ state: "invalid" });
  }

  const invite = await prisma.invitation.findUnique({
    where: { token },
    select: { email: true, acceptedAt: true, expiresAt: true },
  });

  // Not found = revoked, rotated (re-invited → new token), or never existed.
  if (!invite) {
    return NextResponse.json({ state: "invalid" });
  }
  if (invite.acceptedAt) {
    return NextResponse.json({ state: "used", email: invite.email });
  }
  if (invite.expiresAt && invite.expiresAt < new Date()) {
    return NextResponse.json({ state: "expired", email: invite.email });
  }
  return NextResponse.json({ state: "valid", email: invite.email });
}
