import "@angular/compiler";
import { ɵresolveComponentResources as resolveComponentResources } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap } from "@angular/router";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BehaviorSubject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GatewayApi } from "../../core/api.service";
import { Hospital } from "../../core/models";
import { HospitalsPage } from "./hospitals.page";

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});

describe("hospital destination setup", () => {
  it("adds, tests, approves and edits the single saved destination without global settings", async () => {
    let hospital: Hospital | null = null;
    const get = vi.fn(async (path: string) => {
      if (path !== "hospitals") throw new Error("Unexpected non-hospital request: " + path);
      return { hospitals: hospital ? [hospital] : [], total: hospital ? 1 : 0, next_cursor: null };
    });
    const post = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path === "hospitals") {
        hospital = {
          id: "fixture-site", code: String(body.code), name: String(body.name),
          province: String(body.province), api_url: String(body.api_url),
          start_date: String(body.start_date), expiry_date: String(body.expiry_date),
          approval_status: "pending", enabled: false, connection_status: "unknown",
          checked_at: null, created_at: 1,
        };
      } else if (path === "hospitals/fixture-site/test" && hospital) {
        hospital = { ...hospital, connection_status: "online", checked_at: 1_798_560_000 };
      } else if (path === "hospitals/fixture-site/approve" && hospital?.connection_status === "online") {
        hospital = { ...hospital, approval_status: "approved", enabled: true };
      } else throw new Error("Unexpected or untested destination: " + path);
      return hospital;
    });
    const put = vi.fn(async (path: string, body: Record<string, unknown>) => {
      if (path !== "hospitals/fixture-site" || !hospital) throw new Error("Unexpected edit: " + path);
      hospital = { ...hospital, api_url: String(body.api_url), approval_status: "pending", enabled: false, connection_status: "unknown", checked_at: null };
      return hospital;
    });
    Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
      configurable: true, value: function (this: HTMLDialogElement) { this.open = true; },
    });
    Object.defineProperty(HTMLDialogElement.prototype, "close", {
      configurable: true, value: function (this: HTMLDialogElement) { this.open = false; },
    });
    await resolveComponentResources(async (url) => {
      const name = url.replace(/^\.\//, "");
      if (!["hospitals.page.html", "hospital-attachments.component.html"].includes(name)) throw new Error("Unexpected resource: " + url);
      return readFileSync(resolve(process.cwd(), "src/app/pages/hospitals", name), "utf8");
    });
    await TestBed.configureTestingModule({
      imports: [HospitalsPage],
      providers: [
        { provide: GatewayApi, useValue: { get, post, put } },
        { provide: ActivatedRoute, useValue: { queryParamMap: new BehaviorSubject(convertToParamMap({})) } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(HospitalsPage);
    const element: HTMLElement = fixture.nativeElement;
    const settle = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      await vi.waitFor(() => {
        expect(fixture.componentInstance.list.loading()).toBe(false);
        expect(fixture.componentInstance.saving()).toBe(false);
        expect(fixture.componentInstance.busyId()).toBeNull();
      });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const click = async (label: string) => {
      const button = element.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
      expect(button.disabled).toBe(false);
      button.click(); await settle();
    };
    const input = (id: string, value: string) => {
      const field = element.querySelector<HTMLInputElement>("#" + id)!;
      field.value = value; field.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const submit = async () => {
      element.querySelector("gw-modal form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await settle();
    };
    await settle();
    [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "เพิ่มหน่วยงาน")!.click();
    await settle();
    expect(element.querySelector("#hospital-url-help")?.textContent).not.toContain("หน้าตั้งค่า");
    input("hospital-name", "หน่วยงานทดสอบ");
    input("hospital-code", "12345");
    input("hospital-province", "เลย");
    input("hospital-url", "https://hospital.example.org");
    input("hospital-key", "synthetic-gateway-key-for-hospital-only");
    await settle();
    await submit();
    expect(post).toHaveBeenCalledWith("hospitals", expect.objectContaining({ api_url: "https://hospital.example.org" }));
    expect(element.querySelector<HTMLButtonElement>('[aria-label="อนุมัติและเปิดใช้ หน่วยงานทดสอบ"]')!.disabled).toBe(true);
    await click("ทดสอบ หน่วยงานทดสอบ");
    expect(element.textContent).toContain("รออนุมัติ");
    await click("อนุมัติและเปิดใช้ หน่วยงานทดสอบ");
    expect(element.textContent).toContain("อนุมัติแล้ว");
    await click("แก้ไข หน่วยงานทดสอบ");
    input("hospital-url", "https://next-hospital.example.org");
    await settle();
    const confirmation = element.querySelector<HTMLInputElement>('[name="confirm_configuration"]')!;
    confirmation.checked = true;
    confirmation.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    await submit();
    expect(put).toHaveBeenCalledWith("hospitals/fixture-site", expect.objectContaining({ api_url: "https://next-hospital.example.org", gateway_key: "" }));
    expect(element.querySelector<HTMLButtonElement>('[aria-label="อนุมัติและเปิดใช้ หน่วยงานทดสอบ"]')!.disabled).toBe(true);
    await click("ทดสอบ หน่วยงานทดสอบ");
    await click("อนุมัติและเปิดใช้ หน่วยงานทดสอบ");
    expect(get.mock.calls.every(([path]) => path === "hospitals")).toBe(true);
    expect(post.mock.calls.filter(([path]) => path.endsWith("/test"))).toHaveLength(2);
    expect(post.mock.calls.filter(([path]) => path.endsWith("/approve"))).toHaveLength(2);
    for (const [, body] of [...post.mock.calls, ...put.mock.calls]) {
      expect(body).not.toHaveProperty("approved_upstreams");
    }
  });
});
