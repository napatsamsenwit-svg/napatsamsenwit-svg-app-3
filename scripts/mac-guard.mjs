// ตัวเฝ้าระบบบน Mac: รันทุกนาทีหลังดึง Acadex แล้วซ่อมปัญหาเองแบบเงียบ ๆ
// - เน็ตหลุด: ปิด/เปิด Wi-Fi ใหม่เอง
// - GitHub เงียบ/ล้มเหลว: สั่งรันใหม่เอง
// แจ้ง Telegram เฉพาะเรื่องที่ซ่อมเองไม่ได้: แบตใกล้หมด หรือซ่อมเองไม่สำเร็จนานเกิน 1 ชม.
// (งานที่ลงช่วงระบบหลุดจะไม่หาย เพราะรอบถัดไปเทียบกับรายการเดิมแล้วแจ้งให้ครบ)
// ใช้: node scripts/mac-guard.mjs <fetch|pull|push>=<ok|fail> ...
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
const sh = (cmd, t = 30000) => { try { return execSync(cmd, { encoding: "utf8", timeout: t, stdio: ["ignore", "pipe", "ignore"] }); } catch { return null; } };
const log = (t) => console.log(`[guard ${new Date().toLocaleTimeString("th-TH")}] ${t}`);

let s = {};
try { s = JSON.parse(readFileSync(STATE, "utf8")); } catch {}
s.flags ??= {}; s.queue ??= []; s.fails ??= {}; s.since ??= {}; s.fixAt ??= {};
const say = (t) => s.queue.push(`🔧 ระบบเฝ้าระวัง\n${t}`);
// จำว่าปัญหาเริ่มเมื่อไหร่ ถ้าซ่อมเองไม่หายเกิน 60 นาที ค่อยแจ้งครั้งเดียว
const track = (key, bad, giveUpText) => {
  if (!bad) { delete s.since[key]; delete s.flags[key]; return; }
  s.since[key] ??= now;
  if (now - s.since[key] > 60 * 60e3 && !s.flags[key]) { s.flags[key] = now; say(giveUpText); }
};
const due = (key, everyMin) => { if (s.fixAt[key] && now - s.fixAt[key] < everyMin * 60e3) return false; s.fixAt[key] = now; return true; };

s.lastRun = now;
for (const k of ["fetch", "pull", "push"]) {
  if (args[k]) s.fails[k] = args[k] === "fail" ? (s.fails[k] ?? 0) + 1 : 0;
}

// 1) เน็ตหลุด (อ่าน Acadex และต่อ GitHub ไม่ได้พร้อมกัน 2 นาที) → ปิด/เปิด Wi-Fi ใหม่ (ทุก 3 นาที)
const offline = (s.fails.fetch ?? 0) >= 2 && ((s.fails.pull ?? 0) >= 2 || (s.fails.push ?? 0) >= 2);
if (offline && due("wifi", 3)) {
  const dev = sh("networksetup -listallhardwareports")?.match(/Wi-Fi\s*\nDevice: (\S+)/)?.[1] ?? "en0";
  log(`เน็ตหลุด ลองต่อ Wi-Fi ใหม่ (${dev})`);
  sh(`networksetup -setairportpower ${dev} off`);
  execSync("sleep 3");
  sh(`networksetup -setairportpower ${dev} on`);
}
track("net", offline, "⚠️ Mac ต่อเน็ตไม่ได้มาเกิน 1 ชม. ลองต่อใหม่เองแล้วไม่สำเร็จ\nเช็ก Wi-Fi หรือฮอตสปอตหน่อย");

// 2) อ่าน Acadex ไม่ได้ทั้งที่เน็ตปกติ (เว็บล่ม/เปลี่ยน) → รอเอง แจ้งถ้าเกิน 1 ชม.
track("fetch", !offline && (s.fails.fetch ?? 0) >= 3, "⚠️ อ่านเว็บ Acadex ไม่ได้มาเกิน 1 ชม. (เน็ตปกติ) เว็บอาจมีปัญหา ให้บอก Claude");

// 3) แบตใกล้หมด (ซ่อมเองไม่ได้ ต้องเสียบสาย)
const b = sh("pmset -g batt") ?? "";
const onBattery = b.includes("Battery Power");
const pct = Number(b.match(/(\d+)%/)?.[1] ?? 100);
if (onBattery && pct <= 20) { if (!s.flags.lowbatt) { s.flags.lowbatt = now; say(`🪫 แบต Mac เหลือ ${pct}% เสียบสายชาร์จหน่อย ไม่งั้นระบบจะหยุด`); } }
else if (!onBattery) delete s.flags.lowbatt;
delete s.flags.battery;

// 4) GitHub เงียบเกิน 12 นาที หรือล้มเหลวติดกัน → สั่งรันใหม่เอง (เช็กทุก 3 นาที เฉพาะตอนเน็ตปกติ)
if (!offline && due("gh", 3)) {
  const out = sh("gh run list --workflow job-watch.yml --limit 6 --json status,conclusion,updatedAt");
  if (out) {
    const runs = JSON.parse(out);
    const done = runs.filter((r) => r.status === "completed");
    const busy = runs.some((r) => r.status !== "completed");
    const lastM = done[0] ? min(now - Date.parse(done[0].updatedAt)) : 999;
    const failed = done.slice(0, 4).filter((r) => r.conclusion !== "success").length;
    const stale = !busy && lastM > 12;
    const broken = failed >= 3;
    if (stale || (broken && !busy)) {
      log(stale ? `GitHub เงียบ ${lastM} นาที สั่งรันใหม่` : "GitHub ล้มเหลวติดกัน สั่งรันใหม่");
      sh(`gh workflow run job-watch.yml -f mac_at="${Math.floor(now / 1000)}"`);
    }
    track("gh", stale || broken, "🛑 ระบบแจ้งเตือนบน GitHub มีปัญหามาเกิน 1 ชม. สั่งรันใหม่เองแล้วไม่หาย ให้บอก Claude");
  }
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
