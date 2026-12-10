import { describe, it, expect } from "vitest";
import { buildBundle, cleanPath } from "../src/bundle.js";

const f = (p: string, s = "x") => ({ path: p, data: Buffer.from(s) });

describe("bundle", () => {
  it("rejects unsafe paths", () => {
    expect(cleanPath("../x.html")).toBeNull();
    expect(cleanPath("a/../../x")).toBeNull();
    expect(cleanPath("C:\\proto\\..\\x")).toBeNull();
    expect(cleanPath("./proto/index.html")).toBe("proto/index.html");
  });
  it("uses the built output folder of a whole project", () => {
    const b = buildBundle([f("app/src/main.tsx"), f("app/dist/index.html"), f("app/dist/assets/a.js"), f("app/.kiro/steering/brand.md", "# brand")]);
    expect(b.entry).toBe("index.html");
    expect(b.files.map((x) => x.path).sort()).toEqual(["assets/a.js", "index.html"]);
    expect(b.steering.map((x) => x.path)).toEqual([".kiro/steering/brand.md"]);
  });
  it("picks the shallowest page when there is no index.html", () => {
    expect(buildBundle([f("screens/b.html"), f("home.html")]).entry).toBe("home.html");
  });
});

import { reviewRuntime } from "../src/runtime.js";
describe("review runtime", () => {
  it("is valid JavaScript", () => { expect(() => new Function(reviewRuntime("https://app.example"))).not.toThrow(); });
});
