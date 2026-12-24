import { useState } from "react";
import type { Snapshot } from "../../types.js";
import { invoke } from "../platform/product-command.js";
import { Button } from "../ui/button.js";
import { Switch } from "../ui/switch.js";
import { useWorkspaceQuery } from "../platform/use-workspace-query.js";

type Preference = { includeToolCalls: boolean };

export function SettingsCloudSessions({
  state,
  busy,
}: {
  state: Snapshot;
  busy: boolean;
}) {
  const user = state.user;
  const service = state.config?.apiUrl;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const preference = useWorkspaceQuery(["cloud-sessions"], async () => {
    if (!user || !service) return null;
    const capabilities = await invoke<{ cloudSessionPreferences?: number }>(
      "auth_capabilities",
      { apiUrl: service },
    );
    if (capabilities.cloudSessionPreferences !== 1) return null;
    return invoke<Preference>("settings_command", {
      action: "cloud-session-preferences",
      context: { user, service },
    });
  });
  if (!preference.data && !preference.error) return null;

  async function save(includeToolCalls: boolean) {
    setSaveError("");
    setSaving(true);
    try {
      const result = await invoke<Preference>("settings_command", {
        action: "set-cloud-session-preferences",
        context: { user, service },
        input: { includeToolCalls },
      });
      preference.confirm(result);
    } catch (failure) {
      setSaveError(String(failure));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-row">
      <div>
        <h3>Include tool calls in future cloud session shares</h3>
        <p id="cloud-session-tools-description">
          You can still change this each time you share.
        </p>
        {(saveError || preference.error) && (
          <p role="alert">
            {saveError || preference.error}{" "}
            <Button size="sm" onClick={() => void preference.refresh()}>
              Try again
            </Button>
          </p>
        )}
      </div>
      <Switch
        aria-label="Include tool calls in future cloud session shares"
        aria-describedby="cloud-session-tools-description"
        checked={preference.data?.includeToolCalls ?? false}
        disabled={busy || preference.loading || saving || !preference.data}
        onChange={(event) => void save(event.currentTarget.checked)}
      />
    </div>
  );
}
