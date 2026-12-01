import "@angular/compiler";
import { signal, ɵresolveComponentResources as resolveComponentResources } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErpApiConfigGuideComponent } from "./erp-api-config-guide.component";
import { GatewayApi } from "../../core/api.service";
import { CertificatesResponse } from "./management.models";

const guideHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-config-guide.component.html"), "utf8");
const installHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-install-guide.component.html"), "utf8");
const privateHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-private-guide.component.html"), "utf8");
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function certificates(fingerprint: string | null = "a".repeat(64), status = "valid"): CertificatesResponse {
  return {
    gateway: fingerprint === null ? null : {
      subject: "CN=Gateway", serial: "1", not_before: 1, not_after: 2,
      days_remaining: 1, status, fingerprint,
    },
    issuer: { status: "configured", message: "" },
    capabilities: { csr: true, import: true, renew: false },
    pending_request: { csr_pem: "pending CSR", fingerprint: "b".repeat(64), created_at: 1 },
  };
}

function mockApi(response = certificates()) {
  return { get: vi.fn().mockResolvedValue(response), authenticated: signal(true) };
}

function createGuide(api = mockApi()) {
  TestBed.configureTestingModule({ providers: [{ provide: GatewayApi, useValue: api }] });
  return TestBed.runInInjectionContext(() => new ErpApiConfigGuideComponent());
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
});

async function renderGuide(api = mockApi()) {
  await resolveComponentResources(async (url) => {
    if (url.endsWith("erp-api-install-guide.component.html")) return installHTML;
    if (url.endsWith("erp-api-private-guide.component.html")) return privateHTML;
    if (!url.endsWith("erp-api-config-guide.component.html")) throw new Error("Unexpected resource: " + url);
    return guideHTML;
  });
  await TestBed.configureTestingModule({
    imports: [ErpApiConfigGuideComponent],
    providers: [{ provide: GatewayApi, useValue: api }],
  }).compileComponents();
  const fixture = TestBed.createComponent(ErpApiConfigGuideComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return fixture;
}

describe("ERP API configuration guide", () => {
  it("directs one URL entry to the hospital register and the existing Test/Approve actions", async () => {
    const fixture = await renderGuide();
    const element: HTMLElement = fixture.nativeElement;
    const steps = element.querySelector(".guide-steps")!;
    expect(steps.textContent).toContain("หน้าหน่วยงาน");
    expect(steps.textContent).toContain("ครั้งเดียว");
    expect(steps.textContent).toContain("ทดสอบ");
    expect(steps.textContent).toContain("อนุมัติ");
    expect(steps.textContent).not.toContain("ปลายทาง API ที่อนุญาต");
    expect(steps.textContent).not.toContain("รายการอนุญาต");
    expect(steps.querySelector('a[href="/admin/hospitals"]')).not.toBeNull();
  });

  it("updates rendered config from labeled domain and internal-port controls", async () => {
    const fixture = await renderGuide();
    const element: HTMLElement = fixture.nativeElement;
    const domain = element.querySelector<HTMLInputElement>('input[id$="-domain"]')!;
    const port = element.querySelector<HTMLInputElement>('input[id$="-erpPort"]')!;
    expect(element.querySelector(`label[for="${port.id}"]`)?.textContent).toContain("พอร์ต ERP ภายใน");
    domain.value = "clinic.example.org";
    domain.dispatchEvent(new Event("input", { bubbles: true }));
    port.value = "21447";
    port.dispatchEvent(new Event("input", { bubbles: true }));
    fixture.detectChanges();
    const output = element.querySelector<HTMLTextAreaElement>('[aria-label="Config Nginx สำหรับ ERP API"]')!;
    expect(output.readOnly).toBe(true);
    expect(output.value).toContain("server_name clinic.example.org;");
    expect(output.value).toContain("http://127.0.0.1:21447;");
    expect(element.querySelector<HTMLTextAreaElement>('[aria-label="URL ปลายทาง API สำหรับ Gateway"]')?.value).toBe("https://clinic.example.org");
  });

  it("shows the manual Nginx steps in Settings and copies config for the selected HTTPS backend", async () => {
    const fixture = await renderGuide();
    const element: HTMLElement = fixture.nativeElement;
    const manual = element.querySelector<HTMLDetailsElement>('.nginx-steps')!.closest("details")!;
    const component = fixture.componentInstance;
    expect(manual.open).toBe(true);
    expect(manual.querySelector("summary")?.textContent).toContain("คอนฟิกเองทีละขั้น");

    component.setField("caPath", "/srv/shared/gateway-client-ca.crt.pem");
    component.setField("secretPath", "/srv/demo/private/proxy-secret.conf");
    component.setField("backendScheme", "https");
    component.setField("backendHost", "erp.internal.example.org");
    component.setField("erpPort", "8443");
    component.setField("backendTLSName", "erp.internal.example.org");
    component.setField("backendCAPath", "/etc/nginx/certs/erp-backend.pem");
    fixture.detectChanges();

    const outputs = [...manual.querySelectorAll("textarea")].map((output) => output.value);
    expect(outputs).toHaveLength(3);
    expect(outputs[0]).toContain("ssl_client_certificate /srv/shared/gateway-client-ca.crt.pem;");
    expect(outputs[1]).toContain("proxy_ssl_trusted_certificate /etc/nginx/certs/erp-backend.pem;");
    expect(outputs[1]).toContain("proxy_ssl_verify on;");
    expect(outputs[1]).toContain("include /srv/demo/private/proxy-secret.conf;");
    expect(outputs[2]).toContain("location ^~ /api/");
    expect(outputs[2]).toContain("proxy_pass https://erp.internal.example.org:8443;");

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    manual.querySelectorAll("button")[2].click();
    await fixture.whenStable();
    expect(writeText).toHaveBeenCalledWith(outputs[2]);

    component.setField("backendCAPath", "");
    fixture.detectChanges();
    expect([...manual.querySelectorAll("textarea")].every((output) => output.value === "")).toBe(true);
    expect([...manual.querySelectorAll("button")].every((button) => button.disabled)).toBe(true);
  });

  it("associates validation errors and clears stale generated text and copy actions", async () => {
    const fixture = await renderGuide();
    const element: HTMLElement = fixture.nativeElement;
    const domain = element.querySelector<HTMLInputElement>('input[id$="-domain"]')!;
    domain.value = "demo.example.org;return 200";
    domain.dispatchEvent(new Event("input", { bubbles: true }));
    fixture.detectChanges();
    expect(domain.getAttribute("aria-invalid")).toBe("true");
    const error = element.querySelector<HTMLElement>('[id$="-domain-error"]')!;
    expect(domain.getAttribute("aria-describedby")).toContain(error.id);
    expect(error.textContent).toContain("กรอกโดเมน");
    expect(element.querySelector<HTMLTextAreaElement>('[aria-label="Config Nginx สำหรับ ERP API"]')?.value).toBe("");
    const copies = [...element.querySelectorAll<HTMLButtonElement>("button")].filter((button) => /คัดลอก (config Nginx|URL)/.test(button.textContent || ""));
    expect(copies.map((button) => button.disabled)).toEqual([true, true]);
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await fixture.componentInstance.copy("config", document.createElement("textarea"));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies fresh validated values even before the readonly textarea renders again", async () => {
    const component = createGuide();
    const output = document.createElement("textarea");
    output.value = component.generated().config;
    component.setField("domain", "next.example.org");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await component.copy("config", output);
    expect(writeText).toHaveBeenCalledWith(component.generated().config);
    expect(output.value).toContain("next.example.org");
    expect(output.value).not.toContain("demo.hospital-erp.org");
    expect(component.feedback()).toContain("คัดลอก config Nginx แล้ว");
    component.setField("erpPort", "21447");
    expect(component.feedback()).toBe("");
  });

  it("selects all generated text for manual copy when Clipboard API is unavailable on HTTP", async () => {
    const component = createGuide();
    const output = document.createElement("textarea");
    document.body.append(output);
    Reflect.deleteProperty(navigator, "clipboard");
    try {
      await component.copy("config", output);
      expect(document.activeElement).toBe(output);
      expect(output.selectionStart).toBe(0);
      expect(output.selectionEnd).toBe(output.value.length);
      expect(component.feedback()).toContain("⌘C");
    } finally {
      output.remove();
    }
  });

  it("copies the public URL from its rendered button and handles permission rejection", async () => {
    const fixture = await renderGuide();
    const element: HTMLElement = fixture.nativeElement;
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard permission denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const copy = [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอก URL"))!;
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith("https://demo.hospital-erp.org");
    expect(element.querySelector('.copy-status[role="status"]')?.textContent).toContain("เลือกข้อความแล้ว");
  });

  it("keeps a shared CA override until the operator explicitly resets paths", () => {
    const component = createGuide();
    component.setField("caPath", "/srv/shared/gateway-client-ca.crt.pem");
    component.setField("domain", "next.example.org");
    expect(component.generated().values.caPath).toBe("/srv/shared/gateway-client-ca.crt.pem");
    component.resetPaths();
    expect(component.generated().values.caPath).toBe("/home/cpherp/web-server/source/next/certs/gateway-client-ca.crt.pem");
    expect(component.draft().domain).toBe("next.example.org");
  });

  it("keeps an advanced-input error discoverable when its section is collapsed", async () => {
    const fixture = await renderGuide();
    fixture.componentInstance.setField("caPath", "/tmp/$host");
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const section = element.querySelector("details")!;
    expect(section.open).toBe(false);
    expect(section.querySelector("summary")?.textContent).toContain("ตรวจค่าที่ระบุในส่วนนี้");
    expect(fixture.componentInstance.generated().config).toBe("");
    fixture.componentInstance.resetPaths();
    fixture.detectChanges();
    expect(section.querySelector("summary")?.textContent).not.toContain("ตรวจค่าที่ระบุในส่วนนี้");
  });

  it("loads and copies the active certificate SPKI rather than a pending CSR fingerprint", async () => {
    const active = "A1".repeat(32);
    const api = mockApi(certificates(active));
    const fixture = await renderGuide(api);
    const element: HTMLElement = fixture.nativeElement;
    const output = element.querySelector<HTMLTextAreaElement>('[aria-label="ลายนิ้วมือกุญแจ Gateway สำหรับ ERP"]')!;
    expect(api.get).toHaveBeenCalledExactlyOnceWith("certificates");
    expect(output.readOnly).toBe(true);
    expect(output.value).toBe(active.toLowerCase());
    expect(output.value).not.toBe("b".repeat(64));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const copy = [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอก SPKI"))!;
    expect(copy.disabled).toBe(false);
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(active.toLowerCase());
    expect(fixture.componentInstance.fingerprintFeedback()).toContain("คัดลอก");
  });

  it.each([null, "not-a-public-key-fingerprint", 42])("does not offer a pending CSR when the active certificate SPKI is %s", async (fingerprint) => {
    const fixture = await renderGuide(mockApi(certificates(fingerprint as string | null)));
    const element: HTMLElement = fixture.nativeElement;
    expect(fixture.componentInstance.gatewayFingerprint()).toBe("");
    expect(fixture.componentInstance.fingerprintError()).not.toBe("");
    const copy = [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอก SPKI"))!;
    expect(copy.disabled).toBe(true);
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await fixture.componentInstance.copy("spki", document.createElement("textarea"));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("clears the previous SPKI while refreshing, shows failures, and retries from the rendered action", async () => {
    const refresh = deferred<CertificatesResponse>();
    const api = mockApi();
    const fixture = await renderGuide(api);
    const element: HTMLElement = fixture.nativeElement;
    api.get.mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(certificates("c".repeat(64)));
    const reload = [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("โหลดลายนิ้วมือใหม่"))!;
    const copy = [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอก SPKI"))!;
    reload.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.gatewayFingerprint()).toBe("");
    expect(copy.disabled).toBe(true);
    expect(reload.disabled).toBe(true);
    refresh.reject(new Error("เชื่อมต่อใบรับรองไม่ได้"));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.fingerprintError()).toContain("เชื่อมต่อใบรับรองไม่ได้");
    expect(copy.disabled).toBe(true);
    expect(reload.disabled).toBe(false);
    reload.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.gatewayFingerprint()).toBe("c".repeat(64));
    expect(fixture.componentInstance.fingerprintError()).toBe("");
    expect(copy.disabled).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it("allows one certificate request at a time and ignores completion after destruction", async () => {
    const request = deferred<CertificatesResponse>();
    const api = mockApi();
    api.get.mockReturnValue(request.promise);
    const component = createGuide(api);
    const first = component.loadGatewayFingerprint();
    const second = component.loadGatewayFingerprint();
    expect(api.get).toHaveBeenCalledExactlyOnceWith("certificates");
    expect(component.fingerprintLoading()).toBe(true);
    component.ngOnDestroy();
    request.resolve(certificates());
    await Promise.all([first, second]);
    expect(component.gatewayFingerprint()).toBe("");
    expect(component.fingerprintError()).toBe("");
  });

  it("does not repopulate the fingerprint after authentication expires during a request", async () => {
    const request = deferred<CertificatesResponse>();
    const api = mockApi();
    api.get.mockReturnValue(request.promise);
    const component = createGuide(api);
    const load = component.loadGatewayFingerprint();
    api.authenticated.set(false);
    request.resolve(certificates());
    await load;
    expect(component.gatewayFingerprint()).toBe("");
  });

  it("copies the latest SPKI and selects it for manual copy when clipboard access is rejected", async () => {
    const api = mockApi();
    const component = createGuide(api);
    await component.loadGatewayFingerprint();
    const output = document.createElement("textarea");
    output.value = component.gatewayFingerprint();
    document.body.append(output);
    api.get.mockResolvedValueOnce(certificates("d".repeat(64)));
    await component.loadGatewayFingerprint();
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard permission denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      await component.copy("spki", output);
      expect(writeText).toHaveBeenCalledExactlyOnceWith("d".repeat(64));
      expect(output.value).toBe("d".repeat(64));
      expect(document.activeElement).toBe(output);
      expect(output.selectionStart).toBe(0);
      expect(output.selectionEnd).toBe(64);
      expect(component.fingerprintFeedback()).toContain("⌘C");
    } finally {
      output.remove();
    }
  });

  it("warns about an expired active certificate while keeping its actual SPKI available", async () => {
    const fixture = await renderGuide(mockApi(certificates("e".repeat(64), "expired")));
    expect(fixture.componentInstance.gatewayFingerprint()).toBe("e".repeat(64));
    expect(fixture.componentInstance.fingerprintNotice()).not.toBe("");
    expect(fixture.componentInstance.activeTrust()).toBeNull();
  });

  it.each(["resolve", "reject"] as const)("ignores a clipboard %s for an older SPKI after the certificate is refreshed", async (outcome) => {
    const api = mockApi();
    const component = createGuide(api);
    await component.loadGatewayFingerprint();
    const clipboard = deferred<void>();
    const writeText = vi.fn().mockReturnValue(clipboard.promise);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const output = document.createElement("textarea");
    document.body.append(output);
    const focus = vi.spyOn(output, "focus");
    const select = vi.spyOn(output, "select");
    try {
      const copying = component.copy("spki", output);
      expect(writeText).toHaveBeenCalledExactlyOnceWith("a".repeat(64));
      api.get.mockResolvedValueOnce(certificates("f".repeat(64)));
      await component.loadGatewayFingerprint();
      expect(component.gatewayFingerprint()).toBe("f".repeat(64));
      if (outcome === "resolve") clipboard.resolve(undefined);
      else clipboard.reject(new Error("Clipboard permission denied"));
      await copying;
      expect(component.fingerprintFeedback()).toBe("");
      expect(focus).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(output);
    } finally {
      output.remove();
    }
  });
});
