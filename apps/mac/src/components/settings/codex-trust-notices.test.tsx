// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, expect, test, vi } from "vitest";
import { ToastProvider } from "../ui/toasts.js";
import { CodexTrustNotices } from "./codex-trust-notices.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test("a Codex trust notice names a Windows folder without its full path", async () => {
  vi.mocked(invoke).mockResolvedValue({
    state: "ready",
    folders: [
      {
        sourceId: null,
        path: "C:\\Users\\alex\\code\\acme-web",
        state: "folder-untrusted",
        folderToken: null,
      },
    ],
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider scope="test">
        <CodexTrustNotices
          project={{ id: "project", name: "Acme", role: "owner" }}
          user="alex"
          service="https://acme.example"
          busy={false}
        />
      </ToastProvider>
    </QueryClientProvider>,
  );
  expect(
    await screen.findByText(/^acme-web is marked untrusted in Codex\./),
  ).toBeTruthy();
});
