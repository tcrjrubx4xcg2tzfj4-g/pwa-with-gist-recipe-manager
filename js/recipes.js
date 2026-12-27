// ==================== Recipe CRUD Operations ====================

function addRecipe(recipeData) {
  const recipe = {
    id: generateId(),
    name: recipeData.name,
    source: recipeData.source,
    calories: recipeData.calories,
    caloriesAi: recipeData.caloriesAi || null,
    caloriesSource: recipeData.caloriesSource,
    nutriScore: recipeData.nutriScore || null,
    nutrition: recipeData.nutrition || null,
    image: recipeData.image || null,
    ingredients: recipeData.ingredients,
    instructions: recipeData.instructions,
    notes: recipeData.notes,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  recipes.unshift(recipe);
  saveRecipesLocal();
  setRecipesLastUpdated();

  // Async sync to gist
  syncWithGist().catch((e) => console.error("Sync error:", e));

  renderRecipes();

  return recipe;
}

function updateRecipe(id, recipeData) {
  const index = recipes.findIndex((r) => r.id === id);
  if (index !== -1) {
    recipes[index] = {
      ...recipes[index],
      name: recipeData.name,
      source: recipeData.source,
      calories: recipeData.calories,
      caloriesSource: recipeData.caloriesSource,
      caloriesAi: recipeData.caloriesAi !== undefined ? recipeData.caloriesAi : recipes[index].caloriesAi,
      nutriScore: recipeData.nutriScore !== undefined ? recipeData.nutriScore : recipes[index].nutriScore,
      nutrition: recipeData.nutrition !== undefined ? recipeData.nutrition : recipes[index].nutrition,
      image: recipeData.image !== undefined ? recipeData.image : recipes[index].image,
      ingredients: recipeData.ingredients,
      instructions: recipeData.instructions,
      notes: recipeData.notes,
      updatedAt: new Date().toISOString(),
    };
    saveRecipesLocal();
    setRecipesLastUpdated();

    // Async sync to gist
    syncWithGist().catch((e) => console.error("Sync error:", e));

    renderRecipes();

    return recipes[index];
  }
  return null;
}

function deleteRecipe(id) {
  if (!confirm("Are you sure you want to delete this recipe?")) return;

  // Record the gist ID before removing the recipe so sync can clean it up
  const recipe = getRecipeById(id);
  const gistId = getRecipeGistId(id);
  if (gistId) {
    pendingDeletions[id] = gistId;
  }

  recipes = recipes.filter((r) => r.id !== id);
  removeRecipeGistId(id);
  saveRecipesLocal();
  setRecipesLastUpdated();

  // Async sync to gist
  syncWithGist().catch((e) => console.error("Sync error:", e));

  renderRecipes();
}

function getRecipeById(id) {
  return recipes.find((r) => r.id === id);
}

function setRecipeCalories(id, calories, source = "ai") {
  const index = recipes.findIndex((r) => r.id === id);
  if (index === -1) return false;

  recipes[index].calories = calories;
  recipes[index].caloriesSource = source;

  saveRecipesLocal();
  setRecipesLastUpdated();

  // Async sync to gist
  syncWithGist().catch((e) => console.error("Sync error:", e));

  renderRecipes();

  return true;
}

/**
 * Update a recipe with AI nutrition results.
 * Guards against stale responses using an ingredients key snapshot.
 * Updates updatedAt so the per-recipe sync detects the change and pushes it to other instances.
 *
 * @param {string} id - Recipe ID.
 * @param {string} expectedIngredientsKey - Ingredients key at request time.
 * @param {{calories: number, nutrition: Object, nutriScore: string}} result
 * @returns {boolean} True if the update was applied.
 */
function setRecipeNutrition(id, expectedIngredientsKey, result) {
  const recipe = getRecipeById(id);
  if (!recipe) return false;

  // Discard stale responses
  if (ingredientsKey(recipe.ingredients) !== expectedIngredientsKey) return false;

  recipe.caloriesAi = result.calories;
  recipe.nutrition = {
    ...result.nutrition,
    ingredientsKey: expectedIngredientsKey,
    computedAt: new Date().toISOString(),
  };
  recipe.nutriScore = result.nutriScore;
  recipe.caloriesSource = recipe.calories != null ? "manual" : "ai";
  recipe.updatedAt = new Date().toISOString();

  saveRecipesLocal();
  setRecipesLastUpdated();

  // Async sync to gist
  syncWithGist().catch((e) => console.error("Sync error:", e));

  renderRecipes();
  refreshOpenRecipeModal(id);

  return true;
}

// ==================== Form Handling ====================

function resetForm() {
  editingId = null;
  recipeForm.reset();
  recipeIdInput.value = "";
  formTitle.textContent = "📝 Add New Recipe";
  saveBtn.textContent = "💾 Save Recipe";
  formCard.scrollIntoView({ behavior: "smooth" });
  hideImagePreview();
  toggleForm(true);
}

function populateForm(recipe) {
  originalIngredients = [...(recipe.ingredients || [])];
  editingId = recipe.id;
  recipeIdInput.value = recipe.id;
  nameInput.value = recipe.name;
  sourceInput.value = recipe.source || "";
  // Show only manual calories in the form field.
  // AI calories are stored separately and never copied into the manual field.
  caloriesInput.value = recipe.calories != null ? recipe.calories : "";
  ingredientsInput.value = (recipe.ingredients || []).join("\n");
  instructionsInput.value = (recipe.instructions || []).join("\n");
  notesInput.value = recipe.notes ? recipe.notes.join("\n") : "";
  // Show image preview if recipe has one
  if (recipe.image) {
    showImagePreview(recipe.image);
  } else {
    hideImagePreview();
  }
  formTitle.textContent = "✏️ Edit Recipe";
  saveBtn.textContent = "💾 Update Recipe";
  formCard.scrollIntoView({ behavior: "smooth" });
  toggleForm(true);
  updateAiHint(recipe);
}

async function handleFormSubmit(e) {
  e.preventDefault();

  const recipeData = {
    name: nameInput.value.trim(),
    source: sourceInput.value.trim() || null,
    image: imageDataInput.value || null,
    ingredients: ingredientsInput.value
      .split("\n")
      .filter((line) => line.trim()),
    instructions: instructionsInput.value
      .split("\n")
      .filter((line) => line.trim()),
    notes: notesInput.value
      ? notesInput.value.split("\n").filter((line) => line.trim())
      : [],
  };

  // Decide calorie and nutrition strategy:
  // - Manual calories always win when the field has a value.
  // - AI calories and Nutri-Score are preserved if ingredients unchanged.
  // - If ingredients changed, stale AI values are cleared before saving.
  const userEnteredCalories = caloriesInput.value.trim() !== "";
  const existing = editingId ? getRecipeById(editingId) : null;

  // Detect ingredient changes
  const ingredientsChanged =
    originalIngredients !== null &&
    JSON.stringify(originalIngredients) !== JSON.stringify(recipeData.ingredients);

  // Handle calories
  if (userEnteredCalories) {
    recipeData.calories = parseInt(caloriesInput.value, 10);
    recipeData.caloriesSource = "manual";
  } else {
    recipeData.calories = null;
    recipeData.caloriesSource = null;
  }

  // Handle AI nutrition fields (preserve if unchanged, clear if changed)
  if (ingredientsChanged) {
    // Ingredients changed — clear stale AI values, will re-estimate
    recipeData.caloriesAi = null;
    recipeData.nutrition = null;
    recipeData.nutriScore = null;
  } else if (existing) {
    // Ingredients unchanged — preserve existing AI nutrition
    recipeData.caloriesAi = existing.caloriesAi || null;
    recipeData.nutrition = existing.nutrition || null;
    recipeData.nutriScore = existing.nutriScore || null;
  } else {
    recipeData.caloriesAi = null;
    recipeData.nutrition = null;
    recipeData.nutriScore = null;
  }

  // Save immediately (synchronous from the user's perspective)
  const saved = editingId
    ? updateRecipe(editingId, recipeData)
    : addRecipe(recipeData);

  // Fire-and-forget AI estimation when appropriate:
  // - Ingredients changed (or new recipe with no AI nutrition yet)
  // - An API key exists
  const wantsAiNutrition =
    (!existing || ingredientsChanged || !existing.nutrition) &&
    saved &&
    saved.ingredients.length > 0 &&
    getSetting("ai_api_key");

  if (wantsAiNutrition && saved) {
    const ingredientsSnapshot = ingredientsKey(recipeData.ingredients);
    estimateRecipeNutrition(saved.name, saved.ingredients)
      .then((result) => {
        if (result === null) return;
        return setRecipeNutrition(saved.id, ingredientsSnapshot, result);
      })
      .catch((e) => console.error("[AI] Estimation error:", e));
  }

  originalIngredients = null;
  resetForm();
  toggleForm(false);
}

// ==================== Image Upload Handling ====================

const MAX_IMAGE_SIZE = 2 * 1024 * 1024; // 2 MB soft limit – larger images are downscaled
const MAX_IMAGE_DIMENSION = 1200;       // px – longest side after downscale
const JPEG_QUALITY = 0.7;               // 0-1, lower = smaller file

/**
 * Downscale an image via canvas so the longest side is at most MAX_IMAGE_DIMENSION.
 * Returns a JPEG data URL (or the original if already small enough).
 */
function downscaleImage(img) {
  let { width, height } = img;

  if (width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION) {
    // Already small enough – no downscale needed
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  }

  // Scale proportionally
  const ratio = Math.min(MAX_IMAGE_DIMENSION / width, MAX_IMAGE_DIMENSION / height);
  const newWidth = Math.round(width * ratio);
  const newHeight = Math.round(height * ratio);

  const canvas = document.createElement("canvas");
  canvas.width = newWidth;
  canvas.height = newHeight;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, newWidth, newHeight);

  return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
}

/**
 * Read a selected image file, downscale if needed, and store its data URL.
 */
function handleImageSelect(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    const dataUrl = e.target.result;

    // Load image into an <img> element to get dimensions for downscaling
    const img = new Image();
    img.onload = function () {
      const downscaledDataUrl = downscaleImage(img);
      showImagePreview(downscaledDataUrl);
    };
    img.onerror = function () {
      console.error("Error decoding image for downscale");
      // Fall back to the original data URL
      showImagePreview(dataUrl);
    };
    img.src = dataUrl;
  };
  reader.onerror = function () {
    console.error("Error reading image file");
    alert("Failed to read image file. Please try again.");
  };
  reader.readAsDataURL(file);
}

function showImagePreview(dataUrl) {
  imagePreviewImg.src = dataUrl;
  imageDataInput.value = dataUrl;
  imagePreview.hidden = false;
}

function hideImagePreview() {
  imagePreviewImg.src = "";
  imageDataInput.value = "";
  imagePreview.hidden = true;
  imageInput.value = "";
}

// Event listeners for image upload
imageInput.addEventListener("change", function () {
  if (this.files && this.files[0]) {
    handleImageSelect(this.files[0]);
  }
});

imageRemoveBtn.addEventListener("click", function (e) {
  e.preventDefault();
  hideImagePreview();
});


