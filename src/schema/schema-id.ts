import { describeValue, SchemaError } from "./errors.js";

export const V1_REPIN = "Repin to '1.0' (dependency.minimum) and 'v1.0.0' (dependency.pinned_ref). In the same PR, rename Nen $schema values to /v1 and add '$schema': 'nen.gates/v1' wherever nen/gates.json exists, keeping its integer version at 1.";

export class SchemaIdError extends SchemaError {
  constructor(path: string, pointer: string, value: unknown, expected: string, readonly oldMinimum: string | null = null) {
    const found = value !== null && typeof value === "object"
      ? (Array.isArray(value) ? "an array" : "an object")
      : describeValue(value);
    super(path, pointer, `expected '${expected}'; found ${found}.${oldMinimum === null ? "" : ` ${V1_REPIN}`}`);
  }
}

export function zeroMajorMinimum(document: unknown): string | null {
  const minimum = (document as { dependency?: { minimum?: unknown } } | null)?.dependency?.minimum;
  return typeof minimum === "string" && /^[vV]?0\.\d+$/.test(minimum) ? minimum : null;
}

/** Preserve optional third-party JSON Schema metadata while checking Nen's own ids. */
export function checkNenSchema(path: string, value: unknown, expected: string, oldMinimum?: string | null): void {
  if (typeof value === "string" && /^nen\.[a-z0-9._-]+\/v\d/.test(value) && value !== expected) {
    throw new SchemaIdError(path, "$schema", value, expected, oldMinimum);
  }
}
