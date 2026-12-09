export function normalizedPath(request: Request): string {
  return new URL(request.url).pathname.replace(/\/+$/, "");
}

function responseWithHeaders(
  response: Response,
  additions: Record<string, string>
): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(additions)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Repair state omitted by the installed MCP plugin's redirect-error helper. */
export function preserveMcpAuthorizeErrorState(
  request: Request,
  response: Response
): Response {
  if (normalizedPath(request) !== "/api/auth/mcp/authorize") return response;
  const requestUrl = new URL(request.url);
  if (!requestUrl.searchParams.has("state")) return response;
  const redirectUri = requestUrl.searchParams.get("redirect_uri");
  const location = response.headers.get("location");
  if (!redirectUri || !location || response.status < 300 || response.status >= 400) {
    return response;
  }
  try {
    const registered = new URL(redirectUri);
    const target = new URL(location, request.url);
    const isSameCallback =
      target.origin === registered.origin &&
      target.pathname === registered.pathname &&
      [...registered.searchParams].every(([name, value]) =>
        target.searchParams.getAll(name).includes(value)
      );
    if (
      !isSameCallback ||
      !target.searchParams.has("error") ||
      target.searchParams.has("state")
    ) {
      return response;
    }
    target.searchParams.set("state", requestUrl.searchParams.get("state") ?? "");
    return responseWithHeaders(response, { Location: target.toString() });
  } catch {
    return response;
  }
}

export async function protectMcpTokenResponse(
  request: Request,
  response: Response
): Promise<Response> {
  if (normalizedPath(request) !== "/api/auth/mcp/token") return response;
  let status = response.status;
  if (status === 401) {
    try {
      const payload = (await response.clone().json()) as unknown;
      if (
        payload &&
        typeof payload === "object" &&
        "error" in payload &&
        payload.error === "invalid_grant"
      ) {
        // RFC 6749 §5.2: token-endpoint grant errors are 400. Preserve 401 for
        // genuine client-authentication failures only.
        status = 400;
      }
    } catch {
      // A non-JSON upstream response is not an OAuth error we can normalize.
    }
  }
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries({
    "Cache-Control": "no-store",
    Pragma: "no-cache",
  })) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    status,
    statusText: status === response.status ? response.statusText : "Bad Request",
    headers,
  });
}
