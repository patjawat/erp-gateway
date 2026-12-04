import "@angular/compiler";
import { Injector, runInInjectionContext } from "@angular/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, GatewayApi } from "../../core/api.service";
import { AnnouncementsPage } from "./announcements.page";

const recipient = {
  hospital_id: "hospital-a",
  hospital_code: "11447",
  hospital_name: "โรงพยาบาลทดสอบ",
  user_id: "7",
  display_name: "ผู้รับทดสอบ",
  device_count: 2,
};

const record = {
  id: "announcement-1",
  title: "ปรับปรุงระบบ",
  message: "จะแจ้งเวลาเปิดบริการอีกครั้ง",
  audience: "all",
  created_at: "2026-12-04T09:00:00Z",
  recipient_count: 2,
  device_count: 4,
};

function setup() {
  const api = {
    get: vi.fn().mockResolvedValue({ items: [], next_cursor: null }),
    post: vi.fn().mockResolvedValue(record),
  };
  const injector = Injector.create({
    providers: [{ provide: GatewayApi, useValue: api }],
  });
  const page = runInInjectionContext(injector, () => new AnnouncementsPage());
  return { api, page };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("central announcements", () => {
  it("loads only history on entry and requires an explicit audience before publishing", async () => {
    const { api, page } = setup();
    page.ngOnInit();
    expect(api.get).toHaveBeenCalledExactlyOnceWith("central-announcements", { limit: 25 });
    page.open();
    page.title = record.title;
    page.message = record.message;
    await page.publish();
    expect(page.validation()).not.toBe("");
    expect(api.post).not.toHaveBeenCalled();
    page.changeAudience("all");
    await page.publish();
    expect(api.post).toHaveBeenCalledExactlyOnceWith("central-announcements", {
      request_id: expect.stringMatching(/^[a-f0-9]{32}$/), title: record.title, message: record.message, audience: "all",
    });
    expect(page.published()).toEqual(record);
    expect(page.composing()).toBe(false);
    page.ngOnDestroy();
  });

  it("uses a composite recipient identity and keeps the selection across bounded searches", async () => {
    vi.useFakeTimers();
    const { api, page } = setup();
    const anotherHospital = { ...recipient, hospital_id: "hospital-b", hospital_code: "12345" };
    api.get.mockResolvedValueOnce({ items: [recipient], next_cursor: "next" });
    api.get.mockResolvedValueOnce({ items: [recipient, anotherHospital], next_cursor: null });
    page.open();
    page.changeAudience("user");
    await vi.advanceTimersByTimeAsync(0);
    expect(api.get).toHaveBeenCalledExactlyOnceWith("central-announcements/recipients", { limit: 25 });
    page.choose(recipient);
    await page.recipients.more();
    expect(api.get).toHaveBeenLastCalledWith("central-announcements/recipients", { limit: 25, cursor: "next" });
    expect(page.recipients.items()).toEqual([recipient, anotherHospital]);
    expect(page.matchesSelection(anotherHospital)).toBe(false);
    page.searchChanged("แผนก");
    page.searchChanged(" หน่วยงาน ");
    expect(page.recipients.items()).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(api.get).toHaveBeenLastCalledWith("central-announcements/recipients", { limit: 25, q: "หน่วยงาน" });
    expect(page.selected).toEqual(recipient);
    page.title = record.title;
    page.message = record.message;
    await page.publish();
    expect(api.post).toHaveBeenCalledExactlyOnceWith("central-announcements", {
      request_id: expect.any(String), title: record.title, message: record.message, audience: "user",
      hospital_id: "hospital-a", user_id: "7",
    });
    page.ngOnDestroy();
  });

  it("ignores superseded results and cancels queued searches when the audience changes", async () => {
    vi.useFakeTimers();
    const { api, page } = setup();
    let resolve!: (data: unknown) => void;
    api.get.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    page.open();
    page.changeAudience("user");
    page.searchChanged("โรงพยาบาล");
    resolve({ items: [recipient], next_cursor: "old" });
    await vi.advanceTimersByTimeAsync(0);
    expect(page.recipients.items()).toEqual([]);
    page.changeAudience("all");
    await vi.advanceTimersByTimeAsync(300);
    expect(api.get).toHaveBeenCalledTimes(1);
    page.ngOnDestroy();
  });

  it("blocks duplicate operations and retries an ambiguous result with the same request ID", async () => {
    const { api, page } = setup();
    let fail!: (error: Error) => void;
    api.post.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    page.open();
    page.changeAudience("all");
    page.title = record.title;
    page.message = record.message;
    const first = page.publish();
    await page.publish();
    expect(api.post).toHaveBeenCalledTimes(1);
    fail(new ApiError("เชื่อมต่อ Gateway ไม่ได้"));
    await first;
    expect(page.outcomeUnknown()).toBe(true);
    expect(page.composing()).toBe(true);
    page.message = "should never be substituted";
    await page.publish();
    expect(api.post.mock.calls[1]).toEqual(api.post.mock.calls[0]);
    expect(page.published()).toEqual(record);
    page.ngOnDestroy();
  });
});
