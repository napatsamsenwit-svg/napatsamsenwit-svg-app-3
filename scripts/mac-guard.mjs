// ตัวเฝ้าระบบบน Mac: รันทุกนาทีหลังดึง Acadex แล้วเตือนเข้า Telegram ทันทีเมื่อมีความเสี่ยงพลาดงาน
// ใช้: node scripts/mac-guard.mjs <fetch|pull|push>=<ok|fail> ...
// token อยู่ในไฟล์ ~/.jobwatch-telegram (ไม่อยู่ใน git) chat id อยู่ใน job-watch.config.json
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";
import { homedir } from "node:os";

const STATE = `${homedir()}/.jobwatch-guard.json`;
const TOKEN_FILE = `${homedir()}/.jobwatch-telegram`;
const CFG = JSON.parse(readFileSync("job-watch.config.json", "utf8"));
const token = existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, "utf8").trim() : "";
const args = Object.fromEntries(process.argv.slice(2).map((a) => a.split("=")));
const now = Date.now();
const min = (ms) => Math.round(ms / 60000);
const ago = (m) => (m < 60 ? `${m} นาที` : `${Math.floor(m / 60)} ชม. ${m % 60} นาที`);

let s = {};
try { s = JSON.parse(readFileSync(STATE, "utf8")); } catch {}
s.flags ??= {}; s.queue ??= []; s.fails ??= {};
const say = (t) => s.queue.push(`🔧 ระบบเฝ้าระวัง\n${t}`);
// เตือนครั้งเดียวเมื่อเริ่มมีปัญหา และบอกอีกครั้งเมื่อกลับมาปกติ
const flag = (key, bad, badText, okText) => {
  if (bad && !s.flags[key]) { s.flags[key] = now; say(badText); }
  else if (!bad && s.flags[key]) { const m = min(now - s.flags[key]); delete s.flags[key]; if (okText) say(`${okText} (มีปัญหาอยู่ ${ago(m)})`); }
};

// 1) Mac หยุดตรวจไปนาน (หลับ ปิดฝา ปิดเครื่อง) รู้ได้ตอนตื่นกลับมา
if (s.lastRun && now - s.lastRun > 4 * 60e3) {
  say(`⚠️ Mac หยุดตรวจ Acadex ไป ${ago(min(now - s.lastRun))} (เครื่องหลับ ปิดฝา หรือปิดเครื่อง)\nช่วงนั้นอาจพลาดงาน ตอนนี้กลับมาตรวจแล้ว ✅\nเช็กงานใน Acadex ช่วงที่หายไปด้วยนะ`);
}
s.lastRun = now;

// 2) ดึง Acadex / ต่อ GitHub ไม่ได้ติดกัน 3 ครั้ง (3 นาที)
for (const k of ["fetch", "pull", "push"]) {
  if (!args[k]) continue;
  s.fails[k] = args[k] === "fail" ? (s.fails[k] ?? 0) + 1 : 0;
}
let status = {};
try { status = JSON.parse(readFileSync(".job-watch/acadex-status.json", "utf8")); } catch {}
flag("fetch", (s.fails.fetch ?? 0) >= 3,
  `⚠️ อ่านเว็บ Acadex ไม่ได้ 3 นาทีติดกัน${status.error ? ` (${String(status.error).slice(0, 80)})` : ""}\nเน็ตอาจหลุด หรือเว็บ Acadex มีปัญหา ระหว่างนี้จะไม่มีแจ้งงาน`,
  "✅ อ่านเว็บ Acadex ได้ปกติแล้ว");
flag("git", (s.fails.pull ?? 0) >= 3 || (s.fails.push ?? 0) >= 3,
  "⚠️ Mac ส่งข้อมูลขึ้น GitHub ไม่ได้ 3 นาทีติดกัน (เน็ตอาจหลุด) ระหว่างนี้จะไม่มีแจ้งงาน",
  "✅ Mac ส่งข้อมูลขึ้น GitHub ได้ปกติแล้ว");

// 3) แบต: ถอดสายชาร์จ / แบตใกล้หมด
try {
  const b = execSync("pmset -g batt", { encoding: "utf8" });
  const onBattery = b.includes("Battery Power");
  const pct = Number(b.match(/(\d+)%/)?.[1] ?? 100);
  flag("battery", onBattery, `🔌 Mac ถอดสายชาร์จอยู่ (แบต ${pct}%)\nถ้าแบตหมดหรือปิดฝา ระบบจะหยุดตรวจ Acadex เสียบสายชาร์จไว้ดีที่สุด`, "✅ เสียบสายชาร์จแล้ว");
  flag("lowbatt", onBattery && pct <= 20, `🪫 แบต Mac เหลือ ${pct}% ใกล้หมดแล้ว เสียบสายชาร์จด่วน ไม่งั้นระบบจะหยุด`, null);
} catch {}

// 4) GitHub ยังประมวลผลและส่งแจ้งเตือนอยู่ไหม (เช็กทุก 3 นาที)
if (!s.ghAt || now - s.ghAt > 3 * 60e3) {
  s.ghAt = now;
  try {
    const runs = JSON.parse(execSync("gh run list --workflow job-watch.yml --limit 6 --json status,conclusion,updatedAt", { encoding: "utf8", timeout: 30000 }));
    const done = runs.filter((r) => r.status === "completed");
    const busy = runs.some((r) => r.status !== "completed");
    const lastM = done[0] ? min(now - Date.parse(done[0].updatedAt)) : 999;
    const failed = done.slice(0, 4).filter((r) => r.conclusion !== "success").length;
    flag("ghStale", !busy && lastM > 12, `⚠️ GitHub ไม่ได้ตรวจงานมา ${ago(lastM)} แล้ว ระบบแจ้งเตือนอาจค้าง ให้บอก Claude`, "✅ GitHub กลับมาตรวจงานปกติแล้ว");
    flag("ghFail", failed >= 3, "🛑 ระบบแจ้งเตือนบน GitHub ล้มเหลวติดกันหลายรอบ อาจพลาดงานใหม่ ให้บอก Claude ด่วน", "✅ ระบบแจ้งเตือนบน GitHub กลับมาปกติแล้ว");
  } catch {}
}

// ส่งข้อความที่ค้าง (ถ้าเน็ตหลุด เก็บไว้ส่งรอบหน้า)
if (token && CFG.telegramChannel && s.queue.length) {
  const left = [];
  for (const text of s.queue) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: CFG.telegramChannel, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) left.push(text);
    } catch { left.push(text); }
  }
  s.queue = left.slice(-20);
}
writeFileSync(STATE, JSON.stringify(s));
