// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { invoke } from "../platform/product-command.js";
import type { Project, ProjectResource } from "../../types.js";
import { useLocalResources } from "./use-local-resources.js";

vi.mock("../platform/product-command.js", () => ({ invoke: vi.fn() }));

const project = {
  id: "project",
  path: "/work/app",
  sources: [],
} as never as Project;
const render = () =>
  renderHook(() =>
    useLocalResources({
      scope: "workspace",
      project,
      page: "session",
      user: "user",
      serviceOrigin: "https://service.example",
    }),
  );

afterEach(() => {
  vi.resetAllMocks();
});

test("a saved list without diagnostics loads and settles every count", async () => {
  vi.mocked(invoke).mockImplementation(async (_command, args) =>
    (args as { refresh: boolean }).refresh
      ? { resources: [], errors: [] }
      : { resources: [] },
  );
  const { result } = render();
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.pendingCounts).toEqual([]);
  expect(result.current.unsettledCounts).toEqual([]);
});

test("a list whose refresh failed stays unsettled so its count is left out", async () => {
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if ((args as { refresh: boolean }).refresh) throw new Error("Folder gone");
    return { resources: [], errors: [] };
  });
  const { result } = render();
  await waitFor(() =>
    expect(result.current.errors).toEqual(["Error: Folder gone"]),
  );
  expect(result.current.unsettledCounts).toEqual(["session"]);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test.each(["succeeds", "fails"])(
  "refresh during a load that %s runs one follow-up fetch",
  async (outcome) => {
    const first = deferred<{
      resources: ProjectResource[];
      errors: string[];
    }>();
    const second = deferred<{
      resources: ProjectResource[];
      errors: string[];
    }>();
    const updated = {
      resourceId: "session-2",
      kind: "session",
    } as ProjectResource;
    let refreshes = 0;

    vi.mocked(invoke).mockImplementation(async (_command, args) => {
      if (!(args as { refresh: boolean }).refresh) {
        return { resources: [], errors: [] };
      }
      refreshes += 1;
      return refreshes === 1 ? first.promise : second.promise;
    });

    const { result } = render();
    await waitFor(() => expect(refreshes).toBe(1));

    act(() => {
      result.current.refresh();
      result.current.refresh();
    });

    await act(async () => {
      if (outcome === "fails") first.reject(new Error("Folder gone"));
      else first.resolve({ resources: [], errors: [] });
    });

    await waitFor(() => expect(refreshes).toBe(2));
    expect(result.current.loading).toBe(true);

    await act(async () => {
      second.resolve({ resources: [updated], errors: [] });
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(refreshes).toBe(2);
    expect(result.current.resources).toEqual([updated]);
    expect(result.current.errors).toEqual([]);
  },
);
