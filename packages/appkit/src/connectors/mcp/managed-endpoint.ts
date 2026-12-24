import { isIP, isIPv4 } from "node:net";

import type { WorkspaceClient } from "../../workspace-client";
import {
  assertResolvedHostSafe,
  buildMcpHostPolicy,
  checkMcpUrl,
  isBlockedIp,
  isLoopbackHost,
} from "./host-policy";
import { ConnectorError, origin } from "./managed";

// Proxy transports accept only opaque, runtime-issued viewer handles.
// The runtime resolves them and enforces viewer and session ownership.
const previewAuthorization =
  /^Bearer obo-placeholder-[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/;

const deployedAuthorization = /^Bearer dbx_ph_[0-9a-f]{64}$/;

export type ManagedEndpoint = {
  readonly workspace: string;
  readonly proxied: boolean;
  authorize(name: string, headers: Headers): Promise<string>;
};

function viewerProxy(host: string) {
  const url = URL.parse(host);
  if (
    host !== process.env.DATABRICKS_HOST ||
    host !== process.env.APPKIT_VIEWER_PROXY ||
    !url ||
    url.protocol !== "http:" ||
    host !== url.origin ||
    !isIPv4(url.hostname) ||
    Number(url.port) < 1024
  )
    throw new ConnectorError("unavailable");
  const preview = process.env.DATABRICKS_APPS_AGENTIC_MODE === "true";
  const local = url.hostname === "127.0.0.1";
  const privateAddress =
    /^(?:10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(url.hostname);
  if (!local && (preview || !privateAddress))
    throw new ConnectorError("unavailable");
  // Only a trusted server setting can identify the browser workspace. Neither
  // the request origin nor an app URL identifies the workspace hosting it.
  const workspace = process.env.APPKIT_WORKSPACE_ORIGIN;
  const org = process.env.DATABRICKS_WORKSPACE_ID;
  if (
    !org ||
    !/^[1-9]\d*$/.test(org) ||
    !workspace ||
    workspace !== origin(workspace) ||
    !/^https:\/\/(?:[a-z0-9][a-z0-9-]*\.)+(?:databricks\.com|azuredatabricks\.net)$/.test(
      workspace,
    )
  ) {
    throw new ConnectorError("unavailable");
  }
  return {
    workspace,
    authorization: preview ? previewAuthorization : deployedAuthorization,
  };
}

function workspaceOrigin(host: string): string {
  if (!/^(?:https:\/\/)?[^/\\?#@\s]+\/?$/i.test(host))
    throw new ConnectorError("unavailable");
  const workspace = origin(host);
  const { hostname } = new URL(workspace);
  const address = hostname.replace(/^\[|\]$/g, "");
  if (
    isLoopbackHost(hostname) ||
    hostname.endsWith(".localhost") ||
    (isIP(address) && isBlockedIp(address, false))
  ) {
    throw new ConnectorError("unavailable");
  }
  return workspace;
}

export function managedEndpoint(
  client: Pick<WorkspaceClient, "authenticate">,
  host: string,
): ManagedEndpoint {
  const proxy =
    process.env.APPKIT_VIEWER_PROXY === undefined ? null : viewerProxy(host);
  const workspace = proxy?.workspace ?? workspaceOrigin(host);
  const policy = buildMcpHostPolicy({ allowLocalhost: false }, workspace);

  return {
    workspace,
    proxied: proxy !== null,
    async authorize(name, headers) {
      if (!/^system\.ai\.[a-z0-9_]+$/.test(name))
        throw new ConnectorError("denied");
      const path = "/ai-gateway/mcp-services/" + name;
      if (!proxy) {
        const checked = checkMcpUrl(workspace + path, policy);
        if (!checked.ok || !checked.forwardWorkspaceAuth)
          throw new ConnectorError("denied");
        await assertResolvedHostSafe(checked.url.hostname, policy);
      }
      await client.authenticate(headers);
      const authorization = headers.get("authorization");
      if (!authorization) throw new ConnectorError("missing_viewer");
      // Match the complete SDK header without extracting the viewer credential.
      if (proxy) {
        if (!proxy.authorization.test(authorization))
          throw new ConnectorError("denied");
        return host + path;
      }
      return workspace + path;
    },
  };
}
