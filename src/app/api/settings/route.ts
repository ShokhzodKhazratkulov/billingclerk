import { NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/client-ip";
import prisma from "@/lib/db";
import {
  getAllConfigs,
  getAppConfig,
  setAppConfig,
  PUBLIC_CONFIG_KEYS,
  ENV_ONLY_KEYS,
  OPERATOR_ONLY_CONFIG_KEYS,
  RETIRED_CONFIG_KEYS,
} from "@/lib/config";
import { parseOr400, settingSchema } from "@/lib/validation";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { isPlatformAdmin } from "@/lib/platform-admin";
import { logAction } from "@/lib/audit";
import { withOrg } from "@/lib/with-org";

export async function GET(request: NextRequest) {
  // Reading platform config (even just which keys are set) is admin/owner only.
  // It was requireSession() — any logged-in driver/readonly user could probe
  // which integrations exist. Now role-gated like the write path.
  const role = await requireRole(["admin"]);
  if (role instanceof NextResponse) return role;
  try {
    const { searchParams } = new URL(request.url);
    const key = searchParams.get("key");

    if (key) {
      // Never return a secret's raw value over the API — only whether it is
      // set. Secrets (API keys, DB url) live in the AppConfig table with
      // isSecret=true, or fall back to env. Leaking them here was the worst
      // hole in the app: GET /api/settings?key=GEMINI_API_KEY returned the key.
      // Env-only keys (platform AI secrets) are ALWAYS secret, regardless of any
      // stored AppConfig row — a legacy/poisoned row with isSecret=false must not
      // leak the value. Report only whether the env var is set (finding #3, b).
      if (ENV_ONLY_KEYS.has(key)) {
        return NextResponse.json({ key, isSecret: true, isSet: Boolean(process.env[key]) });
      }
      const record = await prisma.appConfig.findUnique({ where: { key } });
      // Known public keys are never secret (so their resolved value — row or env
      // fallback — is returned even when unsaved); otherwise an unknown key is
      // treated as secret (fail-closed, never leak an unrecognized value).
      const isSecret = record ? record.isSecret : !PUBLIC_CONFIG_KEYS.has(key);
      if (isSecret) {
        const value = await getAppConfig(key);
        return NextResponse.json({ key, isSecret: true, isSet: Boolean(value) });
      }
      const value = await getAppConfig(key);
      return NextResponse.json({ key, isSecret: false, value });
    }

    const configs = await getAllConfigs();
    return NextResponse.json(configs);
  } catch (error) {
    captureError(error, { scope: "api.settings.GET" });
    return NextResponse.json({ error: "Failed to fetch configs" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  // Writing platform secrets is owner/admin only.
  const role = await requireRole(["admin"]);
  if (role instanceof NextResponse) return role;
  try {
    const parsed = parseOr400(settingSchema, await request.json());
    if (parsed instanceof NextResponse) return parsed;
    const { key, value } = parsed;

    // Env-only keys (platform AI secrets) can't be written here — reject with a
    // clean 403 BEFORE setAppConfig would throw a 500 (finding #3, a).
    if (ENV_ONLY_KEYS.has(key)) {
      return NextResponse.json(
        { error: "This key is managed via environment variables and can't be set here." },
        { status: 403 }
      );
    }

    if (RETIRED_CONFIG_KEYS.has(key)) {
      return NextResponse.json(
        { error: "This setting has been retired." },
        { status: 410 }
      );
    }

    if (OPERATOR_ONLY_CONFIG_KEYS.has(key)) {
      return NextResponse.json(
        { error: "This setting is managed by release operations." },
        { status: 403 }
      );
    }

    // Remaining writable keys are platform-GLOBAL (AppConfig has
    // no orgId / no RLS), so a per-org admin is not enough — require a platform
    // administrator (finding #3, c).
    if (!isPlatformAdmin(role.email)) {
      return NextResponse.json(
        { error: "Only a platform administrator can change this setting." },
        { status: 403 }
      );
    }

    // Never trust client-supplied isSecret (it let a caller flip a secret to
    // non-secret and read it back). Derive it server-side from the public-key set.
    const serverIsSecret = !PUBLIC_CONFIG_KEYS.has(key);
    await setAppConfig(key, value, serverIsSecret);
    // AppConfig (setAppConfig) is NOT RLS-governed, but AuditLog IS. Scope the
    // audit write in withOrg or it'd be silently dropped under rls_app.
    await withOrg(role.orgId, (tx) =>
      logAction(role, {
        action: "settings.write",
        entityType: "AppConfig",
        entityId: key,
        changes: { key },
        route: "POST /api/settings",
        ip: clientIp(request),
        userAgent: request.headers.get("user-agent") ?? undefined,
      }, tx)
    );
    return NextResponse.json({ success: true });
  } catch (error) {
    captureError(error, { scope: "api.settings.POST" });
    return NextResponse.json({ error: "Failed to save config" }, { status: 500 });
  }
}
