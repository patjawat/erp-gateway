# ตั้งค่า ERP API ให้ Gateway เชื่อมต่อ

ใช้กับเส้นทาง **Gateway → HTTPS/mTLS → Nginx → ERP** โดย ERP ต้องมีโมดูล API ใหม่แล้ว

ใน Gateway เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API** กรอกโดเมนและ **พอร์ต ERP ภายใน** แล้วคัดลอก config ได้ ตัวอย่างนี้ใช้ `demo.hospital-erp.org` กับพอร์ต `11447` ส่วน HTTPS ภายนอกใช้พอร์ต `443`

## 1. เตรียมค่าใน ERP

ตั้งค่าใน `.env` หลักของ ERP ให้ PHP ได้รับค่าจริง:

| ค่า | ใส่อะไร |
|---|---|
| `ERP_API_HOSPITAL_CODE` | รหัสหน่วยงาน 5 หลักตรงกับ Gateway |
| `ERP_API_GATEWAY_KEY` | กุญแจหน่วยงานเดียวกับใน Gateway |
| `ERP_API_TOKEN_SECRET` | secret สุ่มใหม่ แยกจาก Gateway key |
| `ERP_API_GATEWAY_CLIENT_CA_FILE` | พาธ CA **ภายใน ERP container** ที่ PHP อ่านได้ |
| `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` | ลายนิ้วมือกุญแจจากหน้า **ใบรับรอง** ของ Gateway |
| `ERP_API_TRUSTED_PROXY_CIDRS` | IP/CIDR ของ Nginx ที่ PHP เห็นจาก socket จริง |
| `ERP_API_PROXY_SECRET` | secret เดียวกับใน `proxy-secret.conf` ของ ERP ชุดนี้ |

หลังแก้ `.env` ต้อง recreate ERP ด้วยวิธีเดิมของ deployment เพื่อโหลดค่าใหม่ การ restart อย่างเดียวไม่โหลด env ใหม่

## 2. เตรียม CA และ proxy secret

**CA ใช้ร่วมกันได้** เมื่อใช้ Gateway ที่มีใบ client ลงนามด้วย CA เดียวกัน วางเฉพาะ `gateway-client-ca.crt.pem` ให้ทั้ง Nginx และ ERP อ่านได้ หากเป็น container ให้ mount แบบอ่านอย่างเดียว และตั้งพาธตามที่แต่ละ container มองเห็น

**Proxy secret แยกต่อ ERP แต่ละชุด** เช่น demo ใช้:

```nginx
include /home/cpherp/web-server/source/demo/private/proxy-secret.conf;
```

ถ้ายังไม่มี secret และเครื่องนี้มีซอร์ส ERP ให้รันจาก root ของ workspace `erp-platform` โดยปลายทางต้องเป็นโฟลเดอร์ใหม่:

```sh
rtk proxy php erp/modules/api/deploy/nginx/create-proxy-secret.php \
  /home/cpherp/web-server/source/demo/private
```

ตัวช่วยสร้าง `proxy-secret.conf` สำหรับ Nginx และ `proxy.env` ที่มีค่าเดียวกัน ใช้ค่านั้นตั้ง `ERP_API_PROXY_SECRET` ใน `.env` หลัก หาก deployment โหลด `proxy.env` อยู่แล้ว ให้ใช้แหล่งเดิมต่อและอย่าตั้งค่าซ้ำขัดกัน เก็บไฟล์เหล่านี้ไว้นอก Git; ตัวช่วยไม่เขียนทับโฟลเดอร์เดิม

## 3. คัดลอก config Nginx

ในคู่มือบนหน้า Gateway:

1. กรอกโดเมน เช่น `demo.hospital-erp.org` และพอร์ต ERP เช่น `11447`
2. เปิดส่วนพาธเพิ่มเติม ตรวจพาธใบ HTTPS, CA และ proxy secret ให้ตรงไฟล์จริง
3. ตรวจปลายทาง ERP ภายใน: `127.0.0.1:11447` ใช้เมื่อ Nginx รันบน host เดียวกับ ERP; ถ้า Nginx เป็น container ให้ใช้ชื่อ service และพอร์ตภายใน เช่น `erp:8080` บน network ที่เชื่อถือได้
4. กดคัดลอก config แล้วปรับ config โดเมนเดิม โดยรักษา upload limits, timeouts และค่าเฉพาะ ERP ที่ใช้อยู่

ใบ HTTPS ต้องครอบคลุมชื่อโดเมน และพาธทุกไฟล์ต้องเป็นพาธที่ **Nginx อ่านได้จริง** การใส่พาธของ host ไม่ได้ทำให้ไฟล์เข้า container

Nginx ใช้ `ssl_verify_client optional` เพื่อให้เว็บปกติเปิดได้ และบังคับใบ client ใน `/api` กับ `/api/` ส่วน ERP ตรวจสิทธิ์ของ query/path aliases ซ้ำ Headers ต้องเขียนทับด้วยผล TLS จริงในทุกคำขอที่ส่งเข้า ERP หากเพิ่ม `proxy_set_header` ใน `location` ต้องใส่ชุด headers ให้ครบอีกครั้ง เพราะ Nginx ไม่รวมกับชุดระดับ `server`

ค่า trusted proxy ต้องอ้าง peer จริงที่ PHP เห็น หลัง Docker NAT อาจเป็น IP bridge gateway ไม่ใช่ `127.0.0.1` หรือ IP ของ Gateway กลาง อย่าใช้ `X-Forwarded-For` เป็นตัวตัดสิน

## 4. ตรวจแล้วเปิดใช้งาน

ตรวจ config ก่อน reload โดยใช้สิทธิ์และวิธีจัดการ Nginx เดิมของเครื่อง ตัวอย่างเมื่อ Nginx รันบน host:

```sh
rtk nginx -t && rtk nginx -s reload
```

รัน reload เมื่อ `nginx -t` ผ่านเท่านั้น ถ้า Nginx เป็น container ให้รันสองคำสั่งภายใน container/service Nginx จริง

จากนั้นใน Gateway:

1. ใน **หน่วยงาน → เพิ่มหรือแก้ไข** กรอกรหัสหน่วยงานจริง ตั้งปลายทางเป็น `https://demo.hospital-erp.org` โดยไม่เติม `/api` และใส่ Gateway key ให้ตรง ERP
2. กด **ทดสอบ** ให้ขึ้น **เชื่อมต่อได้** แล้วจึง **อนุมัติ** โดยใช้ผลทดสอบของข้อมูลปัจจุบันที่สำเร็จภายใน 5 นาที

ตั้ง URL ที่ทะเบียนหน่วยงานครั้งเดียว ไม่ต้องใส่รายการ URL กลางใน Settings การเปลี่ยน URL หรือ Gateway key จะยกเลิกผลทดสอบ/อนุมัติและ Mobile sessions เดิม ต้องทดสอบก่อนอนุมัติใหม่ การอนุมัติหน่วยงานไม่ขยายสิทธิ์ private network และยังตรวจ HTTPS/mTLS, DNS/IP และไม่ตาม redirect ตามเดิม

| อาการ | ตรวจจุดนี้ |
|---|---|
| `API_NOT_CONFIGURED` | env ใน PHP, พาธ CA และการ mount ไฟล์ |
| `GATEWAY_AUTH_REQUIRED` | client CA/pin, key, proxy secret และ trusted proxy peer |
| ยังติดต่อไม่ได้ | เส้นทางถึง Nginx, ใบ HTTPS และ mTLS จริง |

HTTPS ของ Cloudflare Quick Tunnel ที่ต่อเข้า ERP แบบ HTTP ไม่ส่ง mTLS เดิมถึง ERP ปลายทาง API ต้องให้ Gateway ยืนยันใบ client กับ Nginx ได้จริง

รายละเอียดใน workspace: [คู่มือ Nginx ของ ERP API](../../../erp/modules/api/deploy/NGINX_REVERSE_PROXY.md) และ [การใช้บริการ api-nginx ที่จัดให้ใน erp-production](../../../erp-production/docs/api-setup.md)
