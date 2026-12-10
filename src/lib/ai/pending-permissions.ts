import { randomUUID } from "node:crypto";

export interface PendingPermissionOwner {
  ownerId: string;
  conversationId: string;
  sessionId: string;
}

interface PendingEntry extends PendingPermissionOwner {
  settle: (approved: boolean) => void;
}

export interface RegisteredPermission {
  requestId: string;
  decision: Promise<boolean>;
}

export const DEFAULT_PERMISSION_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * One-time write-approval decisions bound to an owner, conversation and
 * session. Unknown, expired, reused or mismatched decisions are refused.
 * Timeouts and aborts resolve as denied. In-process only.
 */
export class PendingPermissionRegistry {
  private readonly entries = new Map<string, PendingEntry>();
  private readonly timeoutMs: number;

  constructor(timeoutMs: number = DEFAULT_PERMISSION_TIMEOUT_MS) {
    this.timeoutMs = timeoutMs;
  }

  register(owner: PendingPermissionOwner, signal?: AbortSignal): RegisteredPermission {
    const requestId = randomUUID();
    const decision = new Promise<boolean>((resolve) => {
      let settled = false;
      const onAbort = () => settle(false);
      const timer = setTimeout(() => settle(false), this.timeoutMs);
      const settle = (approved: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.entries.delete(requestId);
        resolve(approved);
      };
      this.entries.set(requestId, { ...owner, settle });
      if (signal?.aborted) {
        settle(false);
      } else {
        signal?.addEventListener("abort", onAbort, { once: true });
      }
    });
    return { requestId, decision };
  }

  resolve(
    requestId: string,
    owner: Omit<PendingPermissionOwner, "sessionId">,
    approved: boolean,
  ): boolean {
    const entry = this.entries.get(requestId);
    if (
      !entry ||
      entry.ownerId !== owner.ownerId ||
      entry.conversationId !== owner.conversationId
    ) {
      return false;
    }
    entry.settle(approved);
    return true;
  }

  denyAllForSession(sessionId: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.sessionId === sessionId) {
        entry.settle(false);
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
