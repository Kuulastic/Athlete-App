const BUILDER_IMAGE_DB = "athlete-workout-exercise-images";
const BUILDER_IMAGE_STORE = "images";
const uploadedExerciseImageUrls = window.uploadedExerciseImageUrls = new Map();
let builderDraftSections = [];
let builderEditingWorkoutId = null;
let builderEditingExerciseId = null;
let builderSelectedImage = null;
let builderRemoveCurrentImage = false;
let builderPreviewUrl = null;
let builderCreatedExerciseId = null;
let builderLibrarySelections = new Map();
let builderAlternationState = null;
let builderPendingBuiltInDeletion = null;
let builderDeleteDialogOpener = null;
let builderDeletingBuiltIn = false;

function builderId(prefix) {
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${id}`;
}

function openBuilderImageDb() {
  if (!("indexedDB" in window)) return Promise.reject(new Error("This browser does not support IndexedDB, so uploaded exercise images cannot be saved."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(BUILDER_IMAGE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(BUILDER_IMAGE_STORE)) request.result.createObjectStore(BUILDER_IMAGE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open the exercise image database."));
    request.onblocked = () => reject(new Error("The exercise image database is blocked by another browser tab."));
  });
}

async function writeBuilderImage(id, blob, name) {
  const db = await openBuilderImageDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readwrite");
      transaction.objectStore(BUILDER_IMAGE_STORE).put({ blob, name, type: blob.type }, id);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Could not save the exercise image."));
      transaction.onabort = () => reject(transaction.error || new Error("Saving the exercise image was aborted."));
    });
  } finally {
    db.close();
  }
}

async function deleteBuilderImage(id) {
  if (!id) return;
  const db = await openBuilderImageDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readwrite");
      transaction.objectStore(BUILDER_IMAGE_STORE).delete(id);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Could not remove the stored exercise image."));
      transaction.onabort = () => reject(transaction.error || new Error("Removing the exercise image was aborted."));
    });
  } finally {
    db.close();
  }
}

async function deleteAllBuilderImages() {
  const db = await openBuilderImageDb();
  try {
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readwrite");
      transaction.objectStore(BUILDER_IMAGE_STORE).clear();
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error("Could not clear stored exercise images."));
      transaction.onabort = () => reject(transaction.error || new Error("Clearing exercise images was aborted."));
    });
  } finally {
    db.close();
  }
}

async function hydrateBuilderImages() {
  for (const url of uploadedExerciseImageUrls.values()) URL.revokeObjectURL(url);
  uploadedExerciseImageUrls.clear();
  const db = await openBuilderImageDb();
  try {
    const records = await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readonly");
      const request = transaction.objectStore(BUILDER_IMAGE_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not load stored exercise images."));
    });
    const ids = await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readonly");
      const request = transaction.objectStore(BUILDER_IMAGE_STORE).getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not load exercise image references."));
    });
    records.forEach((record, index) => {
      if (!record?.blob || !ids[index]) return;
      const exercise = state.customExercises.find(item => item.imageId === ids[index]);
      if (exercise) uploadedExerciseImageUrls.set(exercise.id, URL.createObjectURL(record.blob));
    });
    const storedIds = new Set(ids);
    const missingImages = state.customExercises.filter(exercise => exercise.imageId && !storedIds.has(exercise.imageId));
    if (missingImages.length) {
      const message = `Uploaded image data is missing for: ${missingImages.map(exercise => exercise.name).join(", ")}. Edit each exercise to upload its image again.`;
      console.error(message);
      builderSetStatus(message, true);
    }
    if ($("#builder-view")?.classList.contains("active")) renderBuilder();
    if (currentWorkout && $("#session-view")?.classList.contains("active")) renderTimeline();
  } finally {
    db.close();
  }
}

async function exportBuilderExerciseImages(exercises) {
  const referencedIds = new Set(exercises.map(exercise => exercise.imageId).filter(Boolean));
  if (!referencedIds.size) return [];
  const db = await openBuilderImageDb();
  try {
    const { ids, records } = await new Promise((resolve, reject) => {
      const transaction = db.transaction(BUILDER_IMAGE_STORE, "readonly");
      const store = transaction.objectStore(BUILDER_IMAGE_STORE);
      const keysRequest = store.getAllKeys();
      const recordsRequest = store.getAll();
      transaction.onerror = () => reject(transaction.error || new Error("Could not read uploaded images for backup."));
      Promise.all([
        new Promise((res, rej) => { keysRequest.onsuccess = () => res(keysRequest.result); keysRequest.onerror = () => rej(keysRequest.error); }),
        new Promise((res, rej) => { recordsRequest.onsuccess = () => res(recordsRequest.result); recordsRequest.onerror = () => rej(recordsRequest.error); })
      ]).then(([imageIds, allRecords]) => resolve({ ids: imageIds, records: allRecords }), reject);
    });
    const assets = [];
    for (let index = 0; index < ids.length; index += 1) {
      if (!referencedIds.has(ids[index]) || !records[index]?.blob) continue;
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error || new Error("Could not prepare an uploaded image for backup."));
        reader.readAsDataURL(records[index].blob);
      });
      assets.push({ imageId: ids[index], dataUrl, name: records[index].name || "exercise-image", type: records[index].type || records[index].blob.type });
    }
    return assets;
  } finally {
    db.close();
  }
}

async function importBuilderExerciseImages(exercises, assets) {
  const imageIdMap = new Map();
  const createdImageIds = [];
  try {
    for (const asset of Array.isArray(assets) ? assets : []) {
      if (!asset?.imageId || typeof asset.dataUrl !== "string" || !asset.dataUrl.startsWith("data:image/")) continue;
      const [metadata, encoded] = asset.dataUrl.split(",", 2);
      if (!encoded) continue;
      const type = asset.type || metadata.match(/^data:([^;]+)/)?.[1] || "application/octet-stream";
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      const newImageId = builderId("image");
      await writeBuilderImage(newImageId, new Blob([bytes], { type }), asset.name || "exercise-image");
      imageIdMap.set(asset.imageId, newImageId);
      createdImageIds.push(newImageId);
    }
    return {
      exercises: exercises.map(exercise => imageIdMap.has(exercise.imageId) ? { ...exercise, imageId: imageIdMap.get(exercise.imageId) } : exercise),
      createdImageIds
    };
  } catch (error) {
    for (const id of createdImageIds) {
      try {
        await deleteBuilderImage(id);
      } catch (cleanupError) {
        console.error("Could not clean up an incomplete image import:", cleanupError);
      }
    }
    throw error;
  }
}

function builderSetStatus(message, isError = false) {
  const status = $("#builder-status");
  status.hidden = !message;
  status.textContent = message;
  status.classList.toggle("error", isError);
}

function builderLibraryExercises() {
  const unique = new Map();
  allExercises().forEach(exercise => {
    if (!unique.has(exercise.id)) unique.set(exercise.id, exercise);
  });
  return [...unique.values()];
}

function builderWorkoutSections(workout) {
  if (workout.id.startsWith("custom-workout-")) {
    const custom = state.customWorkouts.find(item => item.id === workout.id);
    if (custom?.sections?.length) return custom.sections.map(section => ({ key: section.id, name: section.name || "Section" }));
  }
  const names = [...new Set(workout.items.map(item => item.section).filter(Boolean))];
  return names.length ? names.map(name => ({ key: name, name })) : [{ key: "Added exercises", name: "Added exercises" }];
}

function builderUpdateTimePreview() {
  const projectedItems = builderDraftSections.flatMap(section => (section.exerciseIds || []).map(id => {
    const exercise = builderLibraryExercises().find(item => item.id === id);
    return exercise ? { ...exercise, section: section.name } : null;
  }).filter(Boolean));
  const preview = $("#builder-time-preview");
  if (!preview) return;
  if (!projectedItems.length) {
    preview.innerHTML = '<span class="muted">Add exercises to estimate workout duration.</span>';
    return;
  }
  const workout = { items: projectedItems };
  const normalSeconds = estimatePlanFor(workout).reduce((total, segment) => total + segment.seconds, 0);
  const workSeconds = projectedItems.reduce((total, exercise) => {
    const sets = Math.max(1, Number(exercise.sets) || 1);
    return total + estimatedExerciseMinutes(exercise) * 60 * sets;
  }, 0);
  const requested = Math.max(10, Math.min(360, Number($("#builder-workout-time")?.value) || 0)) || null;
  const normalMinutes = Math.max(1, Math.round(normalSeconds / 60));
  if (!requested) {
    preview.innerHTML = `<strong>Estimated duration: ${normalMinutes} min</strong><br>${projectedItems.length} exercises · work and rest included`;
    return;
  }
  const requestedSeconds = requested * 60;
  const availableRest = Math.max(0, normalSeconds - workSeconds);
  if (workSeconds > requestedSeconds) {
    preview.innerHTML = `<strong>Estimated duration: ${normalMinutes} min</strong><br><span class="time-warning">The requested ${requested} minutes is too short for the exercise workload alone. Rest cannot make this reasonably achievable.</span>`;
  } else if (normalSeconds > requestedSeconds) {
    const reducibleRest = Math.max(0, normalSeconds - requestedSeconds);
    const adjustedRest = Math.max(0, availableRest - reducibleRest);
    preview.innerHTML = `<strong>Estimated duration: ${requested} min after cautious rest adjustment</strong><br>Existing estimate: ${normalMinutes} min · reducible rest: ${Math.round(adjustedRest / 60)} min`;
  } else {
    preview.innerHTML = `<strong>Estimated duration: ${normalMinutes} min</strong><br>Fits the requested ${requested}-minute limit`;
  }
}

function builderDeleteBuiltInWorkout(workoutId) {
  const workout=workouts.find(item=>item.id===workoutId);
  if(!workout)return;
  if(timer.running&&currentWorkout?.id===workoutId){
    builderSetStatus("Finish or reset this active session before deleting this workout.",true);
    return;
  }
  builderPendingBuiltInDeletion=workoutId;
  builderDeleteDialogOpener=document.activeElement;
  const modal=$("#delete-built-in-workout-modal");
  $("#delete-built-in-workout-name").textContent=workout.title;
  modal.hidden=false;
  $("#confirm-delete-built-in-workout").disabled=false;
  $("#cancel-delete-built-in-workout").focus();
}

function builderCloseBuiltInDeleteDialog(restoreFocus=true) {
  const modal=$("#delete-built-in-workout-modal");
  if(!modal||modal.hidden)return;
  modal.hidden=true;
  builderPendingBuiltInDeletion=null;
  $("#confirm-delete-built-in-workout").disabled=false;
  if(restoreFocus&&builderDeleteDialogOpener?.isConnected)builderDeleteDialogOpener.focus();
  builderDeleteDialogOpener=null;
}

function builderConfirmBuiltInWorkoutDeletion() {
  if(builderDeletingBuiltIn||!builderPendingBuiltInDeletion)return;
  const workoutId=builderPendingBuiltInDeletion;
  const opener=builderDeleteDialogOpener;
  const confirmButton=$("#confirm-delete-built-in-workout");
  builderDeletingBuiltIn=true;
  confirmButton.disabled=true;
  builderCloseBuiltInDeleteDialog(false);
  let deleted=false;
  try{
    deleted=builderCommitBuiltInWorkoutDeletion(workoutId);
  }finally{
    builderDeletingBuiltIn=false;
  }
  const focusTarget=deleted?Array.from(document.querySelectorAll("[data-builder-restore-built-in]")).find(button=>button.dataset.builderRestoreBuiltIn===workoutId):opener;
  if(focusTarget?.isConnected)focusTarget.focus();
}

function builderCommitBuiltInWorkoutDeletion(workoutId) {
  const workout=workouts.find(item=>item.id===workoutId);
  if(!workout)return false;
  state.deletedBuiltInWorkoutIds=Array.isArray(state.deletedBuiltInWorkoutIds)?[...new Set([...state.deletedBuiltInWorkoutIds,workoutId])]:[workoutId];
  try{
    saveState();
  }catch(error){
    state.deletedBuiltInWorkoutIds=state.deletedBuiltInWorkoutIds.filter(id=>id!==workoutId);
    builderSetStatus(`Could not delete workout: ${error.message}`,true);
    return false;
  }
  if(builderEditingWorkoutId===workoutId)builderCancelWorkoutEdit();
  renderAll();
  builderSetStatus(`Deleted built-in workout: ${workout.title}. You can restore it below.`);
  return true;
}

function builderRestoreBuiltInWorkout(workoutId) {
  const workout=workouts.find(item=>item.id===workoutId);
  if(!workout)return;
  state.deletedBuiltInWorkoutIds=(Array.isArray(state.deletedBuiltInWorkoutIds)?state.deletedBuiltInWorkoutIds:[]).filter(id=>id!==workoutId);
  try{
    saveState();
  }catch(error){
    state.deletedBuiltInWorkoutIds=[...(state.deletedBuiltInWorkoutIds||[]),workoutId];
    builderSetStatus(`Could not restore workout: ${error.message}`,true);
    return;
  }
  renderAll();
  builderSetStatus(`Restored built-in workout: ${workout.title}`);
}

function builderRestoreAllBuiltInWorkouts() {
  const deleted=(Array.isArray(state.deletedBuiltInWorkoutIds)?state.deletedBuiltInWorkoutIds:[]);
  if(!deleted.length)return;
  if(!confirm(`Restore all ${deleted.length} deleted built-in workout${deleted.length===1?"":"s"}?`))return;
  state.deletedBuiltInWorkoutIds=[];
  try{
    saveState();
  }catch(error){
    state.deletedBuiltInWorkoutIds=deleted;
    builderSetStatus(`Could not restore deleted workouts: ${error.message}`,true);
    return;
  }
  renderAll();
  builderSetStatus("Restored all deleted built-in workouts.");
}

function builderRememberedSection(workoutId, sections) {
  const remembered = state.lastExerciseSections?.[workoutId];
  const index = sections.findIndex(section => section.key === remembered);
  return sections[index >= 0 ? index : 0]?.key || "";
}

function builderSaveRememberedSection(workoutId, sectionKey) {
  state.lastExerciseSections = state.lastExerciseSections && typeof state.lastExerciseSections === "object" ? state.lastExerciseSections : {};
  state.lastExerciseSections[workoutId] = sectionKey;
}

function builderRenderWorkoutList() {
  const list = $("#builder-workout-list");
  const deleted=new Set(Array.isArray(state.deletedBuiltInWorkoutIds)?state.deletedBuiltInWorkoutIds:[]);
  const builtInRows = workouts.filter(workout=>!deleted.has(workout.id)).map(workout => `<article class="builder-workout-row"><div><strong>${escapeHtml(workout.title)}</strong><small>${escapeHtml(workout.day || "Unscheduled")} · ${workout.items.length} exercises · Built in</small></div><div class="builder-row-actions"><button class="secondary" type="button" data-builder-edit-workout="${workout.id}">Edit sections</button><button class="danger-ghost" type="button" data-builder-delete-built-in="${workout.id}">Delete</button></div></article>`).join("");
  const customRows = state.customWorkouts.length ? state.customWorkouts.map(workout => `<article class="builder-workout-row"><div><strong>${escapeHtml(workout.title)}</strong><small>${escapeHtml(workout.day || "Unscheduled")} · ${(workout.sections || []).reduce((count, section) => count + (section.exerciseIds || []).length, 0)} exercises</small></div><div class="builder-row-actions"><button class="secondary" type="button" data-builder-edit-workout="${workout.id}">Edit</button><button class="secondary" type="button" data-builder-duplicate-workout="${workout.id}">Duplicate</button><button class="danger-ghost" type="button" data-builder-delete-workout="${workout.id}">Delete</button></div></article>`).join("") : '<p class="muted tiny">No custom workouts yet.</p>';
  list.innerHTML = builtInRows + customRows;
  const deletedRows=workouts.filter(workout=>deleted.has(workout.id)).map(workout=>`<article class="builder-deleted-workout-row"><div><strong>${escapeHtml(workout.title)}</strong><small>${escapeHtml(workout.day || "Unscheduled")} · Built-in workout</small></div><button class="secondary" type="button" data-builder-restore-built-in="${workout.id}">Restore</button></article>`).join("");
  $("#builder-deleted-workout-list").innerHTML=deletedRows||'<p class="muted tiny">No built-in workouts have been deleted.</p>';
  $("#builder-restore-all-builtins").disabled=!deletedRows;
}

function builderRenderLibrary() {
  const all = builderLibraryExercises();
  const search = $("#builder-library-search").value.trim().toLowerCase();
  const categories = [...new Set(all.map(exercise => exercise.category || "General").filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const categorySelect = $("#builder-library-category");
  const currentCategory = categorySelect.value;
  categorySelect.innerHTML = '<option value="">All categories</option>' + categories.map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`).join("");
  categorySelect.value = categories.includes(currentCategory) ? currentCategory : "";
  const workoutsList = allWorkouts();
  const matching = all.filter(exercise => {
    const matchesText = !search || `${exercise.name} ${exercise.category || ""}`.toLowerCase().includes(search);
    return matchesText && (!categorySelect.value || (exercise.category || "General") === categorySelect.value);
  });
  $("#builder-exercise-list").innerHTML = matching.length ? matching.map(exercise => {
    const uses = workoutsList.filter(workout => workout.items.some(item => item.id === exercise.id));
    const rowSelection = builderLibrarySelections.get(exercise.id);
    const targetWorkout = rowSelection ? workoutsList.find(workout => workout.id === rowSelection.workoutId) : workoutsList[0];
    const workoutId = targetWorkout?.id || "";
    const targetOptions = workoutsList.map(workout => `<option value="${workout.id}"${workout.id === workoutId ? " selected" : ""}>${escapeHtml(workout.day || "Unscheduled")} · ${escapeHtml(workout.title)}</option>`).join("");
    const targetSections = targetWorkout ? builderWorkoutSections(targetWorkout) : [];
    const rememberedKey = rowSelection?.sectionKey && targetSections.some(section => section.key === rowSelection.sectionKey)
      ? rowSelection.sectionKey
      : targetWorkout ? builderRememberedSection(targetWorkout.id, targetSections) : "";
    if (targetWorkout) builderLibrarySelections.set(exercise.id, { workoutId: targetWorkout.id, sectionKey: rememberedKey });
    const sectionOptions = targetSections.map(section => `<option value="${escapeHtml(section.key)}"${section.key === rememberedKey ? " selected" : ""}>${escapeHtml(section.name)}</option>`).join("");
    const usage = uses.length ? `<div class="builder-exercise-usage"><span>Used in:</span>${uses.map(workout => `<span class="builder-usage-chip">${escapeHtml(workout.title)} <button type="button" aria-label="Remove ${escapeHtml(exercise.name)} from ${escapeHtml(workout.title)}" data-builder-remove-use="${workout.id}" data-exercise-id="${exercise.id}">×</button></span>`).join("")}</div>` : "";
    return `<article class="builder-exercise-row">
      <div class="builder-exercise-title"><strong>${escapeHtml(exercise.name)}</strong><span class="tag">${exercise.custom ? "Custom" : "Built in"}</span><small>${escapeHtml(exercise.category || "General")}</small></div>
      <div class="builder-exercise-actions"><select aria-label="Choose workout for ${escapeHtml(exercise.name)}" class="field-input" data-builder-target="${exercise.id}">${targetOptions}</select><select aria-label="Choose section for ${escapeHtml(exercise.name)}" class="field-input" data-builder-section="${exercise.id}">${sectionOptions}</select><button type="button" class="secondary" data-builder-add-existing="${exercise.id}">Add</button>${exercise.custom ? `<button type="button" class="secondary" data-builder-edit-exercise="${exercise.id}">Edit</button><button type="button" class="danger-ghost" data-builder-delete-exercise="${exercise.id}">Delete</button>` : `<button type="button" class="secondary" data-builder-edit-exercise="${exercise.id}">Edit alternation</button>`}</div>
      ${usage}
    </article>`;
  }).join("") : '<p class="muted tiny">No exercises match your search.</p>';
  const exerciseSelect = $("#builder-add-exercise-select");
  const selectedExercise = exerciseSelect.value;
  exerciseSelect.innerHTML = all.map(exercise => `<option value="${exercise.id}">${escapeHtml(exercise.name)}${exercise.custom ? " · Custom" : ""}</option>`).join("");
  if (all.some(exercise => exercise.id === selectedExercise)) exerciseSelect.value = selectedExercise;
}

function builderRenderDraft() {
  const container = $("#builder-sections");
  container.innerHTML = builderDraftSections.map((section, index) => {
    const exercises = (section.exerciseIds || []).map((id, exerciseIndex) => {
      const exercise = builderLibraryExercises().find(item => item.id === id);
      if (!exercise) return "";
      return `<div class="builder-draft-exercise"><span>${escapeHtml(exercise.name)}</span><div><button type="button" class="secondary" aria-label="Move ${escapeHtml(exercise.name)} up" data-builder-move-exercise="${index}:${exerciseIndex}:-1" ${exerciseIndex === 0 ? "disabled" : ""}>↑</button><button type="button" class="secondary" aria-label="Move ${escapeHtml(exercise.name)} down" data-builder-move-exercise="${index}:${exerciseIndex}:1" ${exerciseIndex === section.exerciseIds.length - 1 ? "disabled" : ""}>↓</button><button type="button" class="danger-ghost" aria-label="Remove ${escapeHtml(exercise.name)} from workout" data-builder-remove-exercise="${index}:${exerciseIndex}">×</button></div></div>`;
    }).join("");
    return `<article class="builder-section">
      <div class="builder-section-heading"><label class="builder-field">Section name<input class="field-input" maxlength="60" value="${escapeHtml(section.name)}" data-builder-section-name="${index}"></label>
      <div class="builder-row-actions"><button type="button" class="secondary" aria-label="Move section up" data-builder-move-section="${index}:-1" ${index === 0 ? "disabled" : ""}>↑</button><button type="button" class="secondary" aria-label="Move section down" data-builder-move-section="${index}:1" ${index === builderDraftSections.length - 1 ? "disabled" : ""}>↓</button><button type="button" class="danger-ghost" data-builder-delete-section="${index}">Remove section</button></div></div>
      <div class="builder-draft-exercises">${exercises || '<p class="muted tiny">No exercises in this section yet.</p>'}</div>
    </article>`;
  }).join("");
  const sectionSelect = $("#builder-add-section-select");
  sectionSelect.innerHTML = builderDraftSections.map((section, index) => `<option value="${index}">${escapeHtml(section.name || `Section ${index + 1}`)}</option>`).join("");
  if (builderEditingWorkoutId) {
    const remembered = state.lastExerciseSections?.[builderEditingWorkoutId];
    const rememberedIndex = builderDraftSections.findIndex(section => section.id === remembered);
    sectionSelect.value = String(rememberedIndex >= 0 ? rememberedIndex : 0);
  }
  $("#builder-add-exercise").disabled = builderDraftSections.length === 0 || builderLibraryExercises().length === 0;
  if (typeof builderUpdateTimePreview === "function") builderUpdateTimePreview();
}

function renderBuilder() {
  if (!$("#builder-view")) return;
  builderRenderWorkoutList();
  builderRenderLibrary();
  builderRenderDraft();
  builderRenderPresetControls();
}

function builderRenderPresetControls() {
  const workoutSelect = $("#builder-preset-workout"),presetSelect=$("#builder-preset-select");
  if (!workoutSelect || !presetSelect) return;
  const workouts=allWorkouts();
  workoutSelect.innerHTML=workouts.map(workout=>`<option value="${escapeHtml(workout.id)}">${escapeHtml(workout.day||"Unscheduled")} · ${escapeHtml(workout.title)}</option>`).join("");
  presetSelect.innerHTML=(state.presets||[]).map(preset=>`<option value="${escapeHtml(preset.id)}">${escapeHtml(preset.name)}</option>`).join("");
  $("#builder-create-from-preset").disabled=!(state.presets||[]).length;
  $("#builder-export-preset").disabled=!(state.presets||[]).length;
}

function builderPortableWorkout(workout) {
  if (!workout) return null;
  let sections;
  if (workout.sections?.length) sections=structuredClone(workout.sections);
  else {
    const grouped=new Map();
    (workout.items||[]).forEach(item=>{const name=item.section||"Main Workout";if(!grouped.has(name))grouped.set(name,{id:builderId("preset-section"),name,exerciseIds:[]});grouped.get(name).exerciseIds.push(item.id);});
    sections=[...grouped.values()];
  }
  return {title:workout.title,subtitle:workout.subtitle||"",day:workout.day||"Unscheduled",type:"CUSTOM WORKOUT",duration:workout.duration||30,requestedMinutes:workout.requestedMinutes||null,sections};
}

function builderSavePreset() {
  const workoutId=$("#builder-preset-workout")?.value;
  const workout=allWorkouts().find(item=>item.id===workoutId);
  if (!workout) { builderSetStatus("Choose a workout to save as a preset.",true); return; }
  const portable=builderPortableWorkout(workout);
  if (!portable?.sections?.some(section=>section.exerciseIds?.length)) { builderSetStatus("The workout has no exercises to save.",true); return; }
  const exerciseIds=new Set(portable.sections.flatMap(section=>section.exerciseIds||[]));
  const customExercises=[...state.customExercises].filter(exercise=>exerciseIds.has(exercise.id)).map(exercise=>structuredClone(exercise));
  const preset={id:builderId("preset"),name:`${workout.title} Preset`,workout:portable,customExercises};
  state.presets=[...(state.presets||[]),preset];
  try { saveState(); } catch(error) { state.presets=state.presets.filter(item=>item.id!==preset.id); builderSetStatus(`Could not save preset: ${error.message}`,true); return; }
  builderRenderPresetControls();
  builderSetStatus(`Preset saved: ${preset.name}`);
}

async function builderExportPreset() {
  const presetId=$("#builder-preset-select")?.value;
  const preset=(state.presets||[]).find(item=>item.id===presetId);
  if (!preset) { builderSetStatus("Choose a preset to export.",true); return; }
  try {
    const customExerciseImages=await exportBuilderExerciseImages(preset.customExercises||[]);
    const payload={format:"athlete-workout-preset",version:1,preset:structuredClone(preset),customExerciseImages};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
    const link=document.createElement("a");link.href=URL.createObjectURL(blob);link.download=`${preset.name.replace(/[^a-z0-9]+/gi,"-").replace(/^-|-$/g,"").toLowerCase()||"athlete-preset"}.json`;link.click();URL.revokeObjectURL(link.href);
    builderSetStatus(`Exported preset: ${preset.name}`);
  } catch(error) { builderSetStatus(`Could not export preset: ${error.message}`,true); }
}

function builderCreateFromPreset() {
  const presetId=$("#builder-preset-select")?.value;
  const preset=(state.presets||[]).find(item=>item.id===presetId);
  if (!preset?.workout) { builderSetStatus("Choose a preset to use.",true); return; }
  const workout=structuredClone(preset.workout);
  workout.id=builderId("custom-workout");workout.title=`${workout.title} (copy)`;workout.type="CUSTOM WORKOUT";
  state.customWorkouts.push(workout);
  try { saveState(); } catch(error) { state.customWorkouts=state.customWorkouts.filter(item=>item.id!==workout.id); builderSetStatus(`Could not create workout: ${error.message}`,true); return; }
  builderStartWorkoutEdit(workout);renderAll();builderSetStatus(`Created workout from preset: ${preset.name}`);
}

async function builderImportPreset(file) {
  if (!file) return;
  try {
    const text=await file.text();
    const payload=JSON.parse(text);
    if(payload?.format!=="athlete-workout-preset"||payload.version!==1||!payload.preset?.workout)throw new Error("This is not a valid Athlete App preset file.");
    const importedPreset=structuredClone(payload.preset);
    if(typeof importedPreset.name!=="string"||!importedPreset.workout?.title||!Array.isArray(importedPreset.workout.sections))throw new Error("Preset data is incomplete or invalid.");
    if(!importedPreset.workout.sections.length||!importedPreset.workout.sections.some(section=>Array.isArray(section.exerciseIds)&&section.exerciseIds.length))throw new Error("Preset contains no valid exercises.");
    if(!confirm(`Import preset "${importedPreset.name}"? It will be added without changing existing workouts.`))return;
    const exerciseIdMap=new Map();
    const oldCustomExercises=structuredClone(state.customExercises);
    const remappedExercises=(Array.isArray(importedPreset.customExercises)?importedPreset.customExercises:[]).map(exercise=>{
      if(!exercise?.id||typeof exercise.name!=="string")throw new Error("Preset contains an invalid custom exercise.");
      const newId=builderId("custom-exercise");exerciseIdMap.set(exercise.id,newId);return {...structuredClone(exercise),id:newId};
    });
    const importedWorkout=structuredClone(importedPreset.workout);
    importedWorkout.id=builderId("custom-workout");importedWorkout.type="CUSTOM WORKOUT";
    importedWorkout.sections=importedWorkout.sections.map(section=>({id:builderId("preset-section"),name:String(section.name||"Section").slice(0,60),exerciseIds:(section.exerciseIds||[]).map(id=>exerciseIdMap.get(id)||id).filter(id=>{const isKnownBuiltin=allExercises().some(exercise=>exercise.id===id);const isRemappedCustom=remappedExercises.some(exercise=>exercise.id===id);return isKnownBuiltin||isRemappedCustom;}).filter(Boolean)}));
    const imageResult=await importBuilderExerciseImages(remappedExercises,payload.customExerciseImages||[]);
    state.customExercises=[...state.customExercises,...imageResult.exercises];state.customWorkouts.push(importedWorkout);state.presets=[...(state.presets||[]),{id:builderId("preset"),name:importedPreset.name.slice(0,120),workout:importedWorkout,customExercises:imageResult.exercises}];
    try{saveState();}catch(error){state.customExercises=oldCustomExercises;state.customWorkouts=state.customWorkouts.filter(workout=>workout.id!==importedWorkout.id);state.presets=(state.presets||[]).filter(preset=>preset.name!==importedPreset.name||preset.workout?.title!==importedPreset.workout.title);throw error;}
    renderAll();await hydrateBuilderImages();builderSetStatus(`Preset imported: ${importedPreset.name}`);
  } catch(error) { builderSetStatus(`Could not import preset: ${error.message}`,true); }
}


function builderBuiltInDraftSections(workout) {
  const current=allWorkouts().find(item=>item.id===workout.id);
  const grouped=new Map();
  (current?.items||workout.items||[]).forEach(exercise=>{const name=builtInSectionName(exercise);if(!grouped.has(name))grouped.set(name,{id:builderId("section"),name,exerciseIds:[]});grouped.get(name).exerciseIds.push(exercise.id);});
  return grouped.size?[...grouped.values()]:[{id:builderId("section"),name:"Main Workout",exerciseIds:[]}];
}
function builderStartWorkoutEdit(workout = null) {
  const builtIn=workout?workouts.find(item=>item.id===workout.id):null;
  builderEditingWorkoutId = workout?.id || null;
  $("#builder-workout-heading").textContent = workout ? (builtIn?"Edit built-in sections":"Edit workout") : "Create a workout";
  $("#builder-workout-name").value = workout?.title || "";
  $("#builder-workout-description").value = workout?.subtitle || "";
  $("#builder-workout-day").value = workout?.day && workout.day !== "Unscheduled" ? workout.day[0] + workout.day.slice(1).toLowerCase() : "";
  $("#builder-workout-time").value = workout?.requestedMinutes || "";
  builderDraftSections = builtIn ? builderBuiltInDraftSections(builtIn) : workout ? structuredClone(workout.sections || []) : [{ id: builderId("section"), name: "Main Workout", exerciseIds: [] }];
  builderRenderDraft();
  builderSetStatus("");
  $("#builder-workout-name").focus();
}

function builderCancelWorkoutEdit() {
  builderEditingWorkoutId = null;
  builderDraftSections = [];
  $("#builder-workout-form").reset();
  $("#builder-workout-time").value = "";
  $("#builder-workout-heading").textContent = "Create a workout";
  builderRenderDraft();
}

function builderGetWorkoutUse(exerciseId) {
  return allWorkouts().filter(workout => workout.items.some(exercise => exercise.id === exerciseId));
}

function builderAddExerciseToWorkout(workoutId, exerciseId, sectionKey = null) {
  const workout = allWorkouts().find(item => item.id === workoutId);
  const exercise = builderLibraryExercises().find(item => item.id === exerciseId);
  if (!workout || !exercise) {
    builderSetStatus("Choose an existing workout and exercise first.", true);
    return;
  }
  if (timer.running && currentWorkout?.id === workoutId) {
    builderSetStatus("Finish or reset this active session before changing its exercise list.", true);
    return;
  }
  if (workout.items.some(item => item.id === exerciseId)) {
    builderSetStatus(`${exercise.name} is already in ${workout.title}.`);
    return;
  }
  const sections = builderWorkoutSections(workout);
  const selectedSection = sections.find(section => section.key === sectionKey) || sections[0];
  if (!selectedSection) {
    builderSetStatus("This workout has no valid section.", true);
    return;
  }
  const previousCustomWorkouts = structuredClone(state.customWorkouts);
  const previousAdditions = structuredClone(state.workoutAdditions);
  if (workout.id.startsWith("custom-workout-")) {
    const customWorkout = state.customWorkouts.find(item => item.id === workoutId);
    if (!customWorkout) return;
    if (builderEditingWorkoutId === workoutId) {
      const sectionIndex = builderDraftSections.findIndex(section => section.id === selectedSection.key);
      const targetIndex = sectionIndex >= 0 ? sectionIndex : 0;
      if (!builderDraftSections[targetIndex]) return;
      builderDraftSections[targetIndex].exerciseIds = [...new Set([...(builderDraftSections[targetIndex].exerciseIds || []), exerciseId])];
      builderSaveRememberedSection(workoutId, builderDraftSections[targetIndex].id);
      saveState();
      builderRenderDraft();
      builderSetStatus(`Added ${exercise.name} to the open workout draft. Save the workout to keep the change.`);
    } else {
      if (!customWorkout.sections.length) customWorkout.sections.push({ id: builderId("section"), name: "Main Workout", exerciseIds: [] });
      const section = customWorkout.sections.find(item => item.id === selectedSection.key) || customWorkout.sections[0];
      section.exerciseIds = [...new Set([...(section.exerciseIds || []), exerciseId])];
      builderSaveRememberedSection(workoutId, section.id);
    }
  } else {
    state.workoutAdditions.push({ workoutId, exerciseId, section: selectedSection.name });
    builderSaveRememberedSection(workoutId, selectedSection.key);
  }
  try {
    saveState();
  } catch (error) {
    state.customWorkouts = previousCustomWorkouts;
    state.workoutAdditions = previousAdditions;
    builderSetStatus(`Could not add exercise: ${error.message}`, true);
    return;
  }
  renderAll();
  if (workout.id.startsWith("custom-workout-")) {
    builderStartWorkoutEdit(state.customWorkouts.find(item => item.id === workoutId));
  }
  if (workout.id.startsWith("custom-workout-")) {
    $("#builder-sections")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  builderSetStatus(`${exercise.name} added to ${workout.title}.`);
}

function builderRemoveExerciseFromWorkout(workoutId, exerciseId) {
  const workout = allWorkouts().find(item => item.id === workoutId);
  const exercise = builderLibraryExercises().find(item => item.id === exerciseId);
  if (!workout || !exercise) return;
  if (timer.running && currentWorkout?.id === workoutId) {
    builderSetStatus("Finish or reset this active session before changing its exercise list.", true);
    return;
  }
  const previousCustomWorkouts = structuredClone(state.customWorkouts);
  const previousAdditions = structuredClone(state.workoutAdditions);
  if (workout.id.startsWith("custom-workout-")) {
    const customWorkout = state.customWorkouts.find(item => item.id === workoutId);
    customWorkout.sections.forEach(section => {
      section.exerciseIds = section.exerciseIds.filter(id => id !== exerciseId);
    });
  } else {
    state.workoutAdditions = state.workoutAdditions.filter(item => item.workoutId !== workoutId || item.exerciseId !== exerciseId);
  }
  try {
    saveState();
  } catch (error) {
    state.customWorkouts = previousCustomWorkouts;
    state.workoutAdditions = previousAdditions;
    builderSetStatus(`Could not update workout: ${error.message}`, true);
    return;
  }
  renderAll();
  builderSetStatus(`Removed ${exercise.name} from ${workout.title}. The exercise remains in your library.`);
}

function builderRenderCreatedExerciseTarget() {
  const target=$("#builder-new-exercise-target"),workoutSelect=$("#builder-new-exercise-workout"),sectionSelect=$("#builder-new-exercise-section");
  if (!target || !workoutSelect || !sectionSelect || !builderCreatedExerciseId) return;
  const workouts=allWorkouts();target.hidden=!workouts.length;
  workoutSelect.innerHTML=workouts.map(workout=>`<option value="${escapeHtml(workout.id)}">${escapeHtml(workout.day||"Unscheduled")} · ${escapeHtml(workout.title)}</option>`).join("");
  if (builderEditingWorkoutId && workouts.some(workout=>workout.id===builderEditingWorkoutId)) workoutSelect.value=builderEditingWorkoutId;
  builderRenderCreatedExerciseSections();
  target.hidden=false;
}
function builderRenderCreatedExerciseSections() {
  const workoutSelect=$("#builder-new-exercise-workout"),sectionSelect=$("#builder-new-exercise-section");
  if (!workoutSelect || !sectionSelect) return;
  const workout=allWorkouts().find(item=>item.id===workoutSelect.value);
  const sections=workout?builderWorkoutSections(workout):[];
  sectionSelect.innerHTML=sections.map(section=>`<option value="${escapeHtml(section.key)}">${escapeHtml(section.name)}</option>`).join("");
  if (workout) {
    const remembered=builderRememberedSection(workout.id,sections);const index=sections.findIndex(section=>section.key===remembered);if(index>=0)sectionSelect.value=sections[index].key;
  }
}
function builderAlternationValue(value) {
 if(!value)return "";
 const match=allExercises().find(item=>item.id===value||item.name===value);
 if(match)return match.id;
 const normalized=String(value).toLowerCase();
 if(normalized.includes("trap bar")||normalized.includes("trap-bar"))return "trapbarjump";
 if(normalized.includes("power clean"))return "powerclean";
 return value;
}
function builderInitializeAlternation(exercise) {
 if(!exercise) {builderAlternationState=null;return;}
 const alternating=exerciseSettings(exercise).alternating||exercise.alternating;
 if(!alternating){builderAlternationState=null;return;}
 const originalId=exercise.id,originalName=exercise.name;
 const alternatives=[];
 const assignments={A:"",B:"",C:"",D:""};
 ["A","B","C","D"].forEach(week=>{
  const value=builderAlternationValue(alternating[week]);
  assignments[week]=value||originalId;
 });
 const used=new Set([originalId,originalName]);
 ["A","B","C","D"].forEach(week=>{
  const value=assignments[week];
  const match=allExercises().find(item=>item.id===value||item.name===value);
  const id=match?.id||value;
  if(!id||used.has(id)||used.has(match?.name))return;
  used.add(id);if(match?.name)used.add(match.name);
  const canonicalName=id==="powerclean"?"Power cleans":id==="trapbarjump"?"Trap bar jumps":match?.name||value;
  alternatives.push({id,name:canonicalName});
 });
 builderAlternationState={originalId,originalName,alternatives,assignments};
}
function builderAlternationOptions(selected="") {
 const options=new Map(allExercises().map(item=>[item.id,item.name]));
 options.set("powerclean","Power cleans");
 options.set("trapbarjump","Trap bar jumps");
 return [...options].map(([id,name])=>`<option value="${escapeHtml(id)}"${id===selected?" selected":""}>${escapeHtml(name)}</option>`).join("");
}
function builderRenderAlternations() {
 const panel=$("#builder-alternating-fields"),button=$("#builder-exercise-alternating");
 if(!panel||!button)return;
 const active=Boolean(builderAlternationState);
 panel.hidden=!active;button.setAttribute("aria-expanded",active?"true":"false");
 button.textContent=active?"Manage Alternating Exercises":"Add Alternating Exercise";
 if(!active){panel.innerHTML="";return;}
 const state=builderAlternationState;
 const weekLabels=["A","B","C","D"];
 const exerciseCards=[];
 exerciseCards.push(`<article class="builder-alternation-card"><div class="builder-alternation-card-heading"><strong>${escapeHtml(state.originalName)}</strong><span class="tag accent">Original exercise</span></div><div class="builder-alternation-weeks">${weekLabels.map(week=>`<label><input type="checkbox" data-builder-original-week="${week}"${state.assignments[week]===state.originalId?" checked":""}> Week ${week}</label>`).join("")}</div></article>`);
 state.alternatives.forEach((alternative,index)=>{
  exerciseCards.push(`<article class="builder-alternation-card"><div class="builder-alternation-card-heading"><label>Alternating exercise<select class="field-input" data-builder-alternative-select="${index}">${builderAlternationOptions(alternative.id)}</select></label><button type="button" class="danger-ghost small" data-builder-remove-alternative="${index}">Remove</button></div><div class="builder-alternation-weeks">${weekLabels.map(week=>`<label><input type="checkbox" data-builder-alternative-week="${index}:${week}"${state.assignments[week]===alternative.id?" checked":""}> Week ${week}</label>`).join("")}</div></article>`);
 });
 panel.innerHTML=`<div class="builder-alternation-header"><strong>Alternating exercise group</strong><span class="muted tiny">${1+state.alternatives.length} of 4 exercises</span></div><div class="builder-alternation-cards">${exerciseCards.join("")}</div><div class="builder-row-actions"><button type="button" class="secondary" id="builder-add-alternative"${state.alternatives.length>=3?" disabled":""}>Add Alternative Exercise</button><button type="button" class="danger-ghost" id="builder-remove-alternation">Remove Entire Alternation</button></div>`;
}
function builderOpenExerciseForm(exercise = null) {
  if(exercise)exercise=exerciseSettings(exercise);
  builderEditingExerciseId = exercise?.id || null;
  builderInitializeAlternation(exercise);
  builderSelectedImage = null;
  builderRemoveCurrentImage = false;
  if (builderPreviewUrl) URL.revokeObjectURL(builderPreviewUrl);
  builderPreviewUrl = null;
  $("#builder-exercise-form").hidden = false;
  $("#builder-exercise-heading").textContent = exercise ? "Edit exercise" : "Create an exercise";
  $("#builder-exercise-name").value = exercise?.name || "";
  $("#builder-exercise-category").value = exercise?.category || "";
  $("#builder-exercise-instructions").value = exercise?.description || "";
  $("#builder-exercise-sets").value = exercise?.sets || 3;
  $("#builder-exercise-reps").value = exercise?.reps || "";
  $("#builder-exercise-duration").value = exercise?.duration || "";
  $("#builder-exercise-rest").value = exercise?.restSeconds ?? 90;
  $("#builder-exercise-weight").value = exercise?.weight || "";
  builderRenderAlternations();
  $("#builder-exercise-image").value = "";
  builderSetImagePreview(exercise?.imageId ? uploadedExerciseImageUrls.get(exercise.id) : null, Boolean(exercise?.imageId));
  $("#builder-exercise-form").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function builderSetImagePreview(url, canRemove) {
  const preview = $("#builder-image-preview");
  preview.replaceChildren();
  if (url) {
    const image = document.createElement("img");
    image.src = url;
    image.alt = "Exercise image preview";
    preview.append(image);
    preview.hidden = false;
  } else {
    preview.hidden = true;
  }
  $("#builder-remove-image").hidden = !canRemove;
  $("#builder-remove-image").textContent = "Remove image";
}

function builderCancelExerciseEdit() {
  $("#builder-exercise-form").reset();
  $("#builder-exercise-form").hidden = true;
  builderEditingExerciseId = null;
  builderSelectedImage = null;
  builderRemoveCurrentImage = false;
  if (builderPreviewUrl) URL.revokeObjectURL(builderPreviewUrl);
  builderPreviewUrl = null;
}

function builderBuildAlternation(originalId) {
  if(!builderAlternationState)return null;
  const state=builderAlternationState;
  const previousOriginalId=state.originalId;
  if(previousOriginalId!==originalId){
    ["A","B","C","D"].forEach(week=>{if(state.assignments[week]===previousOriginalId)state.assignments[week]=originalId;});
    state.originalId=originalId;
  }
  const assignedAlternatives=[...new Set(Object.values(state.assignments).filter(value=>value&&value!==originalId))];
  if(!assignedAlternatives.length)return null;
  const exercises=[{id:originalId,name:state.originalName},...state.alternatives.filter(item=>assignedAlternatives.includes(item.id)).map(item=>({id:item.id,name:item.name||allExercises().find(exercise=>exercise.id===item.id)?.name||item.id}))];
  if(exercises.length<2)return null;
  const result={A:state.assignments.A||originalId,B:state.assignments.B||originalId,C:state.assignments.C||originalId,D:state.assignments.D||originalId,exercises,groupId:builderId("alternation")};
  ["A","B","C","D"].forEach(week=>{if(!result[week])result[week]=originalId;});
  return result;
}

function builderSaveWorkout(event) {
  event.preventDefault();
  const title = $("#builder-workout-name").value.trim();
  const sections = builderDraftSections.map(section => ({ ...section, name: section.name.trim(), exerciseIds: [...new Set(section.exerciseIds)] })).filter(section => section.name);
  if (!title) {
    builderSetStatus("Enter a workout name.", true);
    return;
  }
  if (!sections.length) {
    builderSetStatus("Add at least one named section.", true);
    return;
  }
  if (!sections.some(section => section.exerciseIds.length)) {
    builderSetStatus("Add at least one exercise before saving this workout.", true);
    return;
  }
  if (timer.running && currentWorkout?.id === builderEditingWorkoutId) {
    builderSetStatus("Finish or reset this active session before editing its workout.", true);
    return;
  }
  const builtIn=workouts.find(item=>item.id===builderEditingWorkoutId);
  if(builtIn){
    state.builtInSectionOrder=state.builtInSectionOrder&&typeof state.builtInSectionOrder=== "object"?state.builtInSectionOrder:{};
    state.builtInSectionOrder[builtIn.id]=sections.map(section=>section.name);
    try{saveState();}catch(error){delete state.builtInSectionOrder[builtIn.id];builderSetStatus(`Could not save section order: ${error.message}`,true);return;}
    builderCancelWorkoutEdit();renderAll();builderSetStatus("Built-in workout section order saved.");return;
  }
  const existing = builderEditingWorkoutId ? state.customWorkouts.find(item => item.id === builderEditingWorkoutId) : null;
  const requestedMinutes = Math.max(10, Math.min(360, Number($("#builder-workout-time").value) || 0)) || null;
  const projectedItems = sections.flatMap(section => (section.exerciseIds || []).map(id => {
    const exercise = builderLibraryExercises().find(item => item.id === id);
    return exercise ? { ...exercise, section: section.name } : null;
  }).filter(Boolean));
  const projectedDuration = projectedItems.length ? estimatePlanFor({ items: projectedItems }).reduce((total, segment) => total + segment.seconds, 0) : 0;
  const savedWorkout = {
    id: existing?.id || builderId("custom-workout"),
    day: $("#builder-workout-day").value || "Unscheduled",
    type: "CUSTOM WORKOUT",
    title,
    subtitle: $("#builder-workout-description").value.trim() || "Custom workout",
    duration: projectedDuration ? Math.max(1, Math.round(projectedDuration / 60)) : 30,
    requestedMinutes,
    icon: "◇",
    sections
  };
  if (existing) state.customWorkouts[state.customWorkouts.indexOf(existing)] = savedWorkout;
  else state.customWorkouts.push(savedWorkout);
  try {
    saveState();
  } catch (error) {
    if (existing) state.customWorkouts[state.customWorkouts.findIndex(item => item.id === savedWorkout.id)] = existing;
    else state.customWorkouts = state.customWorkouts.filter(item => item.id !== savedWorkout.id);
    builderSetStatus(`Could not save workout: ${error.message}`, true);
    return;
  }
  builderCancelWorkoutEdit();
  renderAll();
  if (currentWorkout?.id === savedWorkout.id) {
    currentWorkout = allWorkouts().find(item => item.id === savedWorkout.id);
    timer.plan = estimatePlanFor(currentWorkout);
    renderTimeline();
    updateProgress();
    updateTimerPanel();
  }
  builderSetStatus("Workout saved.");
}

async function builderSaveExercise(event) {
  event.preventDefault();
  const name = $("#builder-exercise-name").value.trim();
  const enteredReps = $("#builder-exercise-reps").value.trim();
  const durationSeconds = Number($("#builder-exercise-duration").value);
  if (!name || (!enteredReps && !(durationSeconds > 0))) {
    builderSetStatus("Enter an exercise name and either repetitions or a duration per set.", true);
    return;
  }
  const reps = enteredReps || `${durationSeconds} sec`;
  const oldExercise = state.customExercises.find(item => item.id === builderEditingExerciseId);
  const builtInExercise = workouts.flatMap(workout=>workout.items).find(item=>item.id===builderEditingExerciseId);
  const sets = Math.max(1, Math.min(30, Number($("#builder-exercise-sets").value) || 1));
  const computedMinutes = durationSeconds > 0 ? Math.max(0.1, sets * durationSeconds / 60) : Math.max(0.1, sets * repUnits(reps) * 3 / 60);
  const category = $("#builder-exercise-category").value.trim() || "General";
  const description = $("#builder-exercise-instructions").value.trim();
  const exerciseId = oldExercise?.id || builtInExercise?.id || builderId("custom-exercise");
  let imageId = oldExercise?.imageId || null;
  let newImageId = null;
  let imageWarning = "";
  try {
    if (builderSelectedImage) {
      newImageId = builderId("image");
      await writeBuilderImage(newImageId, builderSelectedImage, builderSelectedImage.name || "exercise-image");
      imageId = newImageId;
    } else if (builderRemoveCurrentImage) {
      imageId = null;
    }
    const alternating=builderBuildAlternation(exerciseId);
    const exercise = {
      id: exerciseId,
      name,
      sets,
      reps,
      category,
      minutes: computedMinutes,
      duration: durationSeconds > 0 ? Math.min(durationSeconds, 3600) : null,
      description,
      muscles: [category],
      steps: description ? description.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : ["Use a controlled range and stop if technique changes."],
      equipment: $("#builder-exercise-weight").value.trim() || "Bodyweight",
      weight: $("#builder-exercise-weight").value.trim(),
      weighted: Boolean($("#builder-exercise-weight").value.trim()),
      restSeconds: Math.max(0, Math.min(600, Number($("#builder-exercise-rest").value) || 0)),
      alternating,
      imageId
    };
    if(builtInExercise){
      state.settings.exerciseEdits=state.settings.exerciseEdits&&typeof state.settings.exerciseEdits==="object"?state.settings.exerciseEdits:{};
      state.settings.exerciseEdits[exerciseId]={...state.settings.exerciseEdits[exerciseId],...exercise};
      delete state.settings.exerciseEdits[exerciseId].id;
      try{saveState();}catch(error){throw error;}
      builderCancelExerciseEdit();renderAll();builderSetStatus("Built-in exercise alternation saved.");return;
    }
    const previousExercises = state.customExercises;
    state.customExercises = oldExercise ? state.customExercises.map(item => item.id === exerciseId ? exercise : item) : [...state.customExercises, exercise];
    try {
      saveState();
    } catch (error) {
      state.customExercises = previousExercises;
      throw error;
    }
    if (oldExercise?.imageId && oldExercise.imageId !== imageId && !builderRemoveCurrentImage) {
      uploadedExerciseImageUrls.delete(exerciseId);
      try {
        await deleteBuilderImage(oldExercise.imageId);
      } catch (error) {
        console.error("Could not remove replaced exercise image:", error);
        imageWarning = `The exercise was saved, but its old image could not be removed: ${error.message}`;
      }
    }
    if (newImageId) {
      const oldUrl = uploadedExerciseImageUrls.get(exerciseId);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      uploadedExerciseImageUrls.set(exerciseId, URL.createObjectURL(builderSelectedImage));
    } else if (builderRemoveCurrentImage) {
      const oldUrl = uploadedExerciseImageUrls.get(exerciseId);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      uploadedExerciseImageUrls.delete(exerciseId);
      if (oldExercise?.imageId) {
        try {
          await deleteBuilderImage(oldExercise.imageId);
        } catch (error) {
          console.error("Could not remove exercise image:", error);
          imageWarning = `The exercise was saved, but its image could not be removed: ${error.message}`;
        }
      }
    }
    if (!oldExercise) builderCreatedExerciseId = exerciseId;
    builderCancelExerciseEdit();
    renderAll();
    if (currentWorkout) {
      currentWorkout = allWorkouts().find(item => item.id === currentWorkout.id) || currentWorkout;
      timer.plan = estimatePlanFor(currentWorkout);
      renderTimeline();
      updateProgress();
      updateTimerPanel();
    }
    builderSetStatus(imageWarning || "Exercise saved in your library.", Boolean(imageWarning));
    if (!oldExercise && builderCreatedExerciseId) {
      builderRenderCreatedExerciseTarget();
      const target = $("#builder-new-exercise-target");
      if (target) {
        target.hidden = false;
        target.removeAttribute("hidden");
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    } else if (builderEditingWorkoutId) {
      $("#builder-sections")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  } catch (error) {
    if (newImageId) {
      try {
        await deleteBuilderImage(newImageId);
      } catch (cleanupError) {
        console.error("Could not clean up an unsaved exercise image:", cleanupError);
      }
    }
    builderSetStatus(`Could not save exercise: ${error.message}`, true);
  }
}

function builderDeleteWorkout(id) {
  const workout = state.customWorkouts.find(item => item.id === id);
  if (!workout) return;
  if (timer.running && currentWorkout?.id === id) {
    builderSetStatus("Finish or reset this active session before deleting its workout.", true);
    return;
  }
  if (!confirm(`Delete "${workout.title}"? Its exercises will remain in the exercise library.`)) return;
  const previous = state.customWorkouts;
  state.customWorkouts = state.customWorkouts.filter(item => item.id !== id);
  try {
    saveState();
  } catch (error) {
    state.customWorkouts = previous;
    builderSetStatus(`Could not delete workout: ${error.message}`, true);
    return;
  }
  renderAll();
  builderSetStatus("Workout deleted. Its exercises remain in the library.");
}

function builderDuplicateWorkout(id) {
  const workout = state.customWorkouts.find(item => item.id === id);
  if (!workout) return;
  const duplicate = structuredClone(workout);
  duplicate.id = builderId("custom-workout");
  duplicate.title = `${workout.title} (copy)`;
  state.customWorkouts.push(duplicate);
  try {
    saveState();
  } catch (error) {
    state.customWorkouts = state.customWorkouts.filter(item => item.id !== duplicate.id);
    builderSetStatus(`Could not duplicate workout: ${error.message}`, true);
    return;
  }
  renderAll();
  builderSetStatus("Workout duplicated.");
}

async function builderDeleteExercise(id) {
  const exercise = state.customExercises.find(item => item.id === id);
  if (!exercise) return;
  if (timer.running && currentWorkout?.items.some(item => item.id === id)) {
    builderSetStatus("Finish or reset the active session before deleting an exercise it uses.", true);
    return;
  }
  const uses = builderGetWorkoutUse(id);
  const impact = uses.length ? `\n\nIt is used in: ${uses.map(workout => workout.title).join(", ")}. Confirming will also remove it from those workouts.` : "";
  if (!confirm(`Permanently delete "${exercise.name}" from the exercise library?${impact}`)) return;
  const oldExercises = state.customExercises;
  const oldAdditions = state.workoutAdditions;
  const oldWorkouts = state.customWorkouts;
  state.customExercises = state.customExercises.filter(item => item.id !== id);
  state.workoutAdditions = state.workoutAdditions.filter(item => item.exerciseId !== id);
  state.customWorkouts = state.customWorkouts.map(workout => ({
    ...workout,
    sections: workout.sections.map(section => ({ ...section, exerciseIds: section.exerciseIds.filter(exerciseId => exerciseId !== id) }))
  }));
  try {
    saveState();
  } catch (error) {
    state.customExercises = oldExercises;
    state.workoutAdditions = oldAdditions;
    state.customWorkouts = oldWorkouts;
    builderSetStatus(`Could not delete exercise: ${error.message}`, true);
    return;
  }
  const url = uploadedExerciseImageUrls.get(id);
  if (url) URL.revokeObjectURL(url);
  uploadedExerciseImageUrls.delete(id);
  let imageWarning = "";
  if (exercise.imageId) {
    try {
      await deleteBuilderImage(exercise.imageId);
    } catch (error) {
      console.error("Could not delete the exercise image:", error);
      imageWarning = `Exercise deleted, but its image could not be removed: ${error.message}`;
    }
  }
  renderAll();
  builderSetStatus(imageWarning || "Exercise deleted from the library and its listed workouts.", Boolean(imageWarning));
}

function initWorkoutBuilder() {
 const deleteDialog=$("#delete-built-in-workout-modal");
 deleteDialog?.addEventListener("click",event=>{if(event.target===deleteDialog)builderCloseBuiltInDeleteDialog();});
 deleteDialog?.addEventListener("keydown",event=>{
   if(event.key==="Escape"){
     event.preventDefault();
     builderCloseBuiltInDeleteDialog();
   }else if(event.key==="Tab"){
     const focusable=Array.from(deleteDialog.querySelectorAll("button:not([disabled])")).filter(element=>!element.hidden);
     if(!focusable.length)return;
     const first=focusable[0],last=focusable[focusable.length-1];
     if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
     else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
   }
 });
 $("#cancel-delete-built-in-workout")?.addEventListener("click",()=>builderCloseBuiltInDeleteDialog());
 $("#confirm-delete-built-in-workout")?.addEventListener("click",builderConfirmBuiltInWorkoutDeletion);
$("#builder-save-preset")?.addEventListener("click",builderSavePreset);
$("#builder-deleted-workout-list")?.addEventListener("click",event=>{
  const button=event.target.closest("[data-builder-restore-built-in]");
  if(button)builderRestoreBuiltInWorkout(button.dataset.builderRestoreBuiltIn);
});
$("#builder-restore-all-builtins")?.addEventListener("click",builderRestoreAllBuiltInWorkouts);
$("#builder-export-preset")?.addEventListener("click",builderExportPreset);
$("#builder-create-from-preset")?.addEventListener("click",builderCreateFromPreset);
$("#builder-import-preset")?.addEventListener("change",event=>{const file=event.target.files?.[0];if(file)builderImportPreset(file);event.target.value="";});
$("#builder-page-top")?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
$("#builder-page-bottom")?.addEventListener("click", () => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" }));
$("#builder-new-workout").addEventListener("click", () => builderStartWorkoutEdit());
$("#builder-new-workout-bottom").addEventListener("click", () => builderStartWorkoutEdit());
$("#builder-cancel-workout").addEventListener("click", builderCancelWorkoutEdit);
$("#builder-workout-form").addEventListener("submit", builderSaveWorkout);
$("#builder-workout-time")?.addEventListener("input", builderUpdateTimePreview);
$("#builder-add-section").addEventListener("click", () => {
  builderDraftSections.push({ id: builderId("section"), name: "New section", exerciseIds: [] });
  builderRenderDraft();
});
$("#builder-add-exercise").addEventListener("click", () => {
  if (!builderDraftSections.length) return;
  const sectionIndex = Number($("#builder-add-section-select").value) || 0;
  const exerciseId = $("#builder-add-exercise-select").value;
  const existing = builderDraftSections.some(section => section.exerciseIds.includes(exerciseId));
  if (existing) {
    builderSetStatus("That exercise is already in this workout.");
    return;
  }
  builderDraftSections[sectionIndex].exerciseIds.push(exerciseId);
  if (builderEditingWorkoutId) builderSaveRememberedSection(builderEditingWorkoutId, builderDraftSections[sectionIndex].id);
  saveState();
  builderRenderDraft();
  $("#builder-sections")?.scrollIntoView({ behavior: "smooth", block: "start" });
  builderSetStatus("");
});
$("#builder-new-exercise").addEventListener("click", () => builderOpenExerciseForm());
$("#builder-cancel-exercise").addEventListener("click", builderCancelExerciseEdit);
$("#builder-exercise-form").addEventListener("submit", builderSaveExercise);
$("#builder-exercise-alternating")?.addEventListener("click", () => {
  if(!builderAlternationState){
    const name=$("#builder-exercise-name").value.trim();
    if(!name){builderSetStatus("Enter the original exercise name before adding alternations.",true);return;}
    const originalId=builderEditingExerciseId||builderId("alternation-original");
    builderAlternationState={originalId,originalName:name,alternatives:[],assignments:{A:originalId,B:originalId,C:originalId,D:originalId}};
  }
  builderRenderAlternations();
});
$("#builder-alternating-fields")?.addEventListener("change", event=>{
  if(!builderAlternationState)return;
  const originalWeek=event.target.dataset.builderOriginalWeek;
  if(originalWeek){builderAlternationState.assignments[originalWeek]=builderAlternationState.originalId;builderRenderAlternations();return;}
  const alternativeWeek=event.target.dataset.builderAlternativeWeek?.match(/^(\d+):([A-D])$/);
  if(alternativeWeek){
    const [_,index,week]=alternativeWeek,indexNumber=Number(index),alternative=builderAlternationState.alternatives[indexNumber];
    if(!alternative)return;
    if(event.target.checked){builderAlternationState.assignments[week]=alternative.id;}else if(builderAlternationState.assignments[week]===alternative.id){builderAlternationState.assignments[week]=builderAlternationState.originalId;}
    builderRenderAlternations();
  }
  const alternativeSelect=event.target.dataset.builderAlternativeSelect;
  if(alternativeSelect!==undefined){
    const index=Number(alternativeSelect),alternative=builderAlternationState.alternatives[index],oldId=alternative?.id,newId=event.target.value;
    if(alternative){
      const conflict=newId===builderAlternationState.originalId||builderAlternationState.alternatives.some((item,itemIndex)=>itemIndex!==index&&item.id===newId);
      if(conflict){builderSetStatus("Choose a different exercise for each alternating slot.",true);builderRenderAlternations();return;}
      ["A","B","C","D"].forEach(week=>{if(builderAlternationState.assignments[week]===oldId)builderAlternationState.assignments[week]=newId;});
      const matchName=allExercises().find(exercise=>exercise.id===newId)?.name;
      alternative.id=newId;
      alternative.name=newId==="powerclean"?"Power cleans":newId==="trapbarjump"?"Trap bar jumps":matchName||newId;
      builderRenderAlternations();
    }
  }
});
$("#builder-alternating-fields")?.addEventListener("click",event=>{
  const add=event.target.closest("#builder-add-alternative");
  if(add&&!add.disabled&&builderAlternationState){
    if(builderAlternationState.alternatives.length>=3)return;
    const used=new Set([builderAlternationState.originalId,...builderAlternationState.alternatives.map(item=>item.id)]);
    const first=allExercises().find(exercise=>!used.has(exercise.id));
    if(!first)return;
    builderAlternationState.alternatives.push({id:first.id,name:first.name});
    builderRenderAlternations();
    return;
  }
  const remove=event.target.closest("[data-builder-remove-alternative]");
  if(remove&&builderAlternationState){
    const index=Number(remove.dataset.builderRemoveAlternative),removed=builderAlternationState.alternatives.splice(index,1)[0];
    ["A","B","C","D"].forEach(week=>{if(builderAlternationState.assignments[week]===removed?.id)builderAlternationState.assignments[week]=builderAlternationState.originalId;});
    builderRenderAlternations();
    return;
  }
  if(event.target.closest("#builder-remove-alternation")){
    builderAlternationState=null;builderRenderAlternations();
  }
});
$("#builder-upload-image").addEventListener("click", () => $("#builder-exercise-image").click());
$("#builder-exercise-image").addEventListener("change", event => {
  const file = event.target.files?.[0];
  if (!file) return;
  const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp"]);
  const allowedExtensions = /\.(jpe?g|png|webp)$/i;
  if (!(allowedTypes.has(file.type) || (!file.type && allowedExtensions.test(file.name)))) {
    event.target.value = "";
    builderSetStatus("Choose a JPG, JPEG, PNG, or WEBP image.", true);
    return;
  }
  builderSelectedImage = file;
  builderRemoveCurrentImage = false;
  if (builderPreviewUrl) URL.revokeObjectURL(builderPreviewUrl);
  builderPreviewUrl = URL.createObjectURL(file);
  builderSetImagePreview(builderPreviewUrl, true);
});
$("#builder-remove-image").addEventListener("click", () => {
  builderSelectedImage = null;
  builderRemoveCurrentImage = true;
  $("#builder-exercise-image").value = "";
  if (builderPreviewUrl) URL.revokeObjectURL(builderPreviewUrl);
  builderPreviewUrl = null;
  builderSetImagePreview(null, false);
  builderSetStatus("The image will be removed when you save this exercise.");
});
$("#builder-library-search").addEventListener("input", builderRenderLibrary);
$("#builder-library-category").addEventListener("change", builderRenderLibrary);
$("#builder-exercise-list").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.builderAddExisting) {
    const exerciseId = button.dataset.builderAddExisting;
    const target = $(`[data-builder-target="${exerciseId}"]`).value;
    const sectionKey = $(`[data-builder-section="${exerciseId}"]`)?.value || null;
    builderAddExerciseToWorkout(target, exerciseId, sectionKey);
  } else if (button.dataset.builderEditExercise) {
    builderOpenExerciseForm(state.customExercises.find(item => item.id === button.dataset.builderEditExercise)||allExercises().find(item=>item.id===button.dataset.builderEditExercise));
  } else if (button.dataset.builderDeleteExercise) {
    builderDeleteExercise(button.dataset.builderDeleteExercise);
  } else if (button.dataset.builderRemoveUse) {
    builderRemoveExerciseFromWorkout(button.dataset.builderRemoveUse, button.dataset.exerciseId);
  }
});
$("#builder-new-exercise-workout")?.addEventListener("change",builderRenderCreatedExerciseSections);
$("#builder-add-new-exercise")?.addEventListener("click",()=>{
  if (!builderCreatedExerciseId)return;
  const workoutId=$("#builder-new-exercise-workout")?.value,sectionKey=$("#builder-new-exercise-section")?.value;
  builderAddExerciseToWorkout(workoutId,builderCreatedExerciseId,sectionKey);
  builderCreatedExerciseId=null;const target=$("#builder-new-exercise-target");if(target)target.hidden=true;
});
$("#builder-exercise-list").addEventListener("change", event => {
  const targetSelect = event.target.closest("[data-builder-target]");
  if (targetSelect) {
    const exerciseId = targetSelect.dataset.builderTarget;
    const workout = allWorkouts().find(item => item.id === targetSelect.value);
    if (!workout) return;
    const sections = builderWorkoutSections(workout);
    const sectionSelect = $(`[data-builder-section="${exerciseId}"]`);
    if (!sectionSelect) return;
    const existingSelection = builderLibrarySelections.get(exerciseId);
    const selected = existingSelection?.workoutId === workout.id && sections.some(section => section.key === existingSelection.sectionKey)
      ? existingSelection.sectionKey
      : builderRememberedSection(workout.id, sections);
    sectionSelect.innerHTML = sections.map(section => `<option value="${escapeHtml(section.key)}"${section.key === selected ? " selected" : ""}>${escapeHtml(section.name)}</option>`).join("");
    builderLibrarySelections.set(exerciseId, { workoutId: workout.id, sectionKey: selected });
    return;
  }
  const sectionSelect = event.target.closest("[data-builder-section]");
  if (!sectionSelect) return;
  const exerciseId = sectionSelect.dataset.builderSection;
  const workoutId = $(`[data-builder-target="${exerciseId}"]`)?.value;
  if (workoutId) {
    builderSaveRememberedSection(workoutId, sectionSelect.value);
    builderLibrarySelections.set(exerciseId, { workoutId, sectionKey: sectionSelect.value });
    saveState();
  }
});
$("#builder-workout-list").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  const id = button.dataset.builderEditWorkout || button.dataset.builderDuplicateWorkout || button.dataset.builderDeleteWorkout || button.dataset.builderDeleteBuiltIn;
  if (button.dataset.builderEditWorkout) builderStartWorkoutEdit(state.customWorkouts.find(item => item.id === id)||workouts.find(item=>item.id===id));
  else if(button.dataset.builderDeleteBuiltIn) builderDeleteBuiltInWorkout(button.dataset.builderDeleteBuiltIn);
  else if (button.dataset.builderDuplicateWorkout) builderDuplicateWorkout(id);
  else if (button.dataset.builderDeleteWorkout) builderDeleteWorkout(id);
});
$("#builder-add-section-select").addEventListener("change", event => {
  if (!builderEditingWorkoutId) return;
  const sectionIndex = Number(event.target.value);
  const section = builderDraftSections[sectionIndex];
  if (section) builderSaveRememberedSection(builderEditingWorkoutId, section.id);
  saveState();
});
$("#builder-sections").addEventListener("input", event => {
  const input = event.target.closest("[data-builder-section-name]");
  if (input) {
    const index = Number(input.dataset.builderSectionName);
    builderDraftSections[index].name = input.value;
    const sectionOption = $("#builder-add-section-select").options[index];
    if (sectionOption) sectionOption.textContent = input.value.trim() || `Section ${index + 1}`;
  }
});
$("#builder-sections").addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.builderDeleteSection !== undefined) {
    builderDraftSections.splice(Number(button.dataset.builderDeleteSection), 1);
  } else if (button.dataset.builderMoveSection) {
    const [index, direction] = button.dataset.builderMoveSection.split(":").map(Number);
    const target = index + direction;
    [builderDraftSections[index], builderDraftSections[target]] = [builderDraftSections[target], builderDraftSections[index]];
  } else if (button.dataset.builderMoveExercise) {
    const [sectionIndex, exerciseIndex, direction] = button.dataset.builderMoveExercise.split(":").map(Number);
    const ids = builderDraftSections[sectionIndex].exerciseIds;
    const target = exerciseIndex + direction;
    [ids[exerciseIndex], ids[target]] = [ids[target], ids[exerciseIndex]];
  } else if (button.dataset.builderRemoveExercise) {
    const [sectionIndex, exerciseIndex] = button.dataset.builderRemoveExercise.split(":").map(Number);
    builderDraftSections[sectionIndex].exerciseIds.splice(exerciseIndex, 1);
  }
  builderRenderDraft();
});

hydrateBuilderImages().catch(error => {
  console.error("Could not restore uploaded exercise images:", error);
  builderSetStatus(`Stored exercise images could not be loaded: ${error.message}`, true);
});
}

queueMicrotask(initWorkoutBuilder);
