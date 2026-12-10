import { createHash } from "node:crypto";

export function deriveSessionId(ownerId: string, conversationId: string): string {
  const digest = createHash("sha256").update(`${ownerId}:${conversationId}`).digest("hex");
  return `devops-${digest}`;
}
