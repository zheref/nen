import { readMinimum } from "../shu/toolchain.js";
import { V1_REPIN } from "../version.js";
import { describeValue, SchemaError } from "./errors.js";

/** Diagnostic fields from the pin. They are never used to run an old declaration. */
export interface DependencyPin {
  readonly minimum: string;
  readonly name: string | null;
  readonly versionProbe: readonly string[];
  readonly pinnedRef: string | null;
}

export class SchemaIdError extends SchemaError {
  constructor(path: string, pointer: string, value: unknown, expected: string, readonly oldPin: DependencyPin | null = null) {
    const found = value !== null && typeof value === "object"
      ? (Array.isArray(value) ? "an array" : "an object")
      : describeValue(value);
    super(path, pointer, `expected '${expected}'; found ${found}.${oldPin === null ? "" : ` ${V1_REPIN}`}`);
  }
}

export function zeroMajorPin(document: unknown): DependencyPin | null {
  const dependency = (document as { dependency?: Record<string, unknown> } | null)?.dependency;
  const minimum = dependency?.["minimum"];
  if (typeof minimum !== "string" || readMinimum(minimum)?.major !== 0) return null;
  const name = dependency?.["name"];
  const pinnedRef = dependency?.["pinned_ref"];
  const probe = dependency?.["version_probe"];
  return {
    minimum,
    name: typeof name === "string" && name !== "" ? name : null,
    versionProbe: Array.isArray(probe) && probe.every((arg: unknown): arg is string => typeof arg === "string") ? probe : [],
    pinnedRef: typeof pinnedRef === "string" && pinnedRef !== "" ? pinnedRef : null,
  };
}

/** Preserve optional third-party JSON Schema metadata while checking Nen's own ids. */
export function checkNenSchema(path: string, value: unknown, expected: string, oldPin?: DependencyPin | null): void {
  if (typeof value === "string" && /^nen\.[a-z0-9._-]+\/v\d/.test(value) && value !== expected) {
    throw new SchemaIdError(path, "$schema", value, expected, oldPin);
  }
}
