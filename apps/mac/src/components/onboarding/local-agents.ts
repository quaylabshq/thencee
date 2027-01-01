import { Channel } from "@tauri-apps/api/core";
import { invoke } from "../platform/product-command.js";
import type { AgentId, AgentNote, AgentState } from "./agents-step.js";

type PluginHost = "claude" | "codex";
interface HostStatus {
  host: string;
  status: string;
  transport?: "hosted" | "local";
  message?: string;
}

export const localHosts: Partial<Record<AgentId, PluginHost>> = {
  claude_local: "claude",
  codex_local: "codex",
};
const current = new Set(["installed", "up_to_date", "updated"]);
const installed = new Set([...current, "update_available"]);
const outdated = new Set(["update_available", "package_update_required"]);

const signIn: Record<PluginHost, AgentNote> = {
  claude: {
    text: "To finish, sign in from a new session with",
    command: "/mcp",
  },
  codex: {
    text: "To finish, sign in from Terminal with",
    command: "codex mcp login orka",
  },
};

const blocked: Record<string, (name: string) => string> = {
  not_found: () => "Not found on this Mac. Install it first.",
  host_update_required: (name) => `Update ${name} first.`,
  app_location_required: () =>
    "Move Thencee to Applications and reopen it first.",
  default_profile_required: () => "Open the default Thencee profile first.",
  newer_package: () => "Update Thencee first.",
  marketplace_conflict: () =>
    "The local Thencee marketplace name is already in use.",
  disabled: (name) => `Turn on the Thencee plugin in ${name} first.`,
};

async function hostStatuses(): Promise<HostStatus[]> {
  const updates = await invoke<{ hosts: HostStatus[] }>(
    "plugin_update_status",
  ).catch(() => null);
  return updates?.hosts ?? [];
}

export async function localAgents(): Promise<AgentId[]> {
  const found = await hostStatuses();
  return (Object.entries(localHosts) as [AgentId, PluginHost][])
    .filter(([, host]) =>
      found.some((entry) => entry.host === host && installed.has(entry.status)),
    )
    .map(([id]) => id);
}

export interface LocalAgent {
  state: AgentState;
  note?: AgentNote;
}

function readyAgent(host: PluginHost, result: HostStatus): LocalAgent | null {
  if (result.status === "managed_elsewhere")
    return {
      state: "installed",
      note: { text: "Installed from another marketplace" },
    };
  if (!current.has(result.status)) return null;
  return result.transport === "hosted"
    ? { state: "installed", note: signIn[host] }
    : { state: "connected" };
}

export async function readyLocalAgents(): Promise<[AgentId, LocalAgent][]> {
  const found = await hostStatuses();
  return (Object.entries(localHosts) as [AgentId, PluginHost][]).flatMap(
    ([id, host]) => {
      const result = found.find((entry) => entry.host === host);
      const ready = result && readyAgent(host, result);
      return ready ? [[id, ready] as [AgentId, LocalAgent]] : [];
    },
  );
}

async function install(host: PluginHost): Promise<HostStatus> {
  const result = await invoke<HostStatus>("install_orka_plugin", { host });
  if (!outdated.has(result.status)) return result;
  const { hosts } = await invoke<{ hosts: HostStatus[] }>(
    "update_orka_plugins",
    { onProgress: new Channel<boolean>() },
  );
  const updated = hosts.find((entry) => entry.host === host) ?? result;
  return updated.status === "not_installed"
    ? invoke<HostStatus>("install_orka_plugin", { host })
    : updated;
}

export async function connectLocalAgent(
  host: PluginHost,
  name: string,
): Promise<LocalAgent> {
  try {
    const result = await install(host);
    const ready = readyAgent(host, result);
    if (ready) return ready;
    const text = blocked[result.status]?.(name) ?? result.message;
    return { state: "failed", note: text ? { text } : undefined };
  } catch (error) {
    return {
      state: "failed",
      note: typeof error === "string" ? { text: error } : undefined,
    };
  }
}
