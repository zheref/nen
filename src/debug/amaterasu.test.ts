// src/debug/amaterasu.test.ts -- live session collisions on target, port,
// device and simulator; stopped sessions are ignored.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../testing/tempdir.js";
import { AMATERASU_SESSIONS, readAmaterasuSessions, sessionConflicts } from "./amaterasu.js";

describe("Amaterasu session conflicts", () => {
  it("treats an absent sessions file as no live session", () => {
    const root = makeTempDir("nen-amaterasu-");
    const read = readAmaterasuSessions(root);
    expect(read.present).toBe(false);
    expect(read.sessions).toEqual([]);
    expect(sessionConflicts(read.sessions, { target: "ios", port: 3000, device: "iPhone", simulator: "iPhone" })).toEqual([]);
  });

  it("reads either a bare array or a { sessions } object", () => {
    const root = makeTempDir("nen-amaterasu-");
    mkdirSync(join(root, ".nen", "amaterasu"), { recursive: true });
    writeFileSync(join(root, AMATERASU_SESSIONS), JSON.stringify([{ id: "a", target: "web", port: 3000, status: "running" }]));
    expect(readAmaterasuSessions(root).sessions).toHaveLength(1);
    writeFileSync(join(root, AMATERASU_SESSIONS), JSON.stringify({ sessions: [{ id: "b", device: "Pixel", status: "running" }] }));
    expect(readAmaterasuSessions(root).sessions[0]?.device).toBe("Pixel");
  });

  it("reports a conflict on target, port, device and simulator", () => {
    const sessions = [
      { id: "s1", status: "running", target: "web", port: 3000, device: "Pixel 8", simulator: "iPhone 16" },
    ];
    expect(sessionConflicts(sessions, { target: "web", port: null, device: null, simulator: null }).map((c) => c.field)).toEqual(["target"]);
    expect(sessionConflicts(sessions, { target: null, port: 3000, device: null, simulator: null }).map((c) => c.field)).toEqual(["port"]);
    expect(sessionConflicts(sessions, { target: null, port: null, device: "Pixel 8", simulator: null }).map((c) => c.field)).toEqual(["device"]);
    expect(sessionConflicts(sessions, { target: null, port: null, device: null, simulator: "iPhone 16" }).map((c) => c.field)).toEqual(["simulator"]);
  });

  it("ignores a stopped, exited or closed session", () => {
    const sessions = [
      { id: "dead", status: "stopped", target: "web", port: 3000, device: "Pixel 8", simulator: null },
      { id: "gone", status: "exited", target: "web", port: 3000, device: null, simulator: null },
    ];
    expect(sessionConflicts(sessions, { target: "web", port: 3000, device: "Pixel 8", simulator: null })).toEqual([]);
  });

  it("refuses a present-and-wrong sessions file", () => {
    const root = makeTempDir("nen-amaterasu-");
    mkdirSync(join(root, ".nen", "amaterasu"), { recursive: true });
    writeFileSync(join(root, AMATERASU_SESSIONS), "{");
    expect(() => readAmaterasuSessions(root)).toThrow(/not valid JSON/);
    writeFileSync(join(root, AMATERASU_SESSIONS), JSON.stringify({ nope: true }));
    expect(() => readAmaterasuSessions(root)).toThrow(/sessions/);
  });
});
