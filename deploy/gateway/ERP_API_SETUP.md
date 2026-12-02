# ตั้งค่า ERP API ให้ Gateway เชื่อมต่อ

ใช้กับเส้นทาง **Gateway → HTTPS/mTLS → Nginx → ERP** โดย ERP ต้องมีโมดูล API ใหม่แล้ว

ใน Gateway เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API** ดูคำอธิบายค่าตั้งและคัดลอก SPKI จากใบรับรอง Gateway ที่เปิดใช้อยู่ได้โดยตรง หากใช้ host Nginx เดิม ให้กรอกโดเมนและ **พอร์ต ERP ภายใน** แล้วคัดลอก config ตัวอย่างนี้ใช้ `demo.hospital-erp.org` กับพอร์ต `11447` ส่วน HTTPS ภายนอกใช้พอร์ต `443`

เลือกใช้ ingress เดิมเพียงวิธีเดียว: หากใช้บริการ `api-nginx` ที่จัดให้ใน `erp-production` ให้ใช้ `.env` และ template ของ Compose ชุดนั้น ไม่ต้องสร้างไฟล์ proxy-secret หรือคัดลอก config host Nginx ซ้ำ หากไม่ได้ใช้ Mobile API ไม่ต้องเพิ่ม secrets/CA/บริการเหล่านี้เพื่อเปิดเว็บ ERP ตามปกติ

## 1. เตรียมค่าใน ERP

ตั้งค่าใน `.env` ที่ ERP โหลดอยู่จริง เช่น `source/demo/.env` หรือ `.env` ข้าง `docker-compose.yml` ตามชุดติดตั้งเดิม ให้ PHP ได้รับค่าจริง ไม่ใช่ `.env` ของ Gateway และไม่ใช่ `.env.example` ของซอร์สโมดูล API ตารางนี้บอกว่าค่าใดต้องตรงกัน:

| ค่า | ใส่อะไร |
|---|---|
| `ERP_API_HOSPITAL_CODE` | รหัสหน่วยงาน 5 หลักตรงกับ Gateway |
| `ERP_API_GATEWAY_KEY` | กุญแจหน่วยงานเดียวกับใน Gateway |
| `ERP_API_TOKEN_SECRET` | กุญแจลงนาม token ใช้เฉพาะ ERP แยกจากกุญแจอื่น |
| `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` | ลายนิ้วมือกุญแจสาธารณะ กด **คัดลอก SPKI** จากใบรับรอง Gateway ที่เปิดใช้อยู่ |
| `ERP_API_TRUSTED_PROXY_CIDRS` | CIDR ที่ได้จากคำสั่งตรวจ IP ในคู่มือ Gateway โดยวัด IP ต้นทางที่ ERP เห็นจริง |
| `ERP_API_PROXY_SECRET` | ค่าเดียวกันระหว่าง Nginx กับ ERP: profile `api` ใช้ `.env` เดียว; host Nginx ใช้ include ที่มีค่าตรงกัน |

**SPKI, token secret และ proxy secret ใช้คนละค่า** คัดลอก SPKI จากใบรับรอง Gateway แล้วสุ่ม token secret กับ proxy secret แยกกันสำหรับการติดตั้งใหม่ ค่า proxy secret ใน `.env` ต้องตรงกับค่าที่ Nginx ใช้

### สร้าง secrets อย่างไร

หากมีค่าที่ใช้งานอยู่แล้ว ให้รักษาค่าเดิมข้ามการ restart/อัปเดต ไม่ต้องสุ่มใหม่ สำหรับการติดตั้งใหม่ให้สร้าง **3 ค่าคนละชุด**: `ERP_API_GATEWAY_KEY`, `ERP_API_TOKEN_SECRET` และ `ERP_API_PROXY_SECRET`

เปิด Terminal บน Mac หรือเซิร์ฟเวอร์ แล้วรันคำสั่งนี้แยกครั้งสำหรับแต่ละค่า:

```sh
openssl rand -hex 32
```

แต่ละครั้งสุ่มข้อมูล **32 ไบต์** และแสดงผลเป็น **ข้อความ hex 64 ตัวอักษร** คัดลอกผลลัพธ์ครบทั้ง 64 ตัวไปวางหลัง `=` ของตัวแปรที่กำลังตั้ง ไม่ใช้ผลลัพธ์เดียวกันทั้งสามตัว และไม่ใส่ข้อความตัวอย่างแทน secret จริง เก็บ `.env` และไฟล์ secret ไว้นอก Git

สำหรับ host Nginx ให้ตั้งหรือใช้ `ERP_API_PROXY_SECRET` ใน `.env` เดิมของ ERP เพียงแห่งเดียว คำสั่งในข้อ 2 อ่านค่านี้ไปสร้างไฟล์ Nginx ให้ ไม่ต้องคัดลอก secret ไปกรอกซ้ำอีกไฟล์ด้วยมือ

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

### ไฟล์ CA สาธารณะสำหรับ Gateway

ขอไฟล์ `gateway-client-ca.crt.pem` จากผู้ดูแลที่ลงนาม client certificate ของ Gateway หากใช้คู่มือ CA เดิม ไฟล์อยู่ใต้ `~/.hospital-erp-pki/central-gateway-client-ca/` บน Mac ผู้ลงนาม ตัวสร้างสคริปต์ในคู่มือบน Gateway ใช้ public CA จาก chain ที่เปิดใช้อยู่ได้เมื่อระบบตรวจสอบ chain สำเร็จ หากติดตั้งเดิมมีเฉพาะใบ client ให้ใช้ CA เดิมจากผู้ลงนามและนำเข้า chain ที่ครบก่อนสร้างสคริปต์

วางไฟล์บนเซิร์ฟเวอร์แล้วใช้ Compose mount เข้า ERP ตามตัวอย่างในคู่มือ PHP ใช้พาธมาตรฐาน `/etc/erp-api/gateway-client-ca.crt.pem` ภายในคอนเทนเนอร์ ส่วน Nginx ใช้พาธไฟล์ที่มองเห็นจากเครื่องหรือคอนเทนเนอร์ของ Nginx

เมื่ออัปเกรดชุดเดิม ให้ปรับ mount ไปยังพาธมาตรฐานพร้อมอัปเดตอิมเมจ ERP รุ่นที่รองรับ ก่อนลบ `ERP_API_GATEWAY_CLIENT_CA_FILE` ออกจาก `.env` ชุด `erp-production` ต้องใช้ Compose รุ่นที่ mount โฟลเดอร์ CA ไปยัง `/etc/erp-api` ของ ERP

ใช้เฉพาะ public CA ที่ลงนามใบ client ของ Gateway ไม่ใช่ CA ของใบ HTTPS เว็บไซต์ ไม่ต้องนำ private key ของ Gateway หรือ CA มาวางที่ ERP

### `ERP_API_GATEWAY_CLIENT_SPKI_SHA256` — ลายนิ้วมือ public key ปัจจุบัน

ใน **ตั้งค่า → คู่มือตั้งค่า ERP API** ระบบอ่านใบรับรอง Gateway ที่เปิดใช้อยู่ผ่าน API เดิมแล้วแสดงค่าให้ กด **คัดลอก SPKI** และวางหลัง `ERP_API_GATEWAY_CLIENT_SPKI_SHA256=` ใน ERP ได้เลย คัดลอกเฉพาะ hex 64 ตัว ไม่มี `SHA256=` หรือชื่อ environment variable ติดมาด้วย หากโหลดไม่ได้ปุ่มคัดลอกจะใช้ไม่ได้ ให้ตรวจข้อความและกด **โหลดลายนิ้วมือใหม่**

ค่านี้ตรงกับ **ลายนิ้วมือกุญแจ** ใต้ **ใบรับรอง Gateway** ในหน้า **ใบรับรอง** เป็น SHA-256 ของ public-key SPKI ไม่ใช่ fingerprint ของ certificate ทั้งใบ และไม่ใช่ของ CSR ที่ยังรอลงนาม หากเปลี่ยนกุญแจ Gateway ให้โหลดใหม่และปรับ pin ที่ ERP ทุกหน่วยงานที่เชื่อถือกุญแจนั้น การต่ออายุใบที่ใช้กุญแจเดิมให้ตรวจค่าจริงก่อนเปลี่ยน ไม่ต้องสุ่ม pin เอง

### `ERP_API_TRUSTED_PROXY_CIDRS` — Nginx ที่ ERP เชื่อถือ

เส้นทางคือ `Gateway → Nginx → ERP` โดย Nginx ตรวจ mTLS แล้วส่งผลให้ ERP ผ่าน headers ค่านี้บอกว่า ERP ยอมรับผลตรวจจาก **socket peer ของ Nginx ใด** โดยตรวจร่วมกับ proxy secret เพื่อป้องกันการเข้า ERP โดยตรงแล้วปลอม headers จึงยังจำเป็นกับโครงสร้างนี้ **ตั้งค่าที่ `.env` ของ ERP** ช่องในคู่มือ Gateway ใช้ทำข้อความสำหรับคัดลอก

**ถ้า Nginx รันบน Docker host โดยตรงและส่งเข้า ERP ผ่านพอร์ตที่เปิดบนเครื่อง** เช่น `127.0.0.1:81` ให้รันบนเครื่อง ERP โดยเปลี่ยน `demo` เป็นชื่อคอนเทนเนอร์จริง

```sh
docker inspect -f '{{range .NetworkSettings.Networks}}{{if .Gateway}}{{printf "%s/32\n" .Gateway}}{{end}}{{end}}' demo
```

คำสั่งจะแสดง IPv4 ของ Docker bridge gateway พร้อม `/32` ถ้าได้ค่าเดียว เช่น `172.18.0.1/32` ให้ใช้เป็นค่าเบื้องต้นใน `.env` เช่น `ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32` แล้ว recreate เฉพาะ ERP และทดสอบผ่าน Gateway ถ้าผลว่าง มีหลายค่า หรือทดสอบไม่ผ่าน ให้ตรวจ IP ผ่าน Gateway ตามขั้นตอนด้านล่าง

1. บันทึก URL HTTPS ของหน่วยงานกับ Gateway key ในทะเบียนหน่วยงาน แล้วโหลด config, CA และ proxy secret ใน ERP/Nginx ก่อน เว้น CIDR ไว้ได้ระหว่างเตรียมชุดติดตั้ง
2. เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API** กรอกโดเมน ERP ที่ตรงกับ URL ในทะเบียนและรหัสหน่วยงาน 5 หลัก เช่น `88888`
3. ที่ส่วน **ERP_API_TRUSTED_PROXY_CIDRS** ทำตามปุ่มที่แสดงในหน้า
   - **ตรวจ IP จาก Gateway** บนหน้า HTTP ใช้เซสชันผู้ดูแลที่เปิดอยู่และแสดงผลในหน้านี้
   - **คัดลอกคำสั่งตรวจ IP** บนหน้า HTTPS วางใน Terminal ที่มี `python3` และเข้าถึง Gateway ทาง HTTPS คำสั่งจะถามบัญชีผู้ดูแลและซ่อนรหัสผ่านขณะพิมพ์ นำบรรทัดที่ได้มาวางในช่อง **IP/CIDR ของ Nginx ที่ตรวจได้**
4. กด **คัดลอกบรรทัด .env** แล้วใส่ใน `.env` ของ ERP เช่น `ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32` โดยใช้ผลจริงของหน่วยงาน จากนั้น recreate เฉพาะ service ERP และทดสอบที่หน้าหน่วยงาน

ทั้งสองวิธีให้ Gateway เรียก `POST /api/proxy-peer` ผ่าน HTTPS/mTLS ของ Nginx แล้วอ่าน `REMOTE_ADDR` ที่ ERP เห็น เป็น `/32` สำหรับ IPv4 หรือ `/128` สำหรับ IPv6 ต้องใช้ ERP image ที่รองรับ endpoint นี้ และมี Gateway key, proxy secret, client CA และ SPKI ตามการตั้งค่าเดิม เฉพาะการตรวจนี้ทำได้ก่อนตั้ง CIDR หากใช้ Terminal เปิด **ดูคำสั่งตรวจ IP** เพื่ออ่านคำสั่งเต็ม

ขณะช่อง IP ว่าง ชุดตั้งค่า `.env` จะเว้นบรรทัด CIDR เพื่อเก็บค่าที่ใช้อยู่ ถ้ามีหลาย Nginx ให้ใส่เฉพาะผลที่ตรวจได้จากแต่ละเส้นทาง คั่นด้วย comma และตรวจใหม่เมื่อเปลี่ยนโครงข่าย

สำหรับการตรวจด้วยตนเองหรือ ERP รุ่นก่อน ดู access log ฝั่ง ERP หรือ `REMOTE_ADDR` ของคำขอที่ผ่าน Nginx จริง หากยืนยันว่า peer เป็น `172.18.0.1` จึงตั้ง `172.18.0.1/32` ตัวอย่างนี้ไม่ใช่ค่าเริ่มต้นสำหรับทุกเครื่อง แม้ Nginx อยู่บน host เดียวกัน Docker NAT ก็อาจทำให้ PHP เห็น bridge gateway แทน `127.0.0.1`

ใช้ IP ที่คงที่พร้อม `/32` สำหรับ IPv4 หรือ `/128` สำหรับ IPv6 หรือ subnet เฉพาะ Docker network ที่ควบคุมและเชื่อถือทุก workload ตรวจ subnet ของ network ที่ใช้อยู่ด้วย:

```sh
rtk docker network inspect <ชื่อ-network> --format '{{range .IPAM.Config}}{{.Subnet}}{{println}}{{end}}'
```

ผล inspect ช่วยระบุ network แต่ไม่แทนการตรวจ socket peer หลัง NAT ไม่ใช้ `X-Forwarded-For`, IP ของ Mobile, IP ของ Gateway กลาง หรือ `/0` หากเปลี่ยน network/proxy ต้องตรวจค่านี้ใหม่

### `ERP_API_PROXY_SECRET` — กุญแจ Nginx → ERP

ใช้ป้องกันการปลอม headers ผลตรวจใบรับรอง แยกจากอีกสอง secrets และแยกต่อ ERP แต่ละชุด:

- **ใช้ `erp-production --profile api`:** ใช้ค่าใน `.env` เดิม สร้างใหม่เฉพาะครั้งแรกที่ยังไม่มี Nginx template รับค่านี้ไปสร้าง header ให้ ไม่ต้องสร้าง `proxy-secret.conf` หรือแหล่งตั้งค่าเพิ่ม
- **ใช้ host Nginx เดิม:** ตั้งค่าใน `.env` เดิมของ ERP แล้วใช้คำสั่งในข้อ 2 อ่านค่านั้นไปสร้าง `proxy-secret.conf` สำหรับ Nginx โดยอัตโนมัติ ไม่ต้องกรอก secret ซ้ำในหน้า Gateway หรือไฟล์ตั้งค่าอีกแหล่ง

### โหลดค่าที่เปลี่ยนให้โปรแกรมใช้งาน

หลังแก้ environment หรือ mount ต้อง recreate ERP ด้วยคำสั่งและ Compose project เดิม เช่น `docker compose up -d` หรือ `docker compose --profile api up -d` สำหรับบริการ API ที่จัดให้ใน `erp-production` การ `restart` อย่างเดียวไม่โหลด environment ใหม่ ไม่ต้องเพิ่ม flag ยืนยันความพร้อมอีกตัว

## 2. วาง CA และเตรียม proxy secret สำหรับ ingress ที่เลือก

**CA ใช้ร่วมกันได้** เมื่อใช้ Gateway ที่มีใบ client ลงนามด้วย CA เดียวกัน วางเฉพาะ `gateway-client-ca.crt.pem` ให้ทั้ง Nginx และ ERP อ่านได้ หากเป็น container ให้ mount แบบอ่านอย่างเดียว และตั้งพาธตามที่แต่ละ container มองเห็น

**ถ้าใช้ `erp-production --profile api`:** วาง public CA ที่ `secrets/api/ca/gateway-client-ca.crt.pem` และใบ HTTPS/key ที่ `secrets/api/tls/fullchain.pem`, `secrets/api/tls/privkey.pem` ตาม mount เดิม ใส่ proxy secret ใน `.env` แห่งเดียวตามข้อ 1 แล้วใช้ template เดิม ไม่ต้องทำขั้นตอน host Nginx ต่อไปนี้

### วิธีที่ 1: ตั้งค่าใน .env เดิม แล้วสร้างไฟล์ Nginx

ในหน้า Gateway เลือก **สร้างเองทีละไฟล์** ตรวจพาธหน่วยงานและเครื่องเป้าหมายให้ตรงเซิร์ฟเวอร์จริง ขั้นนี้ไม่ต้องรอ CA, SPKI, รหัสหน่วยงาน หรือ IP และไม่ต้องมีซอร์ส ERP/PHP CLI ตัวอย่างใช้ `/home/cpherp/web-server/source/demo`

1. **เปิด .env เดิมที่ ERP ใช้อยู่** รักษาค่าฐานข้อมูลและค่าอื่นทั้งหมด เช่น:

   ```sh
   [ -f '/home/cpherp/web-server/source/demo/.env' ] &&
     nano '/home/cpherp/web-server/source/demo/.env'
   ```

   หากไม่มีไฟล์นี้ ให้ตรวจ `env_file` ของ Compose เดิมก่อน ไม่สร้าง `.env` อีกชุดเพื่อเก็บ secret ซ้ำ

2. **ตั้งหรือใช้ ERP_API_PROXY_SECRET ในไฟล์เดิม** หากมีค่าจริงแล้วให้ใช้ต่อ หากไม่มีหรือยังว่าง ให้รันบนเซิร์ฟเวอร์เพียงครั้งเดียว:

   ```sh
   openssl rand -hex 32
   ```

   นำผล 64 ตัวไปใส่หลัง `ERP_API_PROXY_SECRET=` ใน `.env` นั้น แยกจาก Gateway key และ token secret แล้วบันทึก ใน nano ใช้ `Ctrl+O`, `Enter` และ `Ctrl+X` ไม่วางค่าจริงในหน้า Gateway, Git หรือแชต

3. **สร้าง private/proxy-secret.conf จาก .env โดยตรง** เมื่อ ERP กับ Nginx อยู่เครื่องเดียวกัน ให้คัดลอกคำสั่งสร้างไฟล์ Nginx จากคู่มือบน Gateway ไปรันบนเครื่องนั้น คำสั่งใช้ parser และการเขียนไฟล์แบบไม่ทับของเดิมร่วมกับสคริปต์ติดตั้ง อ่าน secret จาก `.env` และเขียนบรรทัด header ให้เอง ไม่ต้องเปิดไฟล์ Nginx เพื่อกรอก secret ซ้ำ

   หาก `.env` ไม่มี secret ที่ถูกต้อง คำสั่งจะหยุดก่อนสร้างไฟล์ปลายทาง ไม่สุ่มใหม่ ไม่แก้ `.env` และไม่เปิดบริการให้ โฟลเดอร์ใหม่มีสิทธิ์ `700` และไฟล์ใหม่ `600` ส่วนไฟล์เดิมที่ตรงกันใช้ต่อได้ หากข้อมูลขัดกันหรือพาธไม่ปลอดภัยให้หยุดตรวจ โดยไม่ลบหรือเขียนทับ

4. **ตรวจไฟล์ที่สร้าง** โดยไม่แสดงเนื้อหา secret:

   ```sh
   ls -ld '/home/cpherp/web-server/source/demo/private' \
     '/home/cpherp/web-server/source/demo/private/proxy-secret.conf'
   ```

   โฟลเดอร์ต้องเป็น `drwx------` (`700`) และไฟล์เป็น `-rw-------` (`600`) ให้เฉพาะบัญชี deployment/Nginx ที่จำเป็นอ่านและผ่านโฟลเดอร์ได้

5. **นำไฟล์ไปใช้กับ Nginx เดิม** ให้ config ของหน่วยงาน include พาธจริงของ `proxy-secret.conf` ตามข้อ 3 หาก Nginx เป็น container ให้ mount แบบอ่านอย่างเดียว และใช้พาธภายใน container ไม่เพิ่มแหล่ง `env_file` ใหม่ให้ ERP จากนั้นทำขั้น CA และตรวจ config ต่อ การสร้างไฟล์อย่างเดียวยังไม่โหลดค่าเข้าบริการ

**Nginx กับ ERP คนละเครื่อง:** บนเครื่อง ERP ทำข้อ 1–2 โดยใช้ `.env` เดิม ไม่ต้องสร้างโฟลเดอร์ private สำหรับ proxy secret บนเครื่องนี้ บนเครื่อง Nginx เลือกบทบาท Nginx ในคู่มือแล้วรันคำสั่งของเครื่องนั้น เพราะพาธบน Nginx อ่าน `.env` ของ ERP อีกเครื่องไม่ได้ คำสั่งจะถาม **secret ค่าเดียวกัน** ผ่าน Terminal แบบซ่อนข้อความ ให้ใช้ค่าจากแหล่งเก็บของผู้ดูแล ไม่สุ่มแยก และไม่สร้างสำเนา `.env` บน Nginx

### วิธีที่ 2: สร้างไฟล์ตรงบนเซิร์ฟเวอร์ด้วยสคริปต์ที่คัดลอกได้

ใน Gateway เปิด **ตั้งค่า → คู่มือตั้งค่า ERP API → สร้างไฟล์บนเซิร์ฟเวอร์ → ใช้สคริปต์สร้างไฟล์** กรอกข้อมูลแล้วกด **คัดลอกสคริปต์สร้างไฟล์** จากนั้นวางใน Terminal ของเครื่องที่ระบุ สคริปต์สร้างไฟล์ในเครื่องนั้นโดยตรง ไม่ต้องมีซอร์ส ERP/PHP CLI ไม่ต้องสร้างไฟล์บน Mac หรือส่งด้วย SCP ไม่ต้องทำวิธีสร้างเองซ้ำ สคริปต์ใช้ secret จาก `.env` เดิมและสร้างหรือใช้ไฟล์ Nginx ที่ตรวจสอบแล้วให้ โดยไม่แก้ `.env` หรือเพิ่มแหล่งตั้งค่า secret

1. ตรวจโดเมน พอร์ต ที่อยู่ ERP และพาธในส่วน config เดิมให้ตรงเครื่องปลายทาง พาธ CA/secret ของ Nginx กับพาธ CA ภายในคอนเทนเนอร์ ERP อาจต่างกัน
2. เลือก **ใช้ Nginx เดิม** หรือ **erp-production profile api** แล้วระบุรหัสหน่วยงานจริงและพาธ CA ภายใน ERP เว้นช่อง IP ไว้ได้จนกว่า ERP/Nginx จะโหลดค่าและพร้อมให้ตรวจ หากยังไม่มีหน่วยงาน ให้เพิ่ม URL และ Gateway key ที่หน้าหน่วยงานตามเดิมก่อน
3. สำหรับ Nginx เดิม เลือกว่าจะรันบนเครื่องที่มีทั้ง Nginx/ERP, เครื่อง ERP อย่างเดียว หรือเครื่อง Nginx อย่างเดียว เครื่อง ERP ใช้ secret ใน `.env` เดิม หาก Nginx แยกเครื่อง สคริปต์บนเครื่อง Nginx จะถามค่าเดียวกันผ่าน Terminal แบบซ่อนข้อความ ไม่สร้างแหล่งตั้งค่าใหม่และไม่ส่ง secret ผ่านหน้า Gateway
4. กดคัดลอกสคริปต์ไปวางบนเครื่องเป้าหมาย ใช้บัญชีที่มีสิทธิ์สร้างไฟล์ปลายทาง สคริปต์ตรวจ dependency, CA/client certificate/SPKI และไฟล์เดิมก่อนเขียน พร้อมรายงานไฟล์ที่สร้างหรือใช้ต่อโดยไม่แสดง secrets
5. เปิดส่วน **ค่าที่ต้องเพิ่มใน .env และ Compose เดิม** นำเฉพาะค่าหรือ mount ที่เกี่ยวข้องไปปรับไฟล์เดิม รักษาค่าฐานข้อมูลและค่าที่ใช้งานอยู่ ไม่วาง fragment ทับ Compose ทั้งไฟล์
6. เปิด **คำสั่งตรวจไฟล์และขั้นตอนเปิดใช้งาน** ตรวจสิทธิ์อ่านจาก PHP/Nginx จริง แล้วตรวจ config ก่อนใช้ขั้นตอนเปิดใช้งานเดิม หากเป็นการติดตั้งครั้งแรก ให้โหลดค่า ERP/Nginx ที่เตรียมไว้ก่อน แล้วตรวจ IP ตามข้อ 1 นำผลที่ได้ไปตั้งและโหลดค่าเข้า ERP ก่อนทดสอบ/อนุมัติ API ปกติ สคริปต์ไม่ restart/recreate/reload บริการให้เอง

**public CA มาจากไหน:** API ใบรับรองเดิมของ Gateway ส่งเฉพาะ public client certificate, root และ intermediate ที่อยู่ใน chain ปัจจุบันซึ่งตรวจสอบ clientAuth/อายุ/ลายเซ็นแล้ว สคริปต์ตรวจซ้ำบนเครื่องปลายทาง รวม intermediate ที่จำเป็นใน CA file เพื่อให้ทั้ง Nginx และ PHP ตรวจใบ client ได้ ไม่มี CA private key หรือ Gateway private key ในสคริปต์ หาก chain ใช้ไม่ได้หรือยังโหลดไม่สำเร็จ ปุ่มคัดลอกจะใช้ไม่ได้พร้อมคำอธิบาย

### ติดตั้งหลายเครื่อง

| รูปแบบ | วิธีใช้สคริปต์ |
|---|---|
| Gateway อยู่คนละเครื่องกับ Nginx/ERP | เป็นเส้นทางปกติ Gateway เชื่อมต่อ HTTPS/mTLS ถึง Nginx ไม่ต้องนำ private key ไป ERP |
| หลาย ERP อยู่ host เดียว | ใช้ public CA กลางร่วมได้ แต่แต่ละชุดมี private/secret, โดเมน และ backend ของตัวเอง |
| ERP อยู่หลายเซิร์ฟเวอร์ แต่ละเครื่องมี Nginx | ตั้ง proxy secret ของแต่ละชุดใน `.env` ของชุดนั้น แล้วคัดลอกสคริปต์ไปรันบนเครื่องนั้น สร้างสำเนา public CA เดียวกันได้ |
| Nginx กับ ERP ชุดเดียวกันแยกเครื่อง | เลือกบทบาทและคัดลอกสคริปต์ไปรันทีละเครื่อง ใส่ proxy secret เดียวกันทั้งคู่ และป้องกัน Nginx → ERP ด้วย HTTPS ที่ตรวจ CA/ชื่อ server หรือ tunnel ที่ป้องกันแล้ว |

ตัวเลือกการเชื่อมต่อ HTTPS ไป ERP สร้าง `proxy_ssl_verify on`, SNI, ชื่อ server และพาธ CA ที่ใช้ตรวจ backend พาธนี้เป็น CA ของ **ใบ HTTPS ฝั่ง ERP** ต่างจาก CA ที่ลงนาม client ของ Gateway หากใช้ tunnel ให้ส่งไป endpoint ภายในที่ป้องกันแล้ว ไม่ใช้ HTTP ข้ามเครือข่ายที่ผู้อื่นดักหรือแก้ข้อมูลได้

### ไฟล์และข้อมูลเดิม

สำหรับ host Nginx ใช้ `source/demo/.env` เป็นแหล่งตั้งค่า secret เพียงแห่งเดียว และสร้าง `source/demo/private/proxy-secret.conf` เป็นไฟล์สำหรับ Nginx จากค่านั้น โฟลเดอร์ private ใหม่ใช้สิทธิ์ `0700` และไฟล์ `0600` คอนฟิก Nginx เป็นไฟล์ตัวอย่างใหม่ให้ปรับรวมกับ server block เดิม รักษา uploads, timeouts และ locations เฉพาะหน่วยงาน

สคริปต์ใช้ไฟล์ Nginx เดิมต่อเมื่อค่าและสิทธิ์ถูกต้อง ไม่สุ่ม secret ใหม่ตอนรันซ้ำ และหยุดเมื่อพบข้อมูลขัดกันหรือพาธไม่ปลอดภัย อย่าลบ private เดิมเพื่อให้รันผ่าน เก็บไฟล์ deployment ไว้นอก Git หาก Nginx เป็น container ให้ mount แบบ `:ro` และกำหนด owner/group ให้บัญชี Nginx อ่านและผ่านโฟลเดอร์ได้เฉพาะที่จำเป็น

**หากเคยใช้ `proxy.env`:** นำ secret ค่าเดิมไปไว้ใน `.env` ที่ ERP โหลด แล้วนำรายการไฟล์เก่าออกจาก `env_file` เพื่อไม่ให้ค่าซ้อนทับกัน ขั้นตอนนี้ไม่ต้องหมุน secret และสคริปต์ไม่ย้ายค่า ลบไฟล์ หรือแก้ Compose ให้เอง

**erp-production profile api** ใช้ proxy secret ใน `.env` เดิมและ template เดิม ไม่สร้าง private/include หรือเพิ่มแหล่งตั้งค่าอีกชุด

## 3. แก้ไฟล์ Nginx ใน /etc/nginx/sites-available

ทำบนเครื่อง **host Nginx** ที่รับ HTTPS ของ ERP อยู่แล้ว ตัวอย่างใช้ `demo` ที่ publish พอร์ต `11447:8080` ผู้ใช้ `erp-production --profile api` ใช้ template ของ Compose ตามข้อ 4

### 3.1 หาไฟล์ของโดเมน ERP

```sh
sudo grep -RlF '11447' /etc/nginx/sites-available/
sudo ls -l /etc/nginx/sites-enabled/
```

เลือกไฟล์ที่มี `server_name` ตรงกับโดเมน ERP จริง และมี `server` block สำหรับ HTTPS ถ้าค้นพอร์ตไม่พบ ให้ค้นด้วยโดเมนจริงแทน `11447` เพราะบางชุดอ้าง backend ผ่านชื่อ upstream ดูด้วยว่าไฟล์นั้นถูกเปิดใช้ผ่าน `sites-enabled` อยู่แล้วหรือไม่

### 3.2 สำรองแล้วเปิดไฟล์เดิม

เปลี่ยน `demo.conf` เป็นชื่อจริงที่พบ รันใน Terminal เดียวกันเพื่อใช้ค่า `site_file` และ `backup_file` ในขั้นต่อไป

```sh
site_file=/etc/nginx/sites-available/demo.conf
backup_file="/root/nginx-backup/$(basename "$site_file").$(date '+%Y%m%d-%H%M%S').bak"
sudo test -f "$site_file" &&
  sudo mkdir -p -m 700 /root/nginx-backup &&
  sudo cp -p -- "$site_file" "$backup_file" &&
  sudoedit "$site_file"
```

### 3.3 เลือกวิธีแก้ HTTPS block เดิม

แก้ใน `server { ... }` ที่รับ HTTPS ของโดเมน ERP จริง เก็บ `listen`, `server_name`, ใบ HTTPS, upload limits, timeouts และ `location /` เดิม แล้วเลือกทำวิธีใดวิธีหนึ่งด้านล่าง

#### วิธี A: คอนฟิกเองทีละขั้น

ตัวอย่างนี้ใช้ Nginx บน host เดียวกับ `demo` ที่ publish `11447:8080` ให้แทนพาธตัวอย่างด้วยตำแหน่งจริงที่ Nginx อ่านได้

1. **ให้ Nginx ตรวจใบรับรอง client ของ Gateway** วางบรรทัดต่อไปนี้ในระดับ `server` นอก `location` ใช้ public CA ที่ลงนามใบ client ของ Gateway ส่วน `ssl_certificate` และ `ssl_certificate_key` เดิมยังใช้กับ HTTPS ของเว็บ

   ```nginx
   ssl_client_certificate /home/cpherp/web-server/source/demo/certs/gateway-client-ca.crt.pem;
   ssl_verify_client optional;
   ssl_verify_depth 2;
   ```

   ค่า `optional` ให้ผู้ใช้ทั่วไปเข้าเว็บ ERP ได้โดยไม่ต้องส่งใบ client ขั้นที่ 3 จะบังคับใบ client สำหรับเส้นทาง API

2. **ส่ง headers ที่ ERP ต้องตรวจ** วางบรรทัดต่อไปนี้ในระดับ `server` เดียวกัน ถ้ามี header ชื่อเดียวกันอยู่แล้ว ให้ปรับบรรทัดเดิม ส่วน `include` ให้ชี้ไปยัง `proxy-secret.conf` ที่ตรวจได้ `MATCH`

   ```nginx
   proxy_cache off;
   proxy_set_header Host $host;
   proxy_set_header X-Real-IP $remote_addr;
   proxy_set_header X-Forwarded-For $remote_addr;
   proxy_set_header X-Forwarded-Proto $scheme;
   proxy_set_header X-ERP-TLS-Verify $ssl_client_verify;
   proxy_set_header X-ERP-TLS-Cert $ssl_client_escaped_cert;
   include /home/cpherp/web-server/source/demo/private/proxy-secret.conf;
   ```

   ถ้า `location` ที่ส่งเข้า ERP มี `proxy_set_header` ของตัวเอง ให้รวมชุด headers และ `include` ของ proxy secret ใน `location` นั้นด้วย เพราะ Nginx จะใช้ headers จากระดับนั้นแทนชุดใน `server` ถ้า `location` ที่ส่งเข้า ERP เปิด cache ไว้ ให้เปลี่ยนเป็น `proxy_cache off;` ตรวจ `location /` ด้วย เพราะ ERP อาจรับ API ผ่าน query routing ที่นั่น

3. **บังคับใบ client ที่เส้นทาง API แล้วส่งเข้า ERP** วางสอง `location` นี้ในระดับเดียวกับ `location /` ถ้ามีอยู่แล้วให้แก้ block ที่ตรงกัน ใช้ปลายทาง ERP เดิม และเก็บ `proxy_pass` แบบไม่มี `/` ต่อท้ายเพื่อส่ง URI เดิม

   ```nginx
   location = /api {
       if ($ssl_client_verify != SUCCESS) { return 403; }
       proxy_pass http://127.0.0.1:11447;
   }

   location ^~ /api/ {
       if ($ssl_client_verify != SUCCESS) { return 403; }
       proxy_pass http://127.0.0.1:11447;
   }
   ```

บันทึกไฟล์ แล้วทำข้อ 3.4 และข้อ 4

#### วิธี B: คัดลอก config จาก Gateway

1. ใน Gateway ไปที่ **ตั้งค่า → คู่มือตั้งค่า ERP API** กรอกโดเมน ERP จริงและพอร์ต `11447` จากนั้นเปิด **ปรับที่อยู่ ERP และพาธไฟล์** ใช้ที่อยู่ ERP `127.0.0.1` สำหรับ Nginx บน host เดียวกับ Docker ERP แล้วตรวจพาธเต็มของ public CA ของ Gateway และ `private/proxy-secret.conf` ให้ตรงกับไฟล์ที่ Nginx อ่านได้ ใช้ไฟล์ proxy secret เดิมที่ตรวจได้ `MATCH`
2. เปิด **ตั้งค่า Nginx เดิม → คัดลอก config Nginx** แล้วรวมส่วน client CA, proxy headers, `include` ของ proxy secret และสอง `location` สำหรับ API เข้าใน HTTPS block เดิมตามตำแหน่งในวิธี A
3. ตรวจว่า `location` ที่กำหนด headers เองได้รับชุด headers และ `include` ของ proxy secret ครบตามวิธี A ข้อ 2 แล้วบันทึกไฟล์

### 3.4 เปิดใช้ไฟล์ถ้ายังไม่อยู่ใน sites-enabled

ถ้าไฟล์เปิดใช้ผ่าน `sites-enabled` อยู่แล้ว ไปข้อ 4 ได้เลย สำหรับไฟล์ที่ยังไม่เปิดใช้ ให้ตรวจว่า `nginx.conf` โหลด `sites-enabled` และโดเมนนี้ไม่มีไฟล์ที่เปิดใช้อยู่แล้ว จากนั้นสร้าง symlink ครั้งเดียว

```sh
sudo ln -sT -- "$site_file" "/etc/nginx/sites-enabled/$(basename "$site_file")"
```

## 4. ตรวจแล้วเปิดใช้งาน

สำหรับ host Nginx ให้ตรวจ config และอ่านผลก่อน reload

```sh
sudo nginx -t
```

ถ้าไม่ผ่านหรือมีคำเตือน `conflicting server name` ให้แก้ก่อน เมื่อผลตรวจผ่านและโดเมนไม่มี block ซ้ำ ให้ reload บนเครื่องที่ใช้ systemd

```sh
sudo systemctl reload nginx
```

ถ้าเครื่องจัดการ Nginx ด้วยวิธีอื่น หรือรัน Nginx ใน container ให้ตรวจและ reload ผ่าน service เดิมของเครื่องนั้น แล้วเปิดหน้าเว็บ ERP ผ่านโดเมนจริงและทดสอบ API จาก Gateway ตามขั้นตอนด้านล่าง ถ้า Gateway ยังรายงานปัญหา trusted proxy ให้ตรวจ IP ของ Nginx ที่ PHP เห็นตามข้อ 1 เพราะอาจต่างจาก `127.0.0.1` หลัง Docker NAT

**ถ้าต้องย้อนกลับ** ให้คืนไฟล์จากข้อ 3.2 แล้วทำขั้นตรวจและ reload อีกครั้ง หากเพิ่งเปิดใช้ไฟล์ในข้อ 3.4 ให้เอาออกเฉพาะ symlink ที่เพิ่งเพิ่ม

```sh
sudo cp -p -- "$backup_file" "$site_file"
```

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
