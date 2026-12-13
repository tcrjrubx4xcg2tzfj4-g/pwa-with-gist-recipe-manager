/**
 * @typedef {Object} Recipe
 * @property {string}   id          - Unique ID, generated via generateId()
 * @property {string}   name        - Recipe title (required)
 * @property {?string}  source      - Source attribution, e.g. "Cookbook p. 42"
 * @property {?number}  calories    - Manual total calories (never overwritten by AI)
 * @property {?number}  caloriesAi  - AI-estimated total calories (separate from manual)
 * @property {?string}  caloriesSource - "manual" | "ai" | null
 * @property {?string}  nutriScore  - "A"|"B"|"C"|"D"|"E"|null
 * @property {?Object}  nutrition   - Detailed nutrition data (per-100g, points, etc.)
 * @property {string[]} ingredients - Ingredient lines, e.g. ["2 cups flour", "3 eggs"]
 * @property {string[]} instructions - Instruction steps, one per line
 * @property {string[]} notes       - Additional notes, optional
 * @property {string}   createdAt   - ISO 8601 timestamp of creation
 * @property {string}   updatedAt   - ISO 8601 timestamp of last edit
 * @property {?string}  gistId      - ID of the per-recipe gist (v2 format)
 */

/**
 * @typedef {Object} GistPayload
 * @property {Recipe[]} recipes     - Full array of recipes
 * @property {string}   lastUpdated - ISO 8601 timestamp of last write
 * @property {Object}   files       - Gist file map (keyed by filename)
 */

// ==================== Settings Defaults ====================

const DEFAULT_AI_MODEL = '~openai/gpt-mini-latest';

const DEFAULT_SETTINGS = {
  github_token: '',
  ai_provider: 'openrouter',
  ai_api_key: '',
  ai_model: DEFAULT_AI_MODEL,
};

let settings = {};

// ==================== Settings Management ====================

function loadSettings() {
  try {
    const stored = localStorage.getItem('settings');
    if (stored) {
      const parsed = JSON.parse(stored);
      // Merge with defaults so new settings get defaults
      settings = { ...DEFAULT_SETTINGS, ...parsed };
    } else {
      // Try to migrate old github_token
      const oldToken = localStorage.getItem('github_token');
      settings = { ...DEFAULT_SETTINGS };
      if (oldToken) {
        settings.github_token = oldToken;
        localStorage.removeItem('github_token');
      }
    }
  } catch (e) {
    console.error('Error loading settings:', e);
    settings = { ...DEFAULT_SETTINGS };
  }
  // Update the global githubToken
  githubToken = settings.github_token || null;
}

function saveSettings() {
  try {
    localStorage.setItem('settings', JSON.stringify(settings));
    // Update the global githubToken
    githubToken = settings.github_token || null;
    return true;
  } catch (e) {
    console.error('Error saving settings:', e);
    return false;
  }
}

function getSetting(key) {
  return settings[key];
}

function setSetting(key, value) {
  settings[key] = value;
}

/**
 * Resolve the effective calorie source with backward compatibility.
 * Checks both calories (manual) and caloriesAi fields.
 */
function calorieSourceOf(recipe) {
  if (recipe.caloriesSource) return recipe.caloriesSource;
  // Legacy: recipes before caloriesSource existed
  if (recipe.calories != null) return 'manual';
  if (recipe.caloriesAi != null) return 'ai';
  return null;
}

/**
 * Get the effective calorie value to display.
 * Manual calories win; AI calories are fallback.
 *
 * @param {Recipe} recipe
 * @returns {number|null}
 */
function effectiveCalories(recipe) {
  if (recipe.calories != null) return recipe.calories;
  if (recipe.caloriesAi != null) return recipe.caloriesAi;
  return null;
}

/**
 * Create a stable key from ingredient lines for staleness detection.
 *
 * @param {string[]} ingredients
 * @returns {string} JSON-serialized key
 */
function ingredientsKey(ingredients) {
  return JSON.stringify(ingredients || []);
}

/**
 * Normalize a recipe object to ensure all new fields exist.
 * Migrates legacy AI recipes where the AI value was stored in `calories`.
 *
 * @param {object} recipe
 * @returns {object} Normalized recipe (mutated in place and returned).
 */
function normalizeRecipe(recipe) {
  if (recipe.caloriesAi === undefined) recipe.caloriesAi = null;
  if (recipe.nutriScore === undefined) recipe.nutriScore = null;
  if (recipe.nutrition === undefined) recipe.nutrition = null;

  // Migrate legacy AI recipes: move AI value from calories to caloriesAi
  if ((recipe.caloriesSource === "ai" || recipe.caloriesSource === undefined) && recipe.calories != null && recipe.caloriesAi == null) {
    recipe.caloriesAi = recipe.calories;
    recipe.calories = null;
  }

  // Recompute caloriesSource from current fields
  recipe.caloriesSource = recipe.calories != null
    ? "manual"
    : recipe.caloriesAi != null
      ? "ai"
      : null;

  return recipe;
}

// ==================== App Configuration ====================

const GIST_CONFIG = {
  id: "f4a344cb21cd8443b956360a1178dd9d",
  filename: "recipes.json",         // legacy single-file (v1)
  manifestFilename: "index.json",   // v2 manifest file in main gist
  recipeFilename: "recipe.json",    // file in each per-recipe gist
};

// App State
let deferredPrompt = null;
let recipes = [];
let editingId = null;
let syncInProgress = false;
let githubToken = null;
let wakeLock = null;
let shuffleActive = false;
let originalIngredients = null;
let pendingDeletions = {}; // { recipeId: gistId } — deleted locally but not yet synced

// DOM Elements
const installBtn = document.getElementById("install-btn");
const settingsBtn = document.getElementById("settings-btn");
const settingsOverlay = document.getElementById("settings-overlay");
const settingsClose = document.getElementById("settings-close");
const settingsContent = document.getElementById("settings-content");
const settingsTokenInput = document.getElementById("settings-github-token");
const settingsAiProviderInput = document.getElementById("settings-ai-provider");
const settingsAiApiKeyInput = document.getElementById("settings-ai-api-key");
const settingsAiModelInput = document.getElementById("settings-ai-model");
const settingsGithubStatus = document.getElementById("settings-github-status");
const settingsAiKeyStatus = document.getElementById("settings-ai-key-status");
const settingsAiModelStatus = document.getElementById("settings-ai-model-status");
const settingsSaveBtn = document.getElementById("settings-save-btn");
const settingsCancelBtn = document.getElementById("settings-cancel-btn");
const settingsError = document.getElementById("settings-error");
const formCard = document.getElementById("form-card");
const formTitle = document.getElementById("form-title");
const recipeForm = document.getElementById("recipe-form");
const recipeIdInput = document.getElementById("recipe-id");
const nameInput = document.getElementById("recipe-name");
const sourceInput = document.getElementById("recipe-source");
const caloriesInput = document.getElementById("recipe-calories");
const ingredientsInput = document.getElementById("recipe-ingredients");
const instructionsInput = document.getElementById("recipe-instructions");
const notesInput = document.getElementById("recipe-notes");
const saveBtn = document.getElementById("save-btn");
const formToggleBtn = document.getElementById("form-toggle-btn");
const recipeListEl = document.getElementById("recipe-list");
const recipeCountEl = document.getElementById("recipe-count");
const searchInput = document.getElementById("search-input");
const modalOverlay = document.getElementById("modal-overlay");
const modalContent = document.getElementById("modal-content");
const modalClose = document.getElementById("modal-close");
const emptyState = document.getElementById("empty-state");
const shuffleBtn = document.getElementById("shuffle-btn");
const syncStatus = document.getElementById("sync-status");
const syncText = document.getElementById("sync-text");
const syncNowBtn = document.getElementById("sync-now-btn");

// ==================== Settings UI Helpers ====================

function showSettingsError(message) {
  settingsError.textContent = message;
  settingsError.hidden = false;
}

function hideSettingsError() {
  settingsError.hidden = true;
}

function populateSettingsForm() {
  settingsTokenInput.value = settings.github_token || '';
  settingsAiProviderInput.value = settings.ai_provider || 'openrouter';
  settingsAiApiKeyInput.value = settings.ai_api_key || '';
  settingsAiModelInput.value = settings.ai_model || DEFAULT_AI_MODEL;
  clearSettingsStatus();
}

function readSettingsForm() {
  return {
    github_token: settingsTokenInput.value.trim(),
    ai_provider: settingsAiProviderInput.value.trim() || 'openrouter',
    ai_api_key: settingsAiApiKeyInput.value.trim(),
    ai_model: settingsAiModelInput.value.trim() || DEFAULT_AI_MODEL,
  };
}

function clearSettingsStatus() {
  [
    settingsGithubStatus,
    settingsAiKeyStatus,
    settingsAiModelStatus,
  ].forEach((el) => {
    if (!el) return;
    el.textContent = '';
    el.className = 'validation-status';
  });
}

function setSettingsStatus(el, state, text) {
  if (!el) return;
  el.textContent = text;
  el.className = `validation-status ${state}`;
}

// ==================== Local Storage Helpers ====================

// The old loadToken/saveToken/showTokenCard/hideTokenCard functions have been
// replaced by the settings-based approach above.
// All settings (including github_token) are now managed through loadSettings()
// and saveSettings(), stored as a single 'settings' JSON object in localStorage.

function loadRecipesLocal() {
  try {
    const stored = localStorage.getItem("recipes");
    recipes = stored ? JSON.parse(stored) : [];
    // Normalize existing recipes (migrate legacy fields, add new defaults)
    recipes = recipes.map(normalizeRecipe);
  } catch (e) {
    console.error("Error loading recipes:", e);
    recipes = [];
  }
}

function saveRecipesLocal() {
  try {
    localStorage.setItem("recipes", JSON.stringify(recipes));
  } catch (e) {
    console.error("Error saving recipes:", e);
  }
}

function getRecipesLastUpdated() {
  try {
    return localStorage.getItem("recipes_last_updated") || "0";
  } catch (e) {
    return "0";
  }
}

function setRecipesLastUpdated() {
  try {
    localStorage.setItem("recipes_last_updated", new Date().toISOString());
  } catch (e) {
    console.error("Error saving timestamp:", e);
  }
}

// ==================== Per-Recipe Gist ID Storage (v2) ====================

function loadRecipeGistIds() {
  try {
    const stored = localStorage.getItem("recipe_gist_ids");
    return stored ? JSON.parse(stored) : {};
  } catch (e) {
    console.error("Error loading recipe gist IDs:", e);
    return {};
  }
}

function saveRecipeGistIds(map) {
  try {
    localStorage.setItem("recipe_gist_ids", JSON.stringify(map));
  } catch (e) {
    console.error("Error saving recipe gist IDs:", e);
  }
}

function getRecipeGistId(recipeId) {
  const map = loadRecipeGistIds();
  return map[recipeId] || null;
}

function setRecipeGistId(recipeId, gistId) {
  const map = loadRecipeGistIds();
  map[recipeId] = gistId;
  saveRecipeGistIds(map);
}

function removeRecipeGistId(recipeId) {
  const map = loadRecipeGistIds();
  delete map[recipeId];
  saveRecipeGistIds(map);
}

// ==================== Migration Progress (v1→v2) ====================

function loadMigrationProgress() {
  try {
    const stored = localStorage.getItem("v2_migration");
    return stored ? JSON.parse(stored) : null;
  } catch (e) {
    return null;
  }
}

function saveMigrationProgress(progress) {
  try {
    localStorage.setItem("v2_migration", JSON.stringify(progress));
  } catch (e) {
    console.error("Error saving migration progress:", e);
  }
}

function clearMigrationProgress() {
  try {
    localStorage.removeItem("v2_migration");
  } catch (e) {
    // ignore
  }
}
