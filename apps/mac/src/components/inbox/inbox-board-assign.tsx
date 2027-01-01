import { useRef, useState } from "react";
import { assignmentChoices, availableAgents } from "./inbox-routing.js";
import { useWorkMutation, type Workers } from "./inbox-work.js";
import { createRequestId } from "../../lib/request-id.js";
import { Button } from "../ui/button.js";
import { PermissionSelect } from "../ui/permission-select.js";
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
  state,
  refreshFailed,
  onClose,
}: {
  account: InboxAccount;
  message: InboxDetail;
  state?: Workers;
  refreshFailed: boolean;
  onClose: () => void;
}) {
  const agents = message.assignableAgents ?? [];
  const supportsReplies = message.replyCount !== undefined;
  const routes =
    state &&
    (!state.work || ["finished", "cancelled"].includes(state.work.status))
      ? assignmentChoices(availableAgents(state, message.projectId))
      : [];
  const options = [
    ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
    ...routes
      .filter(
        (choice) =>
          !agents.some((agent) =>
            choice.connectionId
              ? agent.id === choice.connectionId
              : agent.name === choice.label &&
                agent.coordinator &&
                choice.group === "Coordinators",
          ),
      )
      .map((choice) => ({ value: choice.id, label: choice.label })),
  ];
  const [selectedId, setSelectedId] = useState(
    options.length === 1 ? options[0].value : "",
  );
  const [instructions, setInstructions] = useState(
    agents.length ? "" : message.body.slice(0, 4000),
  );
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
  const selected = options.find((option) => option.value === selectedId);
  const route = routes.find((choice) => choice.id === selectedId)?.route;
  const { mutation: work, submit: submitWork } = useWorkMutation(
    account,
    message,
    state?.agentVersion,
  );
  const working = busy || work.isPending;
  const currentRevision = message.revision;
  const changed = currentRevision !== expectedRevision.current;
  const workError = work.isError
    ? inboxFailure(work.error, "conflict")
      ? "This conversation changed. Review it and retry the assignment."
      : "Couldn’t update work. Try again."
    : undefined;

  const submit = async () => {
    if (submission.current || work.isPending || !selectedId) return;
    if (route) {
      if (refreshFailed || changed || !route.workerId || !instructions.trim())
        return;
      submitWork(
        {
          action: "start",
          expectedRevision: expectedRevision.current,
          workerId: route.workerId,
          ...route.details,
          goal: instructions.trim(),
        },
        onClose,
      );
      return;
    }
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
        if (!working) onClose();
      }}
      closeDisabled={working}
      error={
        error ||
        workError ||
        (route && changed
          ? "This conversation changed. Reopen the assignment to review it."
          : undefined)
      }
      fullWidthError
      footer={
        <>
          <Button disabled={working} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              working ||
              (!selected && !assignmentAttempt.current) ||
              (!!route &&
                (refreshFailed ||
                  changed ||
                  !instructions.trim() ||
                  instructions.trim().length > 4000))
            }
            onClick={() => void submit()}
          >
            {working ? "Assigning…" : error ? "Retry assignment" : "Assign"}
          </Button>
        </>
      }
    >
      <div className="request-panel">
        <div className="inbox-assignment-picker">
          <span className="th-field__label">Agent</span>
          <PermissionSelect
            label="Agent"
            align="start"
            placeholder="Choose an agent"
            value={selected ? selected.value : ""}
            disabled={working}
            options={options}
            onChange={(value) => {
              setSelectedId(value);
              if (!instructions && routes.some((choice) => choice.id === value))
                setInstructions(message.body.slice(0, 4000));
              setError(undefined);
            }}
          />
        </div>
        <Textarea
          label="Instructions"
          placeholder="Describe the work to delegate"
          hint={
            route
              ? undefined
              : posted
                ? "Instructions posted in this conversation."
                : supportsReplies
                  ? undefined
                  : "This service does not support added instructions."
          }
          rows={5}
          maxLength={route ? 4000 : INSTRUCTION_LIMIT}
          value={instructions}
          disabled={working || (!route && !supportsReplies)}
          readOnly={replyLocked}
          onChange={(event) => setInstructions(event.target.value)}
        />
        {selectedId && !selected && (
          <p role="alert">
            That agent is no longer available. Choose another agent.
          </p>
        )}
        {!options.length && (
          <p>No agents are available for this conversation.</p>
        )}
      </div>
    </Modal>
  );
}
