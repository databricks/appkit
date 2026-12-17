// Beta JS utilities -- APIs may change between minor releases.
// Import from '@databricks/appkit-ui/js' once graduated to stable.

// Compatibility exports for apps created before the Database plugin graduated.
export type { DatabaseErrorCategory, DatabaseErrorDetail } from "shared";
export {
  type DatabaseApi,
  type DatabaseRequestOptions,
  databaseApi,
} from "./database/client";
export { DatabaseApiError, type DatabaseApiErrorCode } from "./database/errors";
export type {
  DatabaseMutationName,
  DatabaseOperationInput,
  DatabaseOperationName,
  DatabaseOperationOutput,
  DatabaseQueryName,
} from "./database/types";
