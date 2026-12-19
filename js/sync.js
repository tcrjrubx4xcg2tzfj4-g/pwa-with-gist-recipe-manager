// ==================== Sync Logic (Per-Recipe V2 Sync) ====================

async function syncWithGist() {
  if (syncInProgress || !githubToken) return;

  syncInProgress = true;
  syncText.textContent = "Syncing...";
  syncStatus.hidden = false;

  try {
    // Fetch the main gist
    const gist = await fetchGist();
    const files = gist.files || {};
    const hasManifest = files[GIST_CONFIG.manifestFilename]?.content;

    if (hasManifest) {
      // V2 format: per-recipe sync
      await syncV2(gist);
    } else {
      // Empty or unrecognised gist — push local as V2
      if (recipes.length > 0) {
        await pushLocalAsV2();
      } else {
        console.log("[Sync] Gist is empty, nothing to do");
      }
    }

    syncText.textContent = `Last synced: ${new Date().toLocaleTimeString()}`;
    renderRecipes();
  } catch (error) {
    console.error("[Sync] Error:", error);

    if (error.message && error.message.includes("Authentication failed")) {
      syncText.textContent = "Authentication failed. Update your token in Settings.";
    } else {
      syncText.textContent = `Sync failed: ${error.message || error}`;
    }
  } finally {
    syncInProgress = false;
  }
}

// ==================== V2 Per-Recipe Sync ====================

async function syncV2(gist) {
  const manifestContent = gist.files[GIST_CONFIG.manifestFilename]?.content;
  if (!manifestContent) return;

  let manifest;
  try {
    manifest = JSON.parse(manifestContent);
  } catch (e) {
    console.error("[Sync] Error parsing manifest:", e);
    return;
  }

  if (!manifest.recipes) manifest.recipes = {};

  // Load local gist ID mappings
  const gistIds = loadRecipeGistIds();
  const localLastUpdated = new Date(getRecipesLastUpdated()).getTime();
  const localRecipeMap = {};
  for (const r of recipes) localRecipeMap[r.id] = r;

  let manifestChanged = false;
  let localChanged = false;

  // 1. Handle pending local deletions (tracked by deleteRecipe)
  for (const [deletedId, deletedGistId] of Object.entries(pendingDeletions)) {
    if (deletedGistId) {
      try {
        await deleteRecipeGist(deletedGistId);
        console.log(`[Sync] Deleted remote gist for deleted recipe ${deletedId}`);
      } catch (e) {
        console.error(`[Sync] Failed to delete gist ${deletedGistId}:`, e);
      }
    }
    delete manifest.recipes[deletedId];
    delete gistIds[deletedId];
    manifestChanged = true;
  }
  pendingDeletions = {};

  // 2. Sync existing recipes (those with a gistId in the manifest)
  for (const [recipeId, remoteInfo] of Object.entries(manifest.recipes)) {
    if (!remoteInfo.gistId) continue;

    const localRecipe = localRecipeMap[recipeId];
    const localUpdated = localRecipe ? new Date(localRecipe.updatedAt).getTime() : 0;
    const remoteUpdated = new Date(remoteInfo.updatedAt).getTime();

    if (!localRecipe) {
      // Recipe exists remotely but not locally — pull it
      if (remoteUpdated >= localLastUpdated) {
        try {
          const remoteGist = await fetchRecipeGist(remoteInfo.gistId);
          if (remoteGist) {
            const fileContent = remoteGist.files[GIST_CONFIG.recipeFilename]?.content;
            if (fileContent) {
              const parsed = JSON.parse(fileContent);
              const remoteRecipe = normalizeRecipe(parsed.recipe);
              recipes.unshift(remoteRecipe);
              localRecipeMap[recipeId] = remoteRecipe;
              localChanged = true;
              console.log(`[Sync] Pulled recipe "${remoteInfo.name}" from remote`);
            }
          } else {
            // Gist was deleted — remove from manifest
            delete manifest.recipes[recipeId];
            manifestChanged = true;
          }
        } catch (e) {
          console.error(`[Sync] Failed to pull recipe ${recipeId}:`, e);
        }
      }
    } else if (localUpdated > remoteUpdated) {
      // Local is newer — push to remote
      const gistId = gistIds[recipeId] || remoteInfo.gistId;
      if (gistId) {
        try {
          await updateRecipeGist(gistId, localRecipe);
          manifest.recipes[recipeId] = {
            name: localRecipe.name,
            updatedAt: localRecipe.updatedAt,
            gistId,
          };
          gistIds[recipeId] = gistId;
          manifestChanged = true;
          console.log(`[Sync] Pushed recipe "${localRecipe.name}" to remote`);
        } catch (e) {
          console.error(`[Sync] Failed to push recipe "${localRecipe.name}":`, e);
        }
      }
    } else if (remoteUpdated > localUpdated) {
      // Remote is newer — pull from remote
      try {
        const remoteGist = await fetchRecipeGist(remoteInfo.gistId);
        if (remoteGist) {
          const fileContent = remoteGist.files[GIST_CONFIG.recipeFilename]?.content;
          if (fileContent) {
            const parsed = JSON.parse(fileContent);
            const remoteRecipe = normalizeRecipe(parsed.recipe);
            const idx = recipes.findIndex(r => r.id === recipeId);
            if (idx !== -1) {
              recipes[idx] = remoteRecipe;
              localRecipeMap[recipeId] = remoteRecipe;
              localChanged = true;
              console.log(`[Sync] Updated recipe "${remoteRecipe.name}" from remote`);
            }
          }
        }
      } catch (e) {
        console.error(`[Sync] Failed to pull recipe ${recipeId}:`, e);
      }
    }
  }

  // 3. Push new local recipes (not in manifest at all)
  for (const recipe of recipes) {
    const inManifest = manifest.recipes[recipe.id];
    if (inManifest) continue;

    // New recipe — create a gist for it
    const existingGistId = gistIds[recipe.id];
    let gistId = existingGistId;

    if (!gistId) {
      try {
        const newGist = await createRecipeGist(recipe);
        gistId = newGist.id;
        gistIds[recipe.id] = gistId;
        console.log(`[Sync] Created gist for new recipe "${recipe.name}"`);
      } catch (e) {
        console.error(`[Sync] Failed to create gist for new recipe "${recipe.name}":`, e);
        continue;
      }
    }

    manifest.recipes[recipe.id] = {
      name: recipe.name,
      updatedAt: recipe.updatedAt,
      gistId,
    };
    manifestChanged = true;
  }

  // 4. Clean up stale local gist IDs (gist was deleted remotely)
  for (const [rId, gId] of Object.entries(gistIds)) {
    if (!manifest.recipes[rId] && !localRecipeMap[rId]) {
      // Recipe doesn't exist locally or in manifest — stale entry
      delete gistIds[rId];
    }
  }

  // 5. Update manifest lastUpdated if changes were made
  if (manifestChanged) {
    manifest.lastUpdated = new Date().toISOString();
    try {
      await updateManifest(manifest);
      console.log("[Sync] Manifest updated");
    } catch (e) {
      console.error("[Sync] Failed to update manifest:", e);
    }
  }

  // 6. Persist local changes
  if (localChanged) {
    saveRecipesLocal();
  }
  if (manifestChanged || localChanged) {
    setRecipesLastUpdated();
  }
  saveRecipeGistIds(gistIds);
}

// ==================== First-time Push (no existing data in gist) ====================

async function pushLocalAsV2() {
  console.log("[Sync] Pushing local recipes as V2 (empty gist)");

  const gistIds = {};
  const manifest = {
    version: 2,
    lastUpdated: new Date().toISOString(),
    recipes: {},
  };

  for (const recipe of recipes) {
    try {
      const newGist = await createRecipeGist(recipe);
      gistIds[recipe.id] = newGist.id;
      manifest.recipes[recipe.id] = {
        name: recipe.name,
        updatedAt: recipe.updatedAt,
        gistId: newGist.id,
      };
    } catch (e) {
      console.error(`[Sync] Failed to create gist for "${recipe.name}":`, e);
    }
  }

  if (Object.keys(manifest.recipes).length > 0) {
    await updateManifest(manifest);
    saveRecipeGistIds(gistIds);
    setRecipesLastUpdated();
    console.log("[Sync] Local recipes pushed to gist");
  }
}
