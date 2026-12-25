import type { ReferenceValue, SourcePosition } from './entry-parser';
import type { EntryType, NumberField } from './project-config';
import type { FieldReader } from './story-fields';

/** One number, such as affection, and the event from which it applies. */
export interface NumberRecord extends SourcePosition {
  value: number;
  since?: ReferenceValue;
}

/** Everything that an entry records for one declared number. */
export interface RecordedNumber extends SourcePosition {
  key: string;
  records: NumberRecord[];
  /** A part of it cannot be used, so nobody can say which number counts. */
  isInvalid?: true;
}

/** What a character makes of another one. */
export interface Attitude {
  to: ReferenceValue;
  numbers: RecordedNumber[];
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim());
}

/** Reads a plain number, or a list of `{value, since}`. Undefined when it is not filled in. */
function readNumber(
  reader: FieldReader, { key, min, max }: NumberField, data: unknown, path: unknown[],
): RecordedNumber | undefined {
  if (isBlank(data)) {
    return undefined;
  }
  const field = path.filter((part) => typeof part === 'string').join('.');
  const records: NumberRecord[] = [];
  let isInvalid = false;
  const reject = (place: unknown[], name = field) => {
    isInvalid = true;
    reader.report('field-invalid', name, place);
  };
  const add = (value: unknown, place: unknown[], since?: ReferenceValue) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      reject(place);
      return;
    }
    if (min !== undefined && value < min || max !== undefined && value > max) {
      reader.report('number-out-of-range', field, place);
    }
    records.push({ value, ...reader.locate(place), ...(since ? { since } : {}) });
  };
  if (!Array.isArray(data)) {
    add(data, path);
  } else {
    let hasInitial = false;
    data.forEach((item: unknown, position) => {
      const place = [...path, position];
      if (!isMapping(item)) {
        reject(place);
        return;
      }
      const { since } = item;
      if (!isBlank(since) && typeof since !== 'string') {
        reject([...place, 'since'], field + '.since');
        return;
      }
      if (isBlank(since)) {
        if (hasInitial) {
          isInvalid = true;
          reader.report('initial-number-repeated', field, place);
        }
        hasInitial = true;
      }
      add(item.value, 'value' in item ? [...place, 'value'] : place, isBlank(since)
        ? undefined
        : { id: (since as string).trim(), ...reader.locate([...place, 'since']) });
    });
  }
  return { key, records, ...reader.locate(path), ...(isInvalid ? { isInvalid } : {}) };
}

/** Reads `attitudes` of a type that declares them. Undefined for any other type. */
export function readAttitudes(
  reader: FieldReader, type: EntryType | undefined,
): Attitude[] | undefined {
  const { attitudes: value } = reader.fields;
  if (!type?.attitudes.length || value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    reader.report('field-invalid', 'attitudes');
    return undefined;
  }
  const seen = new Set<string>();
  return value.flatMap((item: unknown, position): Attitude[] => {
    const path = ['attitudes', position];
    if (!isMapping(item)) {
      reader.report('field-invalid', 'attitudes', path);
      return [];
    }
    if (isBlank(item.to) || typeof item.to !== 'string') {
      reader.report(isBlank(item.to) ? 'field-missing' : 'field-invalid', 'attitudes.to',
        isBlank(item.to) ? path : [...path, 'to']);
      return [];
    }
    const to = { id: item.to.trim(), ...reader.locate([...path, 'to']) };
    if (seen.has(to.id)) {
      reader.report('attitude-repeated', 'attitudes.to', [...path, 'to']);
    }
    seen.add(to.id);
    // A typing error in a name would otherwise lose the number without a word.
    for (const [key, data] of Object.entries(item)) {
      if ((typeof data === 'number' || Array.isArray(data)) &&
          !type.attitudes.some((field) => field.key === key)) {
        reader.report('number-undeclared', 'attitudes.' + key, [...path, key]);
      }
    }
    return [{
      to, numbers: type.attitudes.flatMap((field) =>
        readNumber(reader, field, item[field.key], [...path, field.key]) ?? []),
    }];
  });
}

/** Reads the numbers that a relation holds for both of its ends. */
export function readSharedNumbers(
  reader: FieldReader, type: EntryType | undefined,
): RecordedNumber[] {
  return (type?.sharedValues ?? []).flatMap((field) =>
    readNumber(reader, field, reader.fields[field.key], [field.key]) ?? []);
}
