/**
 * Nutri-Score Calculator — General Solid-Food FSA-NPS Algorithm
 *
 * Pure calculation module. No network access, no DOM access.
 *
 * References:
 *   - FSA-NPS (Food Standards Agency Nutrient Profiling System)
 *   - General solid-food cut-offs (not beverages, cheese, fats/oils, water)
 *
 * @module nutri-score
 */

// ==================== Threshold Tables ====================

const THRESHOLDS = {
  // Negative points (per 100g)
  energyKj: {
    label: 'Energy (kJ)',
    unit: 'kJ',
    bounds: [335, 670, 1005, 1340, 1675, 2010, 2345, 2680, 3015, 3350],
    maxPoints: 10,
  },
  sugarG: {
    label: 'Sugar (g)',
    unit: 'g',
    bounds: [3.4, 6.8, 10.2, 13.6, 17.0, 20.4, 23.8, 27.2, 30.6, 34.0, 37.4, 40.8, 44.2, 47.6, 51.0],
    maxPoints: 15,
  },
  saturatedFatG: {
    label: 'Saturated Fat (g)',
    unit: 'g',
    bounds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    maxPoints: 10,
  },
  saltG: {
    label: 'Salt (g)',
    unit: 'g',
    bounds: [
      0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0,
      2.2, 2.4, 2.6, 2.8, 3.0, 3.2, 3.4, 3.6, 3.8, 4.0,
    ],
    maxPoints: 20,
  },

  // Positive points (per 100g) — Scenario II
  fiberG: {
    label: 'Fiber (g)',
    unit: 'g',
    bounds: [0.7, 1.4, 2.1, 2.8, 3.5],
    maxPoints: 5,
  },
  proteinG: {
    label: 'Protein (g)',
    unit: 'g',
    bounds: [1.6, 3.2, 4.8, 6.4, 8.0, 10.0, 12.0],
    maxPoints: 7,
  },

  // FVLN percentage
  fvlnPercent: {
    label: 'Fruit, Vegetables, Legumes, Nuts (%)',
    unit: '%',
    percent: true,
    mapping: [
      { max: 40, points: 0 },
      { max: 60, points: 2 },
      { max: 80, points: 5 },
    ],
  },

  // Final Nutri-Score mapping (general solid food)
  nutriScore: {
    mapping: [
      { max: -1, grade: 'A' },
      { max: 2, grade: 'B' },
      { max: 10, grade: 'C' },
      { max: 18, grade: 'D' },
    ],
    fallback: 'E',
  },
};

// ==================== Helpers ====================

/**
 * Map a numeric value to points using an array of upper bounds.
 *
 * For each bound index i: if value <= bounds[i], points = i.
 * If value exceeds all bounds, points = bounds.length.
 *
 * @param {number} value
 * @param {number[]} upperBounds - Sorted ascending array of upper thresholds.
 * @returns {number} Points (0 to upperBounds.length).
 */
function pointsFromUpperBounds(value, upperBounds) {
  for (let i = 0; i < upperBounds.length; i++) {
    if (value <= upperBounds[i]) return i;
  }
  return upperBounds.length;
}

/**
 * Compute FVLN points from percentage.
 * @param {number} fvlnPercent - 0–100
 * @returns {number} 0, 2, or 5
 */
function fvlnPoints(fvlnPercent) {
  if (fvlnPercent > 80) return 5;
  if (fvlnPercent > 60) return 2;
  if (fvlnPercent > 40) return 1;
  return 0;
}

// ==================== Aggregation ====================

/**
 * Aggregate per-ingredient nutrition data into recipe-level per-100g values.
 *
 * @param {Array<{
 *   index: number,
 *   name: string,
 *   grams: number,
 *   kcal_per_100g: number,
 *   energy_kj_per_100g: number,
 *   sugar_g_per_100g: number,
 *   saturated_fat_g_per_100g: number,
 *   salt_g_per_100g: number,
 *   protein_g_per_100g: number,
 *   fiber_g_per_100g: number,
 *   fvln_percent: number
 * }>} ingredientData
 * @returns {object|null} Aggregated result or null if invalid.
 */
function aggregateIngredients(ingredientData) {
  if (!ingredientData || ingredientData.length === 0) return null;

  // Calculate total grams and weighted sums
  let totalWeightG = 0;
  const sums = {
    energyKj: 0,
    sugarG: 0,
    saturatedFatG: 0,
    saltG: 0,
    proteinG: 0,
    fiberG: 0,
    fvlnWeighted: 0,
    kcal: 0,
  };

  for (const item of ingredientData) {
    const grams = item.grams;
    if (!Number.isFinite(grams) || grams <= 0) continue;

    totalWeightG += grams;

    sums.energyKj += item.energy_kj_per_100g * grams / 100;
    sums.sugarG += item.sugar_g_per_100g * grams / 100;
    sums.saturatedFatG += item.saturated_fat_g_per_100g * grams / 100;
    sums.saltG += item.salt_g_per_100g * grams / 100;
    sums.proteinG += item.protein_g_per_100g * grams / 100;
    sums.fiberG += item.fiber_g_per_100g * grams / 100;
    sums.fvlnWeighted += (item.fvln_percent / 100) * grams;
    sums.kcal += item.kcal_per_100g * grams / 100;
  }

  if (totalWeightG <= 0) return null;

  // Compute per-100g values
  const factor = 100 / totalWeightG;
  const per100g = {
    energyKj: clampNonNegative(sums.energyKj * factor),
    sugarG: clampNonNegative(sums.sugarG * factor),
    saturatedFatG: clampNonNegative(sums.saturatedFatG * factor),
    saltG: clampNonNegative(sums.saltG * factor),
    proteinG: clampNonNegative(sums.proteinG * factor),
    fiberG: clampNonNegative(sums.fiberG * factor),
    fvlnPercent: clampRange(sums.fvlnWeighted / totalWeightG * 100, 0, 100),
  };

  const calories = Math.round(clampNonNegative(sums.kcal));
  const totalWeight = Math.round(totalWeightG);

  return { per100g, calories, totalWeightG: totalWeight };
}

// ==================== Score Calculation ====================

/**
 * Calculate negative points from per-100g values.
 * @param {object} per100g
 * @returns {number}
 */
function calculateNegativePoints(per100g) {
  const energy = pointsFromUpperBounds(per100g.energyKj, THRESHOLDS.energyKj.bounds);
  const sugar = pointsFromUpperBounds(per100g.sugarG, THRESHOLDS.sugarG.bounds);
  const satFat = pointsFromUpperBounds(per100g.saturatedFatG, THRESHOLDS.saturatedFatG.bounds);
  const salt = pointsFromUpperBounds(per100g.saltG, THRESHOLDS.saltG.bounds);
  return energy + sugar + satFat + salt;
}

/**
 * Calculate positive points from per-100g values.
 * @param {object} per100g
 * @returns {{ fvln: number, fiber: number, protein: number }}
 */
function calculatePositivePoints(per100g) {
  const fvln = fvlnPoints(per100g.fvlnPercent);
  const fiber = pointsFromUpperBounds(per100g.fiberG, THRESHOLDS.fiberG.bounds);
  const protein = pointsFromUpperBounds(per100g.proteinG, THRESHOLDS.proteinG.bounds);
  return { fvln, fiber, protein };
}

/**
 * Compute total Nutri-Score points and grade.
 *
 * @param {object} per100g - Per-100g nutrient values
 * @returns {{ total: number, negative: number, positive: { fvln: number, fiber: number, protein: number }, grade: string }}
 */
function calculateNutriScore(per100g) {
  const N = calculateNegativePoints(per100g);
  const P = calculatePositivePoints(per100g);

  let total;
  if (N < 11) {
    // Protein is included when N < 11
    total = N - (P.fvln + P.fiber + P.protein);
  } else {
    // Protein is excluded when N >= 11
    total = N - (P.fvln + P.fiber);
  }

  // Map to A–E
  let grade = THRESHOLDS.nutriScore.fallback;
  for (const entry of THRESHOLDS.nutriScore.mapping) {
    if (total <= entry.max) {
      grade = entry.grade;
      break;
    }
  }

  return {
    total,
    negative: N,
    positive: P,
    grade,
  };
}

// ==================== Public API ====================

/**
 * Calculate complete nutrition data + Nutri-Score from AI ingredient estimates.
 *
 * @param {Array} ingredientData - Per-ingredient nutrition estimates from the AI.
 * @returns {object|null} {
 *   calories: number,          // Total kcal (rounded)
 *   totalWeightG: number,      // Total grams
 *   per100g: {                 // Per-100g nutrient values
 *     energyKj: number,
 *     sugarG: number,
 *     saturatedFatG: number,
 *     saltG: number,
 *     proteinG: number,
 *     fiberG: number,
 *     fvlnPercent: number
 *   },
 *   points: {                  // FSA-NPS points
 *     negative: number,
 *     positive: { fvln: number, fiber: number, protein: number },
 *     total: number
 *   },
 *   grade: string              // "A"|"B"|"C"|"D"|"E"
 * } or null on invalid input.
 */
function calculateNutritionFromIngredients(ingredientData) {
  if (!ingredientData || ingredientData.length === 0) return null;

  const aggregated = aggregateIngredients(ingredientData);
  if (!aggregated) return null;

  const score = calculateNutriScore(aggregated.per100g);

  return {
    calories: aggregated.calories,
    totalWeightG: aggregated.totalWeightG,
    per100g: aggregated.per100g,
    points: {
      negative: score.negative,
      positive: score.positive,
      total: score.total,
    },
    grade: score.grade,
  };
}

// ==================== Internal Helpers ====================

function clampNonNegative(value) {
  return Math.max(0, value);
}

function clampRange(value, min, max) {
  return Math.min(max, Math.max(min, value));
}