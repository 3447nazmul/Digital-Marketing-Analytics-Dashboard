/**
 * Scope vocabulary tests (integration item B): the shared @dmad/core
 * scope semantics P7's REST layer and P10's MCP server both enforce.
 */
import { describe, expect, it } from 'vitest';
import { API_SCOPE_RESOURCES, hasScope, parseScopesJson } from '@dmad/core';

describe('hasScope', () => {
  it('treats an empty scope list as unrestricted', () => {
    expect(hasScope([], 'kpis:read')).toBe(true);
  });

  it('treats "*" as unrestricted', () => {
    expect(hasScope(['*'], 'reports:write')).toBe(true);
    expect(hasScope(['kpis:read', '*'], 'ai:read')).toBe(true);
  });

  it('requires the exact scope otherwise', () => {
    expect(hasScope(['kpis:read'], 'kpis:read')).toBe(true);
    expect(hasScope(['kpis:read'], 'kpis:write')).toBe(false);
    expect(hasScope(['reports:read'], 'reports:write')).toBe(false);
    expect(hasScope(['campaigns:read'], 'kpis:read')).toBe(false);
  });
});

describe('parseScopesJson', () => {
  it('parses a stored scope list', () => {
    expect(parseScopesJson('["kpis:read","alerts:read"]')).toEqual([
      'kpis:read',
      'alerts:read',
    ]);
  });

  it('resolves null/empty to the unrestricted empty list', () => {
    expect(parseScopesJson(null)).toEqual([]);
    expect(parseScopesJson(undefined)).toEqual([]);
    expect(parseScopesJson('')).toEqual([]);
    expect(parseScopesJson('[]')).toEqual([]);
  });

  it('resolves malformed or non-array values to the empty list', () => {
    expect(parseScopesJson('not json')).toEqual([]);
    expect(parseScopesJson('{"kpis:read":true}')).toEqual([]);
    expect(parseScopesJson('42')).toEqual([]);
  });

  it('drops non-string entries', () => {
    expect(parseScopesJson('["kpis:read",42,null,{"x":1}]')).toEqual([
      'kpis:read',
    ]);
  });
});

describe('API_SCOPE_RESOURCES', () => {
  it('covers the P7 vocabulary', () => {
    expect(API_SCOPE_RESOURCES).toEqual(
      expect.arrayContaining([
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
      ]),
    );
    expect(API_SCOPE_RESOURCES).toHaveLength(14);
  });
});
