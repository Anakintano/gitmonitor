import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCurrentUser } from "../api/auth.api";
import { AuthProvider } from "./AuthProvider";
import { useAuth } from "./authContext";

vi.mock("../api/auth.api", () => ({ getCurrentUser: vi.fn() }));

function AuthStatus() {
  const { token, checkingAuth, user } = useAuth();
  return <output>{token}:{checkingAuth ? "checking" : "ready"}:{user?.name || ""}</output>;
}

function storageEvent(key, oldValue, newValue, storageArea = localStorage) {
  window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue, storageArea }));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.mocked(getCurrentUser).mockReset();
  vi.mocked(getCurrentUser).mockResolvedValue({ user: { name: "Account A" } });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

async function renderAccount() {
  localStorage.setItem("token", "token-a");
  localStorage.setItem("selectedRepositoryId", "repo-a");
  render(<AuthProvider><AuthStatus /></AuthProvider>);
  await screen.findByText("token-a:ready:Account A");
}

describe("cross-tab auth synchronization", () => {
  it("clears the previous repository and user before loading the next account", async () => {
    await renderAccount();
    let finish;
    vi.mocked(getCurrentUser).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    act(() => {
      localStorage.setItem("token", "token-b");
      storageEvent("token", "token-a", "token-b");
      expect(localStorage.getItem("selectedRepositoryId")).toBeNull();
    });
    expect(screen.getByText("token-b:checking:")).toBeTruthy();
    await act(async () => { finish({ user: { name: "Account B" } }); });
    await screen.findByText("token-b:ready:Account B");
  });

  it("clears the repository on cross-tab logout", async () => {
    await renderAccount();
    act(() => {
      localStorage.removeItem("token");
      storageEvent("token", "token-a", null);
    });
    expect(localStorage.getItem("selectedRepositoryId")).toBeNull();
    expect(screen.getByText(":ready:")).toBeTruthy();
  });

  it("ignores unrelated and unchanged token events", async () => {
    await renderAccount();
    act(() => {
      storageEvent("theme", "dark", "light");
      storageEvent("token", "token-a", "token-a");
      storageEvent("token", null, "other", sessionStorage);
    });
    expect(localStorage.getItem("selectedRepositoryId")).toBe("repo-a");
    await waitFor(() => expect(screen.getByText("token-a:ready:Account A")).toBeTruthy());
    expect(getCurrentUser).toHaveBeenCalledTimes(1);
  });
});
