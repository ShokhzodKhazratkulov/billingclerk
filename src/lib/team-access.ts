/** Shared wire types; this module must remain safe for browser imports. */
export interface InviteRow {
  id: string;
  email: string;
  role: string;
  driverId: string | null;
  invitedBy: string | null;
  acceptedAt: string | null;
  expiresAt: string | null;
  status: "pending" | "expired" | "accepted";
}

export interface MemberRow {
  id: string;
  role: string;
  status: string;
  driverId?: string | null;
  driver?: { id: string; name: string; status: string } | null;
  user?: { email?: string | null; name?: string | null } | null;
}

export interface DriverOption {
  id: string;
  name: string;
  status: string | null;
  email: string | null;
}

export interface InvitationInput {
  email: string;
  role: string;
  driverId: string | null;
  delivery: "email" | "link";
}

export interface InvitationResult {
  id: string;
  email: string;
  role: string;
  driverId: string | null;
  emailed: boolean;
  link: string;
  expiresAt: string;
  delivery: "email" | "link";
}

export function invitationStatus(
  invite: { acceptedAt: Date | null; expiresAt: Date | null },
  now: Date,
): InviteRow["status"] {
  if (invite.acceptedAt) return "accepted";
  return invite.expiresAt && invite.expiresAt <= now ? "expired" : "pending";
}

export function driverAccountState(
  driver: DriverOption,
  members: MemberRow[],
  invites: InviteRow[],
) {
  const member = members.find((row) => row.driverId === driver.id);
  const invite = invites.find((row) => row.driverId === driver.id && !row.acceptedAt);
  // A linked identity is authoritative; the contact email is not an account link.
  const email = member?.user?.email ?? invite?.email ?? driver.email ?? "";
  const label = member
    ? member.status === "active" ? "Account linked" : "Account suspended"
    : invite ? invite.status === "expired" ? "Invitation expired" : "Awaiting acceptance"
    : email ? "Not invited" : "Google email needed";
  return { member, invite, email, label };
}
