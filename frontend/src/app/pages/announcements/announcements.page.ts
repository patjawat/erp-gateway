import { Component, OnDestroy, OnInit, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { LucidePlus } from "@lucide/angular";
import { ApiError, GatewayApi } from "../../core/api.service";
import { count, thaiTime } from "../../core/format";
import { LoadMoreDirective } from "../../core/load-more.directive";
import { ModalComponent } from "../../core/modal.component";
import { PagedList } from "../../core/paged-list";

type Audience = "all" | "user";

type Recipient = {
  hospital_id: string;
  hospital_code: string;
  hospital_name: string;
  user_id: string;
  display_name: string;
  device_count: number;
};

type Announcement = {
  id: string;
  title: string;
  message: string;
  audience: Audience;
  hospital_id?: string;
  user_id?: string;
  created_at: string;
  recipient_count: number;
  device_count: number;
  delivery?: Record<string, number>;
};

type Publication = {
  request_id: string;
  title: string;
  message: string;
} & (
  | { audience: "all" }
  | { audience: "user"; hospital_id: string; user_id: string }
);

const path = "central-announcements";
const encoder = new TextEncoder();
const deliveryLabels: Record<string, string> = {
  pending: "รอส่ง",
  accepted: "Firebase รับแล้ว",
  failed: "ส่งไม่สำเร็จ",
  invalid_token: "อุปกรณ์ใช้รับไม่ได้",
  cancelled: "ยกเลิกการส่ง",
  quarantined: "พักการส่งหลังคืนข้อมูล",
};

@Component({
  selector: "gw-announcements-page",
  standalone: true,
  imports: [FormsModule, LucidePlus, ModalComponent, LoadMoreDirective],
  templateUrl: "./announcements.page.html",
  styleUrl: "./announcements.page.css",
})
export class AnnouncementsPage implements OnInit, OnDestroy {
  private readonly api = inject(GatewayApi);
  readonly list = new PagedList<Announcement>(this.api, path, "items");
  readonly recipientKey = (person: Recipient) =>
    JSON.stringify([person.hospital_id, person.user_id]);
  readonly recipients = new PagedList<Recipient>(
    this.api,
    path + "/recipients",
    "items",
    this.recipientKey,
  );
  readonly formatCount = count;
  readonly publishedAt = (value: string) => thaiTime(Date.parse(value) / 1000);
  readonly composing = signal(false);
  readonly publishing = signal(false);
  readonly searching = signal(false);
  readonly validation = signal("");
  readonly error = signal("");
  readonly outcomeUnknown = signal(false);
  readonly published = signal<Announcement | null>(null);
  audience: Audience | "" = "";
  title = "";
  message = "";
  query = "";
  selected: Recipient | null = null;
  private attempt: Publication | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private disposed = false;

  ngOnInit(): void {
    void this.list.reset();
  }

  ngOnDestroy(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.list.destroy();
    this.recipients.destroy();
  }

  open(): void {
    this.title = "";
    this.message = "";
    this.audience = "";
    this.selected = null;
    this.attempt = null;
    this.error.set("");
    this.validation.set("");
    this.outcomeUnknown.set(false);
    this.published.set(null);
    this.composing.set(true);
  }

  close(): void {
    clearTimeout(this.timer);
    this.recipients.clear();
    this.searching.set(false);
    this.query = "";
    this.composing.set(false);
    if (this.outcomeUnknown()) void this.list.reset();
  }

  get dirty(): boolean {
    return !!(this.title || this.message || this.audience);
  }

  changeAudience(audience: Audience): void {
    this.audience = audience;
    this.selected = null;
    this.validation.set("");
    this.query = "";
    clearTimeout(this.timer);
    this.searching.set(false);
    if (audience === "user") void this.recipients.reset();
    else this.recipients.clear();
  }

  searchChanged(query: string): void {
    this.query = query;
    this.recipients.clear();
    this.searching.set(true);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.searching.set(false);
      void this.recipients.reset({ q: query.trim() });
    }, 300);
  }

  choose(person: Recipient): void {
    this.selected = person;
    this.validation.set("");
  }

  recipientName(person: Recipient): string {
    return person.display_name || "บัญชี " + person.user_id;
  }

  matchesSelection(person: Recipient): boolean {
    return this.selected !== null &&
      this.recipientKey(this.selected) === this.recipientKey(person);
  }

  historyAudience(item: Announcement): string {
    return item.audience === "all"
      ? "ผู้ใช้ที่เข้าสู่ระบบทั้งหมด"
      : "บัญชี " + item.user_id + " · หน่วยงาน " + item.hospital_id;
  }

  deliveryStatus(item: Announcement): { label: string; count: number }[] {
    return Object.entries(deliveryLabels).flatMap(([key, label]) => {
      const quantity = item.delivery?.[key] ?? 0;
      return quantity > 0 ? [{ label, count: quantity }] : [];
    });
  }

  private publication(): Publication | null {
    const title = this.title.trim();
    const message = this.message.trim();
    if (!title || !message) {
      this.validation.set("กรอกหัวเรื่องและข้อความประกาศ");
      return null;
    }
    if (/\r|\n/.test(title) || encoder.encode(title).length > 299) {
      this.validation.set("ใช้หัวเรื่องหนึ่งบรรทัด และย่อให้สั้นลง");
      return null;
    }
    if (encoder.encode(message).length > 6000) {
      this.validation.set("ข้อความยาวเกินกำหนด กรุณาย่อข้อความ");
      return null;
    }
    if (!this.audience || (this.audience === "user" && !this.selected)) {
      this.validation.set("เลือกกลุ่มผู้รับหรือบัญชีที่ต้องการส่งประกาศ");
      return null;
    }
    const content = { title, message };
    const fields = this.audience === "user" && this.selected
      ? { ...content, audience: "user" as const, hospital_id: this.selected.hospital_id, user_id: this.selected.user_id }
      : { ...content, audience: "all" as const };
    const random = crypto.getRandomValues(new Uint8Array(16));
    const requestId = Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return { request_id: requestId, ...fields };
  }

  async publish(): Promise<void> {
    if (!this.composing() || this.publishing()) return;
    this.validation.set("");
    this.error.set("");
    const attempt = this.outcomeUnknown() ? this.attempt : this.publication();
    if (attempt === null) return;
    this.attempt = attempt;
    this.publishing.set(true);
    try {
      const item = await this.api.post<Announcement>(path, attempt);
      if (this.disposed) return;
      this.outcomeUnknown.set(false);
      this.published.set(item);
      this.close();
      void this.list.reset();
    } catch (error) {
      if (this.disposed) return;
      const unknown = !(error instanceof ApiError) || error.status === 0 ||
        (error.status >= 500 && error.code !== "PUSH_UNAVAILABLE");
      this.outcomeUnknown.set(unknown);
      this.error.set(unknown
        ? "ยังยืนยันผลการเผยแพร่ไม่ได้ กรุณาตรวจผลคำขอเดิม"
        : error instanceof ApiError ? error.message : "เผยแพร่ประกาศไม่สำเร็จ");
    } finally {
      if (!this.disposed) this.publishing.set(false);
    }
  }
}
