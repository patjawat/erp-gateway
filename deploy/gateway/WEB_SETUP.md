# ตั้งค่า Gateway ผ่านเว็บ

ใช้กับ image รุ่นใหม่ที่มี first-run setup เท่านั้น ไม่ใช้ image เก่า `0.1.0` แทน binary ที่ยังไม่ได้ build/publish รุ่นนี้

## เริ่มระบบใหม่

1. ถ้า clone จากซอร์ส ให้ใช้ root Compose ตาม [README](../../README.md) เพื่อ build image รวม frontend/backend หากรับ image จาก registry ให้ใช้รุ่นที่ build/test แล้วใน `GATEWAY_IMAGE`
2. ในโฟลเดอร์ที่มี `docker-compose.yml` รัน `docker compose up -d`
3. ใช้ `SETUP=true` ตามค่าเริ่มต้นของ root Compose เปิด `http://localhost:8080/setup/` หรือ `http://IP-เซิร์ฟเวอร์:8080/setup/` จาก LAN/VPN ไม่ต้องกรอก URL/CIDR/proxy ใน `.env` ก่อน
4. รัน `docker compose exec gateway /usr/local/bin/gateway setup-code` เพื่ออ่านรหัสอายุ 10 นาที ใช้ครั้งเดียว ไม่ใส่รหัสใน URL หรือ logs
5. ยืนยันรหัสในเว็บ ระบบจะเสนอ URL ที่ตรวจจากการเข้าครั้งนี้ให้ยืนยัน แล้วตั้งบัญชีผู้ดูแล ไม่ต้องกรอกปลายทาง Hospital API หรือเครือข่ายภายในที่อยู่หลัง reverse proxy ของหน่วยงานใน Setup
6. สร้าง Gateway key/CSR ผ่านเว็บ เปิดคู่มือลงนาม เลือกอายุใบ client แล้วคัดลอกคำสั่งไปใช้บน Mac คำสั่งใช้ CSR ที่แสดงในเว็บ สร้างโฟลเดอร์ผลลัพธ์ใหม่ และลงนามพร้อมรวม chain ให้ครบถึง CA นำไฟล์ chain จากพาธที่ Terminal แสดงกลับเข้าเว็บ โดยเว้นช่อง Private key เดิมว่าง Private key ไม่ออกจาก Gateway หรือดาวน์โหลดเฉพาะ CSR เพื่อส่งให้ผู้ดูแล CA ภายนอกลงนาม ดู [ขั้นตอนครบชุด](GATEWAY_CLIENT_CA.md)
7. หรือเลือกนำเข้า identity เดิม โดยกรอก client certificate chain และ private key เดิมเฉพาะครั้งย้ายระบบ ไม่สร้าง CA root ใน Gateway
8. ตรวจผลก่อนเปิดใช้งาน ใบผ่านการตรวจไม่ได้แปลว่าตรวจ end-to-end กับทุก Hospital แล้ว หลังเปิดใช้ให้เพิ่ม URL และ Gateway key ที่ทะเบียนหน่วยงาน กด **ทดสอบ** แล้วจึง **อนุมัติ** หน่วยงานนำร่อง โดยไม่ต้องใส่ URL ซ้ำใน Settings

บัญชีผู้ดูแลเก็บเป็น PBKDF2-HMAC-SHA256 verifier ที่สุ่ม salt และใช้ 600,000 iterations ไม่เก็บรหัสผ่านจริงใน config โหมดปกติรองรับ HTTP บน localhost/IP ภายใน หรือ HTTPS ที่เตรียมไว้ Cookie ใช้ Secure ตาม URL ที่บันทึก และยังคง HttpOnly/SameSite/CSRF

## ความหมายของ SETUP และนโยบายที่บันทึก

ไฟล์ [.env.example](../../.env.example) มี `SETUP=true` และ `GATEWAY_PORT=8080` สำหรับเลือกพอร์ตบนเซิร์ฟเวอร์ `SETUP=true` เปิดการติดตั้งครั้งแรก/recovery สำหรับผู้มีรหัสจากเซิร์ฟเวอร์ `SETUP=false` ปิดเฉพาะส่วนนี้และการออกรหัสในระบบที่ยังไม่พร้อม เมื่อระบบ active แล้ว Setup ปิดเสมอไม่ว่าค่าจะเป็นอะไร และ Admin/Mobile ยังทำงานตามคอนฟิกเดิม

ก่อนยืนยันรหัส URL จากคำขอเป็นเพียงค่าที่เสนอ หลังยืนยันแล้ว session จะผูกกับ origin ที่ตรวจสอบแล้ว คำขอเขียนต้องมาจาก origin เดิมพร้อม CSRF ระบบยอมรับ HTTP แบบ direct จาก peer ภายใน/loopback และ Host แบบ IP ภายในหรือ localhost เท่านั้น ไม่อนุมาน HTTPS/ตัวตนจาก forwarded headers ที่ยังไม่เชื่อถือ

เมื่อเปิดใช้งาน ระบบบันทึก `web_access` พร้อม URL ใน `runtime.json` จึงใช้ HTTP เดิมได้หลัง restart หรือเปลี่ยน `SETUP=false` โดยไม่ต้องคงตัวแปร LAN เดิม การอัปเกรด config เก่าที่สมบูรณ์จะบันทึก snapshot ของนโยบายที่ตรวจ/build ผ่านภายใต้ lock โดยเก็บ CIDR เดิมที่กำหนดไว้อย่างชัดเจน การเปลี่ยนเป็น true ไม่ลบ config/key/identity หรือรีเซ็ตบัญชี

HTTP ไม่เข้ารหัสระหว่างเครื่องกับ Gateway แต่การเชื่อมต่อ Gateway ไป API ยังคงใช้ HTTPS/mTLS ทุกกรณี ตัวเลือกขั้นสูงอยู่ใน [.env.advanced.example](../../.env.advanced.example) และการกู้คืน archive ยังต้องตรวจนโยบายของเครื่องปลายทาง

## Volumes และความปลอดภัย

- Root Compose ใช้ `gateway-workspace-data:/data` และ `gateway-workspace-config:/config`; ชุด legacy ใน deploy ใช้ชื่อ `gateway-data`/`gateway-config` เดิม รักษาชื่อและ project ของชุดที่ติดตั้งจริง
- Config volume เก็บ `runtime.json`, `encryption.key`, protected key/chain และไฟล์ setup code ที่เก็บเฉพาะ hash ไฟล์ secret สิทธิ์ `0600` และโฟลเดอร์ identity `0700`
- Backup `/data` แบบ consistent รวม DB/WAL ตาม SQLite และ backup `/config` อย่างปลอดภัยแยกจาก offline CA backup ห้ามแชร์ config volume/release bundle ที่มี secrets
- Restart และ update ใช้ encryption key เดิม ไม่สร้างใหม่เมื่อพบ DB/WAL/การตั้งค่าบางส่วน หาก key หาย/ผิดต้องกู้คืน key เดิมจาก backup ระบบจะไม่แก้ฐานข้อมูลเพื่อให้ผ่าน
- Runtime ที่ active จะปิด setup mutation routes และยกเลิก setup session ใช้ Admin ปกติสำหรับ CSR/import/ต่ออายุ
- Gateway ไม่มี Docker socket และไม่มี endpoint รัน shell/แก้ host firewall

## เข้าตั้งค่าผ่าน HTTPS proxy เดิม

ก่อนตั้งค่าครั้งแรกผ่านโดเมน public ระบุ `GATEWAY_SETUP_PUBLIC_URL=https://gateway.example.org` และ `GATEWAY_TRUSTED_PROXY_CIDRS` เป็น CIDR ของ proxy ที่ส่ง `X-Forwarded-Proto: https` จริง Proxy ต้องรักษา Host เดิม ห้ามใส่เครือข่ายทั้งหมดหรือเชื่อ header จาก public client โดยตรง

Root Compose bind ที่ `0.0.0.0:8080` เพื่อเริ่มตั้งค่าผ่าน LAN/VPN ได้ หากใช้ proxy บน host เดียวกันและต้องการ bind เฉพาะ loopback ให้ระบุ `GATEWAY_BIND_ADDRESS=127.0.0.1` เป็น override พอร์ตที่ Docker เปิดกับสิทธิ์เข้า Setup เป็นคนละชั้น ระบบยังตรวจ Host/Origin/peer และรหัส Setup

`GATEWAY_SETUP_LOCAL_PROXY_CIDRS` เป็นตัวเลือกเข้ากันได้กับ bootstrap แบบเดิมสำหรับ Docker bridge ที่ส่งต่อ host loopback ไม่ต้องตั้งในการติดตั้งปกติ ค่านี้ไม่ใช่ trusted HTTPS proxy และไม่แทนรหัส Setup เมื่อรัน binary โดยไม่มีตัวแปร SETUP โค้ดจะรักษาพฤติกรรม bootstrap แบบเดิม

## ย้ายระบบเดิม

ห้ามลบหรือเปลี่ยน Compose project/volume เพื่อให้ setup ผ่าน สำรอง DB และ encryption key ก่อน แล้วรักษา `erp-mobile-gateway_gateway-data` เดิม

- ถ้าจะรัน legacy env เดิมชั่วคราว ใช้ `docker compose -f docker-compose.yml -f docker-compose.legacy-tls.yml up -d` พร้อม env encryption key/admin password/cert host paths เดิม
- หากมี `runtime.json` แล้ว persisted config มีลำดับก่อน legacy env และไฟล์ต้องครบ หากอ่านไม่ได้เข้าสู่ recovery ไม่ fallback ไปสร้าง config/key ใหม่
- ระบบเดิมที่ยังไม่มี persisted config สามารถเริ่ม recovery โดยไม่ส่ง legacy env แล้วนำ encryption key เดิม + identity เดิมกลับเข้าทาง local setup ข้อมูล DB ต้องอยู่ volume เดิมเท่านั้น ไม่ upload ERP `.env` หรือ arbitrary host paths
- การตรวจ key เดิมเปิด SQLite แบบ read-only และตรวจ AES-GCM sentinel ก่อนเปิด operational store หรือ migration หากไม่มี sentinel ต้อง restore backup/ตรวจข้อมูล ไม่ initialize ทับ

## ใบรับรองและ issuer

ใบ Gateway เป็น client identity สำหรับ mTLS ไม่ใช่ HTTPS ของโดเมน และไม่ใช่ Hospital server identity การสร้าง CSR ไม่ออกใบ self-signed ให้ใช้งาน production และไม่ย้าย offline root CA key มาไว้ในเว็บ

CA เดิมแบบ `pathlen:0` ยังต้องเซ็น leaf จาก authority เดิม บริการ delegated issuer/automatic renewal ยังต้องตั้ง authority ที่ถูกต้องก่อน จึงยังไม่อ้างว่าเปิด container แล้วออกใบที่ลูกค้าเดิมเชื่อถือได้เอง

การนำเข้า chain ใหม่ stage ไฟล์ใน generation ใหม่ ตรวจ key/chain/clientAuth/เวลา สร้าง runtime candidate แล้วสลับ config/handler เมื่อสำเร็จเท่านั้น คำขอเดิมจะ drain ก่อนปิด runtime เก่า ถ้า validate/build/persist ล้มเหลวใบและ config ปัจจุบันยังใช้งานต่อได้

## เปลี่ยนค่าผ่านเว็บหลังติดตั้ง

หน้า Settings แก้ได้เฉพาะ Gateway URL ที่นโยบายอนุญาตและ trusted proxy CIDRs โดยใช้ authenticated Admin + CSRF การบันทึก validate และสร้าง runtime candidate ก่อนสลับอย่าง atomic ไม่เปลี่ยน admin verifier, encryption key, private key หรือ certificate identity หลังบันทึกต้องเข้าสู่ระบบใหม่เพราะ session ผู้ดูแลของ runtime เดิมสิ้นสุด

ตั้ง URL และ Gateway key ของ Hospital API ที่ทะเบียนหน่วยงานครั้งเดียว แล้วใช้ **ทดสอบ → อนุมัติ** เดิม ผลทดสอบต้องสำเร็จภายใน 5 นาทีและตรงกับข้อมูลปัจจุบัน การเปลี่ยน URL หรือ Gateway key จะยกเลิกผลทดสอบ/อนุมัติและ Mobile sessions เดิม จึงต้องทดสอบก่อนอนุมัติใหม่ `approved_upstreams` ใน config/environment รุ่นเก่าเป็นข้อมูลเพื่อความเข้ากันได้ตอนอัปเกรดเท่านั้น ไม่เป็นรายการอนุญาตคู่ขนานและไม่ใช้เปลี่ยนสิทธิ์ปลายทางที่ยืนยันจากทะเบียนแล้ว

หน้า Setup และ Settings ไม่แสดงช่องเครือข่ายภายในของปลายทาง การเชื่อมต่อผ่านโดเมน public/reverse proxy ไม่ต้องระบุ IP ภายในของ ERP นโยบาย private destination ที่บันทึกไว้จะยังคงเดิมเมื่อบันทึก Settings หรือกู้คืนผ่าน Setup โดยไม่ส่งค่านี้ การติดตั้งแบบเดิมที่จำเป็นต้องเชื่อม private IP โดยตรงยังใช้ `GATEWAY_PRIVATE_UPSTREAM_CIDRS` เดิมได้เมื่อยังไม่มี persisted config; ค่าใน persisted config มีลำดับก่อน environment และยังตรวจ IP ที่ Gateway เชื่อมต่อจริงเพื่อป้องกัน SSRF

Trusted proxy ต้องเป็น CIDR แบบ canonical ที่แคบพอ: IPv4 `/16` ขึ้นไป หรือ IPv6 `/48` ขึ้นไป (ยกเว้น loopback ที่ระบุชัดเจน) แนะนำ `/32` หรือ `/128` ของ proxy จริง ไม่ใช้ `0.0.0.0/0` หรือเครือข่าย public กว้าง การตั้งค่านี้แยกจาก Docker ingress allowance ของหน้า setup

หาก config/key ถูกแก้จากภายนอกระหว่าง runtime ทำงาน เว็บจะไม่เขียนทับเงียบ ๆ ต้องตรวจและ restart อย่างปลอดภัยก่อน ระบบ legacy ที่ยังใช้ env อย่างเดียวต้องนำเข้าระบบถาวรก่อนจึงจะแก้และ export ผ่านเว็บได้

## รหัสผ่านผู้ดูแลและกรณีลืมรหัสผ่าน

รหัสผ่าน Admin สำหรับเข้าเว็บ Gateway เป็นคนละค่ากับ setup code และรหัสผ่าน CA บน Mac รหัสผ่าน Admin ไม่กำหนดจำนวนตัวอักษรขั้นต่ำ เช่น รหัสหนึ่งตัวอักษรใช้ได้ แต่ต้องไม่เป็นค่าว่าง ทั้งหน้า Setup คำสั่ง `setup-password` และโหมด legacy ใช้เกณฑ์เดียวกัน ไฟล์ [.env.example](../../.env.example) แสดง `GATEWAY_ADMIN_PASSWORD=` ว่างไว้เพื่ออธิบายตัวเลือกของโหมดเดิม การติดตั้งปกติให้ตั้งรหัสในหน้า Setup

| วิธีติดตั้ง | รหัสผ่านที่ระบบใช้ | ผลของ `GATEWAY_ADMIN_PASSWORD` ใน `.env` |
|---|---|---|
| ตั้งค่าและเปิดใช้งานผ่านเว็บแล้ว | Password verifier ใน `runtime.json` ของ config volume | ไม่เปลี่ยนรหัสผ่านที่บันทึกแล้ว |
| Legacy ที่ตั้งค่าผ่าน environment และยังไม่มี `runtime.json` | `GATEWAY_ADMIN_PASSWORD` ที่ส่งให้ container | ใช้ตั้งรหัสผ่านของโหมด legacy |

### ลืมรหัสผ่านของบัญชีที่ตั้งค่าผ่านเว็บ

เปิด Terminal บนเครื่องที่รัน Gateway หรือ SSH เข้าเครื่องนั้น แล้วใช้ Compose project, ไฟล์และ overlays ชุดที่ใช้งานจริง ตัวอย่างเมื่อใช้ root Compose:

```sh
docker compose exec gateway /usr/local/bin/gateway setup-password
```

ใช้คำสั่ง Docker โดยตรงใน Terminal แบบโต้ตอบ ไม่ใช้ `-T`, pipe หรือตัวกรอง stdin/output เช่น `rtk proxy` เพราะตัวกลางอาจทำให้ Terminal ฝั่งเครื่องผู้ดูแลแสดงสิ่งที่พิมพ์ แม้ตัวโปรแกรมใน container จะปิด echo แล้ว

1. ใส่รหัสผ่านใหม่ที่ต้องการและยืนยันอีกครั้ง โดยต้องไม่เป็นค่าว่าง Terminal จะไม่แสดงรหัสผ่านที่พิมพ์ ไม่ต้องใส่รหัสเดิม และไม่ส่งรหัสผ่านเป็น argument หรือ environment
2. เมื่อสำเร็จ คำสั่งจะแสดงชื่อผู้ใช้เดิม ใช้ชื่อนั้นกับรหัสผ่านใหม่เข้าสู่หน้า Admin
3. ไม่ต้อง restart หรือเปลี่ยน `SETUP` เพื่อให้รหัสใหม่มีผล คำสั่งใช้ได้แม้ `SETUP=false` หากยืนยันรหัสไม่ตรงกันหรือยกเลิกก่อนบันทึก รหัสเดิมยังอยู่

คำสั่งนี้เปลี่ยนเฉพาะตัวตรวจรหัสผ่านของบัญชีผู้ดูแล ไม่เปลี่ยนชื่อผู้ใช้ ฐานข้อมูล ข้อมูลหน่วยงาน encryption key ใบรับรอง/private key หรือค่าปลายทาง API Session ผู้ดูแลเดิมจะสิ้นสุด ส่วน session ของ Mobile อยู่ในฐานข้อมูลเดิมและใช้งานต่อได้ คำขอที่กำลังทำงานจะถูกปล่อยให้จบระหว่างสลับ runtime

สิทธิ์กู้บัญชีนี้จำกัดอยู่กับผู้ที่เข้าถึง Terminal/Docker ของเครื่อง Gateway โดยใช้ Unix socket ภายในที่จำกัดสิทธิ์ไฟล์ ไม่มีหน้าเว็บหรือ public HTTP endpoint สำหรับข้ามรหัสผ่าน ไม่ต้องเปิดพอร์ตเพิ่ม

หากคำสั่งแจ้งว่าไม่รองรับ `setup-password` ให้ดึงโค้ดและอัปเดต image ก่อน โดยคง project/volumes เดิม เช่นจาก root repository:

```sh
git pull --ff-only
docker compose up -d --build gateway
```

การอัปเดต image ครั้งแรกอาจมีช่วงสลับ container ตามวิธี deploy เดิม ส่วนการรัน `setup-password` หลังอัปเดตไม่ต้อง restart หากเชื่อมต่อช่องทางภายในไม่ได้ ให้ตรวจว่า Gateway กำลังรันและใช้ image รุ่นที่รองรับ รวมถึง `GATEWAY_CONFIG_DIR` ตรงกับชุดที่ใช้งานจริง ไม่สร้าง volume ใหม่เพื่อกู้รหัสผ่าน

หากคำสั่งแจ้งเตือนว่าระบบจัดเก็บยังไม่ยืนยันการบันทึกถาวร รหัสใหม่มีผลแล้ว ให้ใช้รหัสใหม่และตรวจระบบจัดเก็บ/สำรอง config หากแจ้งว่ายืนยันผลการเปลี่ยนรหัสไม่ได้หลังส่งคำสั่ง ให้ลองเข้าสู่ระบบด้วยรหัสใหม่ก่อน เพราะคำสั่งอาจบันทึกสำเร็จแล้ว

- เก็บ data/config volumes, `runtime.json`, encryption key และใบรับรอง/private key เดิมไว้ ไม่ลบ volume หรือไฟล์ตั้งค่าเพื่อเปิด Setup ใหม่
- เปลี่ยน `GATEWAY_ADMIN_PASSWORD` ใน `.env` ไม่มีผลกับ password verifier ที่บันทึกแล้ว
- เปลี่ยน `SETUP=true` ไม่เปิด Setup ทับระบบ active และ `setup-code` ไม่ใช่รหัสผ่าน Admin; คำสั่งนี้จะปฏิเสธระบบที่ตั้งค่าเสร็จแล้ว
- ไฟล์ recovery เก็บ password verifier เดิมไว้ การ restore จึงใช้รหัสผ่านที่ตรงกับ backup นั้น ไม่ได้ตั้งรหัสผ่านใหม่ หากยังจำรหัสผ่านใน backup ได้ ต้องกู้คืนตามข้อกำหนด config/key/database ในหัวข้อถัดไป

ระหว่างที่ยังเข้า Admin ได้ ให้เก็บรหัสผ่านใน password manager และสำรอง config/ฐานข้อมูลตามคู่มือ การสำรองข้อมูลช่วยกู้ระบบ แต่ไม่แสดงหรือถอดรหัสผ่าน Admin กลับมาเป็นข้อความ

### เปลี่ยนหรือตั้งรหัสใหม่ในโหมด legacy

ใช้ขั้นตอนนี้เฉพาะระบบที่ยังอาศัย environment และยังไม่มี `runtime.json` การมีตัวแปรนี้ใน `.env` อย่างเดียวไม่ได้หมายความว่าระบบยังเป็น legacy

1. แก้ `GATEWAY_ADMIN_PASSWORD` ใน `.env` บนเครื่อง Gateway เป็นรหัสผ่านใหม่ที่ต้องการ โดยต้องไม่เป็นค่าว่าง ชื่อผู้ใช้ใช้ `GATEWAY_ADMIN_USERNAME` เดิม (ค่าเริ่มต้น `admin`)
2. ใช้ Compose project, ไฟล์/overlays, volumes, encryption key และ certificate mounts ชุดเดิมทั้งหมด แล้ว recreate service เพื่อรับ environment ใหม่ ตัวอย่างเมื่อใช้ root Compose:

   ```sh
   docker compose up -d --no-build --pull never gateway
   ```

   หากใช้ไฟล์/overlays หรือ `-p` เฉพาะ ให้ใส่ตัวเลือกเดิมให้ครบ คำสั่ง `docker compose restart` อย่างเดียวไม่โหลดค่า `.env` ใหม่

3. เข้าสู่ระบบด้วยชื่อผู้ใช้เดิมและรหัสผ่านใหม่ การเปลี่ยนเฉพาะรหัสผ่านและ recreate โดยใช้ volumes เดิมจะเก็บข้อมูลหน่วยงาน การตั้งค่า และใบรับรองเดิมไว้ ไม่ต้องสร้าง CA หรือ encryption key ใหม่

## ไฟล์กู้คืนที่เข้ารหัส

ผู้ดูแล export จากเว็บโดยตั้ง passphrase แยกยาวอย่างน้อย 16 bytes ไม่ใช้ password ผู้ดูแลเป็นค่าปริยาย ไฟล์ schema `erp-gateway-recovery.v1` ใช้ AES-256-GCM พร้อม PBKDF2-HMAC-SHA256 600,000 iterations, salt/nonce สุ่มทุกครั้ง และ authentication tag ครอบคลุมข้อมูล ไฟล์ประกอบด้วย config, admin verifier, encryption key และ Gateway private identity/certificate ที่ใช้อยู่ภายใน ciphertext ไม่เก็บ passphrase และไม่รวม offline root CA key หรือฐานข้อมูล

ต้องสำรอง DB/WAL แบบ consistent แยกต่างหากและเก็บ passphrase แยกจาก archive การมีไฟล์กู้คืน config ไม่แทน database backup

กู้คืนด้วย binary ของ Gateway บนเครื่องผู้ดูแลหรือ container ที่ mount archive แบบ read-only:

```sh
gateway restore-config /backup/gateway-recovery.json /config/restored < /private/recovery-passphrase.txt
```

passphrase อ่านจาก standard input บรรทัดแรก ไม่ใส่ใน arguments หรือ environment และไฟล์ passphrase ถ้าใช้ต้องป้องกันด้วยสิทธิ์ `0600` เช่นเดียวกับ archive ปลายทางต้องเป็น directory ใหม่ที่ยังไม่มีอยู่ใต้ parent ที่ผู้ดูแลเตรียมไว้ ระบบตรวจ passphrase/format/settings/key match/chain ก่อนเขียน ไม่เขียนทับ directory เดิม สร้าง directory `0700` และ fixed filenames `0600` โดยไม่ใช้ paths จาก archive

หลัง restore ให้กำหนด `GATEWAY_CONFIG_DIR` ไปยัง directory ที่กู้คืน เช่นใส่ `GATEWAY_CONFIG_DIR=/config/restored` ใน `.env` ของ Compose และใช้ mount `/config` เดิมตามขั้นตอนกู้คืน ต้องใช้ path ภายใน container เดิมที่กำหนดตอน restore เพราะไฟล์ตั้งค่าจะอ้าง identity ภายใต้ directory นี้ นำ consistent DB backup ที่คู่กันกลับมายัง data volume ก่อนเริ่ม Runtime จะตรวจ encryption sentinel แบบ read-only ก่อนเปิด DB ถ้า key/DB ไม่ตรงหรือใบรับรองหมดอายุให้กู้คืนชุดที่ถูกต้อง/ต่ออายุจาก authority เดิม ไม่สร้าง key หรือ trust ใหม่เพื่อให้ผ่าน
