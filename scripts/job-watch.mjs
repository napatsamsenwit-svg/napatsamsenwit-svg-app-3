// เช็กงาน Work and Travel ใหม่ แล้วแจ้งเตือนทาง LINE
// ใช้: node scripts/job-watch.mjs   (ต้องมี LINE_CHANNEL_ACCESS_TOKEN และ LINE_USER_ID ถ้าจะส่งจริง)
// เกณฑ์ต่าง ๆ (รัฐ ค่าแรง รายชื่อเฝ้า วันสำคัญ) อยู่ใน job-watch.config.json
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { spawn } from "node:child_process";

const CFG = JSON.parse(readFileSync("job-watch.config.json", "utf8"));
const STATE = process.env.STATE_FILE ?? ".job-watch/seen.json";
const FEED = ".job-watch/acadex-feed.json";
const FEED_STATUS = ".job-watch/acadex-status.json";
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const DAY = 24 * 3600 * 1000;

const decode = (s) =>
  s.replace(/&#8211;/g, "–").replace(/&amp;/g, "&").replace(/&#038;/g, "&").replace(/&#8217;/g, "'").replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#039;/g, "'");
const clean = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

async function get(url) {
  const r = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "accept-language": "th-TH,th;q=0.9,en;q=0.8", "upgrade-insecure-requests": "1", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "none" },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`${url} -> ${r.status}`);
  return r.text();
}

// ---------- ดึงงานจากแต่ละเว็บ ----------
// งานทุกชิ้นมี: key, site, text, link, wageText, open(true/false), emp, city, seats(ถ้ามี)

// ดึงจากเว็บ Acadex จริง (เว็บนี้บล็อกเซิร์ฟเวอร์ GitHub เลยให้เครื่อง Mac ดึงแล้วส่งไฟล์ขึ้นมา)
async function acadexFetch() {
  const url = "https://www.acadexthailand.com/program/work-and-travel-summer/";
  const html = await get(url);
  const jobs = [];
  for (const block of html.split('<div class="bottom_listdetail">').slice(1)) {
    const id = block.match(/data-pro_id="(\d+)"/)?.[1];
    const title = block.match(/bottom_listdetail_ti">([^<]+)</)?.[1];
    if (!id || !title) continue;
    const place = clean(block.match(/bottom_listdetail_lo[^>]*>(.*?)<\/div>/s)?.[1] ?? "");
    const wage = clean(block.match(/program_prict">(.*?)<\/div>/s)?.[1] ?? "");
    const link = block.match(/href="(https:\/\/www\.acadexthailand\.com\/location\/[^"]+)"/)?.[1] ?? url;
    const open = block.includes('program_top_available">Available');
    const seats = block.match(/program_bot_available">([^<]*)</)?.[1]?.trim() ?? "";
    jobs.push({ key: `acadex:${id}`, site: "Acadex", wageText: wage, open, seats, text: `${decode(title)}\n${place} · ${wage}`, link });
  }
  return jobs;
}

async function acadex() {
  if (existsSync(FEED_STATUS)) {
    const st = JSON.parse(readFileSync(FEED_STATUS, "utf8"));
    if (!st.ok) throw new Error(st.error);
  }
  if (!existsSync(FEED)) throw new Error("ยังไม่มีไฟล์จากเครื่อง Mac (acadex-feed.json)");
  return JSON.parse(readFileSync(FEED, "utf8")).map((j) => {
    const [first, rest = ""] = j.text.split("\n");
    return { ...j, open: j.open ?? false, emp: first.replace(/\s*\(.*$/, "").split(",")[0], city: rest.split(",")[0].trim() };
  });
}

async function ihappy() {
  const url = "https://www.ihappyeducation.com/job-location-summer/";
  const html = await get(url);
  const jobs = [];
  const rowsAll = html.match(/<tr[\s\S]*?<\/tr>/g) ?? [];
  const yearOf = (row) => row.match(/class="column-5"[^>]*>([\s\S]*?)<\/td>/)?.[1]?.match(/20\d\d/)?.[0] ?? "";
  const season = rowsAll.map(yearOf).filter(Boolean).sort().at(-1); // ปีล่าสุดในตาราง ไม่นับแถวปีเก่า
  for (const row of rowsAll) {
    if (yearOf(row) !== season) continue;
    const col = (n) => row.match(new RegExp(`class="column-${n}"[^>]*>([\\s\\S]*?)</td>`))?.[1];
    const company = clean(col(6) ?? "");
    if (!company) continue;
    const city = clean(col(7) ?? "");
    const state = clean(col(8) ?? "");
    const [pos, ...rest] = (col(9) ?? "").split(/<br\s*\/?>/);
    const position = clean(pos);
    const seats = clean(rest.join(" "));
    const wage = clean(col(10) ?? "");
    const link = row.match(/href="\s*([^"\s]+)\s*"/)?.[1] ?? url;
    jobs.push({
      key: `ihappy:${season}:${company}|${city}|${state}|${position}`.toLowerCase(),
      site: "iHappy",
      wageText: wage,
      open: /available-1/i.test(col(1) ?? ""),
      emp: company,
      city,
      text: `${company} – ${position}\n${city}, ${state} · ${wage}${seats ? ` · ${seats}` : ""}`,
      link,
    });
  }
  return jobs;
}

async function newstep() {
  const r = await fetch("https://api.newstepthailand.com/api/v1/employers/find", {
    headers: { "x-api-key": "byssczyjywbbnfsumuejahcuspzobsod", "user-agent": UA },
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok) throw new Error(`New Step -> ${r.status}`);
  const list = (await r.json()).data ?? [];
  return list
    .filter((e) => ["SUMMER", "ALL"].includes(e.seasonType) && e.isActive !== false && e.isDelete !== true)
    .map((e) => ({
      key: `newstep:${e.id}`,
      site: "New Step",
      wageText: "",
      open: e.statusOfEmployers === "เปิดรับสมัคร",
      emp: String(e.name).trim(),
      city: e.city?.name ?? "",
      text: `${String(e.name).trim()}\n${e.city?.name ?? ""}, ${e.state?.name ?? ""}${e.houseCost ? ` · ที่พัก${e.houseCost}` : ""}`,
      link: `https://newstepthailand.com/jobs/${e.slug}`,
    }));
}

// ---------- เกณฑ์ความสำคัญ ----------
const maxWage = (t) => Math.max(0, ...[...t.replace(/\(\s*OT[^)]*\)/gi, "").matchAll(/\$\s*(\d+(?:\.\d+)?)/g)].map((m) => +m[1]).filter((n) => n <= 100));
const WATCH = CFG.watch.map((w) => [new RegExp(w.pattern), w.label, w.note ?? ""]);
// จุดเด่น/รีวิวของนายจ้างที่อยู่ในรายการเฝ้าพิเศษ (แนบท้ายข้อความแจ้งเตือน)
const watchNotes = (text) => {
  const t = text.toLowerCase().replace(/[‘’]/g, "'");
  return [...new Set(WATCH.filter(([re, , n]) => n && re.test(t)).map(([, , n]) => n))];
};

function reasons(j) {
  const r = [];
  const text = j.text.toLowerCase().replace(/[‘’]/g, "'");
  for (const [re, label] of WATCH) if (re.test(text)) r.push(`⭐ เฝ้าพิเศษ: ${label}`);
  for (const s of CFG.favStates) if (text.includes(s.toLowerCase())) r.push(`รัฐ ${s[0].toUpperCase()}${s.slice(1)}`);
  const w = maxWage(j.wageText ?? "");
  if (w > CFG.minWageAbove) r.push(`ค่าแรง $${w}/ชม.`);
  return r;
}
const isFav = (j) => reasons(j).some((x) => !x.startsWith("⭐"));
// ค่าแรงต่ำกว่าเกณฑ์ (และไม่ใช่งานสำคัญ) รวมเป็นก้อนเดียว ส่วนค่าแรงที่ไม่ทราบ (New Step) ถือว่าสำคัญพอจะเด้งเดี่ยว
const isLowWage = (j) => {
  const w = maxWage(j.wageText ?? "");
  return w > 0 && w < CFG.batchBelowWage && !reasons(j).length;
};

const STOP = new Set(["the", "inc", "llc", "co", "company", "and", "at", "of", "hap"]);
const toks = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w && !STOP.has(w));
const empKey = (j) => {
  const t = toks(j.emp).slice(0, 2).join(" "), c = toks(j.city)[0] ?? "";
  return t && c ? `${t}|${c}` : "";
};

// ---------- ส่ง LINE ----------
// ใช้ Telegram อย่างเดียว: ถ้าตั้ง Telegram ไว้ ทุกข้อความ (ระบบ สรุปรายวัน เตือนพัง) ส่งเข้า Telegram ไม่ส่ง LINE
async function pushMany(texts) {
  if (tgReady()) return tgSend(texts);
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  const to = process.env.LINE_USER_ID;
  for (let i = 0; i < texts.length; i += 5) {
    const messages = texts.slice(i, i + 5).map((t) => ({ type: "text", text: t.slice(0, 4900) }));
    if (!token || !to) { console.log("(ยังไม่ได้ตั้งค่า LINE แสดงข้อความแทน)\n" + messages.map((m) => m.text).join("\n-----\n")); continue; }
    const r = await fetch("https://api.line.me/v2/bot/message/push", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ to, messages }),
    });
    if (!r.ok) throw new Error(`LINE ${r.status}: ${await r.text()}`);
  }
}
const pushLine = (t) => pushMany([t]);

// ส่งถึงเพื่อนทุกคนที่แอดบอท (ใช้กับแจ้งงานใหม่) ถ้าส่งไม่ได้ (เช่น โควตาเต็ม) ส่งเข้าบัญชีเจ้าของแทน จะได้ไม่พลาดและไม่วนส่งซ้ำ
async function broadcastMany(texts) {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return pushMany(texts);
  for (let i = 0; i < texts.length; i += 5) {
    const chunk = texts.slice(i, i + 5);
    const r = await fetch("https://api.line.me/v2/bot/message/broadcast", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ messages: chunk.map((t) => ({ type: "text", text: t.slice(0, 4900) })) }),
    });
    if (!r.ok) {
      const why = `LINE ${r.status}: ${(await r.text()).slice(0, 120)}`;
      console.error("broadcast ล้มเหลว:", why);
      await pushMany([`⚠️ ส่งถึงเพื่อนทุกคนไม่สำเร็จ (${why}) ส่งเข้าบัญชีคุณคนเดียวแทน`, ...texts.slice(i)]);
      return;
    }
  }
}
// ---------- ส่ง Telegram (ฟรี ไม่จำกัด) ไปที่ช่องที่ตั้งไว้ใน config (telegramChannel) ----------
const tgReady = () => Boolean(process.env.TELEGRAM_BOT_TOKEN && CFG.telegramChannel);
async function tgCall(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(`Telegram ${method} ${r.status}: ${String(j.description ?? "").slice(0, 150)}`);
  return j.result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RING = CFG.urgentRings ?? 10;
// เด้งเตือนซ้ำให้ครบ RING ครั้ง (ข้อความแรกนับเป็นครั้งที่ 1) กดข้อความสั้นแล้วพาไปที่ข้อความงาน
async function tgRing(replyTo, name, from = 2) {
  for (let n = from; n <= RING; n++) {
    await sleep(1100);
    await tgCall("sendMessage", { chat_id: CFG.telegramChannel, text: `🚨 ด่วน! (${n}/${RING}) ${name}`, reply_to_message_id: replyTo }).catch((e) => console.error(e.message));
  }
}
async function tgSend(texts) {
  const ids = [];
  for (const t of texts) {
    const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: CFG.telegramChannel, text: t.slice(0, 4000), disable_web_page_preview: true }),
    });
    if (!r.ok) throw new Error(`Telegram ${r.status}: ${(await r.text()).slice(0, 150)}`);
    ids.push((await r.json()).result?.message_id);
  }
  return ids;
}

async function lineQuota() {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token || tgReady()) return null;
  try {
    const H = { authorization: `Bearer ${token}` };
    const q = await (await fetch("https://api.line.me/v2/bot/message/quota", { headers: H })).json();
    const u = await (await fetch("https://api.line.me/v2/bot/message/quota/consumption", { headers: H })).json();
    return typeof u.totalUsage === "number" ? { limit: q.type === "limited" ? q.value : null, used: u.totalUsage } : null;
  } catch { return null; }
}

const fmt = (j) => `[${j.site}] ${j.text}${j.open === false ? " · ❌ เต็มแล้ว (สมัครไม่ได้)" : j.seats ? ` · 🪑 เหลือ ${j.seats} ที่` : " · 🪑 เว็บไม่ระบุจำนวนที่"}\n${j.link}${watchNotes(j.text).map((n) => `\n📝 รีวิว/จุดเด่น: ${n}`).join("")}`;

// ---------- โหมดดึงข้อมูล Acadex บน Mac ----------
if (process.argv.includes("--fetch-acadex")) {
  mkdirSync(".job-watch", { recursive: true });
  const setStatus = (st) => {
    const text = JSON.stringify(st);
    if (!existsSync(FEED_STATUS) || readFileSync(FEED_STATUS, "utf8") !== text) writeFileSync(FEED_STATUS, text);
  };
  try {
    const jobs = await acadexFetch();
    if (jobs.length < 20) throw new Error(`เจอแค่ ${jobs.length} งาน หน้าเว็บอาจเปลี่ยน`);
    // ⚡ แจ้งด่วนจาก Mac ทันที (ไม่ต้องรอ GitHub ~1 นาที): งานสำคัญที่เพิ่งเปิดหรือเพิ่งขึ้นใหม่
    const prevFeed = (() => { try { return JSON.parse(readFileSync(FEED, "utf8")); } catch { return null; } })();
    const prevSt = (() => { try { return JSON.parse(readFileSync(FEED_STATUS, "utf8")); } catch { return {}; } })();
    const fast = Object.fromEntries(Object.entries(prevSt.fast ?? {}).filter(([, t]) => Date.now() - t < 60 * 60e3));
    const tokFile = `${process.env.HOME}/.jobwatch-telegram`;
    if (!process.env.TELEGRAM_BOT_TOKEN && existsSync(tokFile)) process.env.TELEGRAM_BOT_TOKEN = readFileSync(tokFile, "utf8").trim();
    if (prevFeed?.length >= 20 && tgReady()) {
      const was = new Map(prevFeed.map((j) => [j.key, j.open]));
      for (const j of jobs) if (!j.open) delete fast[j.key]; // เต็มแล้ว: ถ้ากลับมาเปิดอีกจะแจ้งไวใหม่
      const hot = jobs.filter((j) => j.open && was.get(j.key) !== true && !fast[j.key] && reasons(j).length);
      // เปิดหน้างานบน Mac ทันที (เบราว์เซอร์หลักของเครื่อง) + เสียงเตือน ไม่ต้องรอกดลิงก์ในมือถือ
      if (process.platform === "darwin" && CFG.macOpenPage !== false) {
        for (const j of hot.slice(0, 5)) spawn("open", [j.link], { detached: true, stdio: "ignore" }).unref();
        if (hot.length) spawn("afplay", ["/System/Library/Sounds/Sosumi.aiff"], { detached: true, stdio: "ignore" }).unref();
      }
      for (const j of hot.slice(0, 5)) {
        const head = was.has(j.key) ? "🚨♻️ ที่ว่างหลุดกลับมา" : "🚨🚨 ด่วน! งานใหม่";
        try {
          const m = await tgCall("sendMessage", { chat_id: CFG.telegramChannel, text: `${head} (${reasons(j).join(" + ")}) 🚨\n⚡ แจ้งไวจาก Mac รีบกดสมัครเลย\n\n${fmt(j)}`, disable_web_page_preview: true });
          fast[j.key] = Date.now();
          await tgRing(m.message_id, j.text.split("\n")[0].slice(0, 80));
        } catch (e) { console.error("แจ้งด่วนจาก Mac ไม่ได้:", e.message); }
      }
    }
    writeFileSync(FEED, JSON.stringify(jobs));
    setStatus({ ok: true, ...(Object.keys(fast).length ? { fast } : {}) });
    console.log(`acadex: ดึงได้ ${jobs.length} งาน`);
  } catch (e) {
    setStatus({ ok: false, error: String(e.message ?? e) });
    console.error("acadex ล้มเหลว:", e.message ?? e);
  }
  process.exit(0);
}

// ---------- แจ้งเตือนเมื่อสคริปต์พังทั้งรอบ (เรียกจาก workflow ตอน failure) ----------
if (process.argv.includes("--notify-crash")) {
  const F = ".job-watch/crash.json";
  const last = existsSync(F) ? JSON.parse(readFileSync(F, "utf8")).at ?? 0 : 0;
  if (Date.now() - last > 6 * 3600e3) { // กันข้อความรัว: แจ้งไม่เกิน 6 ชั่วโมงละครั้ง
    mkdirSync(".job-watch", { recursive: true });
    writeFileSync(F, JSON.stringify({ at: Date.now() }));
    await pushLine(`🛑 ระบบแจ้งเตือนงานทำงานผิดพลาด\nช่วงนี้อาจพลาดงานใหม่ ให้บอก Claude ให้เข้าไปแก้ทันที\n${process.env.RUN_URL ?? ""}`).catch(() => {});
  }
  process.exit(0);
}

// โพสต์ใหม่ของ iHappy (ขึ้นก่อนตารางงานหลายชั่วโมง) ใช้เป็นสัญญาณเตือนล่วงหน้า
const decodeHtml = (t) => t.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
async function ihappyPosts() {
  const r = JSON.parse(await get("https://www.ihappyeducation.com/wp-json/wp/v2/posts?categories=33&per_page=40&orderby=date&_fields=id,link,title"));
  if (!Array.isArray(r) || r.length < 5) throw new Error("อ่านโพสต์ iHappy ไม่ได้");
  return r.map((p) => ({ id: p.id, link: p.link, title: decodeHtml(p.title?.rendered ?? "") }));
}

// ---------- ดึงข้อมูลทุกเว็บ ----------
const postsPromise = ihappyPosts().catch((e) => { console.error("posts:", e.message); return null; });
const results = await Promise.allSettled([acadex(), ihappy(), newstep()]);
const posts = await postsPromise;
const names = ["acadex", "ihappy", "newstep"];
const okJobs = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));

if (process.argv.includes("--list-watch")) { // ดูว่านายจ้างในรายการเฝ้าพิเศษตอนนี้มีเปิดหรือเต็มที่ไหนบ้าง
  for (const w of CFG.watch) {
    const re = new RegExp(w.pattern);
    const m = okJobs.filter((j) => re.test(j.text.toLowerCase().replace(/[‘’]/g, "'")));
    console.log(`${m.length ? "●" : "○"} ${w.label}${m.length ? ` → ${m.map((j) => `${j.site}:${j.open ? "เปิด" : "เต็ม"}`).join(" ")}` : ""}`);
  }
  process.exit(0);
}
if (process.env.LINE_DIGEST) {
  const part = (site) =>
    okJobs.filter((j) => j.site === site && j.open && isFav(j)).sort((a, b) => maxWage(b.wageText ?? "") - maxWage(a.wageText ?? "")).map((j) => `• ${j.text.replace("\n", " — ")}${j.seats ? ` · เหลือ ${j.seats} ที่` : ""}\n${j.link}`);
  const a = part("Acadex"), h = part("iHappy");
  await pushMany([
    `⭐🚨 สรุปงานน่าสนใจ ณ ตอนนี้\n(Alaska หรือค่าแรงเกิน $${CFG.minWageAbove} และยังเปิดอยู่)\n\n[Acadex] ${a.length} งาน\n${a.join("\n\n") || "ไม่มี"}`,
    `[iHappy] ${h.length} งาน\n${h.join("\n\n") || "ไม่มี"}`,
    `👀 รายชื่อที่เฝ้ารอ (ถ้าโผล่จะเด้งทันที)\n\n${CFG.watch.map((w) => `• ${w.label}`).join("\n")}`,
  ]);
  process.exit(0);
}

if (process.env.LINE_TEST && tgReady()) {
  // ทดสอบ Telegram: ส่งงานด่วนตัวอย่าง 1 งาน แล้วเด้งเตือนครบ 10 ครั้ง แบบเดียวกับงานจริง
  const fav = okJobs.find((j) => j.open && isFav(j)) ?? okJobs.find((j) => j.open);
  const m = await tgCall("sendMessage", { chat_id: CFG.telegramChannel, text: `🧪 ทดสอบระบบ (ไม่ใช่งานจริง)\n🚨🚨 ด่วน! งานใหม่ 🚨🚨\n\n${fmt(fav)}`, disable_web_page_preview: true });
  await tgRing(m.message_id, `ทดสอบ: ${fav.text.split("\n")[0].slice(0, 60)}`);
  console.log("ทดสอบ Telegram: ส่งแล้ว", RING, "ครั้ง");
} else if (process.env.LINE_TEST) {
  const sample = okJobs.filter((j) => j.open).slice(0, 3);
  const fav = okJobs.find((j) => j.open && isFav(j));
  await pushMany([
    `🧪 ตัวอย่างข้อความแจ้งเตือน (ทดสอบ ไม่ใช่งานใหม่จริง)\n\n🆕 งานใหม่\n${sample.map(fmt).join("\n\n")}`,
    ...(fav ? [`🧪 ตัวอย่างแบบสำคัญ\n🚨🚨 ด่วน! งานใหม่ (${reasons(fav).join(" + ")}) 🚨🚨\n\n${fmt(fav)}`] : []),
  ]);
}

// ---------- ความจำ (state) ----------
const now = new Date().toISOString();
let state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
if (!state.jobs) state = { jobs: {}, seeded: {}, blocked: state.blocked ?? {}, events: [], reminders: {} }; // ย้ายจากแบบเก่า: รอบนี้เก็บค่าเริ่มต้นเงียบ ๆ
state.events ??= []; state.tgMsgs ??= []; state.reminders ??= {}; state.blocked ??= {}; state.failN ??= {}; state.posts ??= {};

const norm = (x) => String(x).toLowerCase().replace(/\s/g, "");
const allowed = (site) => !CFG.alertSites || CFG.alertSites.some((x) => norm(x) === norm(site)); // แจ้งเตือนเฉพาะเว็บที่เลือกไว้ใน config (alertSites)
const fresh = [], reopened = [], alerts = [], pub = [], pubKeys = [];
const addPub = (text, keys = []) => { pub.push(text); pubKeys.push(keys); }; // alerts = ข้อความระบบ (ถึงเจ้าของคนเดียว), pub = แจ้งงาน (ถึงเพื่อนทุกคน)
results.forEach((res, i) => {
  const name = names[i];
  if (res.status === "rejected" || res.value.length < 20) {
    const why = String(res.reason?.message ?? res.reason ?? `เจอแค่ ${res.value.length} งาน`);
    console.error(`${name}: อ่านไม่สำเร็จหรือหน้าเว็บเปลี่ยน`, why);
    state.failN[name] = (state.failN[name] ?? 0) + 1;
    if (state.failN[name] >= 3 && !state.blocked[name] && allowed(name)) { // พังติดกัน 3 รอบถึงแจ้ง (กันสัญญาณสะดุดชั่วคราว) และแจ้งครั้งเดียว
      state.blocked[name] = true;
      alerts.push(`⚠️ เช็กเว็บ ${name} ไม่ได้ (${why})${/40[13]|429/.test(why) ? "\nเว็บอาจบล็อกเราอยู่" : ""}`);
    }
    return;
  }
  state.failN[name] = 0;
  if (state.blocked[name]) { delete state.blocked[name]; if (allowed(name)) alerts.push(`✅ เว็บ ${name} กลับมาเช็กได้ปกติแล้ว`); }
  const first = !state.seeded[name];
  // แถวที่รหัสซ้ำกัน (ตำแหน่งเดียวกันลงหลายแถว) รวมเป็นงานเดียว ถือว่าเปิดถ้ามีแถวใดแถวหนึ่งเปิด กันป้ายเปิด/เต็มสลับไปมา
  const uniq = new Map();
  for (const j of res.value) uniq.set(j.key, uniq.has(j.key) ? { ...uniq.get(j.key), open: uniq.get(j.key).open || j.open } : j);
  for (const j of uniq.values()) {
    const prev = state.jobs[j.key];
    const meta = { t: j.text.split("\n")[0].slice(0, 90), l: j.link, f: isFav(j) ? 1 : 0, s: j.site };
    if (!prev) {
      state.jobs[j.key] = { ...meta, first: now, tracked: !first, open: j.open, fullAt: null, reopens: 0 };
      if (!first && allowed(j.site)) fresh.push(j);
    } else {
      Object.assign(prev, meta);
      if (prev.open && !j.open) { prev.open = false; prev.fullAt = now; }
      else if (!prev.open && j.open) { prev.open = true; prev.reopens++; prev.reopenedAt = now; if (allowed(j.site)) reopened.push(j); state.events.push({ k: j.key, at: now }); }
    }
  }
  state.seeded[name] = true;
  console.log(`${name}: ${res.value.length} งาน${first ? " (รอบแรก เก็บไว้เฉย ๆ ไม่แจ้งเตือน)" : ""}`);
});
state.events = state.events.slice(-200);

// iHappy: โพสต์ใหม่ที่ยังไม่ขึ้นตาราง
if (posts) {
  const seedP = Object.keys(state.posts).length === 0;
  const newP = posts.filter((p) => !state.posts[p.id]);
  state.posts = Object.fromEntries(posts.map((p) => [p.id, 1]));
  if (!seedP && newP.length && allowed("iHappy")) {
    const byT = new Map();
    for (const p of newP) byT.set(p.title, [...(byT.get(p.title) ?? []), p]);
    const entries = [...byT];
    for (const [title, ps] of entries.slice(0, 8)) {
      const rs = reasons({ text: title.replace(/\//g, ", "), wageText: "" });
      addPub(`${rs.length ? `🚨🚨 ด่วน! iHappy เพิ่งโพสต์ (${rs.join(" + ")}) 🚨🚨` : "📝 iHappy เพิ่งโพสต์งานใหม่"}\n(ตารางงานอาจยังไม่อัปเดต รอสักพัก)\n\n${title}${ps.length > 1 ? ` · ${ps.length} ตำแหน่ง` : ""}\n${ps[0].link}${watchNotes(title.replace(/\//g, ", ")).map((n) => `\n📝 รีวิว/จุดเด่น: ${n}`).join("")}`);
    }
    if (entries.length > 8) addPub(`📝 iHappy โพสต์งานใหม่อีก ${entries.length - 8} รายการ ดูในเว็บ`);
  }
}

// เช็กว่า Mac ยังส่งข้อมูล Acadex มาอยู่ไหม
const ev = process.env.GH_EVENT;
if (process.env.MAC_AT) state.macAt = Number(process.env.MAC_AT) * 1000;
else if (ev === "push" || !state.macAt) state.macAt = Date.now();
const macAge = Date.now() - state.macAt;
if (macAge > 60 * 60e3 && !state.macStale && ev === "schedule") {
  state.macStale = true;
  alerts.push(`⚠️ Mac ไม่ได้ส่งข้อมูล Acadex มา ${Math.round(macAge / 60e3)} นาทีแล้ว (เครื่องอาจปิด แบตหมด หรือเน็ตหลุด) เช็กเครื่องหน่อย`);
} else if (state.macStale && macAge < 15 * 60e3) {
  delete state.macStale;
  alerts.push("✅ Mac กลับมาส่งข้อมูลปกติแล้ว");
}

// ---------- พิมพ์ "ระบบ" ในแชท Telegram: ตอบสถานะ + แก้ข้อความงานเดิมว่าเต็มหรือยัง ----------
const CMDS = ["ระบบ", "ตรวจ", "สถานะ", "/status", "/start"];
const ictTime = () => new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
async function refreshOldMessages() {
  let edited = 0, full = 0;
  const when = ictTime();
  for (const m of state.tgMsgs) {
    const js = m.keys.map((k) => state.jobs[k]).filter(Boolean);
    if (!js.length) continue;
    const closed = js.filter((j) => !j.open).length;
    full += closed;
    const st = js.map((j) => (j.open ? "o" : "f")).join("");
    if (st === m.st) continue; // สถานะไม่เปลี่ยน ไม่ต้องแก้
    const head = js.length === 1
      ? (js[0].open ? `🟢 ยังเปิดรับอยู่ (เช็กล่าสุด ${when})` : `🔴 เต็มแล้ว (เช็กล่าสุด ${when})`)
      : `📌 สถานะล่าสุด (${when}): เปิด ${js.length - closed} · เต็ม ${closed}\n` + js.map((j) => `${j.open ? "🟢" : "🔴"} ${j.t}`).join("\n");
    try {
      await tgCall("editMessageText", { chat_id: CFG.telegramChannel, message_id: m.id, text: `${head}\n━━━━━━━━━━\n${m.text}`.slice(0, 4090), disable_web_page_preview: true });
      m.st = st; edited++;
    } catch (e) {
      if (/not found|can't be edited/i.test(e.message)) m.dead = true; // ข้อความถูกลบไปแล้ว
      else if (!/not modified/i.test(e.message)) console.error(e.message);
    }
  }
  state.tgMsgs = state.tgMsgs.filter((m) => !m.dead);
  return { edited, full, total: state.tgMsgs.reduce((n, m) => n + m.keys.length, 0) };
}
if (tgReady()) {
  try {
    const ups = await tgCall("getUpdates", { offset: (state.tgOffset ?? 0) + 1, timeout: 0, allowed_updates: ["message"] });
    if (ups.length) state.tgOffset = ups.at(-1).update_id;
    const asked = ups.some((u) => String(u.message?.chat?.id) === String(CFG.telegramChannel) && CMDS.includes((u.message?.text ?? "").trim().toLowerCase()));
    if (asked) {
      const r = await refreshOldMessages();
      const cnt = (site) => { const a = okJobs.filter((j) => j.site === site); return `${site} เปิด ${a.filter((j) => j.open).length}/${a.length}`; };
      const bad = Object.keys(state.blocked);
      const macM = Math.round((Date.now() - state.macAt) / 60e3);
      await tgCall("sendMessage", {
        chat_id: CFG.telegramChannel,
        text: [
          bad.length || macM > 25 ? "🟡 ตอนนี้ระบบไม่หลุด แต่มีบางส่วนต้องดู" : "🟢 ตอนนี้ระบบไม่หลุด ทำงานปกติดี",
          `🕒 เช็กเมื่อ ${ictTime()}`,
          "",
          ...(bad.length ? [`⚠️ อ่านเว็บไม่ได้: ${bad.join(", ")}`] : ["✅ อ่านข้อมูลทั้ง 3 เว็บได้ปกติ"]),
          macM > 25 ? `⚠️ Mac ไม่ได้ส่งข้อมูล Acadex มา ${macM} นาที` : "✅ Mac ส่งข้อมูล Acadex ปกติ",
          `📊 ${cnt("Acadex")} · ${cnt("iHappy")} · ${cnt("New Step")}`,
          "",
          `✏️ อัปเดตข้อความงานเดิมในแชทแล้ว ${r.edited} ข้อความ`,
          `(งานที่เคยแจ้ง ${r.total} งาน ตอนนี้เต็มแล้ว ${r.full} งาน · ข้อความที่สถานะไม่เปลี่ยนจะไม่ถูกแก้)`,
        ].join("\n"),
      });
    }
  } catch (e) { console.error("เช็กคำสั่งจาก Telegram ไม่ได้:", e.message); }
}

// ---------- แจ้งเตือนทันที ----------
const outbox = [...alerts];

// รายงานประจำวันสั้น ๆ ทุกเช้า (หลัง 8 โมงเวลาไทย = 9 โมงเวลาจีน) ให้รู้ว่าระบบยังไม่หลุด แม้ไม่มีงานใหม่
{
  const ict = new Date(Date.now() + 7 * 3600e3), day = ict.toISOString().slice(0, 10);
  if (CFG.heartbeat !== false && ict.getUTCHours() >= 8 && state.hbDay !== day) {
    state.hbDay = day;
    const cnt = (site) => { const a = okJobs.filter((j) => j.site === site); return `${site} เปิด ${a.filter((j) => j.open).length}/${a.length}`; };
    const newDay = Object.values(state.jobs).filter((x) => x.tracked && Date.parse(x.first) > Date.now() - DAY).length;
    const back = state.events.filter((e) => Date.parse(e.at) > Date.now() - DAY).length;
    const macM = Math.round((Date.now() - state.macAt) / 60e3);
    const bad = Object.keys(state.blocked);
    outbox.push([
      `${bad.length || macM > 25 ? "🟡" : "🟢"} รายงานประจำวัน ${day}: ระบบยังทำงานอยู่`,
      macM > 25 ? `⚠️ Mac เงียบไป ${macM} นาที (Acadex จะไม่ถูกตรวจจนกว่า Mac จะกลับมา)` : "✅ Mac ทำงานปกติ",
      bad.length ? `⚠️ อ่านเว็บไม่ได้: ${bad.join(", ")}` : "✅ อ่านได้ครบ 3 เว็บ",
      `📊 ${cnt("Acadex")} · ${cnt("iHappy")} · ${cnt("New Step")}`,
      `🆕 งานใหม่ 24 ชม.: ${newDay} · ♻️ ที่ว่างกลับมา: ${back}`,
      "",
      "ถ้าเช้าไหนไม่มีข้อความนี้ แปลว่าระบบอาจหลุด พิมพ์ \"ระบบ\" เพื่อเช็ก",
    ].join("\n"));
  }
}

// รวมงานของนายจ้างเดียวกันที่ลงหลายเว็บในรอบเดียวเป็นข้อความเดียว
const groups = new Map();
for (const j of fresh) {
  const k = empKey(j) || j.key;
  groups.set(k, [...(groups.get(k) ?? []), j]);
}
const otherSites = (g, k) =>
  okJobs.filter((x) => empKey(x) === k && !g.some((y) => y.site === x.site)).map((x) => `ℹ️ นายจ้างนี้ลงที่ ${x.site} ด้วย (${x.open ? "เปิด" : "เต็ม"}${maxWage(x.wageText ?? "") ? ` $${maxWage(x.wageText ?? "")}` : ""})\n${x.link}`);

let single = 0;
const lowBatch = [];
const flood = fresh.length > CFG.maxIndividualAlerts;
if (flood) outbox.push(`⚠️ พบงานใหม่พร้อมกัน ${fresh.length} งาน (ผิดปกติ อาจเป็นเว็บเปลี่ยนรูปแบบ) ส่งเฉพาะงานสำคัญด้านล่าง`);
for (const [k, g] of groups) {
  const rs = [...new Set(g.flatMap(reasons))];
  const sites = [...new Set(g.map((j) => j.site))].join(" + ");
  if (rs.length) {
    addPub(`🚨🚨 ด่วน! งานใหม่ (${rs.join(" + ")}) 🚨🚨\n\n${g.map(fmt).join("\n\n")}${otherSites(g, k).length ? `\n\n${otherSites(g, k).join("\n")}` : ""}`, g.map((j) => j.key));
    single++;
  } else if (g.every(isLowWage) || flood) {
    lowBatch.push(...g);
  } else {
    addPub(`🆕 งานใหม่ (${sites})\n\n${g.map(fmt).join("\n\n")}${otherSites(g, k).length ? `\n\n${otherSites(g, k).join("\n")}` : ""}`, g.map((j) => j.key));
    single++;
  }
}
if (lowBatch.length && !flood) {
  let msg = `🆕 งานใหม่ค่าแรงต่ำกว่า $${CFG.batchBelowWage} รวม ${lowBatch.length} งาน`, ks = [];
  for (const j of lowBatch) {
    const item = `\n\n${fmt(j)}`;
    if ((msg + item).length > 3800) { addPub(msg, ks); msg = "(ต่อ)"; ks = []; }
    msg += item; ks.push(j.key);
  }
  addPub(msg, ks);
} else if (lowBatch.length && flood) {
  addPub(`🆕 งานใหม่ที่ไม่ใช่งานสำคัญอีก ${lowBatch.length} งาน (ไม่ส่งรายละเอียด ดูในเว็บ)`);
}

// ที่ว่างหลุดกลับมา (งานที่เคยเต็มกลับมาเปิด เช่น มีคนถอนตัว)
for (const j of reopened) {
  const rs = reasons(j);
  // งานที่สลับว่าง/เต็มบ่อยใน 24 ชม. มักเป็นที่ว่างชั่วคราว (มีคนจองค้างแล้วปล่อย) กดเข้าไปอาจเจอว่าเต็ม
  const flips = state.events.filter((e) => e.k === j.key && Date.parse(e.at) > Date.now() - DAY).length;
  const warn = flips >= 2 ? `\n⚠️ งานนี้สลับว่าง/เต็มมา ${flips} ครั้งใน 24 ชม. ที่ว่างอาจอยู่แค่ไม่กี่นาที ถ้ากดแล้วเจอว่าเต็ม ให้รอดูอีกรอบ` : "";
  addPub(`${rs.length ? "🚨♻️ ที่ว่างหลุดกลับมา" : "♻️ ที่ว่างกลับมาเปิดอีกครั้ง"}${rs.length ? ` (${rs.join(" + ")}) ♻️🚨` : ""}${warn}\n\n${fmt(j)}`, [j.key]);
}

// ---------- สรุปรายวัน + เตือนวันสำคัญ (รันตอน 8 โมงเช้า) ----------
if (process.env.LINE_DAILY && CFG.dailySummary !== false) {
  const ict = new Date(Date.now() + 7 * 3600e3);
  const today = ict.toISOString().slice(0, 10);
  const since = Date.now() - DAY;
  const jobsAll = Object.values(state.jobs);
  const newBy = (s) => jobsAll.filter((x) => x.s === s && x.tracked && Date.parse(x.first) > since).length;
  const cnt = (s) => { const a = okJobs.filter((j) => j.site === s); return `${a.length} งาน เปิด ${a.filter((j) => j.open).length}`; };
  const favOpen = okJobs.filter((j) => j.open && isFav(j)).sort((a, b) => maxWage(b.wageText ?? "") - maxWage(a.wageText ?? ""));

  // ความเร็ว iHappy เทียบค่าเฉลี่ย 3 ปี
  const order = ["09", "10", "11", "12", "01", "02", "03", "04", "05"];
  const mm = today.slice(5, 7), dd = +today.slice(8, 10), idx = order.indexOf(mm);
  let pace = "";
  if (idx >= 0) {
    const end = CFG.ihappyAvgCumulative[mm], prevEnd = idx ? CFG.ihappyAvgCumulative[order[idx - 1]] : 0;
    const dim = new Date(+today.slice(0, 4), +mm, 0).getDate();
    const avg = prevEnd + ((end - prevEnd) * dd) / dim;
    const cur = okJobs.filter((j) => j.site === "iHappy").length;
    pace = `\n📈 iHappy ปีนี้ ${cur} งาน เทียบค่าเฉลี่ย 3 ปี ณ วันนี้ ~${Math.round(avg)} งาน (${Math.round((cur / avg) * 100)}%)`;
  }

  // ความเร็วที่งานเต็ม (เฉพาะงานที่เราเห็นตั้งแต่เปิดและเห็นตอนเต็มจริง)
  const done = jobsAll.filter((x) => x.tracked && x.fullAt);
  const days = (x) => (Date.parse(x.fullAt) - Date.parse(x.first)) / DAY;
  const avgD = (a) => (a.length ? (a.reduce((s, x) => s + days(x), 0) / a.length).toFixed(1) : null);
  const favDone = done.filter((x) => x.f);
  const speed = `\n⏱ ความเร็วที่งานเต็ม (เก็บตั้งแต่เริ่มระบบ): เต็มแล้ว ${done.length} งาน` +
    (done.length ? ` เฉลี่ย ${avgD(done)} วัน` : "") +
    (favDone.length ? ` | งานสำคัญ ${favDone.length} งาน เฉลี่ย ${avgD(favDone)} วัน` : "") +
    `\n♻️ ที่ว่างหลุดกลับมา 7 วันที่ผ่านมา: ${state.events.filter((e) => Date.parse(e.at) > Date.now() - 7 * DAY).length} ครั้ง`;

  const daily = [
    `🌅 สรุปประจำวัน ${today}\n\n🆕 งานใหม่ใน 24 ชม.: Acadex ${newBy("Acadex")} | iHappy ${newBy("iHappy")} | New Step ${newBy("New Step")}\n📋 ตอนนี้: Acadex ${cnt("Acadex")} | iHappy ${cnt("iHappy")} | New Step ${cnt("New Step")}${pace}${speed}`,
  ];
  if (favOpen.length) {
    daily.push(`⭐ งานสำคัญที่ยังเปิดอยู่ ${favOpen.length} งาน\n\n${favOpen.slice(0, 10).map((j) => fmt(j)).join("\n\n")}${favOpen.length > 10 ? `\n\n…และอีก ${favOpen.length - 10} งาน` : ""}`);
  }
  const due = [];
  for (const d of CFG.deadlines) {
    const left = Math.round((Date.parse(d.date) - Date.parse(today)) / DAY);
    const id = `${d.date}:${left}`;
    if ([3, 1, 0].includes(left) && !state.reminders[id]) {
      state.reminders[id] = true;
      due.push(`• ${left === 0 ? "วันนี้" : `อีก ${left} วัน`}: ${d.label} (${d.date})`);
    }
  }
  if (due.length) daily.push(`⏰ เตือนวันสำคัญ\n\n${due.join("\n")}`);
  const q = await lineQuota();
  if (q) daily.push(`📊 โควตาข้อความ LINE เดือนนี้: ใช้ไป ${q.used}${q.limit ? `/${q.limit}` : ""} ข้อความ`);
  outbox.push(...daily);
}

// เตือนถ้าโควตา LINE ใกล้หมด (ส่งถึงเพื่อนทุกคน กินโควตาเท่ากับจำนวนเพื่อน)
if (pub.length) {
  const q = await lineQuota();
  if (q?.limit && q.used / q.limit >= 0.8 && !state.quotaWarn) { state.quotaWarn = true; outbox.push(`⚠️ โควตาข้อความ LINE เดือนนี้ใช้ไป ${q.used}/${q.limit} แล้ว ถ้าเต็มจะส่งถึงเพื่อนไม่ได้ ให้ลดจำนวนข้อความหรือเปลี่ยนแพ็กเกจ`); }
  if (q?.limit && q.used / q.limit < 0.5) delete state.quotaWarn;
}
// แจ้งงาน: ถ้าตั้ง Telegram แล้ว ส่งเข้าช่อง Telegram (ไม่กินโควตา LINE) ไม่งั้นส่ง LINE ถึงเพื่อนทุกคน
// ถ้าส่งไม่ได้เลย ให้หยุดก่อนบันทึก รอบหน้าจะลองส่งงานเหล่านี้ใหม่ ไม่หายไปเฉย ๆ
if (pub.length) {
  if (tgReady()) {
    const ids = await tgSend(pub);
    ids.forEach((id, i) => { if (id && pubKeys[i].length) state.tgMsgs.push({ id, keys: pubKeys[i], text: pub[i].slice(0, 3800), st: "" }); });
    // งานด่วน (🚨): เด้งเตือนซ้ำจนครบ 10 ครั้ง ยกเว้นงานที่ Mac แจ้งไวไปแล้ว (กันเด้งซ้ำ 20 ครั้ง)
    const macFast = (() => { try { return JSON.parse(readFileSync(FEED_STATUS, "utf8")).fast ?? {}; } catch { return {}; } })();
    for (const [i, t] of pub.entries()) {
      if (!t.startsWith("🚨") || !ids[i]) continue;
      if (pubKeys[i].length && pubKeys[i].every((k) => macFast[k])) continue;
      await tgRing(ids[i], (t.split("\n\n")[1] ?? "").split("\n")[0].replace(/^\[[^\]]+\]\s*/, "").slice(0, 80));
    }
    state.tgMsgs = state.tgMsgs.slice(-150);
  } else await broadcastMany(pub);
}
// ข้อความระบบ: ส่ง LINE ถึงเจ้าของ ถ้าไม่ได้ (เช่น โควตาหมด) ส่งเข้า Telegram แทน
if (outbox.length) {
  try { await pushMany(outbox); }
  catch (e) {
    console.error("ส่งข้อความระบบทาง LINE ไม่ได้:", e.message);
    if (tgReady()) await tgSend(outbox.map((t) => `🔧 แจ้งเตือนระบบ\n${t}`)).catch((x) => console.error(x.message));
  }
}
console.log(`ส่งแล้ว ${outbox.length + pub.length} ข้อความ (งานใหม่ ${fresh.length}, ที่ว่างกลับมา ${reopened.length})`);

mkdirSync(".job-watch", { recursive: true });
writeFileSync(STATE, JSON.stringify(state));
