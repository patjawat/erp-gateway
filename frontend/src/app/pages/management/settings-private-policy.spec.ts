import "@angular/compiler";
import {
  Injector,
  runInInjectionContext,
  signal,
  ɵresolveComponentResources as resolveComponentResources,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayApi } from "../../core/api.service";
import { SettingsResponse } from "./management.models";
import { SettingsPage } from "./settings.page";

function savedSettings(privatePolicy: string[] | null): SettingsResponse {
  return {
    configured: true,
    editable: true,
    message: "",
    settings: {
      public_url: "https://gateway.example.org",
      ...{ approved_upstreams: ["12345=https://hospital.example.org"] },
      private_upstream_cidrs: privatePolicy as string[],
      trusted_proxy_cidrs: ["172.20.0.0/24"],
    },
  };
}

function apiMock(saved: SettingsResponse) {
  return {
    authenticated: signal(true),
    get: vi.fn().mockResolvedValue(saved),
    put: vi.fn().mockResolvedValue({ applied: true, relogin_required: true }),
    expire: vi.fn(),
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});

describe("settings private upstream policy preservation", () => {
  it.each([
    { name: "configured", policy: ["192.168.0.0/16", "10.0.0.0/8", "fd00::/8"] },
    { name: "empty", policy: [] },
    { name: "legacy null", policy: null },
  ])("preserves $name policy when applying public URL and proxy edits without a global URL list", async ({ policy }) => {
    const saved = savedSettings(policy);
    const api = apiMock(saved);
    const injector = Injector.create({ providers: [{ provide: GatewayApi, useValue: api }] });
    const page = runInInjectionContext(injector, () => new SettingsPage());
    page.data.set(saved);
    page.open("settings");
    expect(Object.hasOwn(page.draft, "private_upstream_cidrs")).toBe(false);
    expect(Object.hasOwn(page.draft, "approved_upstreams")).toBe(false);
    expect(page.changes()).toEqual([]);
    page.draft.public_url = "https://next.example.org";
    page.draft.trusted_proxy_cidrs = "172.21.0.0/24";
    page.review();
    expect(page.reviewing()).toBe(true);
    expect(page.changes().map((change) => change.key)).toEqual(["public_url", "trusted_proxy_cidrs"]);
    await page.apply();
    expect(api.put).toHaveBeenCalledExactlyOnceWith("settings", {
      public_url: "https://next.example.org",
      private_upstream_cidrs: policy,
      trusted_proxy_cidrs: ["172.21.0.0/24"],
    });
    expect(Object.hasOwn(api.put.mock.calls[0][1], "private_upstream_cidrs")).toBe(true);
    expect(Object.hasOwn(api.put.mock.calls[0][1], "approved_upstreams")).toBe(false);
    expect(saved.settings!.private_upstream_cidrs).toEqual(policy);
  });

  it.each([
    { name: "configured", policy: ["10.0.0.0/8"] },
    { name: "empty", policy: [] },
    { name: "legacy null", policy: null },
  ])("has no private CIDR input or summary for $name policy and retains the ERP guide", async ({ policy }) => {
    const saved = savedSettings(policy);
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.open = true; },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) { this.open = false; },
    });
    await resolveComponentResources(async (url) => {
      const name = url.replace(/^\.\//, "");
      if (!["settings.page.html", "erp-api-config-guide.component.html", "erp-api-install-guide.component.html", "erp-api-private-guide.component.html"].includes(name)) {
        throw new Error("Unexpected resource: " + url);
      }
      return readFileSync(resolve(process.cwd(), "src/app/pages/management", name), "utf8");
    });
    await TestBed.configureTestingModule({
      imports: [SettingsPage],
      providers: [{ provide: GatewayApi, useValue: apiMock(saved) }],
    }).compileComponents();
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector(".settings-values")?.textContent).not.toContain("เครือข่ายภายในของปลายทาง");
    expect(element.querySelector(".settings-values")?.textContent).not.toContain("ปลายทาง API ที่อนุญาต");
    expect(element.querySelector("gw-erp-api-config-guide")).not.toBeNull();
    expect(element.querySelector('[aria-label="Config Nginx สำหรับ ERP API"]')).not.toBeNull();
    fixture.componentInstance.open("settings");
    fixture.detectChanges();
    await fixture.whenStable();
    expect(element.querySelector('[name="privateCidrs"]')).toBeNull();
    expect(element.querySelector('[name="publicUrl"]')).not.toBeNull();
    expect(element.querySelector('[name="upstreams"]')).toBeNull();
  });
});
