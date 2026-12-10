import { getPermissionRegistry } from "@/lib/ai/copilot-session";
import {
  APPROVAL_BODY_LIMIT_BYTES,
  HttpError,
  assertSameOrigin,
  httpErrorResponse,
  jsonResponse,
  parseApprovalRequest,
  readJsonBody,
  readOwnerId,
} from "@/lib/http/request-guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const ownerId = readOwnerId(request);
    if (!ownerId) {
      throw new HttpError(403, "A valid session cookie is required.");
    }
    const { conversationId, requestId, approved } = parseApprovalRequest(
      await readJsonBody(request, APPROVAL_BODY_LIMIT_BYTES),
    );

    const accepted = getPermissionRegistry().resolve(requestId, { ownerId, conversationId }, approved);
    if (!accepted) {
      throw new HttpError(409, "This approval request is unknown, expired or already decided.");
    }
    return jsonResponse({ ok: true });
  } catch (error) {
    if (error instanceof HttpError) return httpErrorResponse(error);
    console.error("[api/chat/approval] unexpected failure", error);
    return jsonResponse({ ok: false, error: "Invalid request." }, 400);
  }
}
