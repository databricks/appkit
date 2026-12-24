import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createWorkspaceClient } from "../../../workspace-client";
import { assertResolvedHostSafe } from "../host-policy";
import { managedEndpoint } from "../managed-endpoint";
import { managedViewer } from "../managed-viewer";

vi.mock("../host-policy", async (original) => ({
  ...(await original<typeof import("../host-policy")>()),
  assertResolvedHostSafe: vi.fn(),
}));

const preview = "http://127.0.0.1:8004";
const workspace = "https://example.cloud.databricks.com";
const placeholder = "obo-placeholder-0123456789ab4def8123456789abcdef";
const service = "system.ai.google_drive";
const path = "/ai-gateway/mcp-services/" + service;
const authenticate = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>());
  vi.stubEnv("DATABRICKS_HOST", preview);
  vi.stubEnv("APPKIT_VIEWER_PROXY", preview);
  vi.stubEnv("DATABRICKS_APPS_AGENTIC_MODE", "true");
  vi.stubEnv("DATABRICKS_WORKSPACE_ID", "42");
  vi.stubEnv("APPKIT_WORKSPACE_ORIGIN", workspace);
  vi.stubEnv("DATABRICKS_CONFIG_PROFILE", undefined);
  vi.stubEnv("DATABRICKS_CONFIG_FILE", "/dev/null");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test("uses the viewer SDK and a separate HTTPS browser origin in preview", async () => {
  const client = createWorkspaceClient({ host: preview, token: placeholder });
  const drive = managedViewer(client, await client.getHost(), null).mcp(
    "googleDrive",
  );
  expect(drive.signInUrl).toBe(
    workspace + "/mcp-service-login?name=" + service + "&o=42",
  );
  const send = vi.mocked(fetch);
  send
    .mockResolvedValueOnce(Response.json({ id: 1, result: {} }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ id: 2, result: { tools: [] } }));
  await expect(drive.listTools()).resolves.toEqual([]);
  expect(send).toHaveBeenCalledTimes(3);
  for (const [url, request] of send.mock.calls) {
    expect(url).toBe(preview + path);
    expect(request?.redirect).toBe("error");
    const headers = new Headers(request?.headers);
    expect(headers.get("x-databricks-org-id")).toBe("42");
    expect(headers.get("authorization")).toBe("Bearer " + placeholder);
  }
  expect(assertResolvedHostSafe).not.toHaveBeenCalled();
});

test.each([
  "viewer-bearer",
  "obo-placeholder-other",
  placeholder + "a",
  placeholder.toUpperCase(),
  placeholder.replace("4def", "3def"),
  placeholder.replace("8123", "0123"),
])(
  "rejects non-preview credentials before returning any local URL (%#)",
  async (token) => {
    const client = createWorkspaceClient({ host: preview, token });
    const drive = managedViewer(client, await client.getHost(), null).mcp(
      "googleDrive",
    );
    await expect(drive.listTools()).rejects.toThrow("denied");
    expect(fetch).not.toHaveBeenCalled();
  },
);

test.each([
  "http://localhost:8004",
  "http://127.0.0.1:8005",
  "http://127.0.0.1:8004/",
  "http://127.1:8004",
  "http://[::1]:8004",
  "http://10.0.0.1",
  "https://localhost",
  "https://127.1",
  "https://[::ffff:7f00:1]",
  "https://10.0.0.1",
  "http://example.cloud.databricks.com",
  workspace + "/../",
  workspace + "?",
  workspace + "#",
  "https://user@example.cloud.databricks.com",
])("rejects unsupported SDK origins before authentication (%s)", (host) => {
  vi.stubEnv("DATABRICKS_HOST", host);
  expect(() => managedEndpoint({ authenticate }, host)).toThrow("unavailable");
  expect(authenticate).not.toHaveBeenCalled();
});

test.each([
  ["DATABRICKS_HOST", workspace],
  ["APPKIT_VIEWER_PROXY", undefined],
  ["DATABRICKS_WORKSPACE_ID", "42&other"],
  ["APPKIT_WORKSPACE_ORIGIN", undefined],
  ["APPKIT_WORKSPACE_ORIGIN", "example.cloud.databricks.com"],
  ["APPKIT_WORKSPACE_ORIGIN", "https://127.0.0.1"],
  [
    "APPKIT_WORKSPACE_ORIGIN",
    "https://example.cloud.databricks.com.evil.example",
  ],
  ["APPKIT_WORKSPACE_ORIGIN", workspace + "/path"],
  ["APPKIT_WORKSPACE_ORIGIN", workspace + ":8443"],
  ["APPKIT_WORKSPACE_ORIGIN", workspace + "," + workspace],
])("requires trusted preview configuration (%#)", (key, value) => {
  vi.stubEnv(key, value);
  vi.stubEnv("APPKIT_DESIGN_BUILDER_ORIGIN", workspace);
  expect(() => managedEndpoint({ authenticate }, preview)).toThrow(
    "unavailable",
  );
  expect(authenticate).not.toHaveBeenCalled();
});

test("rejects a missing viewer and never authorizes other paths", async () => {
  const endpoint = managedEndpoint({ authenticate }, preview);
  await expect(endpoint.authorize("../other", new Headers())).rejects.toThrow(
    "denied",
  );
  expect(authenticate).not.toHaveBeenCalled();
  await expect(endpoint.authorize(service, new Headers())).rejects.toThrow(
    "missing_viewer",
  );
});

test("keeps deployed traffic and sign-in on the SDK host and checks DNS before auth", async () => {
  vi.stubEnv("APPKIT_VIEWER_PROXY", undefined);
  const host = "adb-123.4.azuredatabricks.net";
  vi.stubEnv("DATABRICKS_HOST", host);
  const client = createWorkspaceClient({ host, token: "test-viewer" });
  const endpoint = managedEndpoint(client, await client.getHost());
  expect(endpoint.workspace).toBe("https://" + host);
  const checked = vi.mocked(assertResolvedHostSafe);
  checked.mockRejectedValueOnce(new Error("blocked"));
  const auth = vi.spyOn(client, "authenticate");
  await expect(endpoint.authorize(service, new Headers())).rejects.toThrow(
    "blocked",
  );
  expect(auth).not.toHaveBeenCalled();
  await expect(endpoint.authorize(service, new Headers())).resolves.toBe(
    "https://" + host + path,
  );
  expect(checked).toHaveBeenCalledWith(
    host,
    expect.objectContaining({ allowLocalhost: false }),
  );
  expect(auth).toHaveBeenCalledOnce();
});

const deployed = "http://10.0.1.15:8123";
const handle = "dbx_ph_" + "a".repeat(64);
function proxyHost(host: string) {
  vi.stubEnv("DATABRICKS_HOST", host);
  vi.stubEnv("APPKIT_VIEWER_PROXY", host);
  vi.stubEnv("DATABRICKS_APPS_AGENTIC_MODE", undefined);
}

test("binds a deployed viewer to the assigned SDK proxy and keeps login on the workspace", async () => {
  proxyHost(deployed);
  const client = createWorkspaceClient({ host: deployed, token: handle });
  const endpoint = managedEndpoint(client, await client.getHost());
  expect(endpoint.workspace).toBe(workspace);
  const headers = new Headers();
  await expect(endpoint.authorize(service, headers)).resolves.toBe(
    deployed + path,
  );
  expect(headers.get("authorization")).toBe("Bearer " + handle);
  expect(assertResolvedHostSafe).not.toHaveBeenCalled();
});

test.each([
  "test-viewer",
  placeholder,
  handle.slice(0, -1),
  handle.toUpperCase(),
])(
  "refuses real credentials and mismatched handles on a deployed proxy (%#)",
  async (token) => {
    proxyHost(deployed);
    const client = createWorkspaceClient({ host: deployed, token });
    await expect(
      managedViewer(client, deployed, null).mcp("github").listTools(),
    ).rejects.toThrow("denied");
    expect(fetch).not.toHaveBeenCalled();
  },
);

test.each([
  "http://127.1:8123",
  "http://example.com:8123",
  "http://169.254.169.254:8123",
  "http://192.0.2.2:8123",
  "http://172.32.0.1:8123",
  "http://10.0.1.1:80",
  deployed + "/path",
  deployed + "?a=1",
  workspace,
])(
  "refuses unsupported destinations even with matching runtime settings (%s)",
  (host) => {
    proxyHost(host);
    expect(() => managedEndpoint({ authenticate }, host)).toThrow(
      "unavailable",
    );
    expect(authenticate).not.toHaveBeenCalled();
  },
);
test("prevents preview from using a pod proxy", () => {
  proxyHost(deployed);
  vi.stubEnv("DATABRICKS_APPS_AGENTIC_MODE", "true");
  expect(() => managedEndpoint({ authenticate }, deployed)).toThrow(
    "unavailable",
  );
});

test.each([
  [preview, placeholder],
  [deployed, handle],
])(
  "clears viewer data on a proxy 401 but preserves provider challenges (%s)",
  async (host, token) => {
    if (host === deployed) proxyHost(host);
    const client = createWorkspaceClient({ host, token });
    const git = managedViewer(client, host, null).mcp("github");
    const send = vi.mocked(fetch);
    send.mockResolvedValueOnce(
      Response.json(
        { error_code: "APP_USER_TOKEN_UNAVAILABLE" },
        { status: 401 },
      ),
    );
    await expect(git.listTools()).rejects.toThrow("missing_viewer");
    send.mockResolvedValueOnce(
      Response.json(
        { id: 1, error: { code: -32006 } },
        {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://example.cloud.databricks.com/"',
          },
        },
      ),
    );
    await expect(git.listTools()).rejects.toThrow("needs_login");
    send.mockResolvedValueOnce(
      Response.json({ id: 1, error: { code: -32006 } }, { status: 401 }),
    );
    await expect(git.listTools()).rejects.toThrow("denied");
  },
);
