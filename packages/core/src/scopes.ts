/**
 * API-key scope vocabulary (P7) — shared by the REST layer and the MCP
 * server so both enforce the SAME scope semantics. Scopes are
 * `<resource>:read|write`; an empty scope list (or `*`) means
 * unrestricted. The vocabulary is the resource list P7's auth layer
 * defined; MCP tools map to exactly the scope their REST equivalent
 * requires (generate_report creates a report row, so it requires
 * `reports:write`, like POST /api/v1/reports).
 */
export const API_SCOPE_RESOURCES = [
  'kpis',
  'channels',
  'campaigns',
  'goals',
  'alerts',
  'anomalies',
  'ai',
  'recommendations',
  'reports',
  'webhooks',
  'activity',
  'ingest',
  'workspaces',
  'api_keys',
] as const;

export type ApiScopeResource = (typeof API_SCOPE_RESOURCES)[number];

/** Scope check: an empty scope list (or "*") means unrestricted. */
export function hasScope(scopes: string[], required: string): boolean {
  return scopes.length === 0 || scopes.includes('*') || scopes.includes(required);
}

/**
 * Parse a stored `scopes_json` value. Malformed JSON, a non-array, or
 * non-string entries resolve to an empty (unrestricted) list — never
 * a throw, because a corrupt row must not lock the owner out of reads
 * the key was issued for; P7's verifyApiKey applies the same rule.
 */
export function parseScopesJson(scopesJson: string | null | undefined): string[] {
  if (scopesJson === null || scopesJson === undefined || scopesJson === '') {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(scopesJson) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(
      (entry): entry is string => typeof entry === 'string',
    );
  } catch {
    return [];
  }
}
