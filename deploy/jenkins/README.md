# Jenkins สำหรับ Gateway

เมื่อ push เข้า `main` ของ `patjawat/erp-gateway` งาน Jenkins จะ build Angular และ Go ด้วย Dockerfile เดิม แล้วเริ่ม service `gateway` จาก image ของ commit นั้นบน server เดิม โดยมีช่วงหยุดสั้น ๆ ระหว่างเปลี่ยน container

## Job ที่ตั้งค่าแล้ว

- Jenkins: <https://jenkins.hospital-erp.org>
- Job: [gateway-main](https://jenkins.hospital-erp.org/job/gateway-main/)
- Definition: `Pipeline script from SCM`, Git repository `https://github.com/patjawat/erp-gateway.git`
- Branch: `*/main`, Script Path: `Jenkinsfile`
- เปิด `GitHub hook trigger for GITScm polling` แล้ว; repository เป็น public จึงไม่ต้องใส่ Git credentials
- ใช้ node เดิม label `built-in` และ `GATEWAY_DEPLOY_DIR=/home/cpherp/web-server/erp-gateway` ตาม `Jenkinsfile`

ตรวจแล้วว่า Jenkins container `jenkins` เข้าถึง Docker daemon ของ Gateway ผ่าน `/var/run/docker.sock` และ mount `/home/cpherp/web-server` จาก host ด้วย absolute path เดียวกัน มี Docker client `29.7.1`, server `29.3.0` และ Compose `5.4.0` ใช้งานได้ จึงไม่ต้องเพิ่ม agent, registry, Node หรือ Go บน host

## เปิด GitHub webhook

ใน repository เปิด **Settings → Webhooks → Add webhook** แล้วตั้งค่า:

- Payload URL: `https://jenkins.hospital-erp.org/github-webhook/`
- Content type: `application/json`
- Events: `Just the push event`
- SSL verification: เปิดใช้งาน
- Active: เปิดใช้งาน

หาก GitHub แสดงหน้า **Confirm access** ให้ผู้ใช้ยืนยัน passkey/2FA ก่อนเพิ่ม webhook หลังบันทึก ให้ตรวจ **Recent Deliveries** ว่าส่งไป Jenkins สำเร็จ

Job ต้องอ่าน `Jenkinsfile` และ `deploy/jenkins/pipeline.sh` จาก `main` หากขึ้น `Unable to find Jenkinsfile from git` หมายถึง commit ที่ job อ่านยังไม่มีไฟล์ pipeline หาก webhook ยังไม่เริ่มงาน ให้กด **Build Now** เพื่อรัน commit ล่าสุดและสร้าง SCM baseline แล้วตรวจการ push ครั้งถัดไป

## สิ่งที่ Pipeline ทำ

1. Checkout `main` แล้วตรวจว่าไม่ใช่ pull request และ commit ตรงกับ `origin/main`
2. ตรวจ Compose ใน directory ที่กำหนด และยืนยันว่า service `gateway` ใช้ image override ที่ส่งให้
3. Build target `gateway` เป็น image เฉพาะ commit และ Jenkins build number พร้อม revision label
4. ใช้ Compose เดิมเริ่มเฉพาะ `gateway` ด้วย `--no-deps --no-build --pull never` รอ health สูงสุด 120 วินาที ตรวจ image ID ของ container และเรียก Gateway healthcheck

ใช้ Compose project `erp-gateway` และ named volumes เดิม โดยไม่เขียนทับ `.env`, Compose files, keys หรือข้อมูล รองรับ `COMPOSE_FILE` และ `COMPOSE_PROJECT_NAME` เดิม หากมีการใช้ overlays หรือกำหนดชื่อ project เอง ต้องส่งค่าเดิมให้ Jenkins job ด้วย

Build ล้มเหลวจะไม่เปลี่ยน container ที่กำลังรัน หาก deploy หรือ healthcheck ล้มเหลว Jenkins จะแสดงผลล้มเหลว ไม่มี automatic rollback และไม่มีการ prune image/volume หรือเรียก ERP, API, TAR และ Updater workflows การรัน job ซ้ำจะสร้าง image จาก source ที่ checkout ในรอบนั้น

หากย้าย Jenkins หรือ Gateway ให้รักษา mount path เดิมทั้งใน Jenkins container และบน Docker host โดยเฉพาะเมื่อ Compose มี bind mounts และยืนยัน project/volume เดิมก่อนรัน

## ตรวจในเครื่องโดยไม่แตะ Docker จริง

รันจาก root ของ repository `gateway`:

```bash
rtk python3 -B -m unittest discover -s deploy/jenkins -p 'test_*.py' -v
rtk sh -n deploy/jenkins/pipeline.sh
```

Tests ใช้ fake Git/Docker ไม่ได้ build หรือ restart container จริง ตรวจผลจริงจาก console ของ Jenkins โดยต้องจบด้วย Gateway healthy, image ID ตรงกับ image ที่ build และ `Finished: SUCCESS` จึงถือว่า build/deploy สำเร็จ การรัน job นี้จะเปลี่ยน container Gateway บนเซิร์ฟเวอร์
