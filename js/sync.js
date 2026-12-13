// ==================== Sync Logic (V1→V2 Migration + Per-Recipe V2 Sync) ====================

let _syncV2CleanupDone = false;

async function syncWithGist() {
  if (syncInProgress || !githubToken) return;

  syncInProgress = true;
  syncText.textContent = "Syncing...";
  syncStatus.hidden = false;

  try {
    // Fetch the main gist (both v1 legacy file and v2 manifest)
    const gist = await fetchGist();
    const files = gist.files || {};
    const hasManifest = files[GIST_CONFIG.manifestFilename]?.content;
    const hasLegacy = files[GIST_CONFIG.filename]?.content;

    if (hasManifest) {
      // V2 format: per-recipe sync
      await syncV2(gist);
    } else if (hasLegacy) {
      // V1 format: migrate to V2
      await migrateV1toV2(gist);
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

// ==================== V1 → V2 Migration ====================

async function migrateV1toV2(gist) {
  console.log("[Migration] Starting V1→V2 migration");

  const legacyContent = gist.files[GIST_CONFIG.filename]?.content;
  if (!legacyContent) return;

  // Parse legacy recipes
  let remoteRecipes = [];
  let remoteLastUpdated = 0;
  try {
    const parsed = JSON.parse(legacyContent);
    if (parsed.recipes) {
      remoteRecipes = parsed.recipes;
      if (parsed.lastUpdated) {
        remoteLastUpdated = new Date(parsed.lastUpdated).getTime();
      }
    } else if (Array.isArray(parsed)) {
      remoteRecipes = parsed;
    }
  } catch (e) {
    console.error("[Migration] Error parsing legacy content:", e);
    return;
  }

  if (remoteRecipes.length === 0 && recipes.length === 0) return;

  // Load existing migration progress (resumable)
  let progress = loadMigrationProgress();
  if (!progress) {
    progress = { recipeGistIds: {} };
  }

  // Decide which recipes to use based on timestamp LWW
  const localLastUpdated = new Date(getRecipesLastUpdated()).getTime();
  const isFirstSync = recipes.length === 0;

  if (!remoteLastUpdated && remoteRecipes.length > 0) {
    remoteLastUpdated = Math.max(
      ...remoteRecipes.map((r) => new Date(r.updatedAt || r.createdAt).getTime()),
    );
  }

  let recipesToMigrate;
  if (isFirstSync && remoteRecipes.length > 0) {
    // Fresh start — load from remote
    recipes = remoteRecipes.map(normalizeRecipe);
    saveRecipesLocal();
    recipesToMigrate = recipes;
    console.log("[Migration] Loaded recipes from remote gist");
  } else if (remoteLastUpdated > localLastUpdated) {
    // Remote is newer
    recipes = remoteRecipes.map(normalizeRecipe);
    saveRecipesLocal();
    recipesToMigrate = recipes;
    console.log("[Migration] Remote is newer, using remote recipes");
  } else {
    // Local is newer or equal
    recipesToMigrate = recipes;
    console.log("[Migration] Local recipes are current");
  }

  // Create per-recipe gists for each recipe that doesn't have one yet
  const gistIds = { ...progress.recipeGistIds };
  let createdAny = false;

  for (const recipe of recipesToMigrate) {
    if (gistIds[recipe.id]) continue; // already migrated

    try {
      const newGist = await createRecipeGist(recipe);
      gistIds[recipe.id] = newGist.id;
      createdAny = true;
      // Save progress after each successful creation (resumability)
      saveMigrationProgress({ recipeGistIds: gistIds });
    } catch (e) {
      console.error(`[Migration] Failed to create gist for "${recipe.name}":`, e);
      // Continue with next — we'll retry on next sync
    }
  }

  // Build manifest
  const manifest = {
    version: 2,
    lastUpdated: new Date().toISOString(),
    recipes: {},
  };
  for (const recipe of recipes) {
    const gistId = gistIds[recipe.id];
    if (gistId) {
      manifest.recipes[recipe.id] = {
        name: recipe.name,
        updatedAt: recipe.updatedAt,
        gistId,
      };
    }
  }

  // Add unmigrated recipes to the manifest separately so other devices
  // know they exist even without a per-recipe gist yet
  for (const recipe of recipes) {
    if (!gistIds[recipe.id]) {
      if (!manifest.unmigrated) manifest.unmigrated = {};
      manifest.unmigrated[recipe.id] = {
        name: recipe.name,
        updatedAt: recipe.updatedAt,
      };
    }
  }

  // Write the manifest to the main gist.
  // We do NOT delete recipes.json here — keep it as rollback safety.
  // A future cleanup pass can remove it after enough sync cycles.
  await updateManifest(manifest, false);
  console.log("[Migration] Manifest written to main gist");

  // Store gist IDs locally
  saveRecipeGistIds(gistIds);
  clearMigrationProgress();

  setRecipesLastUpdated();
  console.log("[Migration] V1→V2 migration complete");

  // Remove unmigrated entries from manifest now that they're persisted
  // (they'll be picked up as new recipes on next sync)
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
  if (!manifest.unmigrated) manifest.unmigrated = {};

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
    delete manifest.unmigrated[deletedId];
    delete gistIds[deletedId];
    manifestChanged = true;
  }
  pendingDeletions = {};

  // 2. Handle unmigrated recipes (legacy recipes without a per-recipe gist yet)
  //    Treat them as pull-only: if remote has a newer timestamp, pull the recipe
  //    from the legacy fallback (which still exists in the main gist)
  if (manifest.unmigrated && Object.keys(manifest.unmigrated).length > 0) {
    // Try to read the legacy fallback for unmigrated data
    const legacyContent = gist.files[GIST_CONFIG.filename]?.content;
    let legacyRecipes = [];
    if (legacyContent) {
      try {
        const parsed = JSON.parse(legacyContent);
        legacyRecipes = parsed.recipes || (Array.isArray(parsed) ? parsed : []);
      } catch (e) { /* ignore */ }
    }
    const legacyMap = {};
    for (const r of legacyRecipes) legacyMap[r.id] = r;

    for (const [uId, uInfo] of Object.entries(manifest.unmigrated)) {
      if (!localRecipeMap[uId]) {
        // We don't have this recipe locally — pull from legacy data
        const remoteUpdated = new Date(uInfo.updatedAt).getTime();
        if (remoteUpdated > localLastUpdated) {
          const legacyRecipe = legacyMap[uId];
          if (legacyRecipe) {
            recipes.unshift(normalizeRecipe(legacyRecipe));
            localRecipeMap[uId] = recipes[0];
            localChanged = true;
            console.log(`[Sync] Pulled unmigrated recipe "${uInfo.name}" from legacy fallback`);
          }
        }
      } else {
        // We have it locally — migrate it to its own gist if not yet done
        const localUpdated = new Date(localRecipeMap[uId].updatedAt).getTime();
        const remoteUpdated = new Date(uInfo.updatedAt).getTime();

        // If remote is newer, pull from legacy first, then migrate
        if (remoteUpdated > localUpdated) {
          const legacyRecipe = legacyMap[uId];
          if (legacyRecipe) {
            const idx = recipes.findIndex(r => r.id === uId);
            if (idx !== -1) {
              recipes[idx] = normalizeRecipe(legacyRecipe);
              localChanged = true;
              console.log(`[Sync] Updated unmigrated recipe "${uInfo.name}" from legacy`);
            }
          }
        }

        // Migrate to per-recipe gist (runs on equal or newer local timestamps)
        try {
          const updatedRecipe = localRecipeMap[uId];
          const newGist = await createRecipeGist(updatedRecipe);
          gistIds[uId] = newGist.id;
          manifest.recipes[uId] = {
            name: updatedRecipe.name,
            updatedAt: updatedRecipe.updatedAt,
            gistId: newGist.id,
          };
          delete manifest.unmigrated[uId];
          manifestChanged = true;
          console.log(`[Sync] Migrated recipe "${updatedRecipe.name}" to its own gist`);
        } catch (e) {
          console.error(`[Sync] Failed to migrate recipe "${uInfo.name}":`, e);
        }
      }
    }
  }

  // 3. Sync existing recipes (those with a gistId in the manifest)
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

  // 4. Push new local recipes (not in manifest at all)
  for (const recipe of recipes) {
    const inManifest = manifest.recipes[recipe.id] || manifest.unmigrated[recipe.id];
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

  // 5. Clean up stale local gist IDs (gist was deleted remotely)
  if (!_syncV2CleanupDone) {
    for (const [rId, gId] of Object.entries(gistIds)) {
      if (!manifest.recipes[rId] && !localRecipeMap[rId]) {
        // Recipe doesn't exist locally or in manifest — stale entry
        delete gistIds[rId];
      }
    }
    _syncV2CleanupDone = true;
  }

  // 6. Update manifest lastUpdated if changes were made
  if (manifestChanged) {
    manifest.lastUpdated = new Date().toISOString();
    try {
      // Clean up unmigrated if all have been migrated
      if (manifest.unmigrated && Object.keys(manifest.unmigrated).length === 0) {
        delete manifest.unmigrated;
      }
      await updateManifest(manifest, false);
      console.log("[Sync] Manifest updated");
    } catch (e) {
      console.error("[Sync] Failed to update manifest:", e);
    }
  }

  // 7. Persist local changes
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
    await updateManifest(manifest, false);
    saveRecipeGistIds(gistIds);
    setRecipesLastUpdated();
    console.log("[Sync] Local recipes pushed to gist");
  }
}
