{{if .plugins.database -}}
import { defineSchema } from '@databricks/appkit';

export const schema = defineSchema(() => ({}));
{{- end}}
