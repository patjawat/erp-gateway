import "@angular/compiler";
import { ɵresolveComponentResources as resolveComponentResources } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErpApiConfigGuideComponent } from "./erp-api-config-guide.component";

const guideHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-config-guide.component.html"), "utf8");
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
});

async function renderGuide() {
  await resolveComponentResources(async (url) => {
    if (!url.endsWith("erp-api-config-guide.component.html")) throw new Error("Unexpected resource: " + url);
    return guideHTML;
  });
  await TestBed.configureTestingModule({ imports: [ErpApiConfigGuideComponent] }).compileComponents();
  const fixture = TestBed.createComponent(ErpApiConfigGuideComponent);
  fixture.detectChanges();
  await fixture.whenStable();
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
    const copies = [...element.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.textContent?.includes("คัดลอก"));
    expect(copies.map((button) => button.disabled)).toEqual([true, true]);
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await fixture.componentInstance.copy("config", document.createElement("textarea"));
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies fresh validated values even before the readonly textarea renders again", async () => {
    const component = new ErpApiConfigGuideComponent();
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
    const component = new ErpApiConfigGuideComponent();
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
    expect(element.querySelector('[role="status"]')?.textContent).toContain("เลือกข้อความแล้ว");
  });

  it("keeps a shared CA override until the operator explicitly resets paths", () => {
    const component = new ErpApiConfigGuideComponent();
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
});
