# Hospital destination authority verification

วันที่ตรวจ: 29 พฤศจิกายน 2026 (Asia/Bangkok)

## ผลลัพธ์ที่ลงมือ

- Setup และ Settings ทั้ง Angular และ legacy ไม่มีช่อง/summary/draft/review/payload สำหรับ `approved_upstreams`
- ผู้ดูแลตั้ง URL และ Gateway key ที่ทะเบียนหน่วยงานครั้งเดียว แล้วใช้ Test/Approve เดิม ผลอนุมัติผูกกับข้อมูลที่บันทึกจริง
- ทุก Hospital API credential path รวม multipart, opaque relay และ cached discovery ตรวจ authenticated `destination_proof` ก่อนเชื่อมต่อ โดยแยก Admin probe เป็น `GET /api/status` เท่านั้น
- ทดสอบการเปลี่ยน proof/ข้อมูลระหว่างรอ response และตรวจซ้ำก่อนส่ง response byte แรก ป้องกันการปล่อยคำตอบหลังสิทธิ์เปลี่ยน
- Gateway SQLite เพิ่ม proof และ backfill ใน transaction เดียวกันเมื่อยังไม่มีคอลัมน์ ข้อมูลเดิมที่ตรงกับ legacy policy รักษาสถานะและกุญแจเดิม รายการที่ขัดกันถูกพัก ยกเลิก session และ audit โดยไม่เปลี่ยนกุญแจเดิม
- เก็บ legacy env/config เป็น migration evidence เท่านั้น ข้อมูลที่บันทึกมีลำดับก่อน env เสมอ รวมค่าว่าง; env-only recovery ที่ไม่มี `runtime.json` ใช้ evidence เดิมได้โดยไม่เพิ่มขั้นตอน
- Restore คง capture ต้นฉบับไว้ ตรวจ manifest/key ก่อนแปลง candidate แยกต่างหาก ตรวจ hash จนถึง cutover journal และ rollback ได้
- Candidate รองรับ schema รุ่นก่อนมีวันที่เริ่ม/สิ้นสุด ด้วย metadata migration บน candidate หลังตรวจ key ก่อน proof migration
- รักษา private-network policy, HTTPS/mTLS, DNS/IP vetting, checked-IP dial, tenant/session checks และพฤติกรรมส่งผ่าน request/response/status

## หลักฐานการตรวจ

| การตรวจ | ผล |
| --- | --- |
| Frontend `rtk npm test` | 19 files, 253 tests ผ่าน |
| Go `rtk proxy go test -json -race ./...` | 838 test cases ผ่าน, 0 failed |
| `rtk go vet ./...` | ผ่าน |
| `rtk go build -o .ui-verification/gateway ./cmd/gateway` | ผ่าน; ไม่รัน binary กับข้อมูลจริง |
| Embedded Angular `rtk proxy bash deploy/gateway/build-admin-ui.sh` | ผ่าน; assets สร้างด้วย script เดิม ไม่แก้ bundle ด้วยมือ |
| Compose config validation | 3 ชุดผ่าน ด้วย synthetic env และ `--env-file /dev/null`; ไม่อ่าน `.env` จริงหรือเปิด services |
| Restic backup/import/migration/restore | 6 กรณีผ่านด้วย Restic 0.18.1 ใน cached image, ไม่มี pull/install/build image |
| เครื่องมือสำรองเพิ่มเติม | 7 กรณีผ่าน: remote integrity/rehearsal, upload/kit consistency, repository/lock recovery, portable/wrong-key, unsafe links, rclone-local retention และ prepared rclone config |
| Browser | Built Settings/Setup ตรวจโหมดสว่าง/มืด ที่ขนาดปกติและ 390×844 ผ่าน synthetic loopback fixture |
| Whitespace/scope | `rtk git diff --check` ผ่าน; รักษางานเดิมที่ไม่เกี่ยวข้อง |

หลักฐาน JSON/raw output อยู่ที่ `output/gateway-destination-authority-20261129/` ของ workspace: `go-race.jsonl`, `go-race-summary.json`, `restic-archive-integration.log`, `restic-archive-summary.json`, `additional-tools-summary.json`, logs ของแต่ละชุด และ `compose-summary.json`

Go suite บน host มี opt-in tests 15 รายการที่ skip ตามสภาพแวดล้อม; 13 รายการในนั้นได้รันจริงแยกใน container และผ่านแล้ว ไม่ถือว่า skip เป็นผลผ่าน เหลือ 2 รายการที่ไม่ได้รัน:

- `TestRepositoryCancellationCleansRealNativeLock`: image ไม่มี executable `yes` สำหรับคง streaming input ของเทสต์นี้ ไม่ติดตั้งเครื่องมือเพิ่ม; cancellation ของ staged candidate และ restore failure/rollback มีเทสต์แยกที่ผ่านแล้ว
- `TestContainerBackupFixture`: เป็นตัวสร้าง/ตรวจ fixture แบบ opt-in ที่ต้องส่ง `GATEWAY_TEST_FIXTURE_DIRECTORY` ไม่ใช่กรณีทดสอบอัตโนมัติของการแก้ครั้งนี้; flow backup/export/import/restore จริงข้างต้นได้ตรวจแล้ว

Restic integration ทั้ง 6 กรณี: manual backup/download/fresh import พร้อม session, base/final migration และ fence, restore/retry, healthy-target rollback backup และ absent FCM, failed-build rollback, expired identity repair โดยไม่หมุน identity

Container ทดสอบใช้ `--read-only --network none --cap-drop ALL --security-opt no-new-privileges`, temporary `/tmp` และ mount เฉพาะ test binary จาก source ล่าสุดแบบ read-only ไม่ mount config/DB/keys จริง

Impeccable detector ไม่มี finding ใหม่จากการลบฟิลด์ มี advisory เดิมเรื่อง stylesheet `/admin/style.css` ที่ detector resolve ไม่ตรงกับ legacy server และสี fallback ของ skip link; browser render ใช้ stylesheet จริงและผ่านการตรวจ

## ข้อแก้จากการตรวจอิสระ

- เพิ่ม proof recheck ก่อนปล่อย opaque response: regression ที่แก้ proof/name ระหว่าง upstream response ให้ผล red → green
- Legacy map ที่ malformed ทำให้ทั้ง map ไม่ได้รับความเชื่อถือและพักรายการเดิม แทนติดค้าง startup recovery ที่ไม่มีช่องแก้ map แล้ว
- เพิ่ม metadata prerequisite สำหรับ archive เก่า: regression ไม่มี `start_date`/`expiry_date` ให้ผล red → green
- รักษา env-only recovery evidence และ precedence ของ persisted empty/nonempty config: regression/race ผ่าน

## ขอบเขตที่ยังไม่ได้ดำเนินการจริง

- รอบลงมือและตรวจนี้ไม่ deploy หรือ restart Gateway ที่ผู้ใช้ใช้งานอยู่ การ commit/push ภายหลังทำตามคำสั่งผู้ใช้แยกต่างหาก
- ไม่รัน schema/data migration กับฐานข้อมูลจริง ไม่เปลี่ยน live `.env`, tunnel, CA, API secrets หรือ identity
- ไม่แก้ ERP หรือ Mobile และไม่ทดสอบกับข้อมูลจริงของหน่วยงานในรอบนี้
- ไม่เชื่อม Google Drive จริง งานนี้ตรวจเฉพาะข้อมูลจำลองและเครื่องมือที่มีอยู่แล้ว

ค่า deprecated env passthrough ใน Compose ยังอยู่เพื่อให้การอัปเกรดเก่าอ่าน evidence ได้โดยอัตโนมัติ ไม่มีผลอนุญาตปลายทางหลังมี proof และไม่ปรากฏเป็นช่องตั้งค่าปกติ
