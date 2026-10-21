# Implementation Plan: AI-assisted Nutri-Score (solid foods only)

## Goal

Extend the existing AI calorie estimation so that one AI call returns all per-ingredient
nutrition parameters needed by the **general solid-food** FSA-NPS / Nutri-Score algorithm.
The app aggregates those values and calculates the Nutri-Score locally. The score is shown
on the recipe detail modal for recipes that have been saved/recalculated.

Hard constraints:

1. The AI **never** returns the final Nutri-Score. It only returns ingredient parameters.
2. The app calculates the Nutri-Score from those parameters.
3. If the ingredient list changes, **both** AI calories and the Nutri-Score must be
   recalculated.
4. Keep manual calories and AI-estimated calories as separate values.
5. Show AI calories only when the user has not entered manual calories.
6. **Only the general solid-food algorithm is implemented.** No beverage, cheese,
   fat/oil, or water-specific categories.
7. No mass backfill. Existing recipes without nutrition data simply show no score until
   they are newly saved or their ingredients are changed.

---

## 1. Data model changes

Current recipe:

```js
{
  calories: number|null,
  caloriesSource: "ai"|"manual"|null,
  ...
}
```

New recipe shape:

```js
{
  // Manual calories only. Never overwritten by the AI.
  calories: number|null,

  // Latest AI calorie estimate. Kept even when manual calories exist.
  caloriesAi: number|null,

  // Effective source for rendering / backward compatibility.
  caloriesSource: "manual"|"ai"|null,

  // Final score calculated by the app, using the general solid-food mapping.
  nutriScore: "A"|"B"|"C"|"D"|"E"|null,

  // Calculation details / traceability.
  nutrition: {
    totalWeightG: number,
    per100g: {
      energyKj: number,
      sugarG: number,
      saturatedFatG: number,
      saltG: number,
      proteinG: number,
      fiberG: number,
      fvlnPercent: number
    },
    points: {
      negative: number,
      positive: number,
      total: number
    },
    ingredientsKey: string, // snapshot used to detect stale results
    computedAt: string
  } | null
}
```

No `category` field is needed; every recipe uses `GENERAL`.

### Display helpers

Add to `state.js`:

```js
function ingredientsKey(ingredients) {
  return JSON.stringify(ingredients || []);
}

function effectiveCalories(recipe) {
  if (recipe.calories != null) return recipe.calories;       // manual wins
  if (recipe.caloriesAi != null) return recipe.caloriesAi;   // AI fallback
  return null;
}
```

Update `calorieSourceOf()` so it returns `"manual"` when `calories != null`, otherwise
`"ai"` when `caloriesAi != null`, otherwise `null`.

### Migration of existing recipes

Normalize recipes when loading from localStorage and when receiving them from the gist:

```js
function normalizeRecipe(recipe) {
  if (recipe.caloriesAi === undefined) recipe.caloriesAi = null;
  if (recipe.nutriScore === undefined) recipe.nutriScore = null;
  if (recipe.nutrition === undefined) recipe.nutrition = null;

  // Old AI recipes stored the AI value in `calories`.
  if (recipe.caloriesSource === "ai" && recipe.caloriesAi == null) {
    recipe.caloriesAi = recipe.calories;
    recipe.calories = null;
  }

  recipe.caloriesSource = recipe.calories != null
    ? "manual"
    : recipe.caloriesAi != null
      ? "ai"
      : null;

  return recipe;
}
```

Legacy manual recipes keep their `calories` untouched. Existing AI recipes are migrated
so future ingredient edits can preserve/replace the AI value without losing a manual one.

Existing recipes do **not** automatically receive a Nutri-Score. They show no badge
until they are new, edited, or their ingredients change and the AI result is applied.

---

## 2. New module: `js/nutri-score.js`

Create a pure, UI-free module. No network access and no DOM access.

### Public functions

```js
calculateNutritionFromIngredients(ingredientData)
calculateNutriScore(per100g)
```

Only the **GENERAL** solid-food rules from the pseudocode are implemented.

### Aggregation step

The AI returns **per-100 g** values plus the **grams used** for each ingredient.
Aggregate the recipe:

```js
totalWeightG = sum(grams)

for each nutrient N:
  totalN = sum(per100g[N] * grams / 100)
  per100g[N] = totalN / totalWeightG * 100

fvlnPercent =
  sum(grams * ingredient.fvln_percent / 100) / totalWeightG * 100
```

Calories:

```js
calories = round(sum(kcal_per_100g * grams / 100))
```

Guard against `totalWeightG === 0` and reject invalid/negative values.

### Algorithm modules

Implement the general food portion of the provided FSA-NPS pseudocode:

1. **Negative points** — energy, sugar, saturated fat, salt.
   - Energy: 0–10 points, 335 kJ steps.
   - Sugar: 0–15 points, 3.4 g steps.
   - Saturated fat: 0–10 points, 1 g steps.
   - Salt: 0–20 points, 0.2 g steps.

2. **Positive points**
   - FVLN percentage: 0/1/2/5 points.
   - Fiber: 0–5 points, Scenario II.
   - Protein: 0–7 points, Scenario II.

3. **Combination**
   - `N < 11` → `N - (FVLN + fiber + protein)`
   - `N >= 11` → `N - (FVLN + fiber)` (protein excluded)

4. **Mapping to A–E** using the general solid-food cut-offs:
   - `<= -1` → `A`
   - `<= 2` → `B`
   - `<= 10` → `C`
   - `<= 18` → `D`
   - otherwise → `E`

Suggested helper for the threshold tables:

```js
function pointsFromUpperBounds(value, upperBounds) {
  for (let i = 0; i < upperBounds.length; i++) {
    if (value <= upperBounds[i]) return i;
  }
  return upperBounds.length;
}
```

Keep all thresholds in one constant object for auditability.

---

## 3. Extend the AI call in `js/ai.js`

Replace/augment `estimateCalories()` with `estimateRecipeNutrition()`.

### New prompt response schema

```json
{
  "ingredients": [
    {
      "index": 1,
      "name": "olive oil",
      "grams": 20,
      "kcal_per_100g": 884,
      "energy_kj_per_100g": 3699,
      "sugar_g_per_100g": 0,
      "saturated_fat_g_per_100g": 14,
      "salt_g_per_100g": 0,
      "protein_g_per_100g": 0,
      "fiber_g_per_100g": 0,
      "fvln_percent": 100
    }
  ]
}
```

Prompt rules to add:

- Return one entry per input ingredient, matched by `index`.
- All nutrient values are per 100 g.
- `salt_g_per_100g` means salt, not sodium.
- `sugar_g_per_100g` means total sugars, not carbohydrates.
- `fvln_percent` is the percentage of that ingredient that counts as fruit,
  vegetables, legumes, nuts, or qualifying oils (0–100).
- Mark olive/rapeseed/walnut oils as FVLN.
- Do not classify beverages, cheese, or pure oils/fats; all recipes are treated as
  general solid foods.
- **Do not calculate or return a Nutri-Score.**
- Return strict JSON only.

### Parsing and validation

Update `parseIngredientEstimates()`:

- Validate every numeric field with `Number.isFinite`.
- Clamp negatives to `0`.
- Clamp `fvln_percent` to `0–100`.
- Reject entries missing core fields needed for the score.
- Keep strict JSON parsing (no regex salvage).

### Return value

`estimateRecipeNutrition(name, ingredients)` returns:

```js
{
  calories: number,
  nutrition: { ... }, // aggregate result from nutri-score.js
  nutriScore: "A"|"B"|"C"|"D"|"E"
}
```

or `null` on error. The score is produced by the app module, not by the model.

Increase the dynamic token budget because each ingredient now returns more fields.
Starting point: `max(400, ingredientCount * 100 + 200)`.

---

## 4. Save and recalculation flow

### `populateForm()`

- Set `caloriesInput.value` from **manual** `recipe.calories` only.
- Do not clear or copy `caloriesAi` into the manual field.
- Show an AI calorie hint when manual calories are empty and `caloriesAi` exists.
- Show nothing AI-related when manual calories exist.

### `handleFormSubmit()`

1. Build `recipeData` from the form.
2. Read manual calories:
   - Non-empty → `calories = parseInt(...)`, `caloriesSource = "manual"`.
   - Empty → `calories = null`.
3. Determine `ingredientsChanged`:
   ```js
   const ingredientsChanged =
     !existing ||
     JSON.stringify(existing.ingredients) !== JSON.stringify(recipeData.ingredients);
   ```
4. If editing and ingredients are unchanged, preserve:
   - `caloriesAi`
   - `nutrition`
   - `nutriScore`
5. If ingredients changed, clear stale AI values before saving:
   - `caloriesAi = null`
   - `nutrition = null`
   - `nutriScore = null`
6. Save immediately via `addRecipe()` / `updateRecipe()`.
7. Fire AI estimation when:
   - Ingredients are non-empty, and
   - An API key exists, and
   - `ingredientsChanged` **or** the recipe has no AI nutrition yet.

Manual calories must **not** prevent the AI call anymore. The AI call now has two jobs:
keep the AI calorie estimate up to date and calculate the Nutri-Score.

Existing recipes with no nutrition data are not backfilled. They get a score only when
they are saved/edited and the AI call runs.

### Applying AI results

Add a dedicated updater in `recipes.js`:

```js
function setRecipeNutrition(id, expectedIngredientsKey, result) {
  const recipe = getRecipeById(id);
  if (!recipe) return false;

  // Discard outdated responses if the user edited the recipe again.
  if (ingredientsKey(recipe.ingredients) !== expectedIngredientsKey) return false;

  recipe.caloriesAi = result.calories;
  recipe.nutrition = {
    ...result.nutrition,
    ingredientsKey: expectedIngredientsKey,
    computedAt: new Date().toISOString()
  };
  recipe.nutriScore = result.nutriScore;
  recipe.caloriesSource = recipe.calories != null ? "manual" : "ai";

  saveRecipesLocal();
  setRecipesLastUpdated();
  syncWithGist().catch((e) => console.error("Sync error:", e));
  renderRecipes();
  refreshOpenRecipeModal(id); // if this recipe's modal is open

  return true;
}
```

Do not change `updatedAt` for background AI updates, matching the existing
`setRecipeCalories()` behavior and avoiding unnecessary sync conflicts.

### Stale-response protection

Pass the ingredient snapshot/fingerprint into the AI request. Before applying the
result, compare it with the recipe's current ingredients. If they differ, discard the
response. This prevents an older AI response from overwriting newer data.

### Failure behavior

- If ingredients are unchanged and an old nutrition result exists, keep it.
- If ingredients changed and the AI call fails, keep `caloriesAi`, `nutrition`, and
  `nutriScore` as `null`. Never show a score calculated from previous ingredients.

---

## 5. UI changes

### Detail modal (`ui.js`)

- Use `effectiveCalories(recipe)` for the calorie display and servings.
- If manual calories exist: show only the manual value.
- If no manual calories and `caloriesAi` exists: show the AI-estimated value with the
  🤖 indicator.
- Add a Nutri-Score badge when `recipe.nutriScore` exists:

```html
<div class="modal-nutri-score">
  <span class="nutri-score-badge nutri-score-c">C</span>
  <span>Nutri-Score per 100 g</span>
</div>
```

- Add a `title`/small text with points for transparency.
- If no score exists, hide the badge. No backfill is required.

### Recipe cards

- Use `effectiveCalories()` for portions.
- Show the 🤖 badge only when the effective calorie source is AI.
- Do not show AI calories when manual calories exist.

### Form

- Add an AI estimate hint below the calories input, for example:
  `🤖 AI estimate: 420 kcal`.
- Show it only when the manual calories field is empty.
- Clear/hide it when ingredients have changed and recalculation is pending.

### CSS

Add score colors as CSS custom properties, e.g.:

```css
--nutri-a: #1e8f4e;
--nutri-b: #85bb2f;
--nutri-c: #fecb02;
--nutri-d: #ee8100;
--nutri-e: #e63e11;
```

Add badge, hint, and responsive styles. Follow the existing dark-theme conventions.

---

## 6. Files to change

| File | Change |
|------|--------|
| `js/nutri-score.js` | **New.** General solid-food FSA-NPS algorithm and aggregation. |
| `js/ai.js` | Extended prompt/parser, new nutrition return value. |
| `js/state.js` | New fields, normalization/migration, `effectiveCalories()`, `ingredientsKey()`. |
| `js/recipes.js` | Manual/AI calorie separation, recalculation decision, stale-result guard, `setRecipeNutrition()`. |
| `js/ui.js` | Detail modal score badge, effective calories, AI hint, modal refresh. |
| `index.html` | Load `js/nutri-score.js`; add AI calorie hint element if needed. |
| `css/style.css` | Nutri-Score badges, hint text, responsive styles. |
| `service-worker.js` | Add `/js/nutri-score.js` to `ASSETS_TO_CACHE`; bump `CACHE_NAME` (e.g. `v18` → `v19`). |
| `ARCHITECTURE.md` | Document new recipe fields and extended AI flow. |

Load order:

```text
utils.js → nutri-score.js → state.js → gist-api.js → sync.js → ui.js → ai.js → recipes.js → app.js
```

`nutri-score.js` has no dependencies and should load before `ai.js` and `recipes.js`.

---

## 7. Implementation order

1. Add `js/nutri-score.js` with the general solid-food algorithm and aggregation.
2. Add the script tag to `index.html` and the asset to the service worker; bump cache.
3. Update `state.js` with new fields, helpers, and recipe normalization.
4. Extend `ai.js` prompt, schema validation, and return value.
5. Update `recipes.js` save flow and add `setRecipeNutrition()`.
6. Update `ui.js` for detail display, effective calories, and modal refresh.
7. Add CSS for the score badge and AI hint.
8. Update `ARCHITECTURE.md`.
9. Run manual/browser tests and commit.

---

## 8. Test plan

### Algorithm tests (browser console or temporary test page)

- Energy boundaries: 335/336 kJ.
- Sugar boundaries: 3.4/3.5 g.
- Salt boundaries: 0.2/0.3 g.
- Saturated fat boundaries: 1.0/1.1 g.
- Fiber boundaries: 3.0/3.1 g.
- Protein boundaries: 2.4/2.5 g.
- FVLN boundaries: 40/41, 60/61, 80/81.
- Combination: N=10 vs N=11 (protein included/excluded).
- General mapping boundaries: -1/0, 2/3, 10/11, 18/19.
- Zero-weight and invalid-input guards.

### App behavior tests

1. **New recipe, no manual calories**
   - AI returns calories + nutrition.
   - `calories` is null, `caloriesAi` is set, `nutriScore` is set.
   - Detail shows AI calories and the score badge.

2. **New recipe with manual calories**
   - `calories` stores the manual value and is displayed.
   - AI still runs and stores `caloriesAi` + score.
   - AI calories are not displayed while manual calories exist.

3. **Edit ingredients**
   - Manual calories remain unchanged.
   - AI calories and Nutri-Score are recalculated.
   - If the AI fails, no stale score remains.

4. **Edit only name/source/instructions**
   - Existing AI calories and score are preserved.
   - No unnecessary recalculation when nutrition already exists.

5. **Clear manual calories**
   - `caloriesAi` becomes the displayed value if available.

6. **Offline / missing API key / API error**
   - Recipe still saves.
   - No stale score is shown after ingredients changed.

7. **Legacy recipe migration**
   - Old AI recipe: `calories` moves to `caloriesAi`, manual field stays empty.
   - Old manual recipe: `calories` remains manual.
   - Legacy recipe without nutrition shows no score until saved/changed.

8. **Sync**
   - New fields survive gist round-trip.
   - A second device receives `caloriesAi`, `nutrition`, and `nutriScore`.
   - Background AI updates do not change `updatedAt` and therefore do not create
     unnecessary sync conflicts.

9. **Race condition**
   - Edit ingredients twice quickly; the first AI response must not overwrite the
     result for the second ingredient set.

---

## 9. Acceptance criteria

- One AI request returns per-ingredient general solid-food parameters sufficient for
  the FSA-NPS algorithm.
- The AI never returns or controls the final Nutri-Score.
- No beverage, cheese, fat/oil, or water algorithm is implemented.
- Manual and AI calories are stored independently.
- The detail modal shows the Nutri-Score when available and only shows AI calories
  when manual calories are absent.
- Any ingredient change always triggers recalculation of AI calories and the score.
- Existing recipes are not mass-backfilled; they show a score only after being saved
  or changed.
- Stale AI responses are ignored.
- `CACHE_NAME` is bumped and `js/nutri-score.js` is cached.
- `ARCHITECTURE.md` reflects the new data model and flow.
