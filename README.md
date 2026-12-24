# BSM Desk 2

برنامج ويندوز صغير لرؤية كمبيوتر آخر والتحكم به برقمه، مع مكالمات فيديو وصوت ونقل ملفات وتبديل الأدوار.

## الاستخدام
1. شغّل `BSM-Desk.exe` نفسه على الجهازين. لا يحتاج إلى تثبيت.
2. إذا سأل جدار حماية ويندوز، اختر السماح على الشبكات الخاصة.
3. اكتب رقم الجهاز الآخر، ثم اختر التحكم أو مكالمة فيديو أو مكالمة صوتية أو إرسال ملفات.
4. يوافق صاحب الجهاز الآخر على الطلب.

على نفس الشبكة لا يلزم خادم. بين شبكتين مختلفتين يستخدم البرنامج خادم الأرقام `bsm-desk` على Cloudflare، وعنوانه مضمّن في الملف (الكود في مجلد `worker`).

## حدود معروفة
- لا يوجد خادم ترحيل، لذلك قد لا يتم الاتصال عبر بعض الشبكات المقيّدة.
- تُعرض الشاشة الرئيسية فقط، ولا يمكن التحكم بنوافذ صلاحيات المدير وشاشة القفل.
- الملف غير موقّع، فقد يظهر تحذير SmartScreen.
- يستخدم WebView2 الموجود في ويندوز 11 وأغلب أجهزة ويندوز 10.

## Building
Go is the only requirement: `./build.sh` writes `dist/BSM-Desk.exe`. Set `SERVER=wss://.../` to use another numbers server.
A folder named `BSM-Desk-data` beside the exe keeps that copy's settings and number separate.
Numbers server: `cd worker && npx wrangler deploy`.
Tests: `go test .`, and `test/e2e.js` runs two copies on virtual Linux screens.
