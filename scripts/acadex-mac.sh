#!/bin/bash
# รันบนเครื่อง Mac ทุก 1 นาที: ดึงงานจาก Acadex แล้วส่งไฟล์ขึ้น GitHub (ให้ GitHub เป็นคนแจ้งเตือน)
# จากนั้นให้ตัวเฝ้าระบบ (mac-guard) เช็กความเสี่ยงและเตือนเข้า Telegram ทันที
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
cd "$(dirname "$0")/.." || exit 1

pull=ok; git pull -q --rebase --autostash || pull=fail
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
  git commit -qm "อัปเดตรายการงาน Acadex" && git push -q || push=fail
fi

node scripts/mac-guard.mjs pull=$pull fetch=$fetch push=$push
