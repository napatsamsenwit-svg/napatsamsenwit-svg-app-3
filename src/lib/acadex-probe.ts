// ทดสอบชั่วคราว: เซิร์ฟเวอร์ Vercel เปิดเว็บ Acadex ได้ไหม (เพื่อให้ระบบตรวจงานได้แม้ปิดคอม)


export async function probe() {
  const t = Date.now();
  try {
    const r = await fetch("https://www.acadexthailand.com/program/work-and-travel-summer/", {
      cache: "no-store",
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" },
      signal: AbortSignal.timeout(20000),
    });
    const html = await r.text();
    return Response.json({ region: process.env.VERCEL_REGION ?? "?", status: r.status, jobs: html.split('<div class="bottom_listdetail">').length - 1, ms: Date.now() - t });
  } catch (e) {
    return Response.json({ region: process.env.VERCEL_REGION ?? "?", error: String(e), ms: Date.now() - t });
  }
}

