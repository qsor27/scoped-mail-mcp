import { describe, expect, it } from "vitest";
import { chooseConfigPath, ConfigSchema, finishConfig } from "../src/config.js";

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

describe("root folders in the config", () => {
  const base = {
    tenantId: "11111111-2222-3333-4444-555555555555",
    clientId: "66666666-7777-8888-9999-000000000000",
    account: "jane@client.com",
  };
  const roots = (extra: object) => {
    const r = ConfigSchema.safeParse({ ...base, ...extra });
    return r.success ? finishConfig(r.data, "x").rootFolders : null;
  };

  it("accepts one rootFolder (existing installs)", () => {
    expect(roots({ rootFolder: "Inbox\\AI" })).toEqual(["Inbox\\AI"]);
  });
  it("accepts a list of rootFolders, without duplicates", () => {
    expect(roots({ rootFolders: ["Inbox/AI", " Inbox/Invoices ", "Inbox/AI"] })).toEqual(["Inbox/AI", "Inbox/Invoices"]);
  });
  it("requires exactly one of the two, and no empty names", () => {
    expect(roots({})).toBeNull();
    expect(roots({ rootFolder: "Inbox/AI", rootFolders: ["Inbox/B"] })).toBeNull();
    expect(roots({ rootFolders: [] })).toBeNull();
    expect(roots({ rootFolders: ["  "] })).toBeNull();
  });
});
