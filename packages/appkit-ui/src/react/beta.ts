// Beta React components -- APIs may change between minor releases.
// Import from '@databricks/appkit-ui/react' once graduated to stable.

// AI Search hook + types. Tracks the `aiSearch` plugin, which ships at beta
// from '@databricks/appkit/beta'.
export type {
  AiSearchClientConfig,
  AiSearchIndexSummary,
  AiSearchQueryType,
  AiSearchRequest,
  AiSearchResponse,
  AiSearchResult,
} from "./hooks/types";
export {
  type UseAiSearchQueryOptions,
  type UseAiSearchQueryResult,
  useAiSearchQuery,
} from "./hooks/use-ai-search-query";

export {
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  DatabaseApiError,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseApiErrorCode,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseErrorDetail,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseMutationName,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseOperationInput,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseOperationName,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseOperationOutput,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseQueryName,
} from "@/js";
export {
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type DatabaseMutationOutcome,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type UseDatabaseMutationResult,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  useDatabaseMutation,
} from "./hooks/use-database-mutation";
export {
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type UseDatabaseQueryOptions,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  type UseDatabaseQueryResult,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  useDatabaseQuery,
  /** @deprecated Import from "@databricks/appkit-ui/react" instead. */
  skipToken,
} from "./hooks/use-database-query";

// For pages of the dev-only `design` plugin ('@databricks/appkit/beta').
export { useDesignReady } from "./hooks/use-design-ready";
export {
  DesignPage,
  type DesignPageProps,
  DraftPlaceholder,
  type DraftPlaceholderKind,
} from "./design-page";
