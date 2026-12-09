import { HAULSPAN_IDENTITY } from "@/brand/identity";
import { buildEmailContent } from "@/lib/email-content";

/** Copy mirrors the actual web acceptance → Google sign-in → native sign-in flow. */
export function buildInvitationEmail(input: {
  email: string;
  invitedBy: string;
  role: string;
  link: string;
}) {
  const driver = input.role === "driver";
  const roleLabel = input.role.charAt(0).toUpperCase() + input.role.slice(1);
  return buildEmailContent({
    subject: `You’re invited to ${HAULSPAN_IDENTITY.webProductName}`,
    title: "Your company invited you",
    preview: `Accept your invitation and sign in with ${input.email}. Your invitation is valid for 14 days.`,
    blocks: [
      { kind: "paragraph", text: `${input.invitedBy} invited you to join their company on ${HAULSPAN_IDENTITY.webProductName}.` },
      { kind: "details", rows: [
        { label: "Your sign-in email", value: input.email },
        { label: "Your role", value: roleLabel },
      ] },
      { kind: "paragraph", text: `Accept the invitation, then choose Continue with Google. Use the Google account for ${input.email}.` },
      { kind: "action", label: "Accept invitation", url: input.link },
      { kind: "paragraph", text: driver
        ? "After accepting, open the mobile app and sign in with the same Google account. If you need the app, ask your company for its installation or TestFlight invitation. Installing the app does not accept this company invitation."
        : "After accepting, you can open your company workspace in your browser." },
      { kind: "note", text: "This invitation can be used once and expires in 14 days. If it expires, ask your company admin for a new invitation." },
      { kind: "note", text: `Need help joining? Contact ${input.invitedBy}. If you weren’t expecting this invitation, you can ignore it.` },
    ],
  });
}
