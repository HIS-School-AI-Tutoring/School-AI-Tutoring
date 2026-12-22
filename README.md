# HIS School "AI Tutoring"

A talking AI tutor website for Alhossam Integrated Schools (HBS, HIS, HAS), powered by **Google Gemini** (free tier).

Students type or speak, and the tutor (a portrait avatar whose lips follow the words) answers in text and out loud.

- **Private Tutor:** English, Science and Math, by level. Every mistake is corrected straight away with the reason, and listed under "Corrections so far".
- **Curriculum Tutor:** upload a curriculum (Word, PDF, PowerPoint, text) and ask anything about it. Answers come only from those files and show the file and page or slide.
- **Product Presenter:** the tutor presents a product using only the details you enter.
- **Open Chat:** general questions, with Google Search for up-to-date answers and source links.
- **Library:** PDF (scanned PDFs too), Word, PowerPoint, Excel, CSV, text, pictures, ZIP folders, web links and public Google Drive folders.

The Gemini key **never reaches the browser**: the page talks to this site's small server (`/api/chat`), and the server calls Gemini.

---

## 1. Get a free Gemini key

1. Open https://aistudio.google.com/apikey and sign in with a Google account (a school account works if your admin allows AI Studio).
2. Click **Create API key**, choose or create a project, and copy the key.
3. To see your free limits, open https://aistudio.google.com/rate-limit.

**Free-tier limits.** Google sets a number of requests per minute and per day for each model and project; the exact numbers show on the rate-limit page. Daily limits reset at midnight Pacific time (10 AM Cairo). When the main model's daily limit runs out, the site moves to the fallback model (`gemini-3.5-flash-lite`), and when both are used up, students see: "Today's free AI limit has been reached. It starts again at 10 AM Cairo time". Short per-minute limits are retried automatically. Creating more keys in the same project does not raise the limit.

**Privacy.** On the free tier, Google may use prompts and answers to improve its products. The site shows students a notice not to type personal information. For school-wide use with student data, consider turning on billing for the project (paid tier), where Google does not use the data this way.

## 2. Update your GitHub repository

Your repository already has the earlier version. Replace it with this one:

1. Unzip `HIS-School-AI-Tutoring.zip` on your computer.
2. In your repository on GitHub, click **Add file > Upload files**, then drag in **everything inside** the `HIS-School-AI-Tutoring` folder (`api`, `public`, `server`, `package.json`, `server.js`, `vercel.json`, `README.md`, `.env.example`, `.gitignore`). Files with the same names are replaced.
3. Write a short message such as "Switch to Gemini" and click **Commit changes**.
4. No files need deleting: this version uses the same file names. If your repository has a `package-lock.json` from before, delete it (open it, click the **…** menu, **Delete file**, commit), because the Anthropic package is no longer used.

Hidden files: on macOS, press Cmd+Shift+. in Finder to see `.gitignore` and `.env.example`. Never upload a `.env` file with your key.

## 3. Put it online with Vercel (free)

1. Go to https://vercel.com and sign in with GitHub.
2. Click **Add New > Project** and import your repository. Leave the framework as **Other**.
3. Open **Environment Variables** and add `GEMINI_API_KEY` with your key. Add `ACCESS_CODE` too if you want a code for students.
4. Click **Deploy**. Vercel gives you a public link like `https://his-ai-tutoring.vercel.app`. You can connect a school domain under **Settings > Domains**.

If you change a variable later, open **Deployments**, click the **…** menu on the latest one and choose **Redeploy**.

## Settings (environment variables)

| Name | Needed | What it does |
|---|---|---|
| `GEMINI_API_KEY` | Yes | Your key from AI Studio. |
| `ACCESS_CODE` | Recommended | A code students type before using the site. Empty means open to everyone with the link. |
| `GEMINI_MODEL` | Optional | Main model, default `gemini-3.8-flash`. |
| `GEMINI_FALLBACK_MODEL` | Optional | Used when the main model's daily limit runs out, default `gemini-3.5-flash-lite`. Set `none` to turn off. |
| `MAX_TOKENS` | Optional | Longest reply, default 4096. |
| `WEB_SEARCH` | Optional | `on` (default) or `off`. Uses Google Search for fresh answers and shows Google's search suggestions under them. |
| `RATE_LIMIT_PER_10_MIN` | Optional | Requests per student every 10 minutes, default 40. |
| `PRIVACY_NOTICE` | Optional | `on` (default) shows the "don't type personal information" notice. |
| `GOOGLE_DRIVE_BROWSER_KEY` | Optional | Lets students paste a public Drive folder link. See below. |
| `DID_API_KEY` | Optional | Turns on the realistic talking-video mode. See "Lip-sync". |

## Run it on your computer

Needs Node.js 20.12 or newer. There are no packages to install.

```bash
cp .env.example .env        # put your Gemini key in .env
npm start                   # open http://localhost:3000
```

## Google Drive folders

1. In https://console.cloud.google.com open the same project as your Gemini key (or any project), go to **APIs & Services > Library** and enable **Google Drive API**.
2. Open **Credentials > Create credentials > API key**.
3. Restrict it: **Application restrictions: Websites** with your site address (for example `https://his-ai-tutoring.vercel.app/*`), and **API restrictions: Google Drive API** only.
4. Put it in `GOOGLE_DRIVE_BROWSER_KEY` and redeploy.

Folders must be shared as **Anyone with the link**. Without this key, Drive links show the steps to download the folder as a ZIP and upload it.

## Lip-sync: two modes

**Animated portrait (always on, free).** `lipsync.js` turns each sentence into mouth shapes (15 shapes: closed lips for M/B/P, teeth on lip for F/V, tongue for TH, wide for "ee", round for "oo", open jaw for "a"...) timed to the browser's voice word by word. It reads clearly as the avatar saying the words, but it is one photo being animated, not a filmed face.

**Realistic talking video (optional, paid).** With `DID_API_KEY` set, Settings shows "Realistic talking video". Each reply becomes a D-ID video of the portrait speaking. It looks like real speech, but every reply waits a few seconds and D-ID charges per second. If D-ID fails, the animated portrait takes over.

## Changing the avatar

Replace `public/assets/avatar.webp` (and `avatar.jpg` for D-ID) with another portrait, then edit `AVATAR_CONFIG` at the top of `public/avatar.js`: the picture size, the three points of the mouth line and the two eye ellipses, in pixels.

## Voice

Voice output uses the browser's built-in voices (Chrome, Edge and Safari have English and Arabic). The mic button works in Chrome and Edge; elsewhere students type.

## Where data is kept

Files and products are saved in each student's own browser. Messages go to this site's server and to Google Gemini to produce replies; the server stores nothing.

## Project layout

```
public/            the website
  index.html, app.css, app.js   page, design, chat and tutor logic
  avatar.js, lipsync.js         animated portrait and lip-sync
  parsers.js, lib/              file readers (PDF, Word, PowerPoint, Excel, ZIP)
  platform.js                   connects the page to the server, saves files in the browser
  assets/                       avatar, school photo, the three logos
api/               Vercel functions: chat, config, fetch-url, talk
server/handlers.js the server code (Gemini, link reader, D-ID)
server.js          runs the site on any Node.js host (npm start)
```

---

# بالعربي

موقع **HIS School "AI Tutoring"** شغال دلوقتي بـ **Google Gemini المجاني**، فمش هتدفع حاجة للـ AI.

## 1. مفتاح Gemini مجاني

1. ادخل https://aistudio.google.com/apikey بحساب Google.
2. دوس **Create API key** وانسخ المفتاح.
3. حدودك المجانية بالظبط بتظهر في https://aistudio.google.com/rate-limit.

**الحد المجاني:** فيه عدد أسئلة في الدقيقة وفي اليوم لكل موديل. الحد اليومي بيرجع من الأول الساعة 10 الصبح بتوقيت القاهرة. لما الموديل الأساسي يخلص حده، الموقع بيحوّل لوحده لموديل تاني (Flash-Lite)، ولو الاتنين خلصوا، الطالب بيشوف رسالة إن الحد خلص ويرجع الساعة 10 الصبح. لو الضغط لحظي (في الدقيقة)، الموقع بيعيد المحاولة لوحده.

**الخصوصية:** في الخطة المجانية Google ممكن تستخدم الرسايل في تحسين منتجاتها، فالموقع بيعرض تنبيه للطلاب إنهم ميكتبوش بيانات شخصية.

## 2. تحديث الـ Repository على GitHub

1. فك ضغط `HIS-School-AI-Tutoring.zip`.
2. في الـ Repository دوس **Add file > Upload files**، واسحب **كل اللي جوه** فولدر `HIS-School-AI-Tutoring`. الملفات اللي ليها نفس الاسم هتتبدل.
3. اكتب رسالة زي "Switch to Gemini" ودوس **Commit changes**.
4. مفيش ملفات محتاج تمسحها. بس لو عندك ملف `package-lock.json` من النسخة القديمة امسحه.

ماترفعش أبداً ملف `.env` فيه المفتاح.

## 3. النشر على Vercel

1. ادخل https://vercel.com بحساب GitHub.
2. **Add New > Project** واعمل Import للـ Repository، وسيب الـ Framework على **Other**.
3. في **Environment Variables** ضيف `GEMINI_API_KEY` بالمفتاح، و`ACCESS_CODE` لو عايز كود للطلاب.
4. دوس **Deploy**، وهيديك اللينك العام. ولو غيرت متغير بعدين، اعمل **Redeploy**.

باقي الإعدادات الاختيارية (فولدرات درايف، فيديو D-ID، تغيير الأفاتار) مشروحة فوق بالإنجليزي.
