import { type FilePolicy, files } from "@databricks/appkit";

/**
 * Read-only, and only inside the volume. The files connector also accepts any
 * absolute `/Volumes/...` path, so a key's policy must refuse those or the
 * key reaches other volumes. A list without a path checks the root, "/".
 */
export const readInsideVolume: FilePolicy = files.policy.all(
  files.policy.publicRead(),
  (_action, resource) =>
    resource.path === "/" || !resource.path.startsWith("/"),
);
