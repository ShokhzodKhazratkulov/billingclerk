/**
 * Gmail inbox settings.
 *
 * The client submits restricted signature HTML and grant subjects. This module
 * sanitizes/derives the MIME-safe signature, validates explicit users against
 * active same-org memberships, and replaces settings+grants under one optimistic
 * settingsVersion claim.
 */
import "server-only";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import type { OrgSession } from "@/lib/require-auth";
import type { Role } from "@/lib/role-types";
import { withOrg } from "@/lib/with-org";
import {
  GMAIL_ACCESS_MODES,
  requireGmailConnectionAccess,
  type GmailAccessMode,
} from "@/lib/gmail/access";
import {
  GMAIL_CONNECTION_STATUSES,
  GMAIL_INTAKE_MODES,
  GMAIL_REPLY_CC_MODES,
  GMAIL_SEND_CONFIRMATION_MODES,
  GMAIL_VIEW_ROLES,
  type GmailIntakeMode,
  type GmailReplyCcMode,
  type GmailSendConfirmationMode,
} from "@/lib/gmail/types";
import { GMAIL_INTAKE_LABEL_LIMIT } from "@/lib/gmail/intake-policy-shared";

export const MAX_GMAIL_SIGNATURE_HTML_BYTES = 20_000;
export const MAX_GMAIL_SIGNATURE_TEXT_BYTES = 5_000;
const MAX_SIGNATURE_INPUT_CHARS = 20_000;
const MAX_EXPLICIT_USERS = 200;

const GMAIL_GRANT_ROLES = GMAIL_VIEW_ROLES;

const cleanUserId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_-]+$/);
const cleanLabelId = z.string().min(1).max(200);

export const gmailSettingsPatchSchema = z
  .object({
    settingsVersion: z.number().int().positive(),
    accessMode: z.enum(GMAIL_ACCESS_MODES),
    roleGrants: z.array(z.enum(GMAIL_GRANT_ROLES)).max(GMAIL_GRANT_ROLES.length),
    userGrants: z.array(cleanUserId).max(MAX_EXPLICIT_USERS),
    signatureHtml: z.string().max(MAX_SIGNATURE_INPUT_CHARS).nullable(),
    signatureEnabled: z.boolean(),
    signatureOnNew: z.boolean(),
    signatureOnReply: z.boolean(),
    intakeMode: z.enum(GMAIL_INTAKE_MODES),
    intakeLabelIds: z
      .array(cleanLabelId)
      .max(GMAIL_INTAKE_LABEL_LIMIT),
    sendConfirmationMode: z.enum(GMAIL_SEND_CONFIRMATION_MODES),
    replyCcMode: z.enum(GMAIL_REPLY_CC_MODES),
  })
  .strict()
  .superRefine((value, context) => {
    const roles = new Set(value.roleGrants);
    const users = new Set(value.userGrants);
    if (roles.size !== value.roleGrants.length) {
      context.addIssue({
        code: "custom",
        path: ["roleGrants"],
        message: "Role grants must be unique",
      });
    }
    if (users.size !== value.userGrants.length) {
      context.addIssue({
        code: "custom",
        path: ["userGrants"],
        message: "User grants must be unique",
      });
    }
    if (new Set(value.intakeLabelIds).size !== value.intakeLabelIds.length) {
      context.addIssue({
        code: "custom",
        path: ["intakeLabelIds"],
        message: "Gmail intake labels must be unique",
      });
    }
    if (value.accessMode === "Roles") {
      if (roles.size === 0) {
        context.addIssue({
          code: "custom",
          path: ["roleGrants"],
          message: "Role access requires at least one role",
        });
      }
      if (users.size > 0) {
        context.addIssue({
          code: "custom",
          path: ["userGrants"],
          message: "Role access cannot include user grants",
        });
      }
    } else if (value.accessMode === "Users") {
      if (users.size === 0) {
        context.addIssue({
          code: "custom",
          path: ["userGrants"],
          message: "User access requires at least one user",
        });
      }
      if (roles.size > 0) {
        context.addIssue({
          code: "custom",
          path: ["roleGrants"],
          message: "User access cannot include role grants",
        });
      }
    } else if (roles.size > 0 || users.size > 0) {
      context.addIssue({
        code: "custom",
        path: ["accessMode"],
        message: `${value.accessMode} access cannot include explicit grants`,
      });
    }
  });

export type GmailSettingsPatch = z.infer<typeof gmailSettingsPatchSchema>;

export interface GmailEligibleUser {
  id: string;
  name: string | null;
  email: string;
}

export interface GmailConnectionSettings {
  connectionId: string;
  emailAddress: string;
  accessMode: GmailAccessMode;
  roleGrants: Role[];
  userGrants: string[];
  eligibleUsers: GmailEligibleUser[];
  signatureHtml: string | null;
  signatureText: string | null;
  signatureEnabled: boolean;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  intakeMode: GmailIntakeMode;
  intakeLabelIds: string[];
  sendConfirmationMode: GmailSendConfirmationMode;
  replyCcMode: GmailReplyCcMode;
  settingsVersion: number;
}

export type GmailSettingsResult =
  | { ok: true; settings: GmailConnectionSettings }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      code:
        | "forbidden"
        | "not_found"
        | "invalid_signature"
        | "invalid_users"
        | "version_conflict";
      invalidUserIds?: string[];
    };

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(value.slice(0, middle), "utf8") <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  let end = low;
  if (
    end > 0 &&
    /[\uD800-\uDBFF]/.test(value.charAt(end - 1)) &&
    /[\uDC00-\uDFFF]/.test(value.charAt(end))
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

function signaturePlainText(html: string): string {
  const withLines = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|li)>/gi, "\n")
    .replace(/<li(?:\s[^>]*)?>/gi, "• ");
  return truncateUtf8(
    sanitizeHtml(withLines, {
      allowedTags: [],
      allowedAttributes: {},
    })
      .replace(/\r/g, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
    MAX_GMAIL_SIGNATURE_TEXT_BYTES
  );
}

export type SanitizedGmailSignature =
  | { html: string; text: string }
  | { html: null; text: null };

/** Sanitize once at the write boundary; neither API nor MIME code sees raw HTML. */
export function sanitizeGmailSignature(
  input: string | null
): SanitizedGmailSignature | null {
  if (!input?.trim()) return { html: null, text: null };
  const html = sanitizeHtml(input, {
    allowedTags: [
      "p",
      "div",
      "span",
      "br",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "strike",
      "ul",
      "ol",
      "li",
      "a",
    ],
    allowedAttributes: {
      a: ["href", "title"],
      p: ["style"],
      div: ["style"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedStyles: {
      p: { "text-align": [/^(?:left|center|right)$/] },
      div: { "text-align": [/^(?:left|center|right)$/] },
    },
    disallowedTagsMode: "discard",
    enforceHtmlBoundary: true,
  }).trim();
  const text = signaturePlainText(html);
  if (!html || !text) return { html: null, text: null };
  if (Buffer.byteLength(html, "utf8") > MAX_GMAIL_SIGNATURE_HTML_BYTES) {
    return null;
  }
  return { html, text };
}

function settingsFromRow(row: {
  id: string;
  emailAddress: string;
  accessMode: string;
  signatureHtml: string | null;
  signatureText: string | null;
  signatureEnabled: boolean;
  signatureOnNew: boolean;
  signatureOnReply: boolean;
  intakeMode: string;
  intakeLabelIds: string[];
  sendConfirmationMode: string;
  replyCcMode: string;
  settingsVersion: number;
  inboxGrants: { role: string | null; userId: string | null }[];
},
eligibleMemberships: {
  userId: string;
  user: { name: string | null; email: string };
}[]): GmailConnectionSettings {
  return {
    connectionId: row.id,
    emailAddress: row.emailAddress,
    accessMode: row.accessMode as GmailAccessMode,
    roleGrants: row.inboxGrants
      .flatMap((grant) => (grant.role && (GMAIL_VIEW_ROLES as readonly string[]).includes(grant.role) ? [grant.role as Role] : []))
      .toSorted(),
    userGrants: row.inboxGrants
      .flatMap((grant) => (grant.userId && eligibleMemberships.some((member) => member.userId === grant.userId) ? [grant.userId] : []))
      .toSorted(),
    eligibleUsers: eligibleMemberships
      .map((membership) => ({
        id: membership.userId,
        name: membership.user.name,
        email: membership.user.email,
      }))
      .toSorted(
        (left, right) =>
          (left.name ?? left.email).localeCompare(right.name ?? right.email) ||
          left.email.localeCompare(right.email) ||
          left.id.localeCompare(right.id)
      ),
    signatureHtml: row.signatureHtml,
    signatureText: row.signatureText,
    signatureEnabled: row.signatureEnabled,
    signatureOnNew: row.signatureOnNew,
    signatureOnReply: row.signatureOnReply,
    intakeMode: row.intakeMode as GmailIntakeMode,
    intakeLabelIds: row.intakeLabelIds,
    sendConfirmationMode:
      row.sendConfirmationMode as GmailSendConfirmationMode,
    replyCcMode: row.replyCcMode as GmailReplyCcMode,
    settingsVersion: row.settingsVersion,
  };
}

async function readSettings(
  orgId: string,
  connectionId: string
): Promise<GmailConnectionSettings | null> {
  const result = await withOrg(orgId, async (tx) => {
    const [row, eligibleMemberships] = await Promise.all([
      tx.gmailConnection.findFirst({
        where: {
          id: connectionId,
          orgId,
          // prisma-not-ok: GmailConnection.status is non-nullable.
          status: { not: GMAIL_CONNECTION_STATUSES.REVOKED },
        },
        select: {
          id: true,
          emailAddress: true,
          accessMode: true,
          signatureHtml: true,
          signatureText: true,
          signatureEnabled: true,
          signatureOnNew: true,
          signatureOnReply: true,
          intakeMode: true,
          intakeLabelIds: true,
          sendConfirmationMode: true,
          replyCcMode: true,
          settingsVersion: true,
          inboxGrants: {
            select: { role: true, userId: true },
          },
        },
      }),
      tx.userOrganization.findMany({
        where: { orgId, status: "active", role: { in: [...GMAIL_VIEW_ROLES] } },
        select: {
          userId: true,
          user: { select: { name: true, email: true } },
        },
      }),
    ]);
    return row ? settingsFromRow(row, eligibleMemberships) : null;
  });
  return result;
}

export async function getGmailConnectionSettings(
  org: OrgSession,
  connectionId: string
): Promise<GmailSettingsResult> {
  const access = await requireGmailConnectionAccess(
    org,
    connectionId,
    "manage"
  );
  if (!access.ok) return access;
  const settings = await readSettings(org.orgId, connectionId);
  return settings
    ? { ok: true, settings }
    : { ok: false, status: 404, code: "not_found" };
}

export async function updateGmailConnectionSettings(
  org: OrgSession,
  connectionId: string,
  input: GmailSettingsPatch
): Promise<GmailSettingsResult> {
  const access = await requireGmailConnectionAccess(
    org,
    connectionId,
    "manage"
  );
  if (!access.ok) return access;

  const signature = sanitizeGmailSignature(input.signatureHtml);
  if (
    !signature ||
    (input.signatureEnabled && (!signature.html || !signature.text))
  ) {
    return { ok: false, status: 400, code: "invalid_signature" };
  }

  const roleGrants =
    input.accessMode === "Roles" ? input.roleGrants.toSorted() : [];
  const userGrants =
    input.accessMode === "Users" ? input.userGrants.toSorted() : [];

  return withOrg(org.orgId, async (tx): Promise<GmailSettingsResult> => {
    if (userGrants.length > 0) {
      const memberships = await tx.userOrganization.findMany({
        where: {
          orgId: org.orgId,
          userId: { in: userGrants },
          status: "active",
          role: { in: [...GMAIL_VIEW_ROLES] },
        },
        select: { userId: true },
      });
      const active = new Set(memberships.map((membership) => membership.userId));
      const invalidUserIds = userGrants.filter((userId) => !active.has(userId));
      if (invalidUserIds.length > 0) {
        return {
          ok: false,
          status: 400,
          code: "invalid_users",
          invalidUserIds,
        };
      }
    }

    // This conditional update is the settings claim. Under Postgres MVCC, two
    // writers with the same expected version cannot both report count=1; the
    // loser re-checks after the winner commits. Grant replacement shares this
    // transaction, so a failed replacement rolls the version claim back too.
    const claimed = await tx.gmailConnection.updateMany({
      where: {
        id: connectionId,
        orgId: org.orgId,
        // prisma-not-ok: GmailConnection.status is non-nullable.
        status: { not: GMAIL_CONNECTION_STATUSES.REVOKED },
        settingsVersion: input.settingsVersion,
      },
      data: {
        accessMode: input.accessMode,
        signatureHtml: signature.html,
        signatureText: signature.text,
        signatureEnabled: input.signatureEnabled,
        signatureOnNew: input.signatureOnNew,
        signatureOnReply: input.signatureOnReply,
        intakeMode: input.intakeMode,
        intakeLabelIds: input.intakeLabelIds,
        sendConfirmationMode: input.sendConfirmationMode,
        replyCcMode: input.replyCcMode,
        settingsVersion: { increment: 1 },
      },
    });
    if (claimed.count !== 1) {
      const current = await tx.gmailConnection.findFirst({
        where: {
          id: connectionId,
          orgId: org.orgId,
          // prisma-not-ok: GmailConnection.status is non-nullable.
          status: { not: GMAIL_CONNECTION_STATUSES.REVOKED },
        },
        select: { id: true },
      });
      return current
        ? { ok: false, status: 409, code: "version_conflict" }
        : { ok: false, status: 404, code: "not_found" };
    }

    await tx.gmailInboxGrant.deleteMany({
      where: { orgId: org.orgId, gmailConnectionId: connectionId },
    });
    const grants = [
      ...roleGrants.map((role) => ({
        orgId: org.orgId,
        gmailConnectionId: connectionId,
        role,
      })),
      ...userGrants.map((userId) => ({
        orgId: org.orgId,
        gmailConnectionId: connectionId,
        userId,
      })),
    ];
    if (grants.length > 0) {
      await tx.gmailInboxGrant.createMany({ data: grants });
    }

    const row = await tx.gmailConnection.findFirst({
      where: { id: connectionId, orgId: org.orgId },
      select: {
        id: true,
        emailAddress: true,
        accessMode: true,
        signatureHtml: true,
        signatureText: true,
        signatureEnabled: true,
        signatureOnNew: true,
        signatureOnReply: true,
        intakeMode: true,
        intakeLabelIds: true,
        sendConfirmationMode: true,
        replyCcMode: true,
        settingsVersion: true,
        inboxGrants: {
          select: { role: true, userId: true },
        },
      },
    });
    if (!row) return { ok: false, status: 404, code: "not_found" };
    const eligibleMemberships = await tx.userOrganization.findMany({
      where: { orgId: org.orgId, status: "active", role: { in: [...GMAIL_VIEW_ROLES] } },
      select: {
        userId: true,
        user: { select: { name: true, email: true } },
      },
    });
    return {
      ok: true,
      settings: settingsFromRow(row, eligibleMemberships),
    };
  });
}
