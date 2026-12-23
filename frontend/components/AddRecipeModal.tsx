import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { X, Plus, Trash2, Pencil, Clock, Users, BookOpen, Link2, PenLine, Loader2, AlertCircle, Image as ImageIcon, Camera, Upload, FileText, ArrowLeft, Check } from 'lucide-react';
import {
  createRecipe, scrapeRecipePreview, uploadRecipeImage, visionRecipePreview,
  createRecipeDraft, updateRecipeDraft, deleteRecipeDraft, getRecipeDraft, getRecipeDrafts,
} from '@/lib/api';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import TagInput from '@/components/TagInput';
import DraftsPanel, { DRAFTS_QUERY_KEY } from '@/components/DraftsPanel';
import { mediaUrl } from '@/lib/media';
import { DEMO_MODE } from '@/lib/demo';
import type { RecipeDraft, RecipeDraftSummary } from '@hestia/shared/types';

interface AddRecipeModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Open straight onto the saved-drafts list instead of the form. */
  initialView?: ModalView;
  /** Open on a specific add method (by hand, from a link, from a photo). Left
   *  undefined, the modal keeps whichever tab it was last on. */
  initialTab?: TabMode;
}

interface ParsedIngredient {
  raw: string;
  qty: number;
  unit: string;
  item: string;
  note: string;
}

interface InstructionStep {
  text: string;
  image?: File | null;
  imagePreviewUrl?: string;
  image_path?: string;
}

interface RawIngredient { qty?: number; unit?: string; item?: string; note?: string }
interface RawInstruction { text?: string }
// FastAPI answers with a string `detail` for deliberate errors and an array of
// per-field issues for 422 validation failures. Both reach us through apiFetch.
interface ValidationIssue { loc?: unknown[]; msg?: string }
interface ApiError { response?: { status?: number; data?: { detail?: string | ValidationIssue[] } } }

/**
 * Reduce a failed request to one sentence the cook can act on.
 *
 * Handles the shapes that actually arrive: a string `detail`, a 422 array of
 * field issues, and a bare network failure — where fetch rejects before
 * apiFetch can read a body, so there is no `response` at all.
 */
function errorMessage(err: unknown, fallback: string): string {
  const response = (err as ApiError)?.response;
  if (!response) {
    return 'Could not reach the server. Check your connection and try again.';
  }
  const { status, data } = response;
  if (status === 401 || status === 403) {
    return 'Your session has expired. Sign in again, then try once more.';
  }
  const detail = data?.detail;
  if (Array.isArray(detail)) {
    const [first] = detail;
    // loc is like ["body", "ingredients", 0, "qty"]; "body" says nothing useful.
    const field = Array.isArray(first?.loc)
      ? first.loc.filter((part) => part !== 'body').join(' → ')
      : '';
    const reason = first?.msg ?? 'is not valid';
    const others = detail.length > 1 ? ` (and ${detail.length - 1} more)` : '';
    return field ? `${field}: ${reason}${others}.` : `${reason}${others}.`;
  }
  // 5xx first: a crash's `detail` is FastAPI's own "Internal Server Error",
  // which tells a cook nothing. Deliberate failures are all 4xx.
  if (status && status >= 500) {
    return 'The server had trouble with that. Try again in a moment.';
  }
  if (typeof detail === 'string' && detail.trim()) return detail;
  return fallback;
}

interface DraftFormState {
  title: string;
  description: string;
  yieldAmount: number | '';
  prepTime: number | '';
  cookTime: number | '';
  tags: string[];
  ingredients: ParsedIngredient[];
  instructions: InstructionStep[];
  sourceUrl: string;
}

/** The form, reduced to what a draft needs to come back exactly as it was left. */
function buildDraftPayload(form: DraftFormState) {
  return {
    title: form.title,
    description: form.description,
    yieldAmount: form.yieldAmount,
    prepTime: form.prepTime,
    cookTime: form.cookTime,
    tags: form.tags,
    ingredients: form.ingredients.map(({ raw, qty, unit, item, note }) => ({ raw, qty, unit, item, note })),
    // Step photos are uploaded before the draft is written, so only the path
    // travels — a File would not survive the round trip.
    instructions: form.instructions.map((step) => ({ text: step.text, image_path: step.image_path ?? null })),
    sourceUrl: form.sourceUrl,
  };
}

export type TabMode = 'manual' | 'url' | 'photo';
// The panel shows either the recipe editor or the list of saved drafts.
type ModalView = 'form' | 'drafts';
type DraftStatus = 'idle' | 'saving' | 'saved' | 'error';

// How long the form must sit still before it autosaves. Long enough that normal
// typing produces one request per pause, short enough that little is at risk.
const AUTOSAVE_DEBOUNCE_MS = 1500;
type UrlStep = 'input' | 'loading' | 'error' | 'editing';
type PhotoStep = 'upload' | 'loading' | 'error' | 'editing';

export default function AddRecipeModal({ isOpen, onClose, initialView = 'form', initialTab }: AddRecipeModalProps) {
  const queryClient = useQueryClient();
  const [isVisible, setIsVisible] = useState(false);
  const [isRendered, setIsRendered] = useState(false);

  // Editor vs. saved-drafts list
  const [view, setView] = useState<ModalView>(initialView);

  // Draft autosave state. draftId is null until the form has enough in it to be
  // worth saving; from then on every pause in typing updates the same row.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<DraftStatus>('idle');
  const [resumingId, setResumingId] = useState<string | null>(null);
  // Serialized payload of the last successful save — the dirty check that keeps
  // autosave from writing the same bytes over and over.
  const lastSavedRef = useRef<string | null>(null);
  // Guards against two autosaves overlapping (and, on a first save, against
  // creating two rows for one draft).
  const savingRef = useRef(false);
  // Set when an edit lands mid-save; drains as soon as the in-flight save ends.
  const pendingSaveRef = useRef(false);

  // Tab mode
  const [tabMode, setTabMode] = useState<TabMode>('manual');

  // URL import state
  const [urlInput, setUrlInput] = useState('');
  const [urlStep, setUrlStep] = useState<UrlStep>('input');
  const [urlError, setUrlError] = useState('');
  const [importedUrl, setImportedUrl] = useState('');

  // Photo import state — a recipe can span several pages; each page is one photo
  // and they're consolidated into a single recipe on scan.
  const [photoStep, setPhotoStep] = useState<PhotoStep>('upload');
  const [photoPages, setPhotoPages] = useState<{ file: File; previewUrl: string }[]>([]);
  const [photoError, setPhotoError] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);

  // Form State
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [yieldAmount, setYieldAmount] = useState<number | ''>(1);
  const [prepTime, setPrepTime] = useState<number | ''>('');
  const [cookTime, setCookTime] = useState<number | ''>('');
  const [tags, setTags] = useState<string[]>([]);

  // Dynamic Lists State
  const [ingredients, setIngredients] = useState<ParsedIngredient[]>([]);
  const [ingredientInput, setIngredientInput] = useState('');
  
  const [instructions, setInstructions] = useState<InstructionStep[]>([]);
  const [instructionInput, setInstructionInput] = useState('');
  const [instructionImage, setInstructionImage] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  // Inline editing of already-added rows. Only one row of either list is open
  // at a time, so a single draft value per list is enough. `null` means the
  // list is being displayed rather than edited.
  const [editingIngredientIdx, setEditingIngredientIdx] = useState<number | null>(null);
  const [editingIngredientInput, setEditingIngredientInput] = useState('');
  const [editingStepIdx, setEditingStepIdx] = useState<number | null>(null);
  const [editingStep, setEditingStep] = useState<InstructionStep | null>(null);
  const editStepFileInputRef = React.useRef<HTMLInputElement>(null);

  // Why the last publish attempt failed. Shown in the sticky footer, right above
  // the button that failed, so it is visible wherever the panel is scrolled.
  const [publishError, setPublishError] = useState<string | null>(null);
  // Set when the blocker is the missing title, so the field can flag itself too
  // — the footer alone would leave the user hunting up a long form.
  const [titleInvalid, setTitleInvalid] = useState(false);
  // The form as it stood when the publish failed. Comparing against it hides the
  // banner the moment the user edits anything, without a clearing effect.
  const failedPayloadRef = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Handle animation states
  useEffect(() => {
    if (isOpen) {
      // Render state is synced to the animation timing; the view is re-synced to
      // the prop so each open lands on whichever panel the caller asked for.
      setIsRendered(true);
      setView(initialView);
      // Photo import is off in the demo; never land on a tab that isn't shown.
      if (initialTab && !(initialTab === 'photo' && DEMO_MODE)) setTabMode(initialTab);
      const t = setTimeout(() => setIsVisible(true), 10);
      return () => clearTimeout(t);
    } else {
      setIsVisible(false);
      const timer = setTimeout(() => setIsRendered(false), 300);
      return () => clearTimeout(timer);
    }
  }, [isOpen, initialView, initialTab]);

  const mutation = useMutation({
    mutationFn: createRecipe,
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ['recipes'] });
      queryClient.invalidateQueries({ queryKey: ['tags'] });
      // The draft became a real recipe, so retire it. Not worth failing the save
      // over — a stranded draft is visible in the list and deletable by hand.
      if (draftId) {
        try {
          await deleteRecipeDraft(draftId);
        } catch {
          // already gone, or the network blinked
        }
        queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
      }
      resetForm();
      onClose();
    },
    onError: (error) => {
      console.error('Failed to create recipe', error);
      failPublish(errorMessage(error, 'The recipe could not be saved. Try again in a moment.'));
    }
  });

  /** Close any open row editor -- the lists underneath are about to change. */
  const clearRowEditors = () => {
    setEditingIngredientIdx(null);
    setEditingIngredientInput('');
    setEditingStepIdx(null);
    setEditingStep(null);
  };

  const resetForm = () => {
    setTitle('');
    setDescription('');
    setYieldAmount(1);
    setPrepTime('');
    setCookTime('');
    setIngredients([]);
    setIngredientInput('');
    setInstructions([]);
    setInstructionInput('');
    setInstructionImage(null);
    clearRowEditors();
    setTags([]);
    setTabMode('manual');
    setUrlInput('');
    setUrlStep('input');
    setUrlError('');
    setImportedUrl('');
    setPhotoStep('upload');
    setPhotoPages((prev) => { prev.forEach((p) => URL.revokeObjectURL(p.previewUrl)); return []; });
    setPhotoError('');
    setIsDragging(false);
    setDraftId(null);
    setDraftStatus('idle');
    setView('form');
    lastSavedRef.current = null;
    setPublishError(null);
    setTitleInvalid(false);
    failedPayloadRef.current = null;
  };

  // -- Draft autosave ---------------------------------------------------------
  // The editor writes itself to the server a beat after the user stops typing,
  // so closing the tab mid-recipe costs nothing. Only the editor is autosaved --
  // the URL and photo panels are just ways of filling it in.

  const isEditingPhase = tabMode === 'manual' || urlStep === 'editing' || photoStep === 'editing';

  const { data: drafts } = useQuery<RecipeDraftSummary[]>({
    queryKey: DRAFTS_QUERY_KEY,
    queryFn: getRecipeDrafts,
    enabled: isOpen,
  });
  const draftCount = drafts?.length ?? 0;

  const draftPayload = useMemo(
    () => buildDraftPayload({
      title, description, yieldAmount, prepTime, cookTime, tags,
      ingredients, instructions, sourceUrl: importedUrl,
    }),
    [title, description, yieldAmount, prepTime, cookTime, tags, ingredients, instructions, importedUrl],
  );
  const serializedPayload = useMemo(() => JSON.stringify(draftPayload), [draftPayload]);

  // An untouched form is not a draft. Yield is excluded because it starts at 1.
  const hasDraftContent =
    title.trim() !== '' || description.trim() !== '' || tags.length > 0 ||
    ingredients.length > 0 || instructions.length > 0 ||
    prepTime !== '' || cookTime !== '';

  /**
   * Upload any step photos still held as File objects and swap them for the
   * returned paths, so the draft stores something that outlives the page.
   * Returns the updated steps, or null if there was nothing to upload.
   */
  const persistStepImages = async (): Promise<InstructionStep[] | null> => {
    if (!instructions.some((step) => step.image)) return null;
    const next = await Promise.all(instructions.map(async (step) => {
      if (!step.image) return step;
      try {
        const res = await uploadRecipeImage(step.image);
        // Dropping the File is what keeps each photo from uploading twice; the
        // local preview URL stays so the step list doesn't flicker.
        return { ...step, image: null, image_path: res.url };
      } catch {
        // Leave it pending -- the next autosave, or the final save, retries.
        return step;
      }
    }));
    setInstructions(next);
    return next;
  };

  const saveDraft = async () => {
    if (savingRef.current) {
      // Coalesce: whatever changed during the in-flight save goes out right after.
      pendingSaveRef.current = true;
      return;
    }
    savingRef.current = true;
    setDraftStatus('saving');
    try {
      const uploaded = await persistStepImages();
      const payload = uploaded
        ? { ...draftPayload, instructions: uploaded.map((step) => ({ text: step.text, image_path: step.image_path ?? null })) }
        : draftPayload;
      const body = { title: title.trim() || null, payload };
      const saved: RecipeDraft = draftId
        ? await updateRecipeDraft(draftId, body)
        : await createRecipeDraft(body);
      setDraftId(saved.id);
      lastSavedRef.current = JSON.stringify(payload);
      setDraftStatus('saved');
      queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
    } catch (err) {
      // A draft deleted elsewhere 404s. Forget the id so the next pass starts a
      // fresh row instead of retrying one that no longer exists.
      if ((err as ApiError)?.response?.status === 404) {
        setDraftId(null);
        lastSavedRef.current = null;
      }
      console.error('Failed to autosave draft', err);
      setDraftStatus('error');
    } finally {
      savingRef.current = false;
      if (pendingSaveRef.current) {
        pendingSaveRef.current = false;
        void saveDraftRef.current?.();
      }
    }
  };

  // Latest-value ref, so the debounce timer and the close handler always call
  // the current closure without re-arming on every keystroke.
  const saveDraftRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => { saveDraftRef.current = saveDraft; });

  const draftIsDirty = hasDraftContent && serializedPayload !== lastSavedRef.current;

  useEffect(() => {
    if (!isOpen || view !== 'form' || !isEditingPhase || !draftIsDirty) return;
    const timer = setTimeout(() => { void saveDraftRef.current?.(); }, AUTOSAVE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [isOpen, view, isEditingPhase, draftIsDirty, serializedPayload]);

  /** Close the panel, flushing anything still inside the debounce window. */
  const handleClose = () => {
    if (view === 'form' && isEditingPhase && draftIsDirty) {
      void saveDraftRef.current?.();
    }
    onClose();
  };

  /** Load a saved draft back into the editor. */
  const resumeDraft = async (id: string) => {
    // Already the draft in the editor — just show it, and keep any edits made
    // since it was loaded rather than refetching over the top of them.
    if (id === draftId) {
      setView('form');
      return;
    }
    setResumingId(id);
    try {
      const draft: RecipeDraft = await getRecipeDraft(id);
      const saved = draft.payload ?? {};
      const nextIngredients: ParsedIngredient[] = (saved.ingredients ?? []).map((ing) => ({
        raw: (ing as ParsedIngredient).raw ?? `${ing.qty ?? ''} ${ing.unit ?? ''} ${ing.item ?? ''}`.trim(),
        qty: ing.qty ?? 0,
        unit: ing.unit ?? '',
        item: ing.item ?? '',
        note: ing.note ?? '',
      }));
      const nextInstructions: InstructionStep[] = (saved.instructions ?? []).map((step) => ({
        text: step.text ?? '',
        image: null,
        image_path: step.image_path ?? undefined,
        imagePreviewUrl: mediaUrl(step.image_path),
      }));
      const nextForm: DraftFormState = {
        title: saved.title ?? '',
        description: saved.description ?? '',
        yieldAmount: saved.yieldAmount ?? 1,
        prepTime: saved.prepTime ?? '',
        cookTime: saved.cookTime ?? '',
        tags: saved.tags ?? [],
        ingredients: nextIngredients,
        instructions: nextInstructions,
        sourceUrl: saved.sourceUrl ?? '',
      };

      setTitle(nextForm.title);
      setDescription(nextForm.description);
      setYieldAmount(nextForm.yieldAmount);
      setPrepTime(nextForm.prepTime);
      setCookTime(nextForm.cookTime);
      setTags(nextForm.tags);
      setIngredients(nextIngredients);
      setInstructions(nextInstructions);
      setImportedUrl(nextForm.sourceUrl);
      setIngredientInput('');
      setInstructionInput('');
      setInstructionImage(null);
      clearRowEditors();
      // A resumed draft is edited by hand regardless of how it started out.
      setTabMode('manual');
      setUrlStep('input');
      setPhotoStep('upload');
      setDraftId(draft.id);
      setDraftStatus('saved');
      // Seed the dirty check with what we just loaded, so resuming a draft
      // doesn't immediately write it straight back unchanged.
      lastSavedRef.current = JSON.stringify(buildDraftPayload(nextForm));
      setView('form');
    } catch (err) {
      console.error('Failed to open draft', err);
      alert('Could not open that draft.');
    } finally {
      setResumingId(null);
    }
  };

  /** Throw away the draft the editor is currently bound to, form and all. */
  const discardDraft = async () => {
    if (!draftId) return;
    if (!confirm('Discard this draft? Everything typed here will be deleted.')) return;
    try {
      await deleteRecipeDraft(draftId);
    } catch (err) {
      console.error('Failed to discard draft', err);
    }
    queryClient.invalidateQueries({ queryKey: DRAFTS_QUERY_KEY });
    resetForm();
    onClose();
  };

  /**
   * Record a publish failure against the form that produced it. The banner shows
   * only while the form still matches, so fixing the problem clears it.
   */
  const failPublish = (message: string, blockedByTitle = false) => {
    setPublishError(message);
    setTitleInvalid(blockedByTitle);
    failedPayloadRef.current = serializedPayload;
  };

  // A failure is stale the moment the user edits their way past it.
  const publishFailureIsCurrent = publishError !== null && failedPayloadRef.current === serializedPayload;
  const showTitleInvalid = titleInvalid && failedPayloadRef.current === serializedPayload;

  /** A draft deleted from the list while it was open in the editor. */
  const handleDraftDeleted = (deletedId: string) => {
    if (deletedId !== draftId) return;
    // Clear the form rather than let autosave quietly recreate what was deleted.
    resetForm();
    setView('drafts');
  };

  const handleAddPage = useCallback((file: File) => {
    setPhotoPages((prev) => [...prev, { file, previewUrl: URL.createObjectURL(file) }]);
    setPhotoError('');
  }, []);

  const handleRemovePage = useCallback((idx: number) => {
    setPhotoPages((prev) => {
      const removed = prev[idx];
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  }, []);

  const handlePhotoDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      handleAddPage(file);
    }
  }, [handleAddPage]);

  const handlePhotoScan = async () => {
    if (photoPages.length === 0) return;
    setPhotoStep('loading');
    setPhotoError('');
    try {
      const data = await visionRecipePreview(photoPages.map((p) => p.file));
      setTitle(data.title || '');
      setDescription(data.description || '');
      setYieldAmount(data.original_yield || 1);
      setPrepTime(data.prep_time || '');
      setCookTime(data.cook_time || '');
      setImportedUrl('');
      setTags(data.tags || []);
      const ingList: ParsedIngredient[] = (data.ingredients || []).map((ing: RawIngredient) => ({
        raw: `${ing.qty} ${ing.unit} ${ing.item}`.trim(),
        qty: ing.qty ?? 1,
        unit: ing.unit ?? '',
        item: ing.item ?? '',
        note: ing.note ?? '',
      }));
      setIngredients(ingList);
      const stepList: InstructionStep[] = (data.instructions || []).map((inst: RawInstruction) => ({ text: inst.text || '' }));
      setInstructions(stepList);
      clearRowEditors();
      setPhotoStep('editing');
    } catch (err) {
      setPhotoError(errorMessage(err, 'Could not extract a recipe from that photo. Try a clearer image.'));
      setPhotoStep('error');
    }
  };

  const parseFraction = (fracStr: string): number => {
    try {
      if (fracStr.includes('/')) {
        const parts = fracStr.split(' ');
        if (parts.length === 2) {
          const whole = parseFloat(parts[0]);
          const frac = parts[1].split('/');
          return whole + (parseFloat(frac[0]) / parseFloat(frac[1]));
        } else {
          const frac = parts[0].split('/');
          return parseFloat(frac[0]) / parseFloat(frac[1]);
        }
      }
      return parseFloat(fracStr) || 0;
    } catch {
      return 0;
    }
  };

  /**
   * Split a free-typed line into the structured shape the API wants. Shared by
   * adding a new ingredient and by re-parsing one the cook has edited.
   */
  const parseIngredient = (input: string): ParsedIngredient => {
    const trimmed = input.trim();
    const regex = /^([\d\.\/]+(?: \d+\/\d+)?)\s*(?:(cup|cups|tbsp|tsp|tablespoon|tablespoons|teaspoon|teaspoons|oz|ounce|ounces|g|gram|grams|mg|kg|ml|l|lb|lbs|pound|pounds|pinch|dash|pt|qt|gallon|gallons|stick|sticks|can|cans|box|boxes)\b)?\s*(.*?)(?:,\s*(.*))?$/i;
    const match = trimmed.match(regex);
    let qtyStr = '1';
    let unit = '';
    let item = trimmed;
    let note = '';
    if (match) {
      qtyStr = match[1] || '1';
      unit = match[2]?.toLowerCase() || '';
      item = match[3] || '';
      note = match[4] || '';
    }
    if (!match) {
      item = trimmed;
      qtyStr = '0';
    }
    return { raw: input, qty: parseFraction(qtyStr), unit, item, note };
  };

  /**
   * Rebuild the editable line for an ingredient already in the list. Built from
   * the parsed parts rather than `raw` so it always matches what the row shows
   * -- scraped ingredients arrive with a `raw` that drops the note.
   */
  const ingredientToInput = (ing: ParsedIngredient): string => {
    const head = [ing.qty > 0 ? String(ing.qty) : '', ing.unit, ing.item].filter(Boolean).join(' ');
    return ing.note ? `${head}, ${ing.note}` : head;
  };

  const addIngredient = () => {
    if (!ingredientInput.trim()) return;
    setIngredients([...ingredients, parseIngredient(ingredientInput)]);
    setIngredientInput('');
  };

  const startEditIngredient = (idx: number) => {
    setEditingIngredientIdx(idx);
    setEditingIngredientInput(ingredientToInput(ingredients[idx]));
  };

  const cancelEditIngredient = () => {
    setEditingIngredientIdx(null);
    setEditingIngredientInput('');
  };

  const saveEditIngredient = () => {
    if (editingIngredientIdx === null || !editingIngredientInput.trim()) return;
    const parsed = parseIngredient(editingIngredientInput);
    setIngredients(ingredients.map((ing, i) => (i === editingIngredientIdx ? parsed : ing)));
    cancelEditIngredient();
  };

  const removeIngredient = (idx: number) => {
    // Indices shift under an open editor, so close it rather than leave it
    // pointing at the wrong row.
    cancelEditIngredient();
    setIngredients(ingredients.filter((_, i) => i !== idx));
  };

  const addInstruction = () => {
    if (!instructionInput.trim() && !instructionImage) return;
    setInstructions([...instructions, {
      text: instructionInput.trim(),
      image: instructionImage,
      imagePreviewUrl: instructionImage ? URL.createObjectURL(instructionImage) : undefined
    }]);
    setInstructionInput('');
    setInstructionImage(null);
  };

  const startEditStep = (idx: number) => {
    setEditingStepIdx(idx);
    setEditingStep({ ...instructions[idx] });
  };

  /** Drop a preview URL this editor minted, leaving the saved list's alone. */
  const revokeDraftPreview = (draft: InstructionStep | null, idx: number | null) => {
    if (!draft?.image || !draft.imagePreviewUrl) return;
    if (idx !== null && instructions[idx]?.image === draft.image) return;
    URL.revokeObjectURL(draft.imagePreviewUrl);
  };

  const cancelEditStep = () => {
    revokeDraftPreview(editingStep, editingStepIdx);
    setEditingStepIdx(null);
    setEditingStep(null);
  };

  const setEditStepImage = (file: File | null) => {
    if (!editingStep) return;
    revokeDraftPreview(editingStep, editingStepIdx);
    setEditingStep({
      ...editingStep,
      image: file,
      imagePreviewUrl: file ? URL.createObjectURL(file) : undefined,
      // Choosing or clearing a photo drops whatever was already uploaded here.
      image_path: undefined,
    });
  };

  const saveEditStep = () => {
    if (editingStepIdx === null || !editingStep) return;
    const text = editingStep.text.trim();
    if (!text && !editingStep.image && !editingStep.image_path) return;
    const idx = editingStepIdx;
    const draft = { ...editingStep, text };
    setInstructions(instructions.map((step, i) => {
      if (i !== idx) return step;
      // The row's own preview is dead once the draft's replaces it.
      if (step.image && step.image !== draft.image && step.imagePreviewUrl) {
        URL.revokeObjectURL(step.imagePreviewUrl);
      }
      return draft;
    }));
    setEditingStepIdx(null);
    setEditingStep(null);
  };

  const removeInstruction = (idx: number) => {
    cancelEditStep();
    setInstructions(instructions.filter((_, i) => i !== idx));
  };

  // -- URL Import --
  const handleScrape = async () => {
    const url = urlInput.trim();
    if (!url) return;
    setUrlStep('loading');
    setUrlError('');
    try {
      const data = await scrapeRecipePreview(url);
      // Populate form fields from scraped data
      setTitle(data.title || '');
      setDescription(data.description || '');
      setYieldAmount(data.original_yield || 1);
      setPrepTime(data.prep_time || '');
      setCookTime(data.cook_time || '');
      setImportedUrl(url);
      setTags(data.tags || []);

      // Map scraped ingredients — they come back as { qty, unit, item, note }
      const ingList: ParsedIngredient[] = (data.ingredients || []).map((ing: RawIngredient) => ({
        raw: `${ing.qty} ${ing.unit} ${ing.item}`.trim(),
        qty: ing.qty ?? 1,
        unit: ing.unit ?? '',
        item: ing.item ?? '',
        note: ing.note ?? '',
      }));
      setIngredients(ingList);

      // Map scraped instructions
      const stepList: InstructionStep[] = (data.instructions || []).map((inst: RawInstruction) => ({ text: inst.text || '' }));
      setInstructions(stepList);
      clearRowEditors();

      setUrlStep('editing');
    } catch (err) {
      setUrlError(errorMessage(err, 'Could not parse a recipe from that URL. Try a different link.'));
      setUrlStep('error');
    }
  };

  const handleSave = async () => {
    setPublishError(null);
    setTitleInvalid(false);

    if (!title.trim()) {
      failPublish('Give the recipe a title before adding it to the hearth.', true);
      // The title sits at the top of a long panel — take the user to it.
      titleInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      titleInputRef.current?.focus({ preventScroll: true });
      return;
    }

    setIsUploading(true);
    const finalInstructions = [];
    // Tracked outside the loop so a failure can name the step it happened on.
    let stepInProgress = 0;
    try {
      for (let i = 0; i < instructions.length; i++) {
        stepInProgress = i + 1;
        const step = instructions[i];
        let image_path = step.image_path;
        if (step.image) {
          const res = await uploadRecipeImage(step.image);
          image_path = res.url;
        }
        finalInstructions.push({ step_number: i + 1, text: step.text, image_path: image_path });
      }
    } catch (err) {
      console.error('Failed to upload step photo', err);
      failPublish(
        `The photo on step ${stepInProgress} could not be uploaded. ` +
        errorMessage(err, 'Remove the photo and try again, or add it back after saving.'),
      );
      setIsUploading(false);
      return;
    }
    setIsUploading(false);

    const recipeData = {
      title,
      description: description || null,
      original_yield: yieldAmount || null,
      prep_time: prepTime || null,
      cook_time: cookTime || null,
      source_url: importedUrl || null,
      tags,
      ingredients: ingredients.map(ing => ({
        qty: ing.qty,
        unit: ing.unit,
        item: ing.item,
        note: ing.note
      })),
      instructions: finalInstructions
    };
    mutation.mutate(recipeData);
  };

  if (!isRendered) return null;

  return (
    <>
      {/* Backdrop */}
      <div 
        className={`fixed inset-0 bg-black/40 backdrop-blur-sm z-40 transition-opacity duration-300 ${isVisible ? 'opacity-100' : 'opacity-0'}`}
        onClick={handleClose}
        aria-hidden="true"
      />
      
      {/* Slide-over Panel */}
      <div 
        className={`fixed inset-y-0 right-0 w-full md:w-3/4 lg:w-1/2 xl:w-[600px] bg-[#FDFBF7] shadow-2xl z-50 overflow-y-auto transform transition-transform duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] ${isVisible ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex flex-col h-full">
          {/* Header */}
          <div className="sticky top-0 bg-[#FDFBF7]/95 backdrop-blur-md px-6 py-5 border-b border-gray-200/60 z-10">
            <div className="flex justify-between items-center mb-4">
              <div className="flex items-center gap-1 min-w-0">
                {view === 'drafts' && (
                  <button
                    onClick={() => setView('form')}
                    aria-label="Back to the recipe"
                    className="p-2 -ml-2 text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-full transition-colors"
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </button>
                )}
                <h2 className="text-2xl font-serif text-[#CC5500] truncate">
                  {view === 'drafts' ? 'Saved drafts' : 'Add to Hearth'}
                </h2>
              </div>
              <div className="flex items-center gap-1">
                {view === 'form' && (
                  <button
                    onClick={() => setView('drafts')}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-gray-500 hover:text-[#CC5500] hover:bg-gray-100 rounded-lg transition-colors"
                  >
                    <FileText className="w-4 h-4" />
                    Drafts
                    {draftCount > 0 && (
                      <span className="bg-[#CC5500]/10 text-[#CC5500] text-xs font-semibold rounded-full px-1.5 py-0.5 min-w-[1.25rem] text-center">
                        {draftCount}
                      </span>
                    )}
                  </button>
                )}
                <button onClick={handleClose} className="p-2 -mr-2 text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-full transition-colors">
                  <X className="w-6 h-6" />
                </button>
              </div>
            </div>
            {/* Tab Switcher */}
            {view === 'form' && (
            <div className="flex bg-gray-100 rounded-xl p-1 gap-1">
              <button
                onClick={() => { setTabMode('manual'); setUrlStep('input'); setUrlError(''); }}
                className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 ${
                  tabMode === 'manual'
                    ? 'bg-white text-[#CC5500] shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <PenLine className="w-4 h-4" />
                Manual
              </button>
              <button
                onClick={() => setTabMode('url')}
                className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 ${
                  tabMode === 'url'
                    ? 'bg-white text-[#CC5500] shadow-sm'
                    : 'text-gray-500 hover:text-gray-700'
                }`}
              >
                <Link2 className="w-4 h-4" />
                From URL
              </button>
              {/* AI photo scanning calls Gemini — disabled on the public demo. */}
              {!DEMO_MODE && (
                <button
                  onClick={() => setTabMode('photo')}
                  className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-sm font-medium transition-all duration-200 ${
                    tabMode === 'photo'
                      ? 'bg-white text-[#CC5500] shadow-sm'
                      : 'text-gray-500 hover:text-gray-700'
                  }`}
                >
                  <Camera className="w-4 h-4" />
                  Scan Photo
                </button>
              )}
            </div>
            )}
          </div>

          <div className="flex-1 p-6 space-y-8">
            {view === 'drafts' && (
              <DraftsPanel
                onResume={resumeDraft}
                onDeleted={handleDraftDeleted}
                activeDraftId={draftId}
                resumingId={resumingId}
              />
            )}

            {/* ── URL Import Panel ── */}
            {view === 'form' && tabMode === 'url' && urlStep !== 'editing' && (
              <section className="space-y-4">
                <div className="text-center py-4">
                  <div className="w-14 h-14 bg-[#CC5500]/10 rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <Link2 className="w-7 h-7 text-[#CC5500]" />
                  </div>
                  <h3 className="text-lg font-serif font-medium text-gray-800 mb-1">Import a Recipe</h3>
                  <p className="text-sm text-gray-500">
                    Paste a link from sites like{' '}
                    <span className="font-medium text-gray-700">minimalistbaker.com</span> or{' '}
                    <span className="font-medium text-gray-700">pipingpotcurry.com</span>
                  </p>
                </div>

                <div className="space-y-3">
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={urlInput}
                      onChange={(e) => { setUrlInput(e.target.value); setUrlError(''); }}
                      onKeyDown={(e) => e.key === 'Enter' && handleScrape()}
                      placeholder="https://minimalistbaker.com/..."
                      className="flex-1 bg-white border border-gray-200 rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-[#CC5500]/40 focus:border-[#CC5500] shadow-sm outline-none transition-colors"
                      disabled={urlStep === 'loading'}
                    />
                    <button
                      onClick={handleScrape}
                      disabled={!urlInput.trim() || urlStep === 'loading'}
                      className="px-5 py-3 bg-[#CC5500] hover:bg-[#aa4700] text-white font-medium rounded-xl shadow-md shadow-[#CC5500]/20 transition-all active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 whitespace-nowrap"
                    >
                      {urlStep === 'loading' ? (
                        <><Loader2 className="w-4 h-4 animate-spin" /> Importing...</>
                      ) : (
                        'Import'
                      )}
                    </button>
                  </div>

                  {urlStep === 'error' && (
                    <div className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{urlError}</span>
                    </div>
                  )}
                </div>

                {/* Supported sites hint */}
                <div className="grid grid-cols-2 gap-2 pt-2">
                  {[
                    { name: 'Minimalist Baker', domain: 'minimalistbaker.com' },
                    { name: 'Piping Pot Curry', domain: 'pipingpotcurry.com' },
                    { name: 'Smitten Kitchen', domain: 'smittenkitchen.com' },
                    { name: 'AllRecipes', domain: 'allrecipes.com' },
                  ].map(site => (
                    <div key={site.domain} className="flex items-center gap-2 bg-white border border-gray-100 rounded-lg px-3 py-2 shadow-sm">
                      <div className="w-2 h-2 rounded-full bg-[#8A9A5B]" />
                      <span className="text-xs text-gray-600">{site.name}</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* ── Scraped banner (once editing) ── */}
            {view === 'form' && tabMode === 'url' && urlStep === 'editing' && (
              <div className="flex items-center gap-3 bg-[#8A9A5B]/10 border border-[#8A9A5B]/25 rounded-xl px-4 py-3">
                <Link2 className="w-4 h-4 text-[#8A9A5B] shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[#8A9A5B]">Imported from URL</p>
                  <p className="text-xs text-gray-500 truncate">{importedUrl}</p>
                </div>
                <button
                  onClick={() => { setUrlStep('input'); setUrlInput(''); }}
                  className="text-xs text-gray-400 hover:text-gray-600 whitespace-nowrap ml-2"
                >
                  Change
                </button>
              </div>
            )}

            {/* ── Photo Scan Panel ── */}
            {view === 'form' && tabMode === 'photo' && photoStep !== 'editing' && (
              <section className="space-y-5">
                <div className="text-center py-4">
                  <div className="w-14 h-14 bg-[#CC5500]/10 rounded-2xl flex items-center justify-center mx-auto mb-4">
                    <Camera className="w-7 h-7 text-[#CC5500]" />
                  </div>
                  <h3 className="text-lg font-serif font-medium text-gray-800 mb-1">Scan a Recipe</h3>
                  <p className="text-sm text-gray-500">Add a photo of a handwritten or printed recipe card. If the recipe spans several pages, add one photo per page — they&apos;ll be combined into a single recipe.</p>
                </div>

                {/* Hidden input used by the trailing "add the next page" slot */}
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) handleAddPage(f); e.target.value = ''; }}
                />

                {photoStep === 'loading' ? (
                  <div className="relative border-2 border-dashed border-gray-200 bg-gray-50 rounded-2xl">
                    <div className="flex flex-col items-center justify-center py-16 gap-4">
                      <div className="relative">
                        <div className="w-16 h-16 rounded-full border-4 border-[#CC5500]/20 border-t-[#CC5500] animate-spin" />
                        <Camera className="w-6 h-6 text-[#CC5500] absolute inset-0 m-auto" />
                      </div>
                      <div className="text-center">
                        <p className="text-sm font-medium text-gray-700">
                          Analysing {photoPages.length > 1 ? `${photoPages.length} pages` : 'your recipe'}...
                        </p>
                        <p className="text-xs text-gray-400 mt-1">Gemini is reading the text</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {/* Already-added pages */}
                    {photoPages.map((page, idx) => (
                      <div key={page.previewUrl} className="relative flex gap-3 items-center border border-[#8A9A5B]/40 bg-[#8A9A5B]/5 rounded-2xl p-3">
                        <span className="absolute -top-2 left-3 px-2 py-0.5 rounded-full bg-[#8A9A5B] text-white text-[11px] font-medium shadow-sm">
                          Page {idx + 1}
                        </span>
                        <img
                          src={page.previewUrl}
                          alt={`Recipe page ${idx + 1}`}
                          className="w-20 h-20 object-cover rounded-xl border border-[#8A9A5B]/30 shrink-0"
                        />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-gray-700 truncate">{page.file.name}</p>
                          <p className="text-xs text-gray-400 mt-0.5">Page {idx + 1}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemovePage(idx)}
                          className="text-gray-300 hover:text-red-500 transition-colors p-1.5 rounded-lg hover:bg-white/60 shrink-0"
                          aria-label={`Remove page ${idx + 1}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}

                    {/* Trailing slot — the next page to add. Always labelled with the
                        next page number, and only appears once the previous pages exist. */}
                    <div
                      onClick={() => photoInputRef.current?.click()}
                      onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={handlePhotoDrop}
                      className={`relative border-2 border-dashed rounded-2xl transition-all cursor-pointer ${
                        isDragging
                          ? 'border-[#CC5500] bg-[#CC5500]/5 scale-[1.01]'
                          : 'border-gray-200 bg-white hover:border-[#CC5500]/50 hover:bg-[#CC5500]/3'
                      }`}
                    >
                      <span className="absolute -top-2 left-3 px-2 py-0.5 rounded-full bg-gray-200 text-gray-600 text-[11px] font-medium">
                        Page {photoPages.length + 1}
                      </span>
                      <div className={`flex flex-col items-center justify-center gap-3 ${photoPages.length === 0 ? 'py-14' : 'py-8'}`}>
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center transition-colors ${
                          isDragging ? 'bg-[#CC5500]/20' : 'bg-gray-100'
                        }`}>
                          {photoPages.length === 0
                            ? <Upload className={`w-5 h-5 transition-colors ${isDragging ? 'text-[#CC5500]' : 'text-gray-400'}`} />
                            : <Plus className={`w-5 h-5 transition-colors ${isDragging ? 'text-[#CC5500]' : 'text-gray-400'}`} />}
                        </div>
                        <div className="text-center">
                          <p className="text-sm font-medium text-gray-700">
                            {isDragging
                              ? 'Drop it here!'
                              : photoPages.length === 0
                              ? 'Drop the first page here'
                              : `Add page ${photoPages.length + 1} (optional)`}
                          </p>
                          <p className="text-xs text-gray-400 mt-0.5">or click to browse from your device</p>
                        </div>
                        {photoPages.length === 0 && <p className="text-xs text-gray-300">JPG, PNG, HEIC, WEBP</p>}
                      </div>
                    </div>
                  </div>
                )}

                {photoStep === 'error' && (
                  <div className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{photoError}</span>
                  </div>
                )}

                <button
                  onClick={handlePhotoScan}
                  disabled={photoPages.length === 0 || photoStep === 'loading'}
                  className="w-full py-3 bg-[#CC5500] hover:bg-[#aa4700] text-white font-medium rounded-xl shadow-md shadow-[#CC5500]/20 transition-all active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {photoStep === 'loading' ? (
                    <><Loader2 className="w-4 h-4 animate-spin" /> Scanning...</>
                  ) : (
                    <><Camera className="w-4 h-4" /> {photoPages.length > 1 ? `Extract Recipe (${photoPages.length} pages)` : 'Extract Recipe'}</>
                  )}
                </button>
              </section>
            )}

            {/* ── Photo extracted banner (once editing) ── */}
            {view === 'form' && tabMode === 'photo' && photoStep === 'editing' && (
              <div className="flex items-center gap-3 bg-[#8A9A5B]/10 border border-[#8A9A5B]/25 rounded-xl px-4 py-3">
                <Camera className="w-4 h-4 text-[#8A9A5B] shrink-0" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-[#8A9A5B]">
                    Extracted from {photoPages.length > 1 ? `${photoPages.length} pages` : 'photo'}
                  </p>
                  <p className="text-xs text-gray-500 truncate">{photoPages.map((p) => p.file.name).join(', ')}</p>
                </div>
                <button
                  onClick={() => { setPhotoStep('upload'); setPhotoPages((prev) => { prev.forEach((p) => URL.revokeObjectURL(p.previewUrl)); return []; }); }}
                  className="text-xs text-gray-400 hover:text-gray-600 whitespace-nowrap ml-2"
                >
                  Change
                </button>
              </div>
            )}

            {/* ── Recipe Form (always shown in manual mode; shown after scrape in url mode) ── */}
            {view === 'form' && isEditingPhase && (
              <>
                {/* Story / About */}
                <section className="space-y-4">
                  <div className="space-y-1">
                    <input
                      ref={titleInputRef}
                      type="text"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="Recipe Title"
                      aria-invalid={showTitleInvalid || undefined}
                      aria-describedby={showTitleInvalid ? 'recipe-title-error' : undefined}
                      className={`w-full text-3xl font-serif bg-transparent border-0 border-b-2 focus:ring-0 px-0 py-2 placeholder-gray-300 transition-colors outline-none ${
                        showTitleInvalid
                          ? 'border-red-500 focus:border-red-500'
                          : 'border-transparent hover:border-gray-200 focus:border-[#8A9A5B]'
                      }`}
                    />
                    {showTitleInvalid && (
                      <p id="recipe-title-error" className="text-xs text-red-600">
                        Every recipe needs a title before it can be saved.
                      </p>
                    )}
                  </div>
                  
                  <textarea 
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="A family story, a note, or a brief description..." 
                    className="w-full h-24 bg-white border border-gray-200 rounded-xl p-4 text-gray-700 outline-none focus:ring-2 focus:ring-[#8A9A5B]/50 focus:border-[#8A9A5B] resize-none shadow-sm"
                  />
                  
                  <div className="grid grid-cols-3 gap-4">
                    <div className="bg-white border border-gray-200 rounded-xl p-3 flex items-center space-x-3 shadow-sm">
                      <div className="bg-[#8A9A5B]/10 p-2 rounded-lg text-[#8A9A5B]">
                        <Users className="w-5 h-5" />
                      </div>
                      <div className="flex-1">
                        <label className="text-xs text-gray-400 font-medium uppercase tracking-wider block">Yield</label>
                        <input 
                          type="number" min="1"
                          value={yieldAmount}
                          onChange={(e) => setYieldAmount(e.target.value ? Number(e.target.value) : '')}
                          className="w-full text-sm font-medium bg-transparent outline-none" placeholder="e.g. 4" />
                      </div>
                    </div>
                    <div className="bg-white border border-gray-200 rounded-xl p-3 flex items-center space-x-3 shadow-sm">
                      <div className="bg-yellow-500/10 p-2 rounded-lg text-yellow-600">
                        <Clock className="w-5 h-5" />
                      </div>
                      <div className="flex-1">
                        <label className="text-xs text-gray-400 font-medium uppercase tracking-wider block">Prep</label>
                        <div className="flex items-baseline space-x-1">
                          <input 
                            type="number" min="1"
                            value={prepTime}
                            onChange={(e) => setPrepTime(e.target.value ? Number(e.target.value) : '')}
                            className="w-full text-sm font-medium bg-transparent outline-none" placeholder="0" />
                          <span className="text-xs text-gray-400 font-medium">m</span>
                        </div>
                      </div>
                    </div>
                    <div className="bg-white border border-gray-200 rounded-xl p-3 flex items-center space-x-3 shadow-sm">
                      <div className="bg-red-500/10 p-2 rounded-lg text-red-500">
                        <Clock className="w-5 h-5" />
                      </div>
                      <div className="flex-1">
                        <label className="text-xs text-gray-400 font-medium uppercase tracking-wider block">Cook</label>
                        <div className="flex items-baseline space-x-1">
                          <input 
                            type="number" min="1"
                            value={cookTime}
                            onChange={(e) => setCookTime(e.target.value ? Number(e.target.value) : '')}
                            className="w-full text-sm font-medium bg-transparent outline-none" placeholder="0" />
                          <span className="text-xs text-gray-400 font-medium">m</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Tags */}
                <TagInput value={tags} onChange={setTags} />

                {/* Ingredients */}
                <section className="space-y-4">
                  <h3 className="text-lg font-serif font-medium text-gray-800 flex items-center">
                    <BookOpen className="w-4 h-4 mr-2 text-[#8A9A5B]" /> Ingredients
                  </h3>
                  
                  {ingredients.length > 0 && (
                    <ul className="space-y-2 mb-4">
                      {ingredients.map((ing, idx) => (
                        <li key={idx} className="flex items-center justify-between bg-white border border-gray-100 p-3 rounded-xl shadow-sm group">
                          {editingIngredientIdx === idx ? (
                            <div className="flex items-center gap-2 w-full">
                              <input
                                type="text"
                                autoFocus
                                value={editingIngredientInput}
                                onChange={(e) => setEditingIngredientInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') { e.preventDefault(); saveEditIngredient(); }
                                  if (e.key === 'Escape') { e.preventDefault(); cancelEditIngredient(); }
                                }}
                                aria-label={`Edit ingredient ${idx + 1}`}
                                className="flex-1 min-w-0 bg-white border border-gray-200 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-[#8A9A5B]/50 focus:border-[#8A9A5B] outline-none"
                              />
                              <button
                                onClick={saveEditIngredient}
                                disabled={!editingIngredientInput.trim()}
                                aria-label="Save ingredient"
                                className="text-[#8A9A5B] hover:bg-[#8A9A5B]/10 p-1.5 rounded-md transition-colors disabled:opacity-40"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                onClick={cancelEditIngredient}
                                aria-label="Cancel editing ingredient"
                                className="text-gray-400 hover:text-gray-600 hover:bg-gray-100 p-1.5 rounded-md transition-colors"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => startEditIngredient(idx)}
                                aria-label={`Edit ingredient ${idx + 1}`}
                                className="flex items-center space-x-3 text-left min-w-0 flex-1 cursor-text"
                              >
                                <div className="w-2 h-2 shrink-0 rounded-full bg-[#8A9A5B]/40" />
                                <div>
                                   <span className="font-semibold text-gray-700">
                                     {ing.qty > 0 ? ing.qty : ''} {ing.unit}
                                   </span>{' '}
                                   <span className="text-gray-600">{ing.item}</span>
                                   {ing.note && <span className="text-gray-400 ml-1 italic text-sm">, {ing.note}</span>}
                                </div>
                              </button>
                              <div className="flex items-center gap-1 shrink-0 opacity-40 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  onClick={() => startEditIngredient(idx)}
                                  aria-label={`Edit ingredient ${idx + 1}`}
                                  className="text-gray-300 hover:text-[#8A9A5B] p-1 rounded-md transition-colors"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => removeIngredient(idx)}
                                  aria-label={`Remove ingredient ${idx + 1}`}
                                  className="text-gray-300 hover:text-red-500 p-1 rounded-md transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="flex items-end space-x-2">
                    <div className="flex-1">
                      <input 
                        type="text" 
                        value={ingredientInput}
                        onChange={(e) => setIngredientInput(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && addIngredient()}
                        placeholder="e.g., 1 1/2 cups flour, sifted" 
                        className="w-full bg-white border border-gray-200 rounded-xl px-4 py-3 text-sm focus:ring-2 focus:ring-[#8A9A5B]/50 focus:border-[#8A9A5B] shadow-sm outline-none"
                      />
                      <p className="text-xs text-gray-400 mt-1.5 ml-2">Type amount, item, and notes (optional)</p>
                    </div>
                    <button 
                      onClick={addIngredient}
                      className="mb-6 bg-gray-100 hover:bg-gray-200 text-gray-700 p-3 rounded-xl transition-colors shadow-sm"
                    >
                      <Plus className="w-5 h-5" />
                    </button>
                  </div>
                </section>

                {/* Instructions */}
                <section className="space-y-4">
                  <h3 className="text-lg font-serif font-medium text-gray-800 flex items-center">
                    <BookOpen className="w-4 h-4 mr-2 text-[#CC5500]" /> Steps
                  </h3>

                  {instructions.length > 0 && (
                    <ul className="space-y-3 mb-4">
                      {instructions.map((step, idx) => (
                        <li key={idx} className="flex gap-4 bg-white border border-gray-100 p-4 rounded-xl shadow-sm group">
                          <div className="w-8 h-8 shrink-0 bg-[#CC5500]/10 text-[#CC5500] font-semibold rounded-full flex items-center justify-center text-sm">
                            {idx + 1}
                          </div>
                          {editingStepIdx === idx && editingStep ? (
                            <div className="flex-1 min-w-0 flex flex-col gap-2">
                              <textarea
                                autoFocus
                                value={editingStep.text}
                                onChange={(e) => setEditingStep({ ...editingStep, text: e.target.value })}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEditStep(); }
                                  if (e.key === 'Escape') { e.preventDefault(); cancelEditStep(); }
                                }}
                                aria-label={`Edit step ${idx + 1}`}
                                className="w-full min-h-[4.5rem] bg-white border border-gray-200 rounded-lg p-3 text-sm focus:ring-2 focus:ring-[#8A9A5B]/50 focus:border-[#8A9A5B] outline-none resize-none"
                              />
                              {editingStep.imagePreviewUrl && (
                                <div className="relative inline-block w-fit">
                                  <img src={editingStep.imagePreviewUrl} alt={`Step ${idx + 1}`} className="max-h-32 w-auto rounded-md border border-gray-200 object-cover" />
                                  <button
                                    type="button"
                                    onClick={() => setEditStepImage(null)}
                                    aria-label="Remove step photo"
                                    className="absolute -top-1.5 -right-1.5 bg-red-500 text-white rounded-full p-0.5 shadow-sm hover:bg-red-600"
                                  >
                                    <X className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              )}
                              <div className="flex items-center justify-between gap-3">
                                <button
                                  type="button"
                                  onClick={() => editStepFileInputRef.current?.click()}
                                  className="text-gray-400 hover:text-[#8A9A5B] transition flex items-center gap-1.5 text-sm font-medium hover:bg-gray-50 px-2 py-1 rounded-md"
                                >
                                  <ImageIcon className="w-4 h-4" /> {editingStep.imagePreviewUrl ? 'Change Photo' : 'Add Photo'}
                                </button>
                                <div className="flex items-center gap-2">
                                  <button
                                    onClick={cancelEditStep}
                                    className="px-3 py-1.5 text-sm font-medium text-gray-500 hover:bg-gray-100 rounded-lg transition-colors"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    onClick={saveEditStep}
                                    disabled={!editingStep.text.trim() && !editingStep.image && !editingStep.image_path}
                                    className="px-3 py-1.5 text-sm font-medium text-white bg-[#8A9A5B] hover:bg-[#78864f] rounded-lg transition-colors disabled:opacity-40"
                                  >
                                    Save
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => startEditStep(idx)}
                                aria-label={`Edit step ${idx + 1}`}
                                className="flex-1 min-w-0 text-left cursor-text"
                              >
                                <p className="text-gray-700 text-sm leading-relaxed mt-1 whitespace-pre-wrap">
                                  {step.text}
                                </p>
                                {step.imagePreviewUrl && (
                                  <img src={step.imagePreviewUrl} alt={`Step ${idx + 1}`} className="mt-2 max-h-40 w-auto rounded-md border border-gray-200 object-cover" />
                                )}
                              </button>
                              <div className="flex items-center gap-1 shrink-0 self-start opacity-40 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                <button
                                  onClick={() => startEditStep(idx)}
                                  aria-label={`Edit step ${idx + 1}`}
                                  className="text-gray-300 hover:text-[#CC5500] p-1 rounded-md transition-colors"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => removeInstruction(idx)}
                                  aria-label={`Remove step ${idx + 1}`}
                                  className="text-gray-300 hover:text-red-500 p-1 rounded-md transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}

                  {/* One picker serves the row editor -- only one step is open at a time. */}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    ref={editStepFileInputRef}
                    onChange={(e) => {
                      setEditStepImage(e.target.files?.[0] || null);
                      // Let the same file be picked again after a remove.
                      e.target.value = '';
                    }}
                  />

                  <div className="flex items-start space-x-2">
                    <div className="flex-1 flex flex-col gap-2">
                      <textarea 
                        value={instructionInput}
                        onChange={(e) => setInstructionInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            addInstruction();
                          }
                        }}
                        placeholder="Enter the next step of the recipe..." 
                        className="w-full min-h-[5rem] bg-white border border-gray-200 rounded-xl p-4 text-sm focus:ring-2 focus:ring-[#8A9A5B]/50 focus:border-[#8A9A5B] shadow-sm outline-none resize-none"
                      />
                      <div className="flex items-center justify-between ml-2">
                        <div className="flex items-center gap-3">
                          <input 
                            type="file" 
                            accept="image/*" 
                            className="hidden" 
                            ref={fileInputRef}
                            onChange={(e) => setInstructionImage(e.target.files?.[0] || null)}
                          />
                          <button 
                            type="button" 
                            onClick={() => fileInputRef.current?.click()}
                            className="text-gray-400 hover:text-[#8A9A5B] transition flex items-center gap-1.5 text-sm font-medium hover:bg-gray-50 px-2 py-1 rounded-md"
                          >
                            <ImageIcon className="w-4 h-4" /> {instructionImage ? 'Change Photo' : 'Add Photo'}
                          </button>
                          
                          {instructionImage && (
                            <div className="relative inline-block">
                              <img src={URL.createObjectURL(instructionImage)} className="h-8 w-8 object-cover rounded shadow-sm border border-gray-200" alt="Preview"/>
                              <button 
                                type="button" 
                                onClick={() => setInstructionImage(null)}
                                className="absolute -top-1.5 -right-1.5 bg-red-500 text-white rounded-full p-0.5 shadow-sm hover:bg-red-600"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          )}
                        </div>
                        <p className="text-xs text-gray-400">Press Enter to add step</p>
                      </div>
                    </div>
                    <button 
                      onClick={addInstruction}
                      className="bg-gray-100 hover:bg-gray-200 text-gray-700 p-3 rounded-xl transition-colors shadow-sm self-stretch flex items-center justify-center"
                    >
                      <Plus className="w-5 h-5" />
                    </button>
                  </div>
                </section>
              </>
            )}
          </div>

          {/* Footer Actions */}
          {view === 'form' && isEditingPhase && (
            <div className="sticky bottom-0 bg-[#FDFBF7]/95 backdrop-blur-md px-6 py-4 border-t border-gray-200/60 space-y-3">
              {/* Why the last publish attempt failed. Lives in the sticky footer
                  so it is on screen wherever the form is scrolled. */}
              {publishFailureIsCurrent && (
                <div
                  role="alert"
                  aria-live="assertive"
                  className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p>{publishError}</p>
                    {draftId && (
                      <p className="text-xs text-red-600/80 mt-1">
                        Your draft is still saved — nothing was lost.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Autosave status. Only shown once there's something to lose. */}
              {(hasDraftContent || draftId) && (
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="flex items-center gap-1.5 text-gray-400 min-w-0">
                    {draftStatus === 'saving' && (<><Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> Saving draft...</>)}
                    {draftStatus === 'saved' && (<><Check className="w-3.5 h-3.5 text-[#8A9A5B] shrink-0" /> Draft saved</>)}
                    {draftStatus === 'error' && (<><AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" /> <span className="text-red-500 truncate">Couldn&apos;t save the draft</span></>)}
                    {draftStatus === 'idle' && (<><FileText className="w-3.5 h-3.5 shrink-0" /> Saves itself as you type</>)}
                  </span>
                  {draftId && (
                    <button
                      onClick={discardDraft}
                      className="text-gray-400 hover:text-red-500 font-medium whitespace-nowrap transition-colors"
                    >
                      Discard draft
                    </button>
                  )}
                </div>
              )}

              <div className="flex space-x-3">
              <button
                onClick={handleClose}
                className="flex-1 px-6 py-3 border border-gray-200 text-gray-600 font-medium rounded-xl hover:bg-gray-50 transition-colors"
              >
                Close
              </button>
              <button 
                onClick={handleSave}
                disabled={mutation.isPending || isUploading}
                className="flex-1 px-6 py-3 bg-[#CC5500] hover:bg-[#aa4700] text-white font-medium rounded-xl shadow-lg shadow-[#CC5500]/20 transition-all active:scale-[0.98] disabled:opacity-70 flex justify-center items-center"
              >
                {mutation.isPending || isUploading ? 'Saving...' : 'Add Recipe'}
              </button>
              </div>
            </div>
          )}

        </div>
      </div>
    </>
  );
}
