import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getMobileLoadEditor } from "@/lib/mobile/load-editor";
import { captureError } from "@/lib/observe";
import { requireRole } from "@/lib/require-role";
import { withOrg } from "@/lib/with-org";

const querySchema = z.object({
  id: z.string().trim().min(1).max(100).optional(),
  loadNumber: z.string().trim().min(1).max(120).optional(),
  customerQuery: z.string().trim().max(300).optional(),
}).strict().refine((query) => !(query.id && query.loadNumber), "Choose a load ID or reference.");

export async function GET(request: NextRequest) {
  const actor = await requireRole(["admin", "dispatcher", "accountant"]);
  if (actor instanceof NextResponse) return actor;
  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Invalid load editor query." }, { status: 400 });
  try {
    const result = await withOrg(actor.orgId, (tx) => getMobileLoadEditor(tx, actor.orgId, parsed.data));
    if (parsed.data.id && !result.load) {
      return NextResponse.json({ error: "Load not found in this workspace." }, { status: 404 });
    }
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    captureError(error, { scope: "api.mobile.loads.editor.GET" });
    return NextResponse.json({ error: "Could not load the editor. Try again." }, { status: 500 });
  }
}
