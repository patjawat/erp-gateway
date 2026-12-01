# ตั้งค่า ERP API ให้ Gateway เชื่อมต่อ

ใช้กับเส้นทาง **Gateway → HTTPS/mTLS → Nginx → ERP** โดย ERP ต้องมีโมดูล API ใหม่แล้ว

ใน Gateway เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API** ดูคำอธิบายทั้ง 7 ค่าและคัดลอก SPKI จากใบรับรอง Gateway ที่เปิดใช้อยู่ได้โดยตรง หากใช้ host Nginx เดิม ให้กรอกโดเมนและ **พอร์ต ERP ภายใน** แล้วคัดลอก config ตัวอย่างนี้ใช้ `demo.hospital-erp.org` กับพอร์ต `11447` ส่วน HTTPS ภายนอกใช้พอร์ต `443`

เลือกใช้ ingress เดิมเพียงวิธีเดียว: หากใช้บริการ `api-nginx` ที่จัดให้ใน `erp-production` ให้ใช้ `.env` และ template ของ Compose ชุดนั้น ไม่ต้องสร้างไฟล์ proxy-secret หรือคัดลอก config host Nginx ซ้ำ หากไม่ได้ใช้ Mobile API ไม่ต้องเพิ่ม secrets/CA/บริการเหล่านี้เพื่อเปิดเว็บ ERP ตามปกติ

## 1. เตรียมค่าใน ERP

ตั้งค่าใน `.env` ของชุดติดตั้ง ERP ที่อยู่ข้าง `docker-compose.yml` ให้ PHP ได้รับค่าจริง ไม่ใช่ `.env` ของ Gateway และไม่ใช่ `.env.example` ของซอร์สโมดูล API ตารางนี้บอกว่าค่าใดต้องตรงกัน:

| ค่า | ใส่อะไร |
|---|---|
| `ERP_API_HOSPITAL_CODE` | รหัสหน่วยงาน 5 หลักตรงกับ Gateway |
| `ERP_API_GATEWAY_KEY` | กุญแจหน่วยงานเดียวกับใน Gateway |
| `ERP_API_TOKEN_SECRET` | กุญแจลงนาม token ใช้เฉพาะ ERP แยกจากกุญแจอื่น |
| `ERP_API_GATEWAY_CLIENT_CA_FILE` | พาธ CA **ภายใน ERP container** ที่ PHP อ่านได้ |
| `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` | กด **คัดลอก SPKI** ในคู่มือบน Gateway ได้เลย เป็นค่าจากใบรับรองที่เปิดใช้อยู่ |
| `ERP_API_TRUSTED_PROXY_CIDRS` | คู่มือตรวจ IP ของ Nginx จาก ERP ผ่านเส้นทางจริง แล้วเติม `/32` หรือ `/128` ในข้อความตั้งค่าให้ |
| `ERP_API_PROXY_SECRET` | ค่าเดียวกันระหว่าง Nginx กับ ERP: profile `api` ใช้ `.env` เดียว; host Nginx ใช้ include ที่มีค่าตรงกัน |

### สร้าง secrets อย่างไร

หากมีค่าที่ใช้งานอยู่แล้ว ให้รักษาค่าเดิมข้ามการ restart/อัปเดต ไม่ต้องสุ่มใหม่ สำหรับการติดตั้งใหม่ให้สร้าง **3 ค่าคนละชุด**: `ERP_API_GATEWAY_KEY`, `ERP_API_TOKEN_SECRET` และ `ERP_API_PROXY_SECRET`

เปิด Terminal บน Mac หรือเซิร์ฟเวอร์ แล้วรันคำสั่งนี้แยกครั้งสำหรับแต่ละค่า:

```sh
openssl rand -hex 32
```

แต่ละครั้งสุ่มข้อมูล **32 ไบต์** และแสดงผลเป็น **ข้อความ hex 64 ตัวอักษร** คัดลอกผลลัพธ์ครบทั้ง 64 ตัวไปวางหลัง `=` ของตัวแปรที่กำลังตั้ง ไม่ใช้ผลลัพธ์เดียวกันทั้งสามตัว และไม่ใส่ข้อความตัวอย่างแทน secret จริง เก็บ `.env` และไฟล์ secret ไว้นอก Git

สำหรับ host Nginx ที่ยังไม่มี proxy secret ใช้ตัวช่วยในข้อ 2 สร้างค่านั้นและไฟล์คู่ให้ได้เลย ไม่ต้องสุ่ม proxy secret ซ้ำอีกครั้ง

### `ERP_API_HOSPITAL_CODE` — รหัสหน่วยงาน

ใช้รหัสหน่วยงานจริง 5 หลักที่ตรงกับฐาน ERP และทะเบียนหน่วยงานใน Gateway ตัวอย่าง `12345` ใช้แสดงรูปแบบเท่านั้น ต้องแทนด้วยรหัสจริงและรักษาเลขศูนย์นำหน้า ไม่ใช่ชื่อหน่วยงานหรือชื่อบัญชีผู้ใช้

### `ERP_API_GATEWAY_KEY` — กุญแจระหว่าง Gateway กับ ERP

ใช้ยืนยันคำขอจาก Gateway ถึง ERP ของหน่วยงานนี้ หากยังไม่มี ให้สร้างด้วยคำสั่งด้านบน แล้วใส่ผลลัพธ์เดียวกันในสองที่:

- หลัง `ERP_API_GATEWAY_KEY=` ใน `.env` ของ ERP
- ช่องกุญแจของหน่วยงานในหน้า **หน่วยงาน → เพิ่มหรือแก้ไข** บน Gateway

กุญแจนี้ไม่ใช่รหัสผ่านผู้ใช้ หากมีค่าเดิมให้ใช้ต่อ ช่องแก้ไขใน Gateway ไม่แสดงกุญแจที่บันทึกไว้ การเปลี่ยนต้องทำทั้งสองฝั่งและทดสอบ/อนุมัติใหม่

### `ERP_API_TOKEN_SECRET` — กุญแจลงนาม token ของ ERP

ผู้ดูแล ERP สร้างเองด้วย `openssl rand -hex 32` อีกครั้งเพื่อให้ได้ค่าคนละชุดกับกุญแจอื่น ไม่ต้องขอจาก Gateway คัดลอกผลลัพธ์ครบ 64 ตัวไว้หลัง `ERP_API_TOKEN_SECRET=` ใน `.env` ของ ERP เท่านั้น **ไม่ต้องกรอกค่านี้ใน Gateway**

ERP ใช้ค่านี้ลงนามและตรวจ token ของผู้ใช้ API ต้องมีอย่างน้อย 32 ไบต์และแยกจากกุญแจอื่น เก็บค่าเดิมข้ามการ restart/อัปเดต การเปลี่ยนค่านี้ทำให้ token เดิมตรวจไม่ผ่านและผู้ใช้ Mobile ต้องเข้าสู่ระบบใหม่ ไม่ใช่การเปลี่ยนรหัสผ่านผู้ใช้ ERP

### `ERP_API_GATEWAY_CLIENT_CA_FILE` — ไฟล์ CA สาธารณะ

ขอไฟล์ `gateway-client-ca.crt.pem` จากผู้ดูแลที่ลงนาม client certificate ของ Gateway หากใช้คู่มือ CA เดิม ไฟล์อยู่ใต้ `~/.hospital-erp-pki/central-gateway-client-ca/` บน Mac ผู้ลงนาม ตัวสร้างสคริปต์ในคู่มือบน Gateway ใช้ public CA จาก chain ที่เปิดใช้อยู่ได้เมื่อระบบตรวจสอบ chain สำเร็จ หากติดตั้งเดิมมีเฉพาะใบ client ให้ใช้ CA เดิมจากผู้ลงนามและนำเข้า chain ที่ครบก่อนสร้างสคริปต์

วางไฟล์ให้ทั้ง Nginx และ ERP อ่านได้ ค่านี้เป็น **พาธภายใน ERP container ที่ PHP อ่านได้** เช่น `/etc/erp-api/ca/gateway-client-ca.crt.pem` สำหรับ mount ของ `erp-production` ส่วนพาธ CA ในตัวสร้าง config บน Gateway เป็นพาธที่ **Nginx** เห็น ทั้งสองอาจต่างกันแม้ใช้ไฟล์เดียวกัน การตั้งพาธอย่างเดียวไม่ได้ mount ไฟล์เข้า container

ใช้เฉพาะ public CA ที่ลงนามใบ client ของ Gateway ไม่ใช่ CA ของใบ HTTPS เว็บไซต์ ไม่ต้องนำ private key ของ Gateway หรือ CA มาวางที่ ERP

### `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` — ลายนิ้วมือ public key ปัจจุบัน

ใน **ตั้งค่า → คู่มือตั้งค่า ERP API** ระบบอ่านใบรับรอง Gateway ที่เปิดใช้อยู่ผ่าน API เดิมแล้วแสดงค่าให้ กด **คัดลอก SPKI** และวางหลัง `ERP_API_GATEWAY_CLIENT_SPKI_SHA256=` ใน ERP ได้เลย คัดลอกเฉพาะ hex 64 ตัว ไม่มี `SHA256=` หรือชื่อ environment variable ติดมาด้วย หากโหลดไม่ได้ปุ่มคัดลอกจะใช้ไม่ได้ ให้ตรวจข้อความและกด **โหลดลายนิ้วมือใหม่**

ค่านี้ตรงกับ **ลายนิ้วมือกุญแจ** ใต้ **ใบรับรอง Gateway** ในหน้า **ใบรับรอง** เป็น SHA-256 ของ public-key SPKI ไม่ใช่ fingerprint ของ certificate ทั้งใบ และไม่ใช่ของ CSR ที่ยังรอลงนาม หากเปลี่ยนกุญแจ Gateway ให้โหลดใหม่และปรับ pin ที่ ERP ทุกหน่วยงานที่เชื่อถือกุญแจนั้น การต่ออายุใบที่ใช้กุญแจเดิมให้ตรวจค่าจริงก่อนเปลี่ยน ไม่ต้องสุ่ม pin เอง

### `ERP_API_TRUSTED_PROXY_CIDRS` — Nginx ที่ ERP เชื่อถือ

เส้นทางคือ `Gateway → Nginx → ERP` โดย Nginx ตรวจ mTLS แล้วส่งผลให้ ERP ผ่าน headers ค่านี้บอกว่า ERP ยอมรับผลตรวจจาก **socket peer ของ Nginx ใด** โดยตรวจร่วมกับ proxy secret เพื่อป้องกันการเข้า ERP โดยตรงแล้วปลอม headers จึงยังจำเป็นกับโครงสร้างนี้ **คนละหน้าที่กับช่อง CIDR ปลายทางที่นำออกจาก Gateway** และตั้งเฉพาะใน ERP ไม่ต้องกรอกซ้ำใน Gateway

**ไม่ต้องเดาหรือกรอก IP เองในคู่มือ:** เมื่อใส่รหัสหน่วยงาน 5 หลักและโดเมนตรงกับทะเบียน ระบบจะส่งคำขอผ่าน Gateway/Nginx ไปยัง ERP โดยอัตโนมัติ แล้วแสดง IP ที่ ERP เห็นและเติมบรรทัดตั้งค่าในส่วน `.env` ให้ หากเส้นทางยังไม่พร้อม ยังสร้างสคริปต์เตรียมไฟล์ได้ก่อน เมื่อโหลดค่าระบุตัวตน/CA/proxy secret และ config Nginx แล้ว กด **ตรวจหา IP อีกครั้ง**

ต้องใช้ ERP image ที่มี endpoint ใหม่ `POST /api/proxy-peer` ด้วย การตรวจใช้ Gateway key, proxy secret, client CA, clientAuth, อายุ และ SPKI เดิม พร้อม nonce/HMAC ผูกผลกับคำขอและหน่วยงาน **ยกเว้นเงื่อนไข CIDR เฉพาะ diagnostic อ่านอย่างเดียวนี้** เพื่อแก้การตั้งค่าครั้งแรก ไม่เปิด status/login/business ก่อนกำหนด CIDR ไม่มีการเรียนรู้ IP แรกแล้วเชื่อถือถาวรหรือเขียน config ให้ ERP อัตโนมัติ

หากยังตรวจไม่สำเร็จ ข้อความ `.env` จะ **ไม่ใส่บรรทัด CIDR** เพื่อรักษาค่าที่ใช้งานอยู่ ไม่เติม `/0`, ค่าเดา หรือค่าว่างทับไฟล์เดิม เมื่อได้ผลตรวจ ให้นำบรรทัดที่เติมแล้วไปใช้ใน `.env` เดิมและ recreate ERP ตามวิธีเดิม จากนั้นทดสอบ/อนุมัติการเชื่อมต่อปกติ ผล diagnostic ไม่เปลี่ยนสถานะออนไลน์หรือการอนุมัติแทนขั้นตอนนั้น

สำหรับการตรวจด้วยตนเองหรือ ERP รุ่นก่อน ดู access log ฝั่ง ERP หรือ `REMOTE_ADDR` ของคำขอที่ผ่าน Nginx จริง หากยืนยันว่า peer เป็น `172.18.0.1` จึงตั้ง `172.18.0.1/32` ตัวอย่างนี้ไม่ใช่ค่าเริ่มต้นสำหรับทุกเครื่อง แม้ Nginx อยู่บน host เดียวกัน Docker NAT ก็อาจทำให้ PHP เห็น bridge gateway แทน `127.0.0.1`

ใช้ IP ที่คงที่พร้อม `/32` สำหรับ IPv4 หรือ `/128` สำหรับ IPv6 หรือ subnet เฉพาะ Docker network ที่ควบคุมและเชื่อถือทุก workload ตรวจ subnet ของ network ที่ใช้อยู่ด้วย:

```sh
rtk docker network inspect <ชื่อ-network> --format '{{range .IPAM.Config}}{{.Subnet}}{{println}}{{end}}'
```

ผล inspect ช่วยระบุ network แต่ไม่แทนการตรวจ socket peer หลัง NAT ไม่ใช้ `X-Forwarded-For`, IP ของ Mobile, IP ของ Gateway กลาง หรือ `/0` หากเปลี่ยน network/proxy ต้องตรวจค่านี้ใหม่

### `ERP_API_PROXY_SECRET` — กุญแจ Nginx → ERP

ใช้ป้องกันการปลอม headers ผลตรวจใบรับรอง แยกจากอีกสอง secrets และแยกต่อ ERP แต่ละชุด:

- **ใช้ `erp-production --profile api`:** ใส่ผลสุ่มใหม่หลัง `ERP_API_PROXY_SECRET=` ใน `.env` เดิม Nginx template รับค่านี้ไปสร้าง header ให้ ไม่ต้องสร้าง `proxy-secret.conf` หรือแหล่งตั้งค่าเพิ่ม
- **ใช้ host Nginx เดิม:** ค่าใน ERP ต้องตรงกับ `X-ERP-Proxy-Secret` ในไฟล์ `proxy-secret.conf` ที่ Nginx include ใช้ตัวช่วยในข้อ 2 หากยังไม่มี หาก deployment โหลด `proxy.env` อยู่แล้ว ให้ใช้แหล่งเดิม ไม่ตั้งค่าซ้ำขัดกัน

### โหลดค่าที่เปลี่ยนให้โปรแกรมใช้งาน

หลังแก้ environment หรือ mount ต้อง recreate ERP ด้วยคำสั่งและ Compose project เดิม เช่น `docker compose up -d` หรือ `docker compose --profile api up -d` สำหรับบริการ API ที่จัดให้ใน `erp-production` การ `restart` อย่างเดียวไม่โหลด environment ใหม่ ไม่ต้องเพิ่ม flag ยืนยันความพร้อมอีกตัว

## 2. วาง CA และเตรียม proxy secret สำหรับ ingress ที่เลือก

**CA ใช้ร่วมกันได้** เมื่อใช้ Gateway ที่มีใบ client ลงนามด้วย CA เดียวกัน วางเฉพาะ `gateway-client-ca.crt.pem` ให้ทั้ง Nginx และ ERP อ่านได้ หากเป็น container ให้ mount แบบอ่านอย่างเดียว และตั้งพาธตามที่แต่ละ container มองเห็น

**ถ้าใช้ `erp-production --profile api`:** วาง public CA ที่ `secrets/api/ca/gateway-client-ca.crt.pem` และใบ HTTPS/key ที่ `secrets/api/tls/fullchain.pem`, `secrets/api/tls/privkey.pem` ตาม mount เดิม ใส่ proxy secret ใน `.env` แห่งเดียวตามข้อ 1 แล้วใช้ template เดิม ไม่ต้องทำขั้นตอน host Nginx ต่อไปนี้

### วิธีที่ 1: สร้าง private เองทีละไฟล์

ในหน้า Gateway เลือก **สร้างเองทีละไฟล์** คู่มือใช้พาธและเครื่องเป้าหมายที่เลือกไว้ และเปิดอ่านได้โดยไม่ต้องรอ CA, SPKI, รหัสหน่วยงาน หรือ IP ตัวอย่างนี้ใช้ host Nginx กับ ERP ที่ `/home/cpherp/web-server/source/dansai` ทำบนเซิร์ฟเวอร์ที่ติดตั้งจริง ไม่ต้องมีซอร์ส ERP หรือ PHP CLI

ใช้สำหรับสร้างครั้งแรก หากมีโฟลเดอร์หรือไฟล์เดิมอยู่แล้ว ให้หยุดตรวจและใช้ค่าเดิมต่อ ไม่ลบหรือสุ่ม secret ใหม่เพื่อให้คำสั่งผ่าน หาก `.env` เดิมมี `ERP_API_PROXY_SECRET` อยู่แล้ว ให้ใช้ค่านั้นใน Nginx และข้ามการสร้าง `proxy.env`/เพิ่ม `env_file` ซ้ำ

1. **สร้างโฟลเดอร์ private** ใต้โฟลเดอร์หน่วยงานที่มีอยู่แล้ว:

   ```sh
   umask 077
   mkdir -m 700 /home/cpherp/web-server/source/dansai/private
   ```

   ต้องได้ directory สิทธิ์ `700` คำสั่งไม่ใช้ `-p` เพื่อให้หยุดเมื่อมีปลายทางเดิม ตรวจว่าพาธจริงไม่ผ่าน symlink และใช้บัญชีที่มีสิทธิ์จัดการไฟล์ชุดติดตั้งนี้

2. **เตรียม proxy secret หนึ่งค่า** ใช้ค่าเดิมจาก `.env`, `proxy.env` หรือแหล่งเก็บของผู้ดูแล หากเป็นชุดใหม่ที่ยังไม่มีค่า ให้รันบนเซิร์ฟเวอร์เพียงครั้งเดียว:

   ```sh
   openssl rand -hex 32
   ```

   เก็บผล 64 ตัวไว้ในแหล่งเก็บ secrets ของผู้ดูแล ใช้ค่าเดียวกันกับไฟล์ทั้งสองด้าน ไม่สุ่มใหม่ตอนสร้างไฟล์ถัดไป และไม่วาง secret ในหน้า Gateway, Git หรือแชต

3. **สร้าง proxy.env สำหรับ ERP** คำสั่งเตรียมไฟล์ใหม่เป็น `600` แล้วเปิดใน `nano` โดยไม่ทับไฟล์ที่มีอยู่:

   ```sh
   (umask 077; set -C; command -v nano >/dev/null &&
     [ ! -L /home/cpherp/web-server/source/dansai/private/proxy.env ] &&
     : > /home/cpherp/web-server/source/dansai/private/proxy.env) &&
     nano /home/cpherp/web-server/source/dansai/private/proxy.env
   ```

   ใส่บรรทัดนี้ โดยแทน `YOUR_PROXY_SECRET` ด้วยค่าจากข้อ 2:

   ```dotenv
   ERP_API_PROXY_SECRET=YOUR_PROXY_SECRET
   ```

   บันทึกด้วย `Ctrl+O`, `Enter` แล้วออกด้วย `Ctrl+X` หาก `.env` เดิมเป็นเจ้าของค่านี้ ให้ข้ามไฟล์นี้และรักษา `env_file` เดิม

4. **สร้าง proxy-secret.conf สำหรับ Nginx**:

   ```sh
   (umask 077; set -C; command -v nano >/dev/null &&
     [ ! -L /home/cpherp/web-server/source/dansai/private/proxy-secret.conf ] &&
     : > /home/cpherp/web-server/source/dansai/private/proxy-secret.conf) &&
     nano /home/cpherp/web-server/source/dansai/private/proxy-secret.conf
   ```

   ใส่บรรทัดนี้ โดยแทน `YOUR_PROXY_SECRET` ด้วย **ค่าเดียวกับ ERP** รวมเครื่องหมายคำพูดและ `;` ตามตัวอย่าง:

   ```nginx
   proxy_set_header X-ERP-Proxy-Secret "YOUR_PROXY_SECRET";
   ```

   บันทึกและออกจาก editor เช่นเดียวกับข้อ 3

5. **ตรวจชื่อไฟล์และสิทธิ์** โดยไม่แสดงเนื้อหา secret:

   ```sh
   ls -ld /home/cpherp/web-server/source/dansai/private \
     /home/cpherp/web-server/source/dansai/private/proxy.env \
     /home/cpherp/web-server/source/dansai/private/proxy-secret.conf
   ```

   โฟลเดอร์ต้องเป็น `drwx------` (`700`) และไฟล์เป็น `-rw-------` (`600`) หากใช้ `.env` เดิมหรือแยกเครื่อง ให้ตรวจเฉพาะไฟล์ที่สร้างบนเครื่องนั้น ตรวจด้วยว่า secret สองด้านตรงกันและแทนข้อความตัวอย่างครบแล้ว รักษาสิทธิ์อ่านให้บัญชีที่โหลด Compose/Nginx จริง โดยไม่เปิดสิทธิ์ให้ทุกคน

6. **นำไฟล์ไปใช้** เพิ่ม `./source/dansai/private/proxy.env` ใน `env_file` ของ ERP เฉพาะเมื่อไฟล์นี้เป็นเจ้าของ secret และให้ Nginx include พาธจริงของ `proxy-secret.conf` ตาม config เดิม จากนั้นทำขั้น CA, `.env`/Compose และ Nginx ต่อไป การสร้างไฟล์อย่างเดียวยังไม่โหลดค่าเข้าบริการ

**Nginx กับ ERP คนละเครื่อง:** ทำข้อ 1 บนแต่ละเครื่อง ใช้ secret เดียวกันจากแหล่งเก็บของผู้ดูแล จากนั้นสร้างเฉพาะ `proxy.env` บน ERP และเฉพาะ `proxy-secret.conf` บน Nginx ไม่สุ่มคนละค่า และไม่ต้องสร้างไฟล์อีกฝั่งบนเครื่องที่ไม่ได้ใช้ไฟล์นั้น

### วิธีที่ 2: สร้างไฟล์ตรงบนเซิร์ฟเวอร์ด้วยสคริปต์ที่คัดลอกได้

ใน Gateway เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API → สร้างไฟล์บนเซิร์ฟเวอร์ → ใช้สคริปต์สร้างไฟล์** กรอกข้อมูลแล้วกด **คัดลอกสคริปต์สร้างไฟล์** จากนั้นวางใน Terminal ของเครื่องที่ระบุ สคริปต์สร้างไฟล์ในเครื่องนั้นโดยตรง ไม่ต้องมีซอร์ส ERP/PHP CLI ไม่ต้องสร้างไฟล์บน Mac หรือส่งด้วย SCP ไม่ต้องทำวิธีสร้างเองซ้ำ สคริปต์สร้างหรือใช้คู่ไฟล์เดิมที่ตรวจสอบแล้วให้

1. ตรวจโดเมน พอร์ต ที่อยู่ ERP และพาธในส่วน config เดิมให้ตรงเครื่องปลายทาง พาธ CA/secret ของ Nginx กับพาธ CA ภายในคอนเทนเนอร์ ERP อาจต่างกัน
2. เลือก **ใช้ Nginx เดิม** หรือ **erp-production profile api** แล้วระบุรหัสหน่วยงานจริงและพาธ CA ภายใน ERP ช่อง IP เป็นแบบอ่านอย่างเดียว ระบบจะตรวจผ่านปลายทางที่บันทึกในทะเบียนหน่วยงานเมื่อโดเมนตรงกัน ไม่ต้องกรอก IP หรือส่งกุญแจผ่านเบราว์เซอร์ หากยังไม่มีหน่วยงาน ให้เพิ่ม URL และ Gateway key ที่หน้าหน่วยงานตามเดิมก่อน
3. สำหรับ Nginx เดิม เลือกว่าจะรันบนเครื่องที่มีทั้ง Nginx/ERP, เครื่อง ERP อย่างเดียว หรือเครื่อง Nginx อย่างเดียว กรณีแยกสองเครื่องต้องใช้ proxy secret เดียวกันที่ผู้ดูแลเก็บไว้ สคริปต์ถามค่านี้ใน Terminal แบบซ่อนข้อความบนแต่ละเครื่อง ไม่สร้างคนละค่าและไม่ส่ง secret ผ่านหน้า Gateway
4. กดคัดลอกสคริปต์ไปวางบนเครื่องเป้าหมาย ใช้บัญชีที่มีสิทธิ์สร้างไฟล์ปลายทาง สคริปต์ตรวจ dependency, CA/client certificate/SPKI และไฟล์เดิมก่อนเขียน พร้อมรายงานไฟล์ที่สร้างหรือใช้ต่อโดยไม่แสดง secrets
5. เปิดส่วน **ค่าที่ต้องเพิ่มใน .env และ Compose เดิม** นำเฉพาะค่าหรือ mount ที่เกี่ยวข้องไปปรับไฟล์เดิม รักษาค่าฐานข้อมูลและค่าที่ใช้งานอยู่ ไม่วาง fragment ทับ Compose ทั้งไฟล์
6. เปิด **คำสั่งตรวจไฟล์และขั้นตอนเปิดใช้งาน** ตรวจสิทธิ์อ่านจาก PHP/Nginx จริง แล้วตรวจ config ก่อนใช้ขั้นตอนเปิดใช้งานเดิม หากเป็นการติดตั้งครั้งแรก ให้โหลดค่า ERP/Nginx ที่เตรียมไว้ก่อน แล้วกด **ตรวจหา IP อีกครั้ง** นำบรรทัด CIDR ที่ตรวจพบไปใช้และโหลดค่าเข้า ERP ก่อนทดสอบ/อนุมัติ API ปกติ สคริปต์ไม่ restart/recreate/reload บริการให้เอง

การตรวจหนึ่งครั้งเห็น proxy ของคำขอนั้นเท่านั้น หากมีหลาย Nginx replicas ให้ตรวจแต่ละเส้นทางและใช้ IP ที่คงที่ คู่มือเก็บเฉพาะ IP ที่ตรวจสำเร็จสำหรับชุดค่าปัจจุบัน สูงสุด 32 ต้นทาง ไม่ขยายเป็น subnet จาก IP เดียว และล้างผลเมื่อเปลี่ยนหน่วยงาน โดเมน การเชื่อมต่อ หรือใบรับรอง

**public CA มาจากไหน:** API ใบรับรองเดิมของ Gateway ส่งเฉพาะ public client certificate, root และ intermediate ที่อยู่ใน chain ปัจจุบันซึ่งตรวจสอบ clientAuth/อายุ/ลายเซ็นแล้ว สคริปต์ตรวจซ้ำบนเครื่องปลายทาง รวม intermediate ที่จำเป็นใน CA file เพื่อให้ทั้ง Nginx และ PHP ตรวจใบ client ได้ ไม่มี CA private key หรือ Gateway private key ในสคริปต์ หาก chain ใช้ไม่ได้หรือยังโหลดไม่สำเร็จ ปุ่มคัดลอกจะใช้ไม่ได้พร้อมคำอธิบาย

### ติดตั้งหลายเครื่อง

| รูปแบบ | วิธีใช้สคริปต์ |
|---|---|
| Gateway อยู่คนละเครื่องกับ Nginx/ERP | เป็นเส้นทางปกติ Gateway เชื่อมต่อ HTTPS/mTLS ถึง Nginx ไม่ต้องนำ private key ไป ERP |
| หลาย ERP อยู่ host เดียว | ใช้ public CA กลางร่วมได้ แต่แต่ละชุดมี private/secret, โดเมน และ backend ของตัวเอง |
| ERP อยู่หลายเซิร์ฟเวอร์ แต่ละเครื่องมี Nginx | คัดลอกสคริปต์ของแต่ละชุดไปรันบนเครื่องนั้น แต่ละชุดสุ่ม proxy secret ของตัวเอง และสร้างสำเนา public CA เดียวกัน |
| Nginx กับ ERP ชุดเดียวกันแยกเครื่อง | เลือกบทบาทและคัดลอกสคริปต์ไปรันทีละเครื่อง ใส่ proxy secret เดียวกันทั้งคู่ และป้องกัน Nginx → ERP ด้วย HTTPS ที่ตรวจ CA/ชื่อ server หรือ tunnel ที่ป้องกันแล้ว |

ตัวเลือกการเชื่อมต่อ HTTPS ไป ERP สร้าง `proxy_ssl_verify on`, SNI, ชื่อ server และพาธ CA ที่ใช้ตรวจ backend พาธนี้เป็น CA ของ **ใบ HTTPS ฝั่ง ERP** ต่างจาก CA ที่ลงนาม client ของ Gateway หากใช้ tunnel ให้ส่งไป endpoint ภายในที่ป้องกันแล้ว ไม่ใช้ HTTP ข้ามเครือข่ายที่ผู้อื่นดักหรือแก้ข้อมูลได้

### ไฟล์และข้อมูลเดิม

สำหรับ host Nginx ตัวอย่าง `source/dansai/private/` มีไฟล์คู่กัน:

| ไฟล์ | ใครใช้ |
|---|---|
| `proxy.env` | ERP โหลด `ERP_API_PROXY_SECRET` ผ่าน `env_file` ที่มีอยู่ |
| `proxy-secret.conf` | Nginx include เพื่อส่ง `X-ERP-Proxy-Secret` ค่าเดียวกัน |

โฟลเดอร์ private ที่สร้างใหม่ใช้สิทธิ์ `0700` และไฟล์ `0600` คอนฟิก Nginx เป็นไฟล์ตัวอย่างใหม่ให้ปรับรวมกับ server block เดิม รักษา uploads, timeouts และ locations เฉพาะหน่วยงาน หาก Nginx เป็น container ให้ mount แบบ `:ro` และ include พาธภายใน container; กำหนด owner/group ให้บัญชี Nginx อ่านและผ่านโฟลเดอร์ได้เฉพาะที่จำเป็น

สคริปต์ใช้ไฟล์เดิมต่อเมื่อครบและถูกต้อง ไม่สุ่ม secret ใหม่ตอนรันซ้ำ และหยุดเมื่อพบข้อมูลไม่ครบ ขัดกัน หรือพาธไม่ปลอดภัย อย่าลบ private เดิมเพื่อให้รันผ่าน ตรวจไฟล์ที่สคริปต์รายงานก่อนแก้หรือรันใหม่ เก็บไฟล์ deployment ไว้นอก Git

หาก Compose โหลด `proxy.env` อยู่แล้ว ให้รักษาแหล่งนั้นและไม่ตั้ง `ERP_API_PROXY_SECRET` ซ้ำใน `.env` หากใช้ `.env` แห่งเดียวอยู่แล้ว ให้ใช้ค่านั้นต่อ **erp-production profile api** ใช้ proxy secret ใน `.env` เดิมและ template เดิม ไม่สร้าง private/include หรือเพิ่ม env_file อีกแหล่ง

### ตัวช่วยเดิมเมื่อมีซอร์สและ PHP CLI

หากเครื่องที่ต้องการสร้างไฟล์มี workspace `erp-platform` อยู่แล้ว ยังใช้ตัวช่วยเดิมได้ โดยปลายทางต้องเป็นโฟลเดอร์ใหม่ ไม่ต้องสร้าง `private/` ล่วงหน้า:

```sh
rtk proxy php erp/modules/api/deploy/nginx/create-proxy-secret.php \
  /home/cpherp/web-server/source/dansai/private
```

ตัวช่วยสร้างเพียงคู่ไฟล์ proxy secret ไม่ได้สร้าง CA/config, แก้ `.env` หรือเปิดบริการให้ หากมีไฟล์เดิมให้ใช้ชุดเดิมต่อ

## 3. คัดลอก config Nginx

ขั้นตอนนี้สำหรับ **host Nginx เดิม** หากใช้ `erp-production --profile api` ให้ใช้ template และคู่มือ Compose เดิม ไม่ต้องคัดลอก config นี้ไปแทน

ในคู่มือบนหน้า Gateway:

1. กรอกโดเมน เช่น `demo.hospital-erp.org` และพอร์ต ERP เช่น `11447`
2. เปิดส่วนพาธเพิ่มเติม ตรวจพาธใบ HTTPS, CA และ proxy secret ให้ตรงไฟล์จริง
3. ตรวจปลายทาง ERP ภายใน: `127.0.0.1:11447` ใช้เมื่อ Nginx รันบน host เดียวกับ ERP; ถ้า Nginx เป็น container ให้ใช้ชื่อ service และพอร์ตภายใน เช่น `erp:8080` บน network ที่เชื่อถือได้
4. กดคัดลอก config แล้วปรับ config โดเมนเดิม โดยรักษา upload limits, timeouts และค่าเฉพาะ ERP ที่ใช้อยู่

ใบ HTTPS ต้องครอบคลุมชื่อโดเมน และพาธทุกไฟล์ต้องเป็นพาธที่ **Nginx อ่านได้จริง** การใส่พาธของ host ไม่ได้ทำให้ไฟล์เข้า container

Nginx ใช้ `ssl_verify_client optional` เพื่อให้เว็บปกติเปิดได้ และบังคับใบ client ใน `/api` กับ `/api/` ส่วน ERP ตรวจสิทธิ์ของ query/path aliases ซ้ำ Headers ต้องเขียนทับด้วยผล TLS จริงในทุกคำขอที่ส่งเข้า ERP หากเพิ่ม `proxy_set_header` ใน `location` ต้องใส่ชุด headers ให้ครบอีกครั้ง เพราะ Nginx ไม่รวมกับชุดระดับ `server`

ค่า trusted proxy ต้องอ้าง peer จริงที่ PHP เห็น หลัง Docker NAT อาจเป็น IP bridge gateway ไม่ใช่ `127.0.0.1` หรือ IP ของ Gateway กลาง อย่าใช้ `X-Forwarded-For` เป็นตัวตัดสิน

## 4. ตรวจแล้วเปิดใช้งาน

สำหรับ host Nginx ตรวจ config ก่อน reload โดยใช้สิทธิ์และวิธีจัดการ Nginx เดิมของเครื่อง:

```sh
rtk nginx -t && rtk nginx -s reload
```

รัน reload เมื่อ `nginx -t` ผ่านเท่านั้น ถ้า Nginx เป็น container ให้รันสองคำสั่งภายใน container/service Nginx จริง ไม่เผยแพร่ `nginx -T` หรือผล `docker compose config` แบบเต็ม เพราะอาจมี secrets ที่ render แล้ว

หากใช้ Compose `erp-production` ตรวจและเริ่มด้วยคำสั่งเดิม:

```sh
rtk docker compose --profile api config --quiet
rtk docker compose --profile api up -d
```

ใช้พอร์ต API HTTPS ตามที่เปิดจริง (ค่าเริ่มต้นของ Compose คือ `11448`; ตั้ง `443` ได้เมื่อพอร์ตว่าง) พอร์ตนี้ต่างจากพอร์ต ERP ภายใน `11447`

จากนั้นใน Gateway:

1. ใน **หน่วยงาน → เพิ่มหรือแก้ไข** กรอกรหัสหน่วยงานจริง ตั้งปลายทางเป็น `https://demo.hospital-erp.org` สำหรับ host Nginx พอร์ต 443 หรือ `https://demo.hospital-erp.org:11448` หากใช้พอร์ตเริ่มต้นของ profile `api` ให้ตรงพอร์ต HTTPS ที่เปิดจริง โดยไม่เติม `/api` และใส่ Gateway key ให้ตรง ERP ปุ่มคัดลอก URL ของตัวสร้าง config ใช้พอร์ต 443; หากใช้พอร์ตอื่นให้ระบุพอร์ต HTTPS จริงในทะเบียนหน่วยงาน
2. กด **ทดสอบ** ให้ขึ้น **เชื่อมต่อได้** แล้วจึง **อนุมัติ** โดยใช้ผลทดสอบของข้อมูลปัจจุบันที่สำเร็จภายใน 5 นาที

ตั้ง URL ที่ทะเบียนหน่วยงานครั้งเดียว ไม่ต้องใส่รายการ URL กลางใน Settings การเปลี่ยน URL หรือ Gateway key จะยกเลิกผลทดสอบ/อนุมัติและ Mobile sessions เดิม ต้องทดสอบก่อนอนุมัติใหม่ การอนุมัติหน่วยงานไม่ขยายสิทธิ์ private network และยังตรวจ HTTPS/mTLS, DNS/IP และไม่ตาม redirect ตามเดิม

| อาการ | ตรวจจุดนี้ |
|---|---|
| `API_NOT_CONFIGURED` | env ใน PHP, พาธ CA และการ mount ไฟล์ |
| `GATEWAY_AUTH_REQUIRED` | client CA/pin, key, proxy secret และ trusted proxy peer |
| ยังติดต่อไม่ได้ | เส้นทางถึง Nginx, ใบ HTTPS และ mTLS จริง |

HTTPS ของ Cloudflare Quick Tunnel ที่ต่อเข้า ERP แบบ HTTP ไม่ส่ง mTLS เดิมถึง ERP ปลายทาง API ต้องให้ Gateway ยืนยันใบ client กับ Nginx ได้จริง

รายละเอียดใน workspace: [คู่มือ Nginx ของ ERP API](../../../erp/modules/api/deploy/NGINX_REVERSE_PROXY.md) และ [การใช้บริการ api-nginx ที่จัดให้ใน erp-production](../../../erp-production/docs/api-setup.md)
