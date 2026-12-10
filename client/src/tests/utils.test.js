import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import getTenantHostname from "../src/utils/getTenantHostname.js";
import { sanitizeHexColor, getSafeLogoUrl } from "../src/utils/branding.js";

const originalWindow = globalThis.window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = originalWindow;
  }
});

function setHostname(hostname) {
  globalThis.window = { location: { hostname } };
}

describe("Frontend hostname detection & branding utilities", () => {
  it("resolves valid local and production tenant hostnames", () => {
    setHostname("acme.localhost");
    assert.equal(getTenantHostname(), "acme.localhost");

    setHostname("GLOBEX.LOCALHOST");
    assert.equal(getTenantHostname(), "globex.localhost");

    setHostname("unknown.localhost");
    assert.equal(getTenantHostname(), "unknown.localhost");

    setHostname("acme.tenantos.com");
    assert.equal(getTenantHostname(), "acme.tenantos.com");

    setHostname("globex.tenantos.com.");
    assert.equal(getTenantHostname(), "globex.tenantos.com");
  });

  it("rejects root, reserved, nested, and unsupported hostnames", () => {
    for (const host of [
      "localhost",
      "tenantos.com",
      "www.tenantos.com",
      "app.tenantos.com",
      "api.tenantos.com",
      "a.b.localhost",
      "a.b.tenantos.com",
      "-bad.localhost",
      "example.com",
      "",
    ]) {
      setHostname(host);
      assert.equal(getTenantHostname(), null, `Expected null for ${host}`);
    }
  });

  it("validates hex branding colors and safe logo URLs", () => {
    assert.equal(sanitizeHexColor("#2563EB", "#000000"), "#2563EB");
    assert.equal(sanitizeHexColor(" #7c3aed ", "#000000"), "#7c3aed");
    assert.equal(sanitizeHexColor("red", "#2563eb"), "#2563eb");
    assert.equal(sanitizeHexColor(null, "#f8fafc"), "#f8fafc");

    assert.equal(
      getSafeLogoUrl({ logo: "https://cdn.tenantos.com/acme.png" }),
      "https://cdn.tenantos.com/acme.png"
    );
    assert.equal(getSafeLogoUrl({ logoUrl: "/logos/acme.svg" }), "/logos/acme.svg");
    assert.equal(getSafeLogoUrl({ logo: "javascript:alert(1)" }), null);
    assert.equal(getSafeLogoUrl({ logo: null }), null);
  });
});
