import { useId, useRef, useState } from "react";
import { createRequestId } from "../../lib/request-id.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { Modal } from "../ui/modal.js";
import { Textarea } from "../ui/textarea.js";
import {
  inboxAccessLost,
  inboxFailure,
  inboxRequest,
  useRefreshInbox,
  useReplyToInboxMessage,
  useUpdateInboxMessage,
  type InboxAccount,
  type InboxDetail,
} from "./use-inbox.js";

const INSTRUCTION_LIMIT = 8000;

export function InboxBoardAssign({
  account,
  message,
  onClose,
}: {
  account: InboxAccount;
  message: InboxDetail;
  onClose: () => void;
}) {
  const agents = message.assignableAgents ?? [];
  const supportsReplies = message.replyCount !== undefined;
  const id = useId();
  const [selectedId, setSelectedId] = useState(
    agents.length === 1 ? agents[0].id : "",
  );
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState(false);
  const [replyLocked, setReplyLocked] = useState(false);
  const [error, setError] = useState<string>();
  const submission = useRef(false);
  const replyAttempt = useRef<{ id: string; body: string } | null>(null);
  const assignmentAttempt = useRef<{
    id: string;
    name: string;
    uniqueName: boolean;
    revision: number;
  } | null>(null);
  const expectedRevision = useRef(message.revision);
  const reply = useReplyToInboxMessage(account, message.id);
  const assignment = useUpdateInboxMessage(account, message.id);
  const refresh = useRefreshInbox();
  const selected = agents.find((agent) => agent.id === selectedId);

  const submit = async () => {
    if (submission.current || !selectedId) return;
    submission.current = true;
    setBusy(true);
    setError(undefined);
    const read = () =>
      inboxRequest<InboxDetail>(account, "read", { id: message.id });
    let stage: "read" | "reply" | "assign" = "read";
    try {
      const current = await read();
      const attempted = assignmentAttempt.current;
      if (
        attempted &&
        attempted.id === selectedId &&
        attempted.uniqueName &&
        current.status === "claimed" &&
        current.claimedByYou &&
        current.revision === attempted.revision + 1 &&
        current.assignedAgentName === attempted.name
      ) {
        refresh();
        onClose();
        return;
      }
      if (current.status !== "open") {
        refresh();
        setError("This conversation is no longer open for assignment.");
        return;
      }
      if (current.revision !== expectedRevision.current) {
        expectedRevision.current = current.revision;
        refresh();
        setError(
          "This conversation changed. Review it and retry the assignment.",
        );
        return;
      }
      const target = current.assignableAgents?.find(
        (agent) => agent.id === selectedId,
      );
      if (!target) {
        refresh();
        setError("That agent is no longer available. Choose another agent.");
        return;
      }

      const body = instructions.trim();
      if (!posted && body) {
        if (
          !supportsReplies ||
          current.replyCount === undefined ||
          Array.from(body).length > INSTRUCTION_LIMIT
        ) {
          setError("This service cannot accept these instructions.");
          return;
        }
        if (!replyAttempt.current) {
          replyAttempt.current = { id: createRequestId(), body };
          setReplyLocked(true);
        }
        stage = "reply";
        await reply.mutateAsync(replyAttempt.current);
        setPosted(true);
      }

      stage = "assign";
      assignmentAttempt.current = {
        id: target.id,
        name: target.name,
        uniqueName:
          (current.assignableAgents ?? []).filter(
            (agent) => agent.name === target.name,
          ).length === 1,
        revision: current.revision,
      };
      await assignment.mutateAsync({
        action: "assign",
        agentConnectionId: target.id,
        expectedRevision: current.revision,
      });
      onClose();
    } catch (failure) {
      if (inboxAccessLost(failure)) refresh();
      if (stage === "reply") {
        setError(
          inboxAccessLost(failure)
            ? "This conversation is no longer available."
            : "Couldn’t confirm the instructions. Retry to send them once.",
        );
      } else if (inboxFailure(failure, "conflict")) {
        setError(
          "This conversation changed. Retry to check its latest assignment.",
        );
      } else if (inboxFailure(failure, "unavailable")) {
        setError("The conversation or selected agent is no longer available.");
      } else {
        setError("Couldn’t confirm the assignment. Try again.");
      }
    } finally {
      submission.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Assign work"
      description={
        <>
          Choose an agent for <strong>{message.title}</strong>.
        </>
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      closeDisabled={busy}
      error={error}
      fullWidthError
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || (!selected && !assignmentAttempt.current)}
            onClick={() => void submit()}
          >
            {busy ? "Assigning…" : error ? "Retry assignment" : "Assign"}
          </Button>
        </>
      }
    >
      <div className="request-panel">
        <Field id={id} label="Agent" disabled={busy}>
          <select
            id={id}
            className="th-field__input inbox-destination"
            value={selected ? selected.id : ""}
            disabled={busy}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setError(undefined);
            }}
          >
            <option value="" disabled>
              Choose an agent
            </option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
                {agents.some((item) => item.coordinator) &&
                  (agent.coordinator ? " · Orchestrator" : " · Messaging only")}
              </option>
            ))}
          </select>
        </Field>
        <Textarea
          label="Instructions"
          placeholder="Describe the work to delegate"
          hint={
            posted
              ? "Instructions posted in this conversation."
              : supportsReplies
                ? "Optional. Added as a reply in this conversation."
                : "This service does not support added instructions."
          }
          rows={5}
          maxLength={INSTRUCTION_LIMIT}
          value={instructions}
          disabled={busy || !supportsReplies}
          readOnly={replyLocked}
          onChange={(event) => setInstructions(event.target.value)}
        />
      </div>
    </Modal>
  );
}
