import { z } from "zod";

const connectorName = z.enum([
  "asana",
  "box",
  "github",
  "gmail",
  "googleCalendar",
  "googleDrive",
  "microsoft365",
  "powerBi",
  "salesforce",
  "slack",
  "tableau",
  "workiq",
]);

const errors = z.enum([
  "missing_viewer",
  "invalid_input",
  "needs_login",
  "denied",
  "unavailable",
]);
const repository = z.strictObject({
  owner: z
    .string()
    .max(39)
    // Enterprise Managed Users have an underscore and enterprise shortcode.
    .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*(?:_[A-Za-z0-9]+)?$/),
  repo: z
    .string()
    .max(100)
    .regex(/^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/),
});
const searchInput = z.string().trim().min(1).max(256);
const pathInput = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (path) =>
      path === "/" ||
      path
        .split("/")
        .every(
          (segment) =>
            segment.length > 0 &&
            segment !== "." &&
            segment !== ".." &&
            !/[/\\*?[\]]/.test(segment) &&
            Array.from(segment).every((c) => c.charCodeAt(0) >= 32),
        ),
  );
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const page = z.int().min(1).max(100);
const pagedRepository = repository.extend({ page });
const browse = repository.extend({ path: pathInput });
const contents = browse.or(browse.extend({ sha }));
const history = pagedRepository.extend({ sha: sha.nullable() });
const repositorySearch = searchInput.or(
  z.strictObject({ query: searchInput, page }),
);
const directory = z.array(
  z.object({
    type: z.enum(["dir", "file", "symlink", "submodule"]),
    name: z.string(),
    path: z.string().min(1),
    canOpen: z.boolean(),
  }),
);
const listing = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("directory"), entries: directory }),
  z.object({ kind: z.literal("file"), text: z.string().max(256 * 1024) }),
]);

const calendarRange = z
  .strictObject({
    from: z.iso.datetime({ offset: true }),
    to: z.iso.datetime({ offset: true }),
  })
  .refine(({ from, to }) => Date.parse(from) < Date.parse(to));
const calendarTime = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("timed"),
    value: z.iso.datetime({ offset: true }),
  }),
  z.object({ kind: z.literal("date"), value: z.iso.date() }),
  z.object({ kind: z.literal("unavailable") }),
]);

const signInUrl = z
  .url({ protocol: /^https$/ })
  .refine((s) => new URL(s).pathname === "/mcp-service-login")
  .nullable();

export const connectorWire = {
  connectorName,
  repository,
  searchInput,
  calendarRange,
  pathInput,
  sha,
  directory,
  inputs: {
    "gmail.search": searchInput,
    "googleCalendar.listEvents": calendarRange,
    "github.searchRepositories": repositorySearch,
    "github.getContents": contents,
    "github.listBranches": pagedRepository,
    "github.listCommits": history,
    "github.listPullRequests": repository.or(pagedRepository),
    "googleDrive.listRecent": z.null(),
  },
  body: z.strictObject({ input: z.json() }),

  replies: {
    "gmail.search": z.array(
      z.discriminatedUnion("kind", [
        z.object({
          kind: z.literal("message"),
          id: z.string().min(1),
          subject: z.string(),
          sender: z.string(),
          snippet: z.string(),
          date: z.string().nullable(),
        }),
        z.object({ kind: z.literal("unavailable"), id: z.string().min(1) }),
      ]),
    ),
    "googleCalendar.listEvents": z.array(
      z.object({
        id: z.string().min(1),
        title: z.string(),
        start: calendarTime,
        end: calendarTime,
      }),
    ),
    "github.searchRepositories": z.array(
      repository.extend({
        description: z.string().nullable(),
        language: z.string().nullable(),
        stars: z.int().nonnegative(),
        isPrivate: z.boolean(),
        link: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
      }),
    ),
    "github.getContents": listing,
    "github.listBranches": z.array(
      z.object({
        name: z.string().min(1),
        sha,
        protected: z.boolean(),
      }),
    ),
    "github.listCommits": z.array(
      z.object({
        sha,
        subject: z.string(),
        link: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
      }),
    ),
    "github.listPullRequests": z.array(
      z.object({
        title: z.string(),
        number: z.int().positive(),
        link: z.url({ protocol: /^https$/, hostname: /^github\.com$/ }),
      }),
    ),
    "googleDrive.listRecent": z.array(
      z.object({
        name: z.string(),
        modifiedTime: z.iso.datetime({ offset: true }),
        link: z.url({ protocol: /^https$/, hostname: /^drive\.google\.com$/ }),
      }),
    ),
  },
  failure: z.object({
    code: errors,
    signInUrl,
  }),
  status: z.object({ available: z.literal(true), signInUrl }),
};
export type ConnectorRead = keyof typeof connectorWire.replies;
export type ConnectorName = z.output<typeof connectorName>;
export type ConnectorFailure = ReturnType<typeof connectorWire.failure.parse>;

// Keep the key correlated with the parsed value when indexing with a generic K.
export type ConnectorInput = {
  [K in ConnectorRead]: z.output<(typeof connectorWire.inputs)[K]>;
};
export type ConnectorOutput = {
  [K in ConnectorRead]: z.output<(typeof connectorWire.replies)[K]>;
};
export const connectorInputs: {
  [K in ConnectorRead]: z.ZodType<ConnectorInput[K]>;
} = connectorWire.inputs;
export const connectorOutputs: {
  [K in ConnectorRead]: z.ZodType<ConnectorOutput[K]>;
} = connectorWire.replies;
