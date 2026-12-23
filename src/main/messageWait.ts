/**
 * A chat's message while the chat's new worktree is still being set up. No turn exists yet, so Stop ends the wait here,
 * and the message stays in the chat as one that was not sent.
 */
import type { CancelTurnRequest, CancelTurnResult, PromptAdmission, PromptRequest } from "../shared/types.js";

export class MessageWait {
  readonly #waiting = new Map<string, () => void>();

  /** Null once the message may go to its agent, else the answer for one that was stopped before. */
  async until(ready: Promise<void>, request: PromptRequest): Promise<PromptAdmission | null> {
    const { operationId, clientMessageId } = request;
    const stopped = new Promise<boolean>(resolve => { this.#waiting.set(operationId, () => resolve(true)); });
    const wasStopped = await Promise.race([ready.then(() => false, () => false), stopped]);
    this.#waiting.delete(operationId);
    return wasStopped ? { accepted: false, operationId, clientMessageId, code: "INVALID_REQUEST",
      message: "Not sent. You stopped it while the worktree was being set up." } : null;
  }

  /** Stop for a message that still waits. Null: it does not wait here. */
  stop(request: CancelTurnRequest): CancelTurnResult | null {
    const end = this.#waiting.get(request?.operationId);
    if (end === undefined) return null;
    end();
    return { accepted: true, sessionId: request.sessionId, operationId: request.operationId };
  }
}
