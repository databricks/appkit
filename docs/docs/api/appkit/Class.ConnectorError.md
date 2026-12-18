# Class: ConnectorError

Safe for an app to map to a viewer-facing state. Never contains provider data.

## Extends

- `Error`

## Constructors

### Constructor

```ts
new ConnectorError(code: 
  | "missing_viewer"
  | "invalid_input"
  | "needs_login"
  | "denied"
  | "unavailable"): ConnectorError;
```

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `code` | \| `"missing_viewer"` \| `"invalid_input"` \| `"needs_login"` \| `"denied"` \| `"unavailable"` |

#### Returns

`ConnectorError`

#### Overrides

```ts
Error.constructor
```

## Properties

### code

```ts
readonly code: 
  | "missing_viewer"
  | "invalid_input"
  | "needs_login"
  | "denied"
  | "unavailable";
```
