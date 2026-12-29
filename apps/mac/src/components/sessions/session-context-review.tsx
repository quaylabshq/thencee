import React, { useEffect, useRef, useState } from "react";
import { Modal } from "../ui/modal.js";
import { Button } from "../ui/button.js";
import {
  ATTACHMENT_LIMIT,
  HandoffAttachments,
} from "../ui/handoff-attachments.js";
import type {
  HandoffContextCandidates,
  HandoffContextSelection,
  HandoffContextCandidate,
  ResourceActionHandlers,
} from "../library/use-resource-actions.js";

const defaults = (items: HandoffContextCandidate[]) =>
  new Set(
    items
      .filter((item) => item.preselected)
      .slice(0, ATTACHMENT_LIMIT)
      .map((item) => item.id),
  );

export function SessionContextReview({
  actions,
  copy,
  onClose,
  onConfirm,
}: {
  actions: ResourceActionHandlers;
  copy: boolean;
  onClose: () => void;
  onConfirm: (selection: HandoffContextSelection) => Promise<void>;
}) {
  const [candidates, setCandidates] = useState<HandoffContextCandidates>();
  const [memories, setMemories] = useState<Set<string>>(new Set());
  const [skills, setSkills] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const load = useRef(actions.contextCandidates);
  load.current = actions.contextCandidates;
  useEffect(() => {
    let active = true;
    void load
      .current(copy)
      .then((result) => {
        if (!active) return;
        setCandidates(result);
        setMemories(defaults(result.memories));
        setSkills(defaults(result.skills));
      })
      .catch((error: unknown) => {
        if (active) setError(String(error));
      });
    return () => {
      active = false;
    };
  }, [copy, retry]);
  const toggle = (
    id: string,
    selected: Set<string>,
    update: (value: Set<string>) => void,
  ) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else if (next.size < ATTACHMENT_LIMIT) next.add(id);
    update(next);
  };
  const confirm = async () => {
    if (!candidates || busy) return;
    const reviewed = (
      items: HandoffContextCandidate[],
      selected: Set<string>,
    ) =>
      items
        .filter((item) => selected.has(item.id))
        .map(({ id, version }) => ({ id, version }));
    setBusy(true);
    setError("");
    try {
      await onConfirm({
        memories: reviewed(candidates.memories, memories),
        skills: reviewed(candidates.skills, skills),
        sessionRevision: candidates.sessionRevision,
        sessionHash: candidates.sessionHash,
      });
      onClose();
    } catch (error) {
      setError(String(error));
      setBusy(false);
    }
  };
  return (
    <Modal
      title={copy ? "Copy session prompt" : "Review handoff context"}
      className="browser-handoff-dialog session-context-review"
      description="Relevant memories and skills are selected. Choose what to include with this conversation."
      onClose={() => {
        if (!busy) onClose();
      }}
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
      closeDisabled={busy}
      progress={
        busy ? (copy ? "Copying prompt…" : "Preparing handoff…") : undefined
      }
      error={error || undefined}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {!candidates && error ? (
            <Button
              variant="primary"
              onClick={() => {
                setError("");
                setRetry((value) => value + 1);
              }}
            >
              Retry
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!candidates || busy}
              onClick={() => void confirm()}
            >
              {copy ? "Copy prompt" : "Continue"}
            </Button>
          )}
        </>
      }
    >
      {candidates ? (
        <>
          <section className="browser-handoff-card browser-handoff-card--fill">
            <h3 className="browser-handoff-row">
              Memories ({memories.size} selected)
            </h3>
            <HandoffAttachments
              label="Memories"
              options={candidates.memories}
              selected={memories}
              disabled={busy}
              emptyLabel="No memories available"
              onToggle={(id) => toggle(id, memories, setMemories)}
            />
          </section>
          <section className="browser-handoff-card browser-handoff-card--fill">
            <h3 className="browser-handoff-row">
              Skills ({skills.size} selected)
            </h3>
            <HandoffAttachments
              label="Skills"
              options={candidates.skills}
              selected={skills}
              disabled={busy}
              emptyLabel="No skills available"
              onToggle={(id) => toggle(id, skills, setSkills)}
            />
          </section>
        </>
      ) : (
        !error && <p role="status">Finding relevant context…</p>
      )}
    </Modal>
  );
}
