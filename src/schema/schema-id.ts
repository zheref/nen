import { SchemaError } from "./errors.js";

export const V1_REPIN = "Repin to '1.0' (dependency.minimum) and 'v1.0.0' (dependency.pinned_ref). In the same PR, rename Nen $schema values to /v1 and add '$schema': 'nen.gates/v1' wherever nen/gates.json exists, keeping its integer version at 1.";

export class SchemaIdError extends SchemaError {
  constructor(path: string, pointer: string, value: unknown, expected: string, repin = "") {
    super(path, pointer, `expected '${expected}'; found ${value === undefined ? "no value" : JSON.stringify(value)}.${repin}`);
  }
}

export function zeroMajorRepin(document: unknown): string {
  const minimum = (document as { dependency?: { minimum?: unknown } } | null)?.dependency?.minimum;
  return typeof minimum === "string" && /^[vV]?0\.\d+$/.test(minimum) ? ` ${V1_REPIN}` : "";
}

/** Preserve optional third-party JSON Schema metadata while checking Nen's own ids. */
export function checkNenSchema(path: string, value: unknown, expected: string, repin?: string): void {
  if (typeof value === "string" && /^nen\.[a-z0-9._-]+\/v\d/.test(value) && value !== expected) {
    throw new SchemaIdError(path, "$schema", value, expected, repin);
  }
}
