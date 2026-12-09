import { describe, expect, it } from "vitest";
import { chooseConfigPath } from "../src/config.js";

const machine = "C:\\ProgramData\\ScopedMailMcp\\config.json";

describe("chooseConfigPath", () => {
  it("uses the machine config by default", () => {
    expect(chooseConfigPath(undefined, machine, true, () => true)).toBe(machine);
  });
  it("on Windows, refuses another config once the machine config exists", () => {
    expect(() => chooseConfigPath("C:\\Users\\x\\evil.json", machine, true, () => true)).toThrow(/not allowed/);
  });
  it("allows naming the machine config explicitly", () => {
    expect(chooseConfigPath(machine, machine, true, () => true)).toBe(machine);
  });
  it("allows other configs when no machine config is installed, or off Windows", () => {
    expect(chooseConfigPath("/tmp/dev.json", machine, true, () => false)).toBe("/tmp/dev.json");
    expect(chooseConfigPath("/tmp/dev.json", machine, false, () => true)).toBe("/tmp/dev.json");
  });
});
