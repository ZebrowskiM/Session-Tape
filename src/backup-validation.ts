import { InputError } from "./input-error";

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new InputError(message);
}

// Only return validated fields from the versioned format. Never interpret application text as a path.
export function fields(value: unknown, required: string[], optional: string[] = []): asserts value is Record<string, unknown> {
  check(value !== null && typeof value === "object" && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) &&
    Object.keys(value).every(key => required.includes(key) || optional.includes(key)),
    "Missing or unexpected fields in the backup.");
}

export function uuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

export function digest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

export function integer(value: unknown, min = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}
