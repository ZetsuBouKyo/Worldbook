import { parseDocument } from 'yaml';

export interface EntryType {
  key: string;
  label: string;
  prefix: string;
  directory: string;
  template?: string;
}

export interface ProjectConfig {
  projectId: string;
  language: string;
  nameField: string;
  exclude: string[];
  types: EntryType[];
}

export class ConfigError extends Error {
  constructor(readonly field: string) {
    super(field);
  }
}

function mapping(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(field);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ConfigError(field);
  }
  return value.trim();
}

// Use portable project-relative paths, including when reading Windows projects elsewhere.
function relativePath(value: unknown, field: string): string {
  const path = text(value, field);
  for (const segment of path.split('/')) {
    if (!segment || /[\\:\x00-\x1f<>|?*"]|[. ]$/.test(segment) ||
        /^(?:\.git|con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(segment)) {
      throw new ConfigError(field);
    }
  }
  return path;
}

export function parseProjectConfig(source: string): ProjectConfig {
  const doc = parseDocument(source);
  if (doc.errors.length || doc.warnings.length) {
    throw new ConfigError('YAML');
  }
  let raw: unknown;
  try {
    raw = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new ConfigError('YAML');
  }
  const data = mapping(raw, 'config.yaml');
  if (data.schema_version !== 1) {
    throw new ConfigError('schema_version');
  }
  const entries = Object.entries(mapping(data.types, 'types'));
  if (!entries.length) {
    throw new ConfigError('types');
  }
  const types = entries.map(([key, value]) => {
    const item = mapping(value, key);
    const prefix = text(item.prefix, key + '.prefix');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(prefix)) {
      throw new ConfigError(key + '.prefix');
    }
    return {
      key: text(key, 'types'),
      label: text(item.label, key + '.label'),
      prefix,
      directory: relativePath(item.directory, key + '.directory'),
      template: item.template === undefined
        ? undefined
        : relativePath(item.template, key + '.template'),
    };
  });
  const nameField = text(data.name_field, 'name_field');
  if (['id', 'type', 'status', 'name_status', '__proto__'].includes(nameField)) {
    throw new ConfigError('name_field');
  }
  const exclude = data.exclude ?? [];
  if (!Array.isArray(exclude)) {
    throw new ConfigError('exclude');
  }
  return {
    projectId: text(data.project_id, 'project_id'),
    language: text(data.language, 'language'),
    nameField,
    exclude: exclude.map((path) => relativePath(path, 'exclude')),
    types,
  };
}
