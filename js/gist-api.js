// ==================== Error Helper ====================

function handleGistError(response) {
  if (response.status === 401 || response.status === 403) {
    throw new Error("Authentication failed. Please check your token.");
  }
  throw new Error(`GitHub API error: ${response.status}`);
}

// ==================== Main Gist Ops (Legacy + Manifest) ====================

async function fetchGist() {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${GIST_CONFIG.id}`;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) {
    handleGistError(response);
  }

  return await response.json();
}

/**
 * Validate a GitHub token by attempting to read the configured gist.
 * Returns { ok: true } on success, or { ok: false, message } on failure.
 */
async function testGithubToken(token) {
  if (!token) {
    return { ok: false, message: "No token provided" };
  }

  const url = `https://api.github.com/gists/${GIST_CONFIG.id}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `token ${token}`,
        Accept: "application/vnd.github.v3+json",
      },
    });

    if (response.ok) {
      return { ok: true };
    }

    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: "Unauthorized - check the token and 'gist' scope" };
    }

    if (response.status === 404) {
      return { ok: false, message: "Gist not found - check the gist id" };
    }

    return { ok: false, message: `GitHub error ${response.status}` };
  } catch (e) {
    return { ok: false, message: `Network error: ${e.message}` };
  }
}

/**
 * Legacy: write the full recipes.json in the main gist (v1 format).
 * Used during migration and as fallback.
 */
async function updateGist(content) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${GIST_CONFIG.id}`;

  const payload = {
    files: {
      [GIST_CONFIG.filename]: {
        content: JSON.stringify(content, null, 2),
      },
    },
  };

  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    handleGistError(response);
  }

  return await response.json();
}

/**
 * Write the manifest (index.json) in the main gist (v2 format).
 * This replaces the legacy recipes.json approach.
 * Setting any file to null deletes it from the gist.
 */
async function updateManifest(manifestData, removeLegacy) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${GIST_CONFIG.id}`;

  const files = {};
  files[GIST_CONFIG.manifestFilename] = {
    content: JSON.stringify(manifestData, null, 2),
  };
  // Optionally remove the legacy file
  if (removeLegacy) {
    files[GIST_CONFIG.filename] = null;
  }

  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ files }),
  });

  if (!response.ok) {
    handleGistError(response);
  }

  return await response.json();
}

// ==================== Per-Recipe Gist Ops (v2) ====================

/**
 * Create a new secret gist for a single recipe.
 * @param {Recipe} recipe
 * @returns {Promise<Object>} The created gist object (includes .id)
 */
async function createRecipeGist(recipe) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = "https://api.github.com/gists";
  const payload = {
    description: `Recipe: ${recipe.name}`,
    public: false,
    files: {},
  };
  payload.files[GIST_CONFIG.recipeFilename] = {
    content: JSON.stringify({ recipe, images: [] }, null, 2),
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    handleGistError(response);
  }

  return await response.json();
}

/**
 * Fetch a per-recipe gist by its gist ID.
 * @param {string} gistId
 * @returns {Promise<Object>} The gist object.
 */
async function fetchRecipeGist(gistId) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${gistId}`;

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  if (!response.ok) {
    if (response.status === 404) {
      return null; // gist not found, caller handles
    }
    handleGistError(response);
  }

  return await response.json();
}

/**
 * Update a per-recipe gist with new recipe data.
 * @param {string} gistId
 * @param {Recipe} recipe
 */
async function updateRecipeGist(gistId, recipe) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${gistId}`;

  const files = {};
  files[GIST_CONFIG.recipeFilename] = {
    content: JSON.stringify({ recipe, images: [] }, null, 2),
  };

  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ files }),
  });

  if (!response.ok) {
    handleGistError(response);
  }

  return await response.json();
}

/**
 * Delete a per-recipe gist.
 * @param {string} gistId
 */
async function deleteRecipeGist(gistId) {
  if (!githubToken) {
    throw new Error("No GitHub token configured");
  }

  const url = `https://api.github.com/gists/${gistId}`;

  const response = await fetch(url, {
    method: "DELETE",
    headers: {
      Authorization: `token ${githubToken}`,
      Accept: "application/vnd.github.v3+json",
    },
  });

  // 404 = already deleted, treat as success
  if (!response.ok && response.status !== 404) {
    handleGistError(response);
  }

  return true;
}
