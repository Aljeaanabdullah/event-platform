/**
 * generate-description: يكتب وصفًا مقترحًا من جملتين لفعالية، بالعربية والإنجليزية.
 *
 * يستقبل من المتصفح عنوان الفعالية ومكانها فقط، ويرجع { descriptionAr, descriptionEn }.
 * يستدعي OpenRouter بنموذج مجاني (:free) بمفتاح من Supabase Secrets باسم OPENROUTER_API_KEY،
 * فلا يصل المفتاح إلى المتصفح أبدًا: المتصفح يستدعي هذه الدالة فقط، لا OpenRouter.
 * يتطلب مستخدمًا مسجّل الدخول حتى لا يستهلك أحد من خارج الموقع رصيد المفتاح.
 * إذا فشل الذكاء الاصطناعي يرجع خطأ، والنموذج في الموقع يبقى يعمل ويكتب المنظم الوصف بنفسه.
 */
import { createClient } from "npm:@supabase/supabase-js@2";

import { isAllowedOrigin } from "../_shared/myfatoorah.ts";

// نماذج مجانية من قائمة OpenRouter؛ يمكن تغيير الأول عبر السر OPENROUTER_MODEL دون تعديل الكود
const DEFAULT_MODELS = [
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3.5-lightning:free",
];

const SYSTEM_PROMPT = [
  "You write short descriptions for events listed on a ticketing website in Kuwait.",
  "Reply with JSON only, no markdown: {\"ar\": \"...\", \"en\": \"...\"}.",
  "Each value is exactly two sentences that invite people to attend.",
  "\"ar\" is in Modern Standard Arabic, \"en\" is in English.",
  "Use only the title and location you are given. Do not invent dates, prices, speakers or other facts.",
].join(" ");

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";

/** يستخرج أول كائن JSON من رد النموذج حتى لو أحاطه بنص أو ```json */
function parseDescriptions(text: string) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const json = JSON.parse(match[0]);
    const ar = clean(json.ar, 600);
    const en = clean(json.en, 600);
    return ar.length >= 10 && en.length >= 10 ? { descriptionAr: ar, descriptionEn: en } : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  const allowed = isAllowedOrigin(origin);
  const headers = {
    ...(allowed ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
    "Content-Type": "application/json",
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply({ error: "methodNotAllowed" }, 405);
  if (!allowed) return reply({ error: "forbiddenOrigin" }, 403);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return reply({ error: "sessionExpired" }, 401);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error: authError } = await supabase.auth.getUser(token);
  if (authError || !auth.user) return reply({ error: "sessionExpired" }, 401);

  const body = await req.json().catch(() => ({}));
  const titleAr = clean(body.titleAr, 150);
  const titleEn = clean(body.titleEn, 150);
  const location = clean(body.location, 200);
  if (titleAr.length < 3 && titleEn.length < 3) return reply({ error: "titleRequired" }, 400);

  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  if (!apiKey) {
    console.error("OPENROUTER_API_KEY is not set");
    return reply({ error: "notConfigured" }, 503);
  }
  const custom = Deno.env.get("OPENROUTER_MODEL");
  const models = custom ? [custom, ...DEFAULT_MODELS.filter((m) => m !== custom)] : DEFAULT_MODELS;

  const userPrompt = `Title (Arabic): ${titleAr || "-"}\nTitle (English): ${titleEn || "-"}\nLocation: ${location || "-"}`;

  // نجرب النماذج بالترتيب: النماذج المجانية قد تكون مشغولة (429) أو ترد بشكل غير صالح أحيانًا
  for (const model of models) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0.7,
          // النماذج التي "تفكر" قبل الرد: تفكير قليل ومساحة كافية حتى يبقى مكان للجواب
          max_tokens: 3000,
          reasoning: { effort: "low", exclude: true },
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        console.warn("openrouter failed", model, res.status, json?.error?.message ?? "");
        continue;
      }
      const content = String(json?.choices?.[0]?.message?.content ?? "");
      const result = parseDescriptions(content);
      if (!result) {
        console.warn(
          "openrouter returned an unusable answer",
          model,
          json?.choices?.[0]?.finish_reason ?? "",
          content.slice(0, 120),
        );
        continue;
      }
      console.log("description generated", model);
      return reply(result);
    } catch (error) {
      console.warn("openrouter request failed", model, (error as Error).message);
    }
  }
  console.error("all models failed");
  return reply({ error: "aiFailed" }, 502);
});
