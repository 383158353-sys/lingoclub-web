import { handleXmasGift } from "../server/xmasGift.js";

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

export default async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "Method not allowed" }));
    return;
  }
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    if (!body || typeof body !== "object") throw Object.assign(new Error("JSON object required"), { status: 400, expose: true });
    const out = await handleXmasGift(body, process.env);
    res.statusCode = 200;
    res.end(JSON.stringify(out));
  } catch (error) {
    res.statusCode = error?.status >= 400 && error?.status <= 599 ? error.status : 500;
    res.end(JSON.stringify({ error: error?.expose ? error.message : "服务暂时不可用" }));
  }
}
