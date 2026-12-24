// 圣诞树贺卡：保存 / 读取一份礼物（树配色 + 信 + 照片）。只经服务端 service role 读写 Supabase Storage。
const MAX_BYTES = 3_500_000;
const ID_RE = /^[a-z0-9]{10}$/;

function newId() {
  const chars = "abcdefghijkmnpqrstuvwxyz23456789";
  let s = "";
  for (let i = 0; i < 10; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

function cleanGift(g) {
  if (!g || typeof g !== "object" || Array.isArray(g)) return null;
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const photos = Array.isArray(g.photos) ? g.photos.slice(0, 12) : [];
  for (const p of photos) {
    if (!p || typeof p !== "object") return null;
    if (typeof p.src !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(p.src)) return null;
  }
  return {
    colors: g.colors && typeof g.colors === "object" ? Object.fromEntries(Object.entries(g.colors).slice(0, 8).map(([k, v]) => [str(k, 20), str(v, 20)])) : {},
    count: Math.max(1, Math.min(12, Number(g.count) || photos.length || 1)),
    to: str(g.to, 40),
    from: str(g.from, 40),
    msg: str(g.msg, 2000),
    photos: photos.map((p) => ({ src: p.src, cap: str(p.cap, 40) })),
  };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  e.expose = true;
  return e;
}

const BUCKET = "xmas-gifts";

// 礼物存成 Supabase Storage 私有桶里的 JSON 文件；桶不存在时自动创建（仅 service role）。
export async function handleXmasGift(body, env, fetchImpl = fetch) {
  const url = env.VITE_SUPABASE_URL || env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw httpError(503, "存储未配置");
  const auth = { apikey: key, Authorization: `Bearer ${key}` };
  const base = `${url.replace(/\/$/, "")}/storage/v1`;
  const objectUrl = (id) => `${base}/object/${BUCKET}/${id}.json`;

  if (body.action === "load") {
    const id = String(body.id || "");
    if (!ID_RE.test(id)) throw httpError(404, "找不到这份礼物");
    const r = await fetchImpl(objectUrl(id), { headers: auth });
    if (r.status === 400 || r.status === 404) throw httpError(404, "找不到这份礼物");
    if (!r.ok) throw httpError(502, "读取失败，稍后再试");
    return { gift: await r.json() };
  }

  if (body.action === "save") {
    const gift = cleanGift(body.gift);
    if (!gift) throw httpError(400, "礼物内容不对");
    const json = JSON.stringify(gift);
    if (json.length > MAX_BYTES) throw httpError(413, "照片太大了，少放几张试试");
    const upload = (id) => fetchImpl(objectUrl(id), { method: "POST", headers: { ...auth, "Content-Type": "application/json", "x-upsert": "false" }, body: json });
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = newId();
      let r = await upload(id);
      if (!r.ok && attempt === 0 && (r.status === 400 || r.status === 404)) {
        const text = await r.text().catch(() => "");
        if (/bucket not found/i.test(text)) {
          await fetchImpl(`${base}/bucket`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }) });
          r = await upload(id);
        }
      }
      if (r.ok) return { id };
      if (r.status !== 409) throw httpError(502, "保存失败，再试一次");
    }
    throw httpError(502, "保存失败，再试一次");
  }

  throw httpError(400, "未知操作");
}
