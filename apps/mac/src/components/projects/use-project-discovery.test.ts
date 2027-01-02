// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import { afterEach, expect, test, vi } from "vitest";
import {
  folderDisplayName,
  useProjectDiscovery,
} from "./use-project-discovery.js";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
});

test.each([
  ["/Users/alex/code/acme-web", "acme-web"],
  ["/Users/alex/code/acme-web/", "acme-web"],
  ["/Users/alex/code/acme\\web", "acme\\web"],
  ["C:\\Users\\alex\\code\\acme-web", "acme-web"],
  ["C:\\Users\\alex\\code\\acme-web\\", "acme-web"],
  ["C:/Users/alex/code/acme-web", "acme-web"],
  ["\\\\server\\share\\acme-web", "acme-web"],
  ["/", "/"],
])("names the folder %s as %s", (path, name) => {
  expect(folderDisplayName(path)).toBe(name);
});

test("a folder browsed to on Windows is listed by its own name", async () => {
  const path = "C:\\Users\\alex\\code\\acme-web";
  vi.mocked(open).mockResolvedValue([path]);
  const { result } = renderHook(() => useProjectDiscovery({ enabled: false }));
  await act(async () => {
    await result.current.browseFolders(true);
  });
  expect(result.current.projects).toMatchObject([{ path, name: "acme-web" }]);
});
