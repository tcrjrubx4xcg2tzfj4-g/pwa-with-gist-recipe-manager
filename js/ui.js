// ==================== Collapsible Form ====================

// ==================== Settings Modal ====================

function showSettings() {
  populateSettingsForm();
  hideSettingsError();
  settingsOverlay.hidden = false;
}

function hideSettings() {
  settingsOverlay.hidden = true;
}

// ==================== Collapsible Form ====================

function toggleForm(expand) {
  const shouldExpand =
    expand !== undefined ? expand : formCard.classList.contains("collapsed");
  formCard.classList.toggle("collapsed", !shouldExpand);
  formToggleBtn.setAttribute("aria-expanded", shouldExpand);
}

// ==================== Recipe Rendering ====================

function shuffleArray(arr) {
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function getFilteredRecipes() {
  const searchTerm = searchInput.value.toLowerCase();

  const filtered = recipes.filter((recipe) => {
    const matchesSearch =
      !searchTerm ||
      recipe.name.toLowerCase().includes(searchTerm) ||
      (recipe.ingredients &&
        recipe.ingredients.some((ing) =>
          ing.toLowerCase().includes(searchTerm),
        ));
    return matchesSearch;
  });

  if (shuffleActive) {
    return shuffleArray(filtered);
  }
  return filtered;
}

function createRecipeCard(recipe) {
  const card = document.createElement("div");
  card.className = "recipe-card";
  card.dataset.id = recipe.id;

  const effCal = effectiveCalories(recipe);
  const portions = calculateServings(effCal);
  const aiSrc = recipe.caloriesSource === "ai" || (recipe.caloriesAi != null && recipe.calories == null);
  const aiBadge =
    aiSrc
      ? `<span class="recipe-card-ai" title="AI-estimated calories">🤖</span>`
      : "";
  const badges =
    portions > 0 || aiBadge
      ? `<div class="recipe-card-badges">
            ${portions > 0 ? `<span class="recipe-card-portions">👥 ${portions} Portionen</span>` : ""}
            ${aiBadge}
        </div>`
      : "";

  const imageHtml = recipe.image
    ? `<div class="recipe-card-image"><img src="${escapeHtml(recipe.image)}" alt="${escapeHtml(recipe.name)}" loading="lazy" /></div>`
    : "";

  card.innerHTML = `
        ${imageHtml}
        <div class="recipe-card-header">
            <h3 class="recipe-card-title">${escapeHtml(recipe.name)}</h3>
            ${badges}
        </div>
    `;

  // Click card to view
  card.addEventListener("click", () => {
    showRecipeModal(recipe.id);
  });

  return card;
}

function renderRecipes() {
  const filteredRecipes = getFilteredRecipes();

  recipeListEl.innerHTML = "";

  if (filteredRecipes.length === 0) {
    emptyState.hidden = false;
    recipeListEl.hidden = true;
  } else {
    emptyState.hidden = true;
    recipeListEl.hidden = false;

    filteredRecipes.forEach((recipe) => {
      const card = createRecipeCard(recipe);
      recipeListEl.appendChild(card);
    });
  }

  recipeCountEl.textContent = `${filteredRecipes.length} recipe${filteredRecipes.length !== 1 ? "s" : ""}`;
}

// ==================== Modal ====================

function showRecipeModal(id) {
  const recipe = getRecipeById(id);
  if (!recipe) return;

  const effCal = effectiveCalories(recipe);
  const hasManualCal = recipe.calories != null;
  const hasAiCal = recipe.caloriesAi != null && !hasManualCal;
  const effSource = hasManualCal ? "manual" : (hasAiCal ? "ai" : null);
  const servings = calculateServings(effCal);

  // Nutri-Score badge
  let nutriScoreHtml = '';
  if (recipe.nutriScore) {
    const grade = recipe.nutriScore;
    const pointsTotal = recipe.nutrition && recipe.nutrition.points
      ? recipe.nutrition.points.total
      : '';
    const pointsTitle = pointsTotal !== '' ? `Points: ${pointsTotal}` : '';
    nutriScoreHtml = `
      <div class="modal-nutri-score">
        <span class="nutri-score-badge nutri-score-${grade.toLowerCase()}" title="${pointsTitle}">${grade}</span>
        <span>Nutri-Score per 100 g${pointsTitle ? ` · ${pointsTitle}` : ''}</span>
      </div>`;
  }

  // Calorie info
  let calorieHtml = '';
  if (effCal != null) {
    calorieHtml = `<span>🔥 ${effCal} calories</span>`;
    if (servings > 0) {
      calorieHtml += ` <span>👥 ${servings} servings</span>`;
    }
  }
  if (effSource === 'ai') {
    calorieHtml += ` <span title="AI-estimated">🤖 AI-estimated</span>`;
  }

  const imageHtml = recipe.image
    ? `<div class="modal-image"><img src="${escapeHtml(recipe.image)}" alt="${escapeHtml(recipe.name)}" /></div>`
    : "";

  modalContent.innerHTML = `
        <div class="modal-header">
            <h2>${escapeHtml(recipe.name)}</h2>
            ${nutriScoreHtml}
        </div>
        ${imageHtml}
        <div class="modal-meta">
            ${calorieHtml}
            ${recipe.source ? `<span>📖 Source: ${isUrl(recipe.source) ? `<a href="${escapeHtml(recipe.source)}" target="_blank" rel="noopener noreferrer">${escapeHtml(recipe.source)}</a>` : escapeHtml(recipe.source)}</span>` : ""}
        </div>
        ${
          recipe.ingredients && recipe.ingredients.length > 0
            ? `
        <div class="modal-section">
            <h3>📋 Ingredients</h3>
            <ul>
                ${recipe.ingredients.map((ing) => `<li>${escapeHtml(ing)}</li>`).join("")}
            </ul>
        </div>
        `
            : ""
        }
        ${
          recipe.instructions && recipe.instructions.length > 0
            ? `
        <div class="modal-section">
            <h3>📝 Instructions</h3>
            <ol>
                ${recipe.instructions.map((inst) => `<li>${escapeHtml(inst)}</li>`).join("")}
            </ol>
        </div>
        `
            : ""
        }
        ${
          recipe.notes && recipe.notes.length > 0
            ? `
        <div class="modal-section">
            <h3>📌 Notes</h3>
            <ul>
                ${recipe.notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("")}
            </ul>
        </div>
        `
            : ""
        }
        <div class="modal-section">
            <p class="hint">Created: ${new Date(recipe.createdAt).toLocaleString()}</p>
            <p class="hint">Updated: ${new Date(recipe.updatedAt).toLocaleString()}</p>
        </div>
        <div class="modal-actions">
            <button class="btn btn-secondary" id="modal-edit-btn">✏️ Edit</button>
            <button class="btn btn-danger" id="modal-delete-btn">🗑️ Delete</button>
        </div>
    `;

  // Add modal button handlers
  document.getElementById("modal-edit-btn").addEventListener("click", () => {
    hideModal();
    populateForm(recipe);
  });

  document.getElementById("modal-delete-btn").addEventListener("click", () => {
    hideModal();
    deleteRecipe(id);
  });

  modalOverlay.hidden = false;

  // Start battery save timer (inactivity → pure black + wake lock)
  resetInactivityTimer();
}

/**
 * Refresh the recipe detail modal if it is currently open for a given recipe.
 * Used by setRecipeNutrition() to update the display after AI results arrive.
 *
 * @param {string} id - Recipe ID to refresh.
 */
function refreshOpenRecipeModal(id) {
  if (modalOverlay.hidden) return;
  // Check if the currently displayed modal is for this recipe
  // by looking up the recipe from the state (the DOM title may be stale).
  const displayedContent = modalContent.querySelector('h2');
  if (!displayedContent) return;
  const recipe = getRecipeById(id);
  if (!recipe) return;
  // Refresh if title matches (simple heuristic)
  if (displayedContent.textContent === recipe.name) {
    showRecipeModal(id);
  }
}

function toggleShuffle() {
  shuffleActive = !shuffleActive;
  updateShuffleBtn();
  renderRecipes();
}

function updateShuffleBtn() {
  if (shuffleActive) {
    shuffleBtn.textContent = "📋";
    shuffleBtn.classList.add("active");
    shuffleBtn.title = "Restore original order";
  } else {
    shuffleBtn.textContent = "🔀";
    shuffleBtn.classList.remove("active");
    shuffleBtn.title = "Shuffle recipe order";
  }
}

function hideModal() {
  modalOverlay.hidden = true;
  clearTimeout(inactivityTimer);
  exitBatterySaveMode();
}

// ==================== Screen Wake Lock ====================

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) {
    console.log('[App] Screen Wake Lock API not supported');
    return;
  }

  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      console.log('[App] Screen wake lock released');
    });
    console.log('[App] Screen wake lock acquired');
  } catch (e) {
    console.error('[App] Failed to acquire screen wake lock:', e);
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().then(() => {
      wakeLock = null;
    }).catch((e) => {
      console.error('[App] Failed to release screen wake lock:', e);
    });
  }
}

// ==================== Battery Save Mode ====================

const INACTIVITY_TIMEOUT = 12000; // 12 seconds
let inactivityTimer = null;
let batterySaveActive = false;

function handleModalInteraction() {
  if (modalOverlay.hidden) return;

  if (batterySaveActive) {
    exitBatterySaveMode();
  }

  resetInactivityTimer();
}

function resetInactivityTimer() {
  if (inactivityTimer) {
    clearTimeout(inactivityTimer);
  }
  inactivityTimer = setTimeout(enterBatterySaveMode, INACTIVITY_TIMEOUT);
}

function enterBatterySaveMode() {
  if (batterySaveActive || modalOverlay.hidden) return;
  batterySaveActive = true;
  document.querySelector('.modal').classList.add('modal-battery-save');
  requestWakeLock();
  console.log('[App] Battery save mode activated');
}

function exitBatterySaveMode() {
  if (!batterySaveActive) return;
  batterySaveActive = false;
  document.querySelector('.modal').classList.remove('modal-battery-save');
  releaseWakeLock();
  console.log('[App] Battery save mode deactivated');
}

function setupBatterySaveListeners() {
  const modal = document.querySelector('.modal');
  if (!modal) return;
  modal.addEventListener('pointerdown', handleModalInteraction);
  modal.addEventListener('touchstart', handleModalInteraction);
  modal.addEventListener('scroll', handleModalInteraction);
  console.log('[App] Battery save listeners attached');
}

// Initialize battery save listeners when the module loads
document.addEventListener('DOMContentLoaded', setupBatterySaveListeners);

// ==================== AI Calorie Hint ====================

/**
 * Update the AI calorie hint below the calories input field in the form.
 * Shows the AI estimate when manual calories are empty and AI data exists.
 *
 * @param {Recipe} recipe - The recipe being edited (or null/undefined for new).
 */
function updateAiHint(recipe) {
  // Ensure hint element exists
  let hintEl = document.getElementById('ai-calorie-hint');
  if (!hintEl) {
    hintEl = document.createElement('small');
    hintEl.id = 'ai-calorie-hint';
    hintEl.className = 'hint ai-calorie-hint';
    const caloriesGroup = caloriesInput.closest('.form-group');
    if (caloriesGroup) {
      caloriesGroup.appendChild(hintEl);
    }
  }

  if (recipe && recipe.caloriesAi != null && recipe.calories == null) {
    hintEl.textContent = `🤖 AI estimate: ${recipe.caloriesAi} kcal`;
    hintEl.hidden = false;
  } else {
    hintEl.hidden = true;
  }
}

/**
 * Clear/hide the AI calorie hint. Called when ingredients are edited.
 */
function clearAiHint() {
  const hintEl = document.getElementById('ai-calorie-hint');
  if (hintEl) hintEl.hidden = true;
}
