import { CloudIcon, Clock3Icon, LaptopIcon } from "lucide-react";
import { useState } from "react";
import { Icon } from "../ui/icon.js";
import { Button } from "../ui/button.js";
import { TextField } from "../ui/text-field.js";
import type { Environment } from "./agent-registry.js";
import { Foot, Notice, Pick } from "./agent-setup-parts.js";

export type Trigger = {
  mode: Exclude<Environment["mode"], "runner">;
  url: string;
  key: string;
  confirmed: boolean;
};
export const emptyTrigger: Trigger = {
  mode: "webhook",
  url: "",
  key: "",
  confirmed: false,
};
const options = [
  [
    "webhook",
    "Cloud webhook",
    "Wake immediately, even when this Mac is asleep",
    CloudIcon,
  ],
  [
    "bridge",
    "Local bridge",
    "This Mac forwards events while Thencee is running",
    LaptopIcon,
  ],
  [
    "scheduled",
    "Cloud schedule",
    "Every 5 minutes · No webhook needed",
    Clock3Icon,
  ],
] as const;
export function TriggerFields({
  url,
  secret,
  setUrl,
  setSecret,
  stored,
}: {
  url: string;
  secret: string;
  setUrl: (s: string) => void;
  setSecret: (s: string) => void;
  stored?: boolean;
}) {
  return (
    <>
      <TextField
        type="password"
        autoComplete="off"
        label="Webhook URL"
        hint={
          stored
            ? "Leave both fields blank to keep the saved trigger."
            : "Use the supported HTTPS Automations webhook from the routine. If yours differs, choose the schedule."
        }
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <TextField
        type="password"
        autoComplete="off"
        label="Webhook key"
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
    </>
  );
}
export function AgentTrigger({
  trigger,
  change,
  bridgeEnabled,
  back,
  next,
}: {
  trigger: Trigger;
  change: (t: Trigger) => void;
  bridgeEnabled: boolean;
  back: () => void;
  next: () => void;
}) {
  const [edit, open] = useState(false);
  const { mode, url, key } = trigger,
    bridge = mode === "bridge",
    scheduled = mode === "scheduled";
  const action = bridge
    ? "Set up local bridge"
    : scheduled
      ? "Set up schedule"
      : "Set up webhook";
  if (edit)
    return (
      <>
        <h4>
          {bridge
            ? "Let this Mac wake Grokbot?"
            : scheduled
              ? "Check Inbox every 5 minutes"
              : "Wake on Inbox events"}
        </h4>
        {scheduled ? (
          <>
            <p>
              Set the dedicated routine to run every five minutes, all day,
              every day. Check for pending requests or replies and exit when
              there’s nothing to do.
            </p>
            <Notice>
              Up to 288 checks per day. Idle checks can use your plan allowance.
            </Notice>
          </>
        ) : (
          <>
            <p>
              {bridge
                ? "Your private trigger stays in Keychain. This Mac sends an event reference while Thencee is running. Waiting events resume when it reconnects."
                : "Use the private URL and key from your routine. Thencee sends an event reference without request text."}
            </p>
            <TriggerFields
              url={url}
              secret={key}
              setUrl={(url) => change({ ...trigger, url, confirmed: false })}
              setSecret={(key) => change({ ...trigger, key, confirmed: false })}
            />
            <Notice>
              Use only this routine’s trigger key. Never paste it into chat.
            </Notice>
          </>
        )}
        <Foot
          back={() => open(false)}
          disabled={
            !scheduled && (!url.trim().startsWith("https://") || !key.trim())
          }
          next={() => {
            change({ ...trigger, confirmed: true });
            open(false);
          }}
          label={
            scheduled
              ? "Confirm schedule"
              : bridge
                ? "Use this Mac"
                : "Use webhook"
          }
        />
      </>
    );
  return (
    <>
      <div>
        <h4>How should Grokbot wake up?</h4>
        <p>
          Choose how to notify the cloud routine. Grokbot looks up the request
          in Inbox.
        </p>
      </div>
      <div className="agent-fields">
        {options.map(([id, text, detail, icon]) => (
          <Pick
            key={id}
            text={text}
            radio="trigger"
            detail={
              id === "bridge" && !bridgeEnabled
                ? "Update the service to use this Mac."
                : detail
            }
            disabled={id === "bridge" && !bridgeEnabled}
            checked={mode === id}
            change={() => change({ ...emptyTrigger, mode: id })}
          >
            <Icon icon={icon} />
          </Pick>
        ))}
      </div>
      <div className="agent-inset">
        <strong>
          {trigger.confirmed
            ? "Ready to test"
            : bridge
              ? "Pair this Mac"
              : scheduled
                ? "Confirm the schedule"
                : "Link the routine"}
        </strong>
        <p>
          {bridge
            ? "Save this trigger in Keychain on this Mac."
            : scheduled
              ? "Up to 288 checks per day, including idle checks."
              : "Add the private URL and key from your Grokbot routine."}
        </p>
        <Button onClick={() => open(true)}>
          {trigger.confirmed ? "View trigger" : action}
        </Button>
      </div>
      <Notice>
        A reply resumes the waiting agent. A private note stays quiet.
      </Notice>
      <Foot
        back={back}
        label="Continue"
        disabled={!trigger.confirmed}
        next={next}
      />
    </>
  );
}
