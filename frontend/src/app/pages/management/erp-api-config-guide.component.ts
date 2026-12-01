import { Component, OnDestroy, OnInit, computed, inject, signal } from "@angular/core";
import { GatewayApi } from "../../core/api.service";
import { CertificatesResponse, errorMessage } from "./management.models";
import { ErpApiInstallGuideComponent } from "./erp-api-install-guide.component";
import type { GatewayClientTrust } from "./erp-api-install";
import {
  buildErpApiConfig,
  defaultErpApiConfigDraft,
  type ErpApiConfigField,
} from "./erp-api-config";

let guideSequence = 0;
type NginxStep = keyof NonNullable<ReturnType<typeof buildErpApiConfig>["nginxSteps"]>;
type CopyKind = "config" | "url" | "spki" | NginxStep;

@Component({
  selector: "gw-erp-api-config-guide",
  standalone: true,
  imports: [ErpApiInstallGuideComponent],
  templateUrl: "./erp-api-config-guide.component.html",
  styles: [`
    :host { display: block; min-width: 0; margin-block: 18px; }
    .guide-intro { max-width: 72ch; color: var(--muted); }
    .guide-fields { margin-top: 4px; }
    .help { font-weight: 400; }
    details { border-top: 1px solid var(--border); padding-top: 8px; }
    summary { min-height: 44px; padding: 10px 0; color: var(--accent); font-weight: 600; cursor: pointer; }
    summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
    .advanced-fields { padding-top: 12px; }
    .config-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
    .config-output { width: 100%; min-width: 0; max-width: 100%; height: 25rem; padding: 12px; border: 1px solid var(--border); border-radius: 8px; resize: vertical; overflow: auto; white-space: pre; font: 12px/1.75 ui-monospace, monospace; background: var(--bg); color: var(--text); }
    .guide-steps { margin: 0; padding-left: 24px; display: grid; gap: 16px; }
    .nginx-steps { margin: 12px 0 0; padding-left: 24px; list-style: decimal; display: grid; gap: 16px; overflow-wrap: anywhere; }
    .nginx-steps li { min-width: 0; }
    .nginx-step-output { height: auto; margin-top: 6px; }
    .guide-steps p { margin-top: 4px; max-width: 75ch; color: var(--muted); }
    .guide-steps code, .guide-path { overflow-wrap: anywhere; }
    .url-copy { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; margin-top: 10px; }
    .url-copy textarea { flex: 1 1 240px; min-width: 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); resize: none; overflow-wrap: anywhere; }
    .copy-status { color: var(--accent); }
    .copy-status:empty { display: none; }
    .env-values { margin: 16px 0; max-width: 75ch; }
    .env-values dt { margin-top: 24px; font-family: ui-monospace, monospace; font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
    .env-values dt:first-child { margin-top: 0; }
    .env-values dd { margin: 6px 0 0; color: var(--muted); overflow-wrap: anywhere; }
    .env-values dd p { margin-bottom: 8px; }
    .guide-command { display: block; padding: 10px 12px; margin: 8px 0; background: var(--bg); color: var(--text); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
    .fingerprint-copy { display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; }
    .fingerprint-copy textarea { flex: 1 1 320px; min-width: 0; width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); color: var(--text); font: 12px/1.75 ui-monospace, monospace; resize: vertical; overflow-wrap: anywhere; }
    .guide-steps .field-error { color: var(--danger); }
    button:disabled { cursor: not-allowed; }
    @media (max-width: 600px) { .config-output:not(.nginx-step-output) { height: 21rem; } }
  `],
})
export class ErpApiConfigGuideComponent implements OnInit, OnDestroy {
  private readonly api = inject(GatewayApi);
  private destroyed = false;
  readonly controlPrefix = `erp-api-guide-${++guideSequence}`;
  readonly draft = signal(defaultErpApiConfigDraft());
  readonly generated = computed(() => buildErpApiConfig(this.draft()));
  readonly nginxPasteSteps: ReadonlyArray<{ key: NginxStep; label: string; rows: number }> = [
    { key: "clientTls", label: "ตั้ง CA เพื่อตรวจใบ client ของ Gateway", rows: 3 },
    { key: "proxy", label: "ตั้ง proxy headers และ include ไฟล์ secret", rows: 8 },
    { key: "apiLocations", label: "เพิ่มเส้นทาง /api และ /api/", rows: 10 },
  ];
  readonly feedback = signal("");
  readonly gatewayFingerprint = signal("");
  readonly gatewayTrust = signal<GatewayClientTrust | null>(null);
  readonly activeTrust = computed(() => this.api.authenticated() ? this.gatewayTrust() : null);
  readonly fingerprintLoading = signal(false);
  readonly fingerprintError = signal("");
  readonly fingerprintNotice = signal("");
  readonly fingerprintFeedback = signal("");
  readonly advancedFields: { key: ErpApiConfigField; label: string; help: string }[] = [
    { key: "backendHost", label: "ที่อยู่ ERP ภายใน", help: "127.0.0.1 เมื่อ Nginx อยู่บน host; หากอยู่ Docker network เดียวกัน ใช้ชื่อ service เช่น erp และพอร์ตภายในของ service" },
    { key: "backendTLSName", label: "ชื่อ ERP ที่ตรวจในใบ HTTPS ของ backend", help: "ใช้เมื่อเชื่อมต่อแบบ HTTPS ต้องตรงกับชื่อในใบรับรอง ERP" },
    { key: "backendCAPath", label: "CA สำหรับตรวจ HTTPS ของ backend", help: "พาธที่ Nginx อ่านได้ ใช้ตรวจใบ server ของ ERP เช่น /etc/ssl/certs/ca-certificates.crt" },
    { key: "rootPath", label: "โฟลเดอร์ติดตั้ง ERP", help: "ใช้กำหนดพาธ CA และ proxy secret เริ่มต้น" },
    { key: "caPath", label: "ไฟล์ CA สาธารณะของ Gateway", help: "ใช้ CA เดิมร่วมกันได้เมื่อเป็นผู้ออกใบ client ของ Gateway ตัวเดียวกัน" },
    { key: "secretPath", label: "ไฟล์ proxy-secret.conf", help: "แยก secret สำหรับ ERP แต่ละชุด และใช้ค่าเดียวกับ ERP_API_PROXY_SECRET" },
    { key: "certificatePath", label: "ไฟล์ใบ HTTPS ของโดเมน (fullchain)", help: "ใบต้องครอบคลุมโดเมนนี้ พาธเริ่มต้นเป็นตัวอย่างของ Let's Encrypt" },
    { key: "certificateKeyPath", label: "ไฟล์ private key ของใบ HTTPS", help: "ระบุพาธไฟล์ที่ Nginx อ่านได้ ไม่ต้องวางเนื้อหา private key ในหน้านี้" },
  ];
  readonly advancedError = computed(() => this.advancedFields.some((field) => !!this.generated().errors[field.key]));
  readonly visibleAdvancedFields = computed(() => this.advancedFields.filter((field) =>
    this.draft().backendScheme === "https" || !["backendTLSName", "backendCAPath"].includes(field.key),
  ));

  ngOnInit(): void {
    void this.loadGatewayFingerprint();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }

  async loadGatewayFingerprint(): Promise<void> {
    if (this.destroyed || this.fingerprintLoading()) return;
    this.fingerprintLoading.set(true);
    this.gatewayFingerprint.set("");
    this.gatewayTrust.set(null);
    this.fingerprintError.set("");
    this.fingerprintNotice.set("");
    this.fingerprintFeedback.set("");
    try {
      const data = await this.api.get<CertificatesResponse>("certificates");
      if (this.destroyed || !this.api.authenticated()) return;
      const certificate = data.gateway;
      if (!certificate) throw new Error("ยังไม่มีใบรับรอง Gateway ที่เปิดใช้งาน ไปหน้าใบรับรองเพื่อนำเข้าใบที่ลงนามแล้ว จากนั้นโหลดลายนิ้วมือใหม่");
      if (typeof certificate.fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(certificate.fingerprint))
        throw new Error("ลายนิ้วมือกุญแจมีรูปแบบไม่ถูกต้อง กรุณาตรวจใบรับรอง Gateway แล้วโหลดใหม่");
      this.gatewayFingerprint.set(certificate.fingerprint.toLowerCase());
      this.gatewayTrust.set(certificate.status === "valid" || certificate.status === "expiring" ? data.client_trust || null : null);
      if (certificate.status !== "valid" && certificate.status !== "expiring")
        this.fingerprintNotice.set("ใบรับรอง Gateway ยังไม่พร้อมใช้งาน ตรวจวันเริ่มใช้และวันหมดอายุที่หน้าใบรับรองก่อนทดสอบการเชื่อมต่อ");
    } catch (error) {
      this.gatewayTrust.set(null);
      if (!this.destroyed && this.api.authenticated())
        this.fingerprintError.set(errorMessage(error));
    } finally {
      if (!this.destroyed) this.fingerprintLoading.set(false);
    }
  }

  onInput(field: ErpApiConfigField, event: Event): void {
    this.setField(field, (event.target as HTMLInputElement).value);
  }

  setField(field: ErpApiConfigField, value: string): void {
    this.draft.update((draft) => ({ ...draft, [field]: value }));
    this.feedback.set("");
  }

  resetPaths(): void {
    this.draft.update((draft) => ({ ...draft, rootPath: null, caPath: null, secretPath: null, certificatePath: null, certificateKeyPath: null, backendTLSName: null, backendCAPath: null }));
    this.feedback.set("");
  }

  private copyValue(kind: CopyKind): string {
    if (kind === "spki") return this.fingerprintLoading() || this.fingerprintError() ? "" : this.gatewayFingerprint();
    const generated = this.generated();
    if (kind === "config") return generated.config;
    if (kind === "url") return generated.apiUrl;
    return generated.nginxSteps?.[kind] ?? "";
  }

  async copy(kind: CopyKind, output: HTMLTextAreaElement): Promise<void> {
    if (this.destroyed) return;
    const value = this.copyValue(kind);
    if (!value) return;
    output.value = value;
    const feedback = kind === "spki" ? this.fingerprintFeedback : this.feedback;
    feedback.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (this.destroyed || value !== this.copyValue(kind)) return;
      feedback.set(kind === "spki"
        ? "คัดลอก SPKI แล้ว วางหลัง ERP_API_GATEWAY_CLIENT_SPKI_SHA256= ใน .env ของ ERP"
        : kind === "config" ? "คัดลอก config Nginx แล้ว ตรวจพาธและไฟล์ให้ครบก่อนนำไปใช้"
        : kind === "url" ? "คัดลอก URL แล้ว วางที่หน้าหน่วยงาน จากนั้นทดสอบและอนุมัติ"
        : "คัดลอกแล้ว วางใน HTTPS server block ตามขั้นตอน");
    } catch {
      if (this.destroyed || value !== this.copyValue(kind)) return;
      output.focus();
      output.select();
      feedback.set("เลือกข้อความแล้ว กด ⌘C บน Mac หรือ Ctrl+C เพื่อคัดลอก");
    }
  }
}
