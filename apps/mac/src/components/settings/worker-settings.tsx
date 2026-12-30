import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { inboxRequest, type InboxAccount } from "../platform/inbox-command.js";
import type { Options } from "../sessions/live/live-controls.js";
import { ModelPicker, effortLabel } from "../sessions/live/model-picker.js";
import "../sessions/live/live-controls.css";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { Pick as Choice } from "./agent-setup-parts.js";
import { useAgentChange, type Directory } from "./agent-registry.js";

export const defaultWorkerSettings = {
  runWithoutApprovalPrompts: false,
  model: "",
  effort: "",
};
export type WorkerSettings = typeof defaultWorkerSettings;
type Patch =
  | Pick<WorkerSettings, "model" | "effort">
  | Pick<WorkerSettings, "runWithoutApprovalPrompts">;
type Controls = {
  value: WorkerSettings;
  busy?: boolean;
  change: (patch: Patch) => void;
};

export function useWorkerEdit(
  directory: Directory,
  target: { environmentId: string } | { executorId: string },
) {
  const { submit, busy, error } = useAgentChange(directory);
  return {
    busy,
    error,
    change: (localSettings: Patch) =>
      void submit({
        action: "setLocalWorkerSettings",
        ...target,
        confirmed: true,
        localSettings,
      }),
  };
}

export function WorkerApproval({ value, change, busy }: Controls) {
  return (
    <div className="worker-approval">
      <Choice
        text="Run without approval prompts"
        detail="With edit and test access, this worker can change files outside the project and use the network."
        checked={value.runWithoutApprovalPrompts}
        disabled={busy}
        change={() =>
          change({
            runWithoutApprovalPrompts: !value.runWithoutApprovalPrompts,
          })
        }
      />
    </div>
  );
}

const fallback = { id: "", name: "Default model", efforts: [] };
export function WorkerModel({
  account,
  provider,
  value,
  change,
  busy,
}: Controls & { account: InboxAccount; provider: string }) {
  const [open, setOpen] = useState(false);
  const catalog = useQuery({
    queryKey: ["local-worker-models", account, provider],
    enabled: open || !!value.model,
    retry: false,
    staleTime: 60000,
    queryFn: () =>
      inboxRequest<Pick<Options, "models">>(account, "agent", {
        action: "localWorkerModels",
        provider,
      }),
  });
  const models = [fallback, ...(catalog.data?.models ?? [])];
  const current = models.find((model) => model.id === value.model);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <Button
          size="sm"
          variant="secondary"
          className="worker-model"
          aria-label="Model and reasoning"
          disabled={busy}
        >
          <span>{current?.name ?? value.model}</span>
          {value.effort && <span>{effortLabel(value.effort)}</span>}
          <Icon icon={ChevronDownIcon} size="sm" variant="secondary" />
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="session-pop worker-model-menu"
          data-menu="model"
          aria-label="Worker model"
          align="start"
          sideOffset={4}
          collisionPadding={{ left: 184, right: 12, top: 12, bottom: 12 }}
        >
          {catalog.isPending ? (
            <small>Checking models…</small>
          ) : (
            <>
              {catalog.isError || !catalog.data.models.length ? (
                <small>Models unavailable. Check sign-in and reopen.</small>
              ) : (
                !current && (
                  <small>Saved model unavailable. Choose another.</small>
                )
              )}
              <ModelPicker
                models={models}
                current={current}
                effort={value.effort}
                allowDefaultEffort
                disabled={!!busy}
                choose={async (key, id) => {
                  setOpen(false);
                  change(
                    key === "model"
                      ? { model: id, effort: "" }
                      : { model: value.model, effort: id },
                  );
                }}
              />
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
