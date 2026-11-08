import { getBrowserClient } from "@/lib/supabase/client";

export type AiDescription = { descriptionAr: string; descriptionEn: string };

/**
 * يطلب وصفًا مقترحًا من Edge Function باسم generate-description.
 * المتصفح لا يتصل بـ OpenRouter ولا يعرف مفتاحه: المفتاح في Supabase Secrets فقط.
 * يرجع null عند أي فشل، والنموذج يبقى يعمل بدونه.
 */
export async function suggestDescription(input: {
  titleAr: string;
  titleEn: string;
  location: string;
}): Promise<AiDescription | null> {
  const supabase = getBrowserClient();
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.functions.invoke<AiDescription>(
      "generate-description",
      { body: input },
    );
    if (error || !data?.descriptionAr || !data?.descriptionEn) return null;
    return data;
  } catch {
    return null;
  }
}
