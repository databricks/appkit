import type { ConnectorName } from "shared";

import { getCallerContext } from "../../context";
import { githubReads } from "../../plugins/github/reads";
import { gmailReads } from "../../plugins/gmail/reads";
import { googleCalendarReads } from "../../plugins/google-calendar/reads";
import { googleDriveReads } from "../../plugins/google-drive/reads";
import type { WorkspaceClient } from "../../workspace-client";
import { ConnectorError, managedMcp, sanitized } from "./managed";
import { managedEndpoint } from "./managed-endpoint";

/** Resolve credentials only inside AppKit's user scope. */
export async function currentViewer(signal: AbortSignal | null) {
  const caller = getCallerContext();
  if (!caller) throw new ConnectorError("missing_viewer");
  return sanitized(async () =>
    managedViewer(caller.client, await caller.client.getHost(), signal),
  );
}

export function managedViewer(
  client: Pick<WorkspaceClient, "authenticate">,
  host: string,
  signal: AbortSignal | null,
) {
  const context = { endpoint: managedEndpoint(client, host), signal };

  return {
    mcp: (name: ConnectorName) => managedMcp(context, name),
    get github() {
      return githubReads(context);
    },
    get googleDrive() {
      return googleDriveReads(context);
    },
    get googleCalendar() {
      return googleCalendarReads(context);
    },
    get gmail() {
      return gmailReads(context);
    },
  };
}
