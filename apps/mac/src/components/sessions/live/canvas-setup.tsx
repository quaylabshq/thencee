import React, { useEffect, useState } from "react";
import {
  BlendIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePlusIcon,
} from "lucide-react";
import { Button } from "../../ui/button.js";
import { sourceName } from "../../projects/source-label.js";
import { live, type Provider, type Scope } from "./session.js";

export const providers: Provider[] = ["codex", "claude"];
export type Agents = Partial<Record<Provider, boolean>> & { failed?: boolean };

/** Which local agents are installed. Checked on open and when the window regains focus. */
export function useAgents(scope: Scope) {
  const key = `${scope.serviceOrigin}\n${scope.accountId}\n${scope.projectId}`;
  const [found, setFound] = useState<{ key: string; value: Agents }>();
  useEffect(() => {
    let active = true;
    function check() {
      live<Agents>(scope, "agents").then(
        (value) => active && setFound({ key, value }),
        () => active && setFound({ key, value: { failed: true } }),
      );
    }
    check();
    window.addEventListener("focus", check);
    return () => {
      active = false;
      window.removeEventListener("focus", check);
    };
    // The scope object is rebuilt on every render. Its key identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return found?.key === key ? found.value : undefined;
}

export function firstAgent(agents?: Agents): Provider {
  return providers.find((provider) => agents?.[provider]) ?? "codex";
}

/** The setup list names the local apps people install, not just the agent. */
export function agentName(provider: Provider) {
  return provider === "claude" ? "Claude Code" : sourceName(provider);
}

function Step({
  done,
  label,
  action,
  children,
}: {
  done: boolean;
  label: string;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const Mark = done ? CircleCheckIcon : CircleDashedIcon;
  return (
    <li data-done={done || undefined}>
      <div className="canvas-step">
        <Mark size={18} aria-hidden="true" />
        <span>{label}</span>
        <span className="sr-only">{done ? "Done" : "Not done"}</span>
        {action}
      </div>
      {children}
    </li>
  );
}

export function CanvasSetup({
  folder,
  agents,
  busy,
  onConnectFolder,
  onCreate,
  children,
}: {
  folder?: string;
  agents?: Agents;
  busy: boolean;
  onConnectFolder: () => void;
  onCreate: (event: React.MouseEvent<HTMLButtonElement>) => void;
  children?: React.ReactNode;
}) {
  const checked = Boolean(agents) && !agents?.failed;
  const anyAgent = providers.some((provider) => agents?.[provider]);
  // A failed check does not block: starting the canvas reports the real problem.
  const ready = Boolean(folder) && (anyAgent || Boolean(agents?.failed));
  return (
    <div className="canvas-setup">
      <div className="canvas-setup-column">
        <span className="canvas-setup-badge" aria-hidden="true">
          <BlendIcon size={20} />
        </span>
        <h2>Get started with Canvas</h2>
        <p>Collaborate live with your teammates on a shared coding canvas.</p>
        <ol className="canvas-steps" aria-label="Setup steps">
          <Step
            done={Boolean(folder)}
            label="Connect a project folder"
            action={
              folder ? (
                <Button
                  size="sm"
                  className="canvas-step-value"
                  title={folder}
                  aria-label={`Project folder: ${folder}. Change folder`}
                  onClick={onConnectFolder}
                  disabled={busy}
                >
                  <span>{folder}</span>
                  <ChevronDownIcon size={14} aria-hidden="true" />
                </Button>
              ) : (
                <Button size="sm" onClick={onConnectFolder} disabled={busy}>
                  Select folder
                </Button>
              )
            }
          />
          <Step done={anyAgent} label="Connect an agent">
            <ul className="canvas-agents" aria-label="Agents on this Mac">
              {providers.map((provider) => (
                <li key={provider}>
                  <img
                    alt=""
                    src={`${import.meta.env.BASE_URL}source-icons/${provider}.svg`}
                  />
                  <span>{agentName(provider)}</span>
                  <span
                    className="canvas-agent-status"
                    data-state={agents?.[provider] ? "ready" : undefined}
                  >
                    {agents?.[provider] ? (
                      <>
                        <CheckIcon size={14} aria-hidden="true" />
                        Connected
                      </>
                    ) : !agents ? (
                      "Checking…"
                    ) : agents.failed ? (
                      "Couldn’t check"
                    ) : (
                      "Not installed"
                    )}
                  </span>
                </li>
              ))}
            </ul>
            {checked && !anyAgent && (
              <p className="canvas-step-note">
                Install Codex or Claude Code to continue.
              </p>
            )}
          </Step>
        </ol>
        <div className="canvas-setup-actions">
          <Button
            variant="primary"
            disabled={!ready || busy}
            onClick={onCreate}
          >
            <CirclePlusIcon size={16} aria-hidden="true" />
            Create Canvas
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
