// ==================== AI Calorie Estimation ====================

const OPENROUTER_CONFIG = {
  endpoint: "https://openrouter.ai/api/v1/chat/completions",
};

/**
 * Minimal OpenRouter chat-completion request. Shared by estimation and
 * settings validation so headers/body formatting live in one place.
 *
 * @returns {Promise<Response>}
 */
function openRouterRequest(apiKey, model, messages, { maxTokens, temperature } = {}) {
  return fetch(OPENROUTER_CONFIG.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens,
      temperature,
    }),
  });
}

/**
 * Estimate nutrition for a recipe from its name and ingredient lines.
 * The AI returns per-ingredient nutrient data; the app calculates the Nutri-Score.
 *
 * @param {string} name - Recipe title.
 * @param {string[]} ingredients - Ingredient lines, e.g. ["2 cups flour", "3 eggs"].
 * @returns {Promise<{calories: number, nutrition: Object, nutriScore: string}|null>}
 *   Aggregated result with score, or null on any error.
 *
 * Pure data function: no UI interaction, silent failure.
 */
async function estimateRecipeNutrition(name, ingredients) {
  const apiKey = getSetting("ai_api_key");
  const model = getSetting("ai_model") || DEFAULT_AI_MODEL;

  if (!apiKey) return null;

  const systemPrompt = [
    "You are a nutritionist. Estimate detailed nutrition per ingredient in a recipe.",
    "Ingredient names may be in German or English.",
    "For every ingredient line, output these per-100g values:",
    "- kcal_per_100g: energy in kilocalories",
    "- energy_kj_per_100g: energy in kilojoules",
    "- sugar_g_per_100g: total sugars (NOT carbohydrates)",
    "- saturated_fat_g_per_100g: saturated fat",
    "- salt_g_per_100g: salt content (NOT sodium)",
    "- protein_g_per_100g: protein",
    "- fiber_g_per_100g: dietary fiber",
    "- fvln_percent: percentage (0-100) of this ingredient that counts as fruit,",
    "  vegetables, legumes, nuts, or qualifying oils (olive, rapeseed, walnut)",
    "- grams: estimated quantity in grams as used in the recipe",
    "Rules:",
    "- Understand common German units (EL, TL, Tasse, Prise, Bund, g, ml) and English/imperial units (tbsp, tsp, cup, oz, lb).",
    "- If no quantity is listed, estimate a plausible home-cooking amount.",
    "- Set nutrient values to 0 for negligible ingredients (Wasser, Salz, Gew\u00fcrze in kleinen Mengen).",
    "- Do NOT skip ingredients. Every input line must have an entry.",
    "- Mark olive oil, rapeseed oil, and walnut oil as FVLN (fvln_percent=100).",
    "- Do NOT classify beverages, cheese, or pure oils/fats; all recipes are treated as general solid foods.",
    "- Do NOT calculate or return a Nutri-Score.",
    'Return ONLY valid JSON. No markdown, no code fences, no explanation.',
    'Format: {"ingredients":[{"index":1,"name":"...","grams":number,"kcal_per_100g":number,"energy_kj_per_100g":number,"sugar_g_per_100g":number,"saturated_fat_g_per_100g":number,"salt_g_per_100g":number,"protein_g_per_100g":number,"fiber_g_per_100g":number,"fvln_percent":number},...]}',
  ].join("\n");

  const ingredientLines = (ingredients || [])
    .map((ing, i) => `${i + 1}. ${ing}`)
    .join("\n");

  const userPrompt = `Recipe: ${name || "Untitled"}\nIngredients:\n${ingredientLines}\n\nFor each ingredient, provide per-100g nutritional values and estimated grams used.`;

  try {
    // Generous token budget: each ingredient now returns ~9 fields in JSON,
    // plus the model may include explanatory whitespace or formatting.
    const ingredientCount = (ingredients || []).length;
    const dynamicTokens = Math.max(800, ingredientCount * 150 + 300);
    const response = await openRouterRequest(
      apiKey,
      model,
      [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      { maxTokens: dynamicTokens, temperature: 0 },
    );

    if (!response.ok) {
      console.error("[AI] OpenRouter error:", response.status, await response.text());
      return null;
    }

    const data = await response.json();
    const content = extractMessageContent(data);
    if (!content) {
      console.warn("[AI] Empty response content");
      return null;
    }

    // Log response for debugging (truncated to avoid huge logs)
    console.debug("[AI] Raw response (first 500 chars):", content.slice(0, 500));

    const ingredientData = parseIngredientEstimates(content);
    if (!ingredientData || ingredientData.length === 0) return null;

    // Calculate nutrition + Nutri-Score locally
    const result = calculateNutritionFromIngredients(ingredientData);
    if (!result) return null;

    return {
      calories: result.calories,
      nutrition: {
        totalWeightG: result.totalWeightG,
        per100g: result.per100g,
        points: result.points,
      },
      nutriScore: result.grade,
    };
  } catch (e) {
    console.error("[AI] Estimation error:", e);
    return null;
  }
}

/**
 * Backward-compatible wrapper so existing callers don't break.
 * Returns just the calorie number if nutrition estimation is available,
 * otherwise null.
 *
 * @deprecated Use estimateRecipeNutrition() instead.
 */
async function estimateCalories(name, ingredients) {
  const result = await estimateRecipeNutrition(name, ingredients);
  if (!result) return null;
  return result.calories;
}

function extractMessageContent(data) {
  const message =
    data && data.choices && data.choices[0] && data.choices[0].message;

  if (!message) return null;

  if (typeof message.content === "string") {
    return message.content;
  }

  // Some providers return content as an array of parts.
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) =>
        typeof part === "string" ? part : part && part.text ? part.text : "",
      )
      .join("");
  }

  return null;
}

/**
 * Parse the AI response into an array of ingredient nutrition objects.
 *
 * Lenient parsing: only requires `name` and `grams` to proceed.
 * Missing nutrient fields default to 0. This ensures rough models
 * that can only estimate calories still produce usable data, while
 * capable models can fill in the full nutrient profile.
 *
 * Returns null only on complete parse failure (invalid JSON, empty).
 */
function parseIngredientEstimates(content) {
  if (!content) return null;

  // Strip markdown code fences (some models wrap in ```json despite instructions)
  const cleaned = content.replace(/```(?:json)?/gi, "").replace(/`/g, "").trim();

  // Try strict JSON parse first
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    console.warn("[AI] Failed to parse estimation JSON — model may be too weak or response was truncated");
    return null;
  }

  if (!parsed.ingredients || !Array.isArray(parsed.ingredients)) {
    console.warn("[AI] Response missing 'ingredients' array");
    return null;
  }

  // Lenient: keep any ingredient that has at least a name and valid grams.
  // Missing nutrient fields get defaulted to 0.
  const valid = parsed.ingredients.filter(i => i.name && typeof i.grams === 'number' && Number.isFinite(i.grams) && i.grams >= 0);

  if (valid.length === 0) {
    console.warn("[AI] No valid ingredients found in response");
    return null;
  }

  return valid.map(normalizeIngredient);
}

/**
 * Normalize an ingredient entry: clamp negatives and ranges.
 * Missing numeric fields default to 0.
 */
function normalizeIngredient(i) {
  const num = (v, def = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : def);
  return {
    index: num(i.index), // 0 if not provided
    name: i.name,
    grams: Math.max(0, num(i.grams)),
    kcal_per_100g: Math.max(0, num(i.kcal_per_100g)),
    energy_kj_per_100g: Math.max(0, num(i.energy_kj_per_100g)),
    sugar_g_per_100g: Math.max(0, num(i.sugar_g_per_100g)),
    saturated_fat_g_per_100g: Math.max(0, num(i.saturated_fat_g_per_100g)),
    salt_g_per_100g: Math.max(0, num(i.salt_g_per_100g)),
    protein_g_per_100g: Math.max(0, num(i.protein_g_per_100g)),
    fiber_g_per_100g: Math.max(0, num(i.fiber_g_per_100g)),
    fvln_percent: clampRange(num(i.fvln_percent), 0, 100),
  };
}

/**
 * Validate an OpenRouter API key + model with a minimal request.
 *
 * @returns {Promise<{ok: boolean, field?: string, message?: string}>}
 *   `field` is 'key' | 'model' | 'network' for non-ok results.
 */
async function testOpenRouterConfig(apiKey, model) {
  try {
    const response = await openRouterRequest(
      apiKey,
      model || DEFAULT_AI_MODEL,
      [{ role: "user", content: "ok" }],
      { maxTokens: 2, temperature: 0 },
    );

    if (response.ok) {
      return { ok: true };
    }

    let detail = "";
    try {
      const data = await response.json();
      detail =
        data && data.error && data.error.message ? data.error.message : "";
    } catch (e) {
      // Ignore response body parse failures.
    }

    if (response.status === 401 || response.status === 403) {
      return { ok: false, field: "key", message: "Invalid API key" };
    }

    if (response.status === 404 || /model/i.test(detail)) {
      return { ok: false, field: "model", message: `Model not found: ${model}` };
    }

    return {
      ok: false,
      field: "key",
      message: `OpenRouter error ${response.status}${detail ? `: ${detail}` : ""}`,
    };
  } catch (e) {
    return { ok: false, field: "network", message: `Network error: ${e.message}` };
  }
}