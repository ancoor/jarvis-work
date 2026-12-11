/**
 * Minimal JSON Schema validator for structured outputs: type, required,
 * properties, additionalProperties, enum, items, nullable type arrays.
 * Enough to reject malformed model output; swap for a full validator later.
 */
export type ValidationResult = { ok: true; value: unknown } | { ok: false; error: string };

export function validateAgainstSchema(text: string, schema: Record<string, unknown>): ValidationResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: 'response is not valid JSON' };
  }
  const error = check(value, schema, '$');
  return error ? { ok: false, error } : { ok: true, value };
}

function check(value: unknown, schema: Record<string, unknown>, path: string): string | undefined {
  const types = schema['type'];
  if (types !== undefined) {
    const allowed = Array.isArray(types) ? (types as string[]) : [types as string];
    if (!allowed.some((t) => matchesType(value, t))) return `${path}: expected ${allowed.join('|')}, got ${describe(value)}`;
  }
  const enumVals = schema['enum'];
  if (Array.isArray(enumVals) && !enumVals.some((e) => deepEqual(e, value))) return `${path}: value not in enum`;

  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const props = (schema['properties'] ?? {}) as Record<string, Record<string, unknown>>;
    for (const r of (schema['required'] as string[] | undefined) ?? []) {
      if (!(r in obj)) return `${path}: missing required property "${r}"`;
    }
    for (const [k, v] of Object.entries(obj)) {
      const sub = props[k];
      if (sub) {
        const err = check(v, sub, `${path}.${k}`);
        if (err) return err;
      } else if (schema['additionalProperties'] === false) {
        return `${path}: unexpected property "${k}"`;
      } else if (typeof schema['additionalProperties'] === 'object' && schema['additionalProperties']) {
        const err = check(v, schema['additionalProperties'] as Record<string, unknown>, `${path}.${k}`);
        if (err) return err;
      }
    }
  }

  if (Array.isArray(value) && schema['items'] && typeof schema['items'] === 'object') {
    for (let i = 0; i < value.length; i++) {
      const err = check(value[i], schema['items'] as Record<string, unknown>, `${path}[${i}]`);
      if (err) return err;
    }
  }
  return undefined;
}

function matchesType(v: unknown, t: string): boolean {
  switch (t) {
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return typeof v === 'number' && Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'null': return v === null;
    default: return true;
  }
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
