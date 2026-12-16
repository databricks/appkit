{{if .plugins.analytics -}}
-- @description Says hello with the message you pass.
-- @param message STRING
SELECT :message AS value;
{{- end}}
