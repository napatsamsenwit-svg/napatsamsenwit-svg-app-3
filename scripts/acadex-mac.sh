#!/bin/bash
# รันบนเครื่อง Mac ทุก 1 นาที: ดึงงานจาก Acadex แล้วส่งไฟล์ขึ้น GitHub (ให้ GitHub เป็นคนแจ้งเตือน)
# จากนั้นให้ตัวเฝ้าระบบ (mac-guard) เช็กความเสี่ยงและเตือนเข้า Telegram ทันที
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
cd "$(dirname "$0")/.." || exit 1

# ซ่อมเอง: ถ้ามีการดึงค้างครึ่งทางจากรอบก่อน ยกเลิกให้กลับมาสะอาด
[ -d .git/rebase-merge ] || [ -d .git/rebase-apply ] && git rebase --abort 2>/dev/null
[ -f .git/MERGE_HEAD ] && git merge --abort 2>/dev/null
rm -f .git/index.lock 2>/dev/null
pull=ok
if ! git pull -q --rebase --autostash; then
  # ดึงไม่ได้เพราะไฟล์ชนกัน (ไม่ใช่เน็ตหลุด): ยึดของ GitHub ไว้ รายการงานจะดึงใหม่ทันทีด้านล่าง
  git rebase --abort 2>/dev/null
  git fetch -q origin main && git reset -q --hard origin/main || pull=fail
fi
node scripts/job-watch.mjs --fetch-acadex
fetch=$(node -e 'try{process.stdout.write(JSON.parse(require("fs").readFileSync(".job-watch/acadex-status.json","utf8")).ok?"ok":"fail")}catch{process.stdout.write("fail")}')

push=ok
git add .job-watch/acadex-feed.json .job-watch/acadex-status.json
if git diff --cached --quiet; then
  # Acadex ไม่เปลี่ยน: ทุก 5 นาทีสั่งให้ GitHub ตรวจรอบหนึ่ง (บอกด้วยว่า Mac ยังทำงานอยู่)
  if [ $(( $(date +%s) / 60 % 5 )) -eq 0 ]; then
    gh workflow run job-watch.yml -f mac_at="$(date +%s)" >/dev/null 2>&1 || push=fail
  fi
else
  git commit -qm "อัปเดตรายการงาน Acadex"
  # ส่งไม่ได้เพราะ GitHub มีของใหม่กว่า: ดึงมารวมแล้วส่งใหม่อีกครั้ง
  git push -q || { git pull -q --rebase && git push -q; } || push=fail
fi

node scripts/mac-guard.mjs pull=$pull fetch=$fetch push=$push
