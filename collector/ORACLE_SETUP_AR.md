# دليل تشغيل جامع جروبات الدفعة 24/7 مجاناً على Oracle Cloud Always-Free

هذا الدليل يشرح خطوة بخطوة كيفية تشغيل خدمة `collector` (**للقراءة فقط 100% — Read-Only**) على سيرفر **Oracle Cloud Always-Free ARM VPS** بتكلفة **0 جنيه شهرياً**، وربطها بأمان مع البوت الخاص بدكتور ماركو على Vercel عبر توقيع **HMAC-SHA256**.

---

## 1. قواعد الأمان ومكافحة الحظر (مهم جداً قبل البدء)
1. **خط مصري حقيقي (SIM/eSIM):** لا تستخدم أبداً أرقام وهمية أو VoIP؛ استخدم خط مصري مسجل باسمك ومُفعّل طبيعياً لمدة 7–14 يوم قبل ربطه.
2. **وضع القراءة فقط (`READ_ONLY_ENFORCED = true`):** الكود لا يحتوي على أي دوال إرسال رسائل داخل الجروبات، ولا يقرأ الرسائل الخاصة (DMs) أبداً.
3. **حماية الخصوصية:** يتم إخفاء أرقام التليفونات المصرية (`+201...` / `01...`) والـ `@handles` محلياً على السيرفر قبل وصول أي نص إلى Vercel أو الذكاء الاصطناعي.
4. **قائمة الجروبات المسموحة (`ALLOWED_GROUP_IDS`):** ضع فقط IDs جروبات الدفعة الرسمية (مثل جروب الفرقة الثالثة و A3).

---

## 2. إنشاء سيرفر Oracle Cloud Always-Free (مجاناً للأبد)
1. أنشئ حساباً على [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/) (يتطلب بطاقة بنكية للتحقق فقط ولا يتم خصم أي رسوم على موارد Always Free).
2. من لوحة التحكم: **Compute → Instances → Create Instance**.
3. اختر:
   - **Image:** `Ubuntu 24.04` (أو `22.04`).
   - **Shape:** `VM.Standard.A1.Flex` (Ampere ARM — مجاني حتى 4 OCPUs و 24 GB RAM؛ يكفيك تماماً `1 OCPU / 6 GB RAM`).
4. حمّل ملف مفتاح SSH (`.key`) واضغط **Create**.

---

## 3. تجهيز Docker على السيرفر
اتصل بالسيرفر عبر SSH:
```bash
ssh -i path/to/ssh-key.key ubuntu@<YOUR_VPS_PUBLIC_IP>
```

ثم ثبّت Docker و Docker Compose:
```bash
sudo apt-get update && sudo apt-get upgrade -y
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
docker --version
docker compose version
```

---

## 4. تجهيز المفاتيح وإعدادات Vercel
1. ولّد مفتاح سري قوي لربط السيرفر بـ Vercel:
```bash
openssl rand -hex 32
```
2. في لوحة **Vercel → Project Settings → Environment Variables**، أضف:
   - `COLLECTOR_INGEST_SECRET` = المفتاح السري الذي ولدته.
   - `CALLMEBOT_USER` = يوزرك على تليجرام (مثال `@dr_marko`) بعد إرسال `/start` لبوت `@CallMeBot_txtbot` لتفعيل الرن الفوري عند إلغاء السكاشن.
   - `NTFY_TOPIC` = (اختياري) اسم Topic خاص بك على تطبيق `ntfy`.
3. تأكد من تنفيذ ملف `migration_v7_life_os.sql` في Supabase SQL Editor (ويمكن إضافة `ALTER TABLE collected_group_events ADD COLUMN IF NOT EXISTS message_hash TEXT;` لتسريع منع التكرار).

---

## 5. استخراج Telegram Session String (GramJS — المرحلة الأولى الموصى بها)
1. ادخل على [my.telegram.org](https://my.telegram.org) بالرقم المخصص واحصل على `TG_API_ID` و `TG_API_HASH`.
2. على السيرفر، انسخ مجلد `collector/` ثم أنشئ ملف `.env`:
```bash
cp .env.example .env
nano .env
```
3. املأ القيم التالية داخل `.env`:
   - `VERCEL_INGEST_URL=https://<your-vercel-app>.vercel.app/api/ingest`
   - `COLLECTOR_INGEST_SECRET=<نفس المفتاح في Vercel>`
   - `ALLOWED_GROUP_IDS=-1001234567890,-1009876543210`
   - `TG_API_ID=...`
   - `TG_API_HASH=...`
   - `TG_SESSION_STRING=...` (تستخرجها مرة واحدة بسكربت تسجيل الدخول الخاص بـ GramJS وتضعها هنا).

---

## 6. تشغيل الخدمة 24/7 عبر Docker Compose
```bash
cd collector
docker compose up -d --build
docker compose logs -f
```

ستشاهد رسالة:
```text
[Collector] Starting 24/7 Dental Batch Collector (READ_ONLY_ENFORCED=true, ...)
[Collector:TG] Connected in STRICT READ-ONLY mode (listening to group messages only).
```

---

## 7. تفعيل واتساب اختيارياً في المرحلة الثانية (`Baileys`)
عندما تكون جاهزاً لإضافة جروبات الواتساب:
1. غيّر في ملف `.env`:
```env
ENABLE_WHATSAPP=true
```
2. أعد التشغيل وافتح اللوج لمسح كود الـ QR من الواتساب المخصص (Linked Devices):
```bash
docker compose up -d --build
docker compose logs -f
```
3. تُحفظ جلسة الواتساب تلقائياً داخل المجلد الدائم `./auth_wa` فلا تحتاج لمسح الـ QR مرة أخرى بعد إعادة التشغيل.

---

## 8. التحقق من عمل النظام
- أرسل رسالة تجريبية في جروب مسموح به تحتوي على كلمة أكاديمية مثل: `تنبيه عاجل: سكشن الأوبرا بكره اتلغى`.
- راجع اللوج: `docker compose logs --tail=50` لتتأكد من ظهور `status: "ingested"`.
- ستصلك رسالة فورية على بوت تليجرام الخاص بك (+ رن تلقائي خارج ساعات الهدوء 23:30–06:00 بتوقيت القاهرة)!
