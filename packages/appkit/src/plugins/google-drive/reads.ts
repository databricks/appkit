import { z } from "zod";

import {
  type ViewerContext,
  decodeText,
  limit,
  managedService,
  readTools,
  sanitized,
} from "../../connectors/mcp/managed";

const files = z.object({
  items: z.array(
    z.object({
      id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/),
      name: z.string(),
      modifiedTime: z.iso.datetime({ offset: true }),
    }),
  ),
});

export function googleDriveReads(context: ViewerContext) {
  const google = managedService(
    context,
    "googleDrive",
    readTools["googleDrive.listRecent"],
  );
  return {
    signInUrl: google.signInUrl,
    check: google.check,
    listRecent: () =>
      sanitized(async () => {
        const { items } = files.parse(
          decodeText(
            await google.invoke({
              max_results: limit,
              include_folders: false,
            }),
          ),
        );
        return items
          .sort(
            (a, b) => Date.parse(b.modifiedTime) - Date.parse(a.modifiedTime),
          )
          .slice(0, limit)
          .map((file) => ({
            name: file.name,
            modifiedTime: file.modifiedTime,
            link: "https://drive.google.com/open?id=" + file.id,
          }));
      }),
  };
}
