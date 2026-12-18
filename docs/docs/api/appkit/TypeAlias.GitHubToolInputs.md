# Type Alias: GitHubToolInputs

```ts
type GitHubToolInputs = { [Name in keyof typeof githubToolSchemas]: z.input<typeof githubToolSchemas[Name]> };
```
