import * as vscode from 'vscode';
import { RELATION_CATEGORIES } from '../core/config-check';
import type { ConfigPlace, ConfigWarning } from '../core/config-check';
import type { ConfigError } from '../core/project-config';

/** Says in one sentence why the configuration cannot be used. */
export function describeConfigError({ field, reason, detail = '' }: ConfigError): string {
  const { l10n } = vscode;
  switch (reason) {
    case 'missing':
      return l10n.t('"{0}" is missing or empty.', field);
    case 'text':
      return l10n.t('"{0}" must be text.', field);
    case 'list':
      return l10n.t('"{0}" must be a list, such as [a, b].', field);
    case 'mapping':
      return l10n.t('"{0}" must contain settings, one per line below it.', field);
    case 'flag':
      return l10n.t('"{0}" must be true or false.', field);
    case 'number':
      return l10n.t('"{0}" must be a number.', field);
    case 'whole-number':
      return l10n.t('"{0}" must be a whole number of 0 or more.', field);
    case 'positive-number':
      return l10n.t('"{0}" must be a whole number of 1 or more.', field);
    case 'yaml':
      return l10n.t('This is not valid YAML: {1}', field, detail);
    case 'yaml-tab':
      return l10n.t('YAML does not allow tabs at the start of a line. Use spaces.');
    case 'yaml-duplicate':
      return l10n.t('This setting appears twice. Keep one of them.');
    case 'yaml-alias':
      return l10n.t('YAML aliases such as *name are not supported here.');
    case 'version':
      return l10n.t('"{0}" must be 1.', field);
    case 'version-newer':
      return l10n.t(
        'This project uses a newer format. Update Worldbook to open it. Nothing was changed.');
    case 'choice':
      return l10n.t('"{0}" must be text, a number, true or false.', field);
    case 'path':
      return l10n.t('"{0}" must be a path inside the project, written with "/".', field);
    case 'prefix':
      return l10n.t('"{0}" may only contain letters, numbers, "_" and "-".', field);
    case 'mode':
      return l10n.t(
        '"{0}" is not a built-in writing mode. Modes of your own set "depth" in "context.modes".', field);
    case 'image-path':
      return l10n.t(
        '"{0}" is not a valid image path. It starts with a fixed folder, and fields in braces must be declared.', field);
    case 'range':
      return l10n.t('"{0}" must not be smaller than "min".', field);
    case 'taken':
      return l10n.t('"{0}" uses a name that already has another meaning.', field);
    case 'nested':
      return l10n.t('"{0}" can only name fields at the top level, without ".".', field);
    case 'repeated':
      return l10n.t('"{0}" repeats an earlier one.', field);
    case 'once':
      return l10n.t('"{0}" can only be used for one field of a type.', field);
    case 'both-ends':
      return l10n.t('"{0}" cannot be combined with "valid_from".', field);
    case 'both-orders':
      return l10n.t('"{0}" cannot be combined with "story_order".', field);
    case 'target-unknown':
      return l10n.t('"{0}" names a type that is not declared.', field);
    case 'target-same-type':
      return l10n.t('"{0}" needs a target of the same type.', field);
    case 'target-character':
      return l10n.t('"{0}" needs the target "character".', field);
    case 'target-without-order':
      return l10n.t('"{0}" needs a target type that has a field with "story_order".', field);
    case 'also-marked':
      return l10n.t('"{0}" cannot be combined with "story_order", "reading_order", "valid_from", ' +
        '"valid_until", "knows" or "exclusive".', field);
    case 'needs-many':
      return l10n.t('"{0}" needs "many: true".', field);
    case 'needs-one':
      return l10n.t('"{0}" cannot be combined with "many: true".', field);
    case 'needs-ends':
      return l10n.t('"{0}" needs the references "from" and "to".', field);
    case 'needs-group':
      return l10n.t('"{0}" needs a reference "to" that accepts the type "organization".', field);
    case 'character-only':
      return l10n.t('"{0}" is only available for the type "character".', field);
  }
}

export function describeConfigWarning({ code, name, other }: ConfigWarning): string {
  const { l10n } = vscode;
  if (code === 'prefix-repeated') {
    return l10n.t('The type "{1}" already uses the prefix "{0}", so IDs do not tell them apart.',
      name, other ?? '');
  }
  if (code === 'directory-excluded') {
    return l10n.t('Files in "{0}" are not read, because the folder "{1}" is excluded.',
      name, other ?? '');
  }
  if (code === 'category-unknown') {
    return other
      ? l10n.t('"{0}" is not a category and has no effect. Did you mean "{1}"?', name, other)
      : l10n.t('"{0}" is not a category and has no effect. Choose from: {1}', name,
        RELATION_CATEGORIES.join(', '));
  }
  return other
    ? l10n.t('"{0}" is not a setting and has no effect. Did you mean "{1}"?', name, other)
    : l10n.t('"{0}" is not a setting and has no effect.', name);
}

export function toRange({ line, column, length }: ConfigPlace): vscode.Range {
  const start = new vscode.Position(line - 1, column - 1);
  return new vscode.Range(start, start.translate(0, length));
}
