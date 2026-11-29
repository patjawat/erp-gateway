import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const assets = resolve(process.cwd(), "../backend/internal/admin/assets");
const html = readFileSync(resolve(assets, "index.html"), "utf8");
const scripts = ["app.js", "guided.js"]
  .map((name) => readFileSync(resolve(assets, name), "utf8"))
  .join("\n");
const windows: JSDOM[] = [];

function browser(mode: "setup" | "admin", privatePolicy: string[] | null = []) {
  const errors: Error[] = [];
  const console = new VirtualConsole();
  console.on("jsdomError", (error) => {
    if (!error.message.includes("Not implemented: navigation")) errors.push(error);
  });
  const dom = new JSDOM(html, {
    url: `https://gateway.example.org/${mode}/`,
    runScripts: "outside-only",
    virtualConsole: console,
  });
  windows.push(dom);
  const { window } = dom;
  const fetch = vi.fn(async (path: string, options?: RequestInit) => {
    const data = path === "/setup/api/status"
      ? { state: "setup", authenticated: true, csrf_token: "setup-csrf", public_url: "https://gateway.example.org", setup_enabled: true }
      : path === "/setup/api/validate" ? { valid: true, checks: [] }
      : path === "/setup/api/activate" ? { redirect: "/admin/" }
      : path === "/admin/api/session" ? { csrf_token: "admin-csrf" }
      : path === "/admin/api/dashboard" ? { setup: { configured: true }, hospitals: { total: 0, enabled: 0 }, certificates: { issuer_status: "not_configured" } }
      : path === "/admin/api/settings" && options?.method === "PUT" ? { applied: true, relogin_required: true }
      : path === "/admin/api/settings" ? {
        configured: true,
        editable: true,
        settings: {
          public_url: "https://gateway.example.org",
          trusted_proxy_cidrs: ["172.20.0.0/24"],
          approved_upstreams: ["12345=https://hospital.example.org"],
          private_upstream_cidrs: privatePolicy,
        },
      }
      : { hospitals: [], events: [], total: 0, next_cursor: null };
    return { ok: true, status: 200, json: async () => ({ data }) };
  });
  Object.defineProperty(window, "fetch", { value: fetch });
  Object.defineProperty(window, "AbortSignal", { value: AbortSignal });
  window.eval(`(() => {\n${scripts}\n})();`);
  const byID = <T extends HTMLElement>(id: string) => window.document.getElementById(id) as T;
  const submit = (id: string) => byID(id).dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  return { window, byID, submit, fetch, errors };
}

afterEach(() => {
  windows.splice(0).forEach((dom) => dom.window.close());
});

describe("legacy private upstream policy controls", () => {
  it("has no setup input and omits private policy from validation and activation requests", async () => {
    const { window, byID, submit, fetch, errors } = browser("setup");
    await vi.waitFor(() => expect(byID("setup-workspace").hidden).toBe(false));
    expect(window.document.querySelector('#setup-private-cidrs, label[for="setup-private-cidrs"]')).toBeNull();
    expect(window.document.querySelector('#setup-upstreams, label[for="setup-upstreams"]')).toBeNull();
    byID<HTMLInputElement>("setup-username").value = "fixture-admin";
    byID<HTMLInputElement>("setup-password").value = "fixture-password-only";
    byID<HTMLTextAreaElement>("setup-proxies").value = "172.20.0.0/24";
    byID<HTMLTextAreaElement>("setup-cert").value = "fixture-client-certificate";
    byID<HTMLButtonElement>("setup-validate").click();
    await vi.waitFor(() => expect(byID<HTMLButtonElement>("setup-activate").disabled).toBe(false));
    submit("setup-form");
    await vi.waitFor(() => expect(fetch.mock.calls.some(([path]) => path === "/setup/api/activate")).toBe(true));
    await vi.waitFor(() => expect(byID<HTMLInputElement>("setup-password").value).toBe(""));
    for (const path of ["/setup/api/validate", "/setup/api/activate"]) {
      const request = fetch.mock.calls.find(([called]) => called === path)![1]!;
      const payload = JSON.parse(request.body as string);
      expect(payload).not.toHaveProperty("private_upstream_cidrs");
      expect(payload).not.toHaveProperty("approved_upstreams");
      expect(payload).toMatchObject({
        admin_username: "fixture-admin",
        public_url: "https://gateway.example.org",
        trusted_proxy_cidrs: ["172.20.0.0/24"],
        client_certificate_pem: "fixture-client-certificate",
      });
      expect((request.headers as Record<string, string>)["X-CSRF-Token"]).toBe("setup-csrf");
      expect(request.redirect).toBe("error");
    }
    expect(errors).toEqual([]);
  });

  it.each([
    { name: "configured", policy: ["fd00::/8", "10.20.0.0/16", "192.168.0.0/16"] },
    { name: "empty", policy: [] },
    { name: "legacy null", policy: null },
  ])("hides settings input and preserves $name policy while editing visible settings", async ({ policy }) => {
    const { window, byID, submit, fetch, errors } = browser("admin", policy);
    await vi.waitFor(() => expect(byID("admin-view").hidden).toBe(false));
    window.document.querySelector<HTMLButtonElement>('[data-nav="settings"]')!.click();
    await vi.waitFor(() => expect(byID("settings-form").hidden).toBe(false));
    expect(window.document.querySelector('#settings-private-cidrs, label[for="settings-private-cidrs"]')).toBeNull();
    expect(window.document.querySelector('#settings-upstreams, label[for="settings-upstreams"]')).toBeNull();
    submit("settings-form");
    expect(byID<HTMLButtonElement>("settings-apply").disabled).toBe(true);
    byID<HTMLInputElement>("settings-public-url").value = "https://next.example.org";
    byID<HTMLTextAreaElement>("settings-proxies").value = "172.21.0.0/24";
    byID("settings-form").dispatchEvent(new window.Event("input", { bubbles: true }));
    submit("settings-form");
    expect(byID<HTMLButtonElement>("settings-apply").disabled).toBe(false);
    expect(byID("settings-diff").textContent).not.toContain("เครือข่ายภายในของปลายทาง");
    byID<HTMLButtonElement>("settings-apply").click();
    await vi.waitFor(() => expect(fetch.mock.calls.some(([path, options]) => path === "/admin/api/settings" && options?.method === "PUT")).toBe(true));
    const request = fetch.mock.calls.find(([path, options]) => path === "/admin/api/settings" && options?.method === "PUT")![1]!;
    const payload = JSON.parse(request.body as string);
    expect(payload).toEqual({
      public_url: "https://next.example.org",
      trusted_proxy_cidrs: ["172.21.0.0/24"],
      private_upstream_cidrs: policy,
    });
    expect(Object.hasOwn(payload, "private_upstream_cidrs")).toBe(true);
    expect(Object.hasOwn(payload, "approved_upstreams")).toBe(false);
    expect((request.headers as Record<string, string>)["X-CSRF-Token"]).toBe("admin-csrf");
    await vi.waitFor(() => expect(byID("login-view").hidden).toBe(false));
    expect(errors).toEqual([]);
  });
});
