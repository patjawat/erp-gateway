import { Component, Input, OnDestroy, computed, signal } from "@angular/core";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import {
  buildErpApiInstall,
  defaultErpApiInstallDraft,
  type ErpApiInstallDraft,
  type GatewayClientTrust,
} from "./erp-api-install";

let installSequence = 0;
type CopyKind = "script" | "env" | "compose" | "checks";

@Component({
  selector: "gw-erp-api-install-guide",
  standalone: true,
  templateUrl: "./erp-api-install-guide.component.html",
  styles: [`
    :host { display: block; min-width: 0; margin-block: 24px; border-top: 1px solid var(--border); padding-top: 20px; }
    p { max-width: 75ch; color: var(--muted); overflow-wrap: anywhere; }
    .install-fields { margin-block: 16px; }
    .output-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-block: 16px 8px; }
    .output-heading label { font-weight: 600; }
    .install-output { display: block; width: 100%; min-width: 0; max-width: 100%; min-height: 20rem; padding: 12px; border: 1px solid var(--border); border-radius: 8px; resize: vertical; overflow: auto; white-space: pre; font: 12px/1.75 ui-monospace, monospace; background: var(--bg); color: var(--text); }
    .fragment-output { min-height: 12rem; }
    details { margin-top: 16px; border-top: 1px solid var(--border); padding-top: 8px; }
    summary { min-height: 44px; padding-block: 10px; color: var(--accent); font-weight: 600; cursor: pointer; }
    summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
    .feedback { color: var(--accent); }
    .feedback:empty { display: none; }
    .requirements { padding-left: 24px; }
    .requirements li { margin-block: 6px; overflow-wrap: anywhere; }
    code { overflow-wrap: anywhere; }
  `],
})
export class ErpApiInstallGuideComponent implements OnDestroy {
  private destroyed = false;
  private readonly currentConfig = signal(buildErpApiConfig({ ...defaultErpApiConfigDraft(), domain: "" }));
  private readonly currentTrust = signal<GatewayClientTrust | null>(null);
  private readonly currentFingerprint = signal("");
  private readonly currentBusy = signal(false);
  @Input({ required: true }) set config(value: ReturnType<typeof buildErpApiConfig>) {
    this.currentConfig.set(value);
    this.feedback.set("");
  }
  @Input() set trust(value: GatewayClientTrust | null) {
    this.currentTrust.set(value);
    this.feedback.set("");
  }
  @Input() set fingerprint(value: string) {
    this.currentFingerprint.set(value);
    this.feedback.set("");
  }
  @Input() set busy(value: boolean) {
    this.currentBusy.set(value);
    this.feedback.set("");
  }
  get busy(): boolean { return this.currentBusy(); }
  readonly controlPrefix = `erp-api-install-${++installSequence}`;
  readonly draft = signal(defaultErpApiInstallDraft());
  readonly generated = computed(() => buildErpApiInstall(this.currentConfig(), this.draft(), this.currentTrust(), this.currentFingerprint()));
  readonly feedback = signal("");
  readonly targetDescription = computed(() => this.draft().deployment === "compose-api"
    ? "เครื่องชุดติดตั้ง erp-production ที่มี docker-compose.yml"
    : this.draft().role === "combined" ? "เครื่องที่มีทั้ง Nginx และ ERP"
    : this.draft().role === "erp" ? "เครื่อง ERP" : "เครื่อง Nginx");
  readonly generalErrors = computed(() => {
    const errors = this.generated().errors;
    return [errors.config, errors.trust, errors.fingerprint, errors.transport].filter((value): value is string => !!value);
  });

  textInput(field: "hospitalCode" | "trustedProxyCidrs" | "erpCaPath", event: Event): void {
    this.setField(field, (event.target as HTMLInputElement).value);
  }

  deploymentInput(event: Event): void {
    const deployment = (event.target as HTMLSelectElement).value;
    if (deployment !== "host-nginx" && deployment !== "compose-api") return;
    this.draft.update((draft) => ({
      ...draft, deployment, role: "combined",
      erpCaPath: deployment === "compose-api"
        ? "/etc/erp-api/ca/gateway-client-ca.crt.pem"
        : "/etc/erp-api/gateway-client-ca.crt.pem",
    }));
    this.feedback.set("");
  }

  roleInput(event: Event): void {
    const role = (event.target as HTMLSelectElement).value;
    if (role === "combined" || role === "erp" || role === "nginx") this.setField("role", role);
  }

  setField<K extends keyof ErpApiInstallDraft>(key: K, value: ErpApiInstallDraft[K]): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
    this.feedback.set("");
  }

  async copy(kind: CopyKind, output: HTMLTextAreaElement): Promise<void> {
    const value = this.busy ? "" : this.generated()[kind];
    if (this.destroyed || !value) return;
    output.value = value;
    this.feedback.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (this.destroyed || this.busy || value !== this.generated()[kind]) return;
      const message: Record<CopyKind, string> = {
        script: "คัดลอกสคริปต์แล้ว วางใน Terminal ของเครื่องที่ระบุและตรวจผลก่อนเปิดใช้งาน",
        env: "คัดลอกค่า .env แล้ว นำไปเพิ่มในไฟล์เดิมตามคำแนะนำ",
        compose: "คัดลอกส่วนของ Compose แล้ว นำไปปรับ service เดิมตามคำแนะนำ",
        checks: "คัดลอกคำสั่งตรวจแล้ว รันบนเครื่องหรือ container ที่ระบุ",
      };
      this.feedback.set(message[kind]);
    } catch {
      if (this.destroyed || this.busy || value !== this.generated()[kind]) return;
      output.focus();
      output.select();
      this.feedback.set("เลือกข้อความแล้ว กด ⌘C บน Mac หรือ Ctrl+C เพื่อคัดลอก");
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}
