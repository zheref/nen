// src/debug/amaterasu.ts -- read `.nen/amaterasu/sessions.json` so a debug
// launch never collides with a live session on a port, simulator or device.
//
// THE FILE IS OPTIONAL. An absent file is "no live session", not an error.
// A present-and-wrong file is a refusal: launching beside an unreadable
// session table is how two processes bind the same port.
//
// SHAPE. Either `{ "sessions": [ ... ] }` or a bare array. Each session may
// carry `id`, `status`, `target`, `port`, `device`, `simulator`. A session
// whose `status` is `stopped`, `exited` or `closed` is not live.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const AMATERASU_SESSIONS = ".nen/amaterasu/sessions.json";

export interface AmaterasuSession {
  readonly id: string | null;
  readonly status: string | null;
  readonly target: string | null;
  readonly port: number | null;
  readonly device: string | null;
  readonly simulator: string | null;
}

export interface AmaterasuRead {
  readonly path: string;
  readonly present: boolean;
  readonly sessions: readonly AmaterasuSession[];
}

export interface SessionConflict {
  readonly session: AmaterasuSession;
  readonly field: "target" | "port" | "device" | "simulator";
  readonly value: string;
}

const DEAD = new Set(["stopped", "exited", "closed", "done"]);

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asPort(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0 && value < 65536) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const n = Number.parseInt(value, 10);
    if (n > 0 && n < 65536) return n;
  }
  return null;
}

function parseSession(value: unknown): AmaterasuSession | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  return {
    id: asString(raw["id"]),
    status: asString(raw["status"]),
    target: asString(raw["target"]),
    port: asPort(raw["port"]),
    device: asString(raw["device"]),
    simulator: asString(raw["simulator"]),
  };
}

export function readAmaterasuSessions(worktree: string): AmaterasuRead {
  const path = join(worktree, AMATERASU_SESSIONS);
  if (!existsSync(path)) return { path, present: false, sessions: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`${path}: is not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object" && Array.isArray((parsed as Record<string, unknown>)["sessions"])
      ? ((parsed as Record<string, unknown>)["sessions"] as unknown[])
      : null;
  if (list === null) {
    throw new Error(`${path}: expected an array of sessions, or an object with a 'sessions' array`);
  }
  const sessions = list.map(parseSession).filter((session): session is AmaterasuSession => session !== null);
  return { path, present: true, sessions };
}

function live(session: AmaterasuSession): boolean {
  if (session.status === null) return true;
  return !DEAD.has(session.status.toLowerCase());
}

/** Conflicts between a planned launch and live Amaterasu sessions. */
export function sessionConflicts(
  sessions: readonly AmaterasuSession[],
  plan: { readonly target: string | null; readonly port: number | null; readonly device: string | null; readonly simulator: string | null },
): readonly SessionConflict[] {
  const found: SessionConflict[] = [];
  for (const session of sessions) {
    if (!live(session)) continue;
    if (plan.target !== null && session.target !== null && session.target === plan.target) {
      found.push({ session, field: "target", value: plan.target });
    }
    if (plan.port !== null && session.port !== null && session.port === plan.port) {
      found.push({ session, field: "port", value: String(plan.port) });
    }
    if (plan.device !== null && session.device !== null && session.device === plan.device) {
      found.push({ session, field: "device", value: plan.device });
    }
    if (plan.simulator !== null && session.simulator !== null && session.simulator === plan.simulator) {
      found.push({ session, field: "simulator", value: plan.simulator });
    }
  }
  return found;
}
