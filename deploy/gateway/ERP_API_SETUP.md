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
| `ERP_API_TRUSTED_PROXY_CIDRS` | IP/CIDR ของ Nginx ที่ PHP เห็นจาก socket จริง |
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

ขอไฟล์ `gateway-client-ca.crt.pem` จากผู้ดูแลที่ลงนาม client certificate ของ Gateway หากใช้คู่มือ CA เดิม ไฟล์อยู่ใต้ `~/.hospital-erp-pki/central-gateway-client-ca/` บน Mac ผู้ลงนาม หน้า Gateway ดาวน์โหลด CSR ได้ แต่ไม่ใช่แหล่งดาวน์โหลดไฟล์ CA นี้

วางไฟล์ให้ทั้ง Nginx และ ERP อ่านได้ ค่านี้เป็น **พาธภายใน ERP container ที่ PHP อ่านได้** เช่น `/etc/erp-api/ca/gateway-client-ca.crt.pem` สำหรับ mount ของ `erp-production` ส่วนพาธ CA ในตัวสร้าง config บน Gateway เป็นพาธที่ **Nginx** เห็น ทั้งสองอาจต่างกันแม้ใช้ไฟล์เดียวกัน การตั้งพาธอย่างเดียวไม่ได้ mount ไฟล์เข้า container

ใช้เฉพาะ public CA ที่ลงนามใบ client ของ Gateway ไม่ใช่ CA ของใบ HTTPS เว็บไซต์ ไม่ต้องนำ private key ของ Gateway หรือ CA มาวางที่ ERP

### `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` — ลายนิ้วมือ public key ปัจจุบัน

ใน **ตั้งค่า → คู่มือตั้งค่า ERP API** ระบบอ่านใบรับรอง Gateway ที่เปิดใช้อยู่ผ่าน API เดิมแล้วแสดงค่าให้ กด **คัดลอก SPKI** และวางหลัง `ERP_API_GATEWAY_CLIENT_SPKI_SHA256=` ใน ERP ได้เลย คัดลอกเฉพาะ hex 64 ตัว ไม่มี `SHA256=` หรือชื่อ environment variable ติดมาด้วย หากโหลดไม่ได้ปุ่มคัดลอกจะใช้ไม่ได้ ให้ตรวจข้อความและกด **โหลดลายนิ้วมือใหม่**

ค่านี้ตรงกับ **ลายนิ้วมือกุญแจ** ใต้ **ใบรับรอง Gateway** ในหน้า **ใบรับรอง** เป็น SHA-256 ของ public-key SPKI ไม่ใช่ fingerprint ของ certificate ทั้งใบ และไม่ใช่ของ CSR ที่ยังรอลงนาม หากเปลี่ยนกุญแจ Gateway ให้โหลดใหม่และปรับ pin ที่ ERP ทุกหน่วยงานที่เชื่อถือกุญแจนั้น การต่ออายุใบที่ใช้กุญแจเดิมให้ตรวจค่าจริงก่อนเปลี่ยน ไม่ต้องสุ่ม pin เอง

### `ERP_API_TRUSTED_PROXY_CIDRS` — Nginx ที่ ERP เชื่อถือ

เส้นทางคือ `Gateway → Nginx → ERP` โดย Nginx ตรวจ mTLS แล้วส่งผลให้ ERP ผ่าน headers ค่านี้บอกว่า ERP ยอมรับผลตรวจจาก **socket peer ของ Nginx ใด** โดยตรวจร่วมกับ proxy secret เพื่อป้องกันการเข้า ERP โดยตรงแล้วปลอม headers จึงยังจำเป็นกับโครงสร้างนี้ **คนละหน้าที่กับช่อง CIDR ปลายทางที่นำออกจาก Gateway** และตั้งเฉพาะใน ERP ไม่ต้องกรอกซ้ำใน Gateway

ตรวจจาก access log ฝั่ง ERP หรือ `REMOTE_ADDR` ของคำขอที่ผ่าน Nginx จริง หากยืนยันว่า peer เป็น `172.18.0.1` จึงตั้ง `172.18.0.1/32` ตัวอย่างนี้ไม่ใช่ค่าเริ่มต้นสำหรับทุกเครื่อง แม้ Nginx อยู่บน host เดียวกัน Docker NAT ก็อาจทำให้ PHP เห็น bridge gateway แทน `127.0.0.1`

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

**ถ้าใช้ host Nginx เดิม:** proxy secret แยกต่อ ERP แต่ละชุด เช่น demo ใช้:

```nginx
include /home/cpherp/web-server/source/demo/private/proxy-secret.conf;
```

ถ้ายังไม่มี secret และเครื่องนี้มีซอร์ส ERP ให้รันจาก root ของ workspace `erp-platform` โดยปลายทางต้องเป็นโฟลเดอร์ใหม่:

```sh
rtk proxy php erp/modules/api/deploy/nginx/create-proxy-secret.php \
  /home/cpherp/web-server/source/demo/private
```

ตัวช่วยสร้าง secret ใหม่และไฟล์ `proxy-secret.conf` สำหรับ Nginx กับ `proxy.env` ที่มีค่าเดียวกัน โดยไม่แสดง secret บนหน้าจอ เปิดไฟล์ `proxy.env` เฉพาะในเครื่องเพื่อนำค่านั้นไปตั้ง `ERP_API_PROXY_SECRET` ใน `.env` หลัก ตัวช่วยไม่ได้แก้ `.env` ของ ERP ให้ หาก deployment โหลด `proxy.env` อยู่แล้ว ให้ใช้แหล่งเดิมต่อและอย่าตั้งค่าซ้ำขัดกัน เก็บไฟล์เหล่านี้ไว้นอก Git; ตัวช่วยไม่เขียนทับโฟลเดอร์เดิม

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
