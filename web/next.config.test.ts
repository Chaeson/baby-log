import { describe, expect, it } from "vitest";
import nextConfig from "./next.config";

describe("local browser development config", () => {
  it("allows the loopback host used by embedded browsers", () => {
    expect(nextConfig.allowedDevOrigins).toContain("127.0.0.1");
  });
});
