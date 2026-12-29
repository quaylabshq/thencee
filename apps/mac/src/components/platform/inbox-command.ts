import { invoke } from "./product-command.js";
export interface InboxAccount {
  accountId: string;
  serviceOrigin: string;
}

type InboxFailure =
  | "unsupported"
  | "unavailable"
  | "conflict"
  | "scope_changed"
  | "provider_changed"
  | "images_too_large"
  | "invalid_submission";

export function inboxFailure(failure: unknown, code: InboxFailure) {
  return (
    typeof failure === "object" &&
    failure !== null &&
    "code" in failure &&
    failure.code === code
  );
}

export function inboxAccessLost(failure: unknown) {
  return (
    inboxFailure(failure, "unavailable") ||
    inboxFailure(failure, "scope_changed")
  );
}

export function inboxRequest<T>(
  account: InboxAccount,
  action:
    | "list"
    | "read"
    | "send"
    | "update"
    | "replies"
    | "reply"
    | "image"
    | "localExecutors"
    | "enableExecutor"
    | "disableExecutor"
    | "openExecutorSession"
    | "executorSession"
    | "executorApproval"
    | "agents"
    | "agent"
    | "previewCoordinator"
    | "probeAgent"
    | "workers"
    | "work",
  input: object,
) {
  return invoke<T>("inbox_command", { ...account, action, input });
}
