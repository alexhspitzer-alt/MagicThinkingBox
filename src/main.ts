import { installLaborer } from './laborer';
import { runSceneInquiry, type SceneEvent } from './scene-inquiry';
import { findRecipe, parseVerdict } from './recipe-search';
import type { Job } from './queue-client';
import './style.css';
import { detectDevice } from './device';
import { Inference } from './inference';
import { ImageInference } from './image-inference';
import { imageCacheInfo } from './image-cache';
import { readImages, saveImage, clearImages, type SavedImage } from './image-history';
import { cacheApp, modelCacheInfo, readChat, saveChat, clearChat, storageInfo, type Message } from './persistence';
import { UI, element } from './ui';
import { textModel } from './text-model';
import { MODELS, MODEL_ID, CONTEXT_SIZE, MAX_OUTPUT_TOKENS, getModel, type Mode } from './model';

const ui = new UI();
let laborerLocked = false;
let supported = false, loaded = false, busy = false, appCached = false, modelCached = false;
let mode: Mode = 'text', selected = MODEL_ID, selectionVersion = 0, stopped = false;
let messages: Message[] = [], images: SavedImage[] = [];
const remembered: Record<Mode, string> = { text: MODEL_ID, image: 'sd-turbo' };
try {
  const saved = JSON.parse(localStorage.getItem('magic-thinking.selection.v1') || 'null');
  if (saved) {
    for (const candidate of ['text', 'image'] as const) {
      if (MODELS.some(model => model.mode === candidate && model.id === saved[candidate])) remembered[candidate] = saved[candidate];
    }
    if (saved.mode === 'image') mode = 'image';
  }
  selected = remembered[mode]; messages = readChat();
} catch (error) { ui.error(error); }
const inference = new Inference(error => { loaded = false; ui.error(error); controls(); });
const imageInference = new ImageInference();
function controls(generating = false) {
  ui.controls(loaded, busy || laborerLocked, supported, generating);
  const recipeStart = element<HTMLButtonElement>('recipe-start');
  recipeStart.disabled = !loaded || mode !== 'text' || busy || laborerLocked;
  element<HTMLButtonElement>('scene-start').disabled = recipeStart.disabled;
  if (!busy && !element('recipe-trace').hasChildNodes()) {
    element('recipe-status').textContent = recipeStart.disabled ? 'Load a text model to start.' : '';
  }
}
function offlineReadiness() {
  element('offline-status').textContent = appCached && modelCached
    ? 'Offline ready. You can disconnect, generate, and reload this page with the selected model from this browser.'
    : 'Load the selected model while online. Each model downloads separately; wait for both app and model caches before disconnecting.';
}
async function refreshStorage(requestPersistence = false) {
  const id = selected, version = selectionVersion;
  try {
    const info = await storageInfo(requestPersistence);
    element('persistence').textContent = info.persisted ? 'Storage: persistent' : 'Storage: best effort (browser may evict)';
    element('disk').textContent = info.usage === undefined ? 'Storage size unavailable' : `Origin storage: ${(info.usage / 1048576).toFixed(0)} MiB${info.quota ? ` / ${(info.quota / 1073741824).toFixed(1)} GiB quota` : ''}`;
    const cache = getModel(id).mode === 'text' ? await modelCacheInfo(id) : await imageCacheInfo(id);
    if (version !== selectionVersion) return;
    modelCached = cache.complete;
    element('model-cache').textContent = cache.complete ? 'Model cache: complete' : 'Model cache: incomplete';
    if (cache.bytes) element('size').textContent = `${getModel(id).size.replace(/ · ~[^·]+ weights$/, '')} · ${(cache.bytes / 1048576).toFixed(0)} MiB cached`;
    offlineReadiness();
  } catch (error) {
    if (version !== selectionVersion) return;
    modelCached = false;
    element('model-cache').textContent = 'Model cache: could not verify';
    ui.error(error); offlineReadiness();
  }
}
async function renderHistory() {
  if (mode === 'text') { ui.render(messages); return; }
  const version = selectionVersion;
  try { images = await readImages(); if (version === selectionVersion) ui.renderImages(images); }
  catch (error) { ui.error(new Error(`Image history could not be read: ${String(error)}`)); }
}
function updateSelection() {
  selectionVersion++;
  const model = getModel(selected);
  element<HTMLSelectElement>('mode-select').value = mode;
  const picker = element<HTMLSelectElement>('model-select');
  const options = MODELS.filter(option => option.mode === mode);
  const standard = options.filter(option => !option.lowMemory).map(option => new Option(option.name, option.id));
  const lowMemory = document.createElement('optgroup');
  lowMemory.label = 'Low memory';
  lowMemory.append(...options.filter(option => option.lowMemory).map(option => new Option(option.name, option.id)));
  picker.replaceChildren(...standard, lowMemory);
  picker.value = selected;
  element('model').textContent = model.name;
  element('size').textContent = model.size;
  element('context').textContent = model.context;
  element('model-description').textContent = model.description;
  element('terminal-title').textContent = mode === 'text' ? 'CONVERSATION / LOCAL' : 'IMAGE GALLERY / LOCAL';
  element('clear').textContent = mode === 'text' ? 'New chat' : 'Clear gallery';
  element('send').textContent = mode === 'text' ? 'Send ↗' : 'Draw ↗';
  element<HTMLTextAreaElement>('prompt').placeholder = mode === 'text' ? 'Talk to the box…' : 'Describe the image you want to draw…';
  element<HTMLTextAreaElement>('prompt').value = '';
  element('load').textContent = 'Load model'; element('speed').textContent = '—'; ui.elapsed(0);
  modelCached = false; element('model-cache').textContent = 'Model cache: checking…'; offlineReadiness();
  void renderHistory(); controls(); void refreshStorage();
}
function select(nextMode: Mode, id: string) {
  if (busy || laborerLocked) return;
  inference.unload(); imageInference.unload(); loaded = false;
  mode = nextMode; selected = id; remembered[mode] = id;
  ui.clearError(); updateSelection();
  try { localStorage.setItem('magic-thinking.selection.v1', JSON.stringify({ mode, ...remembered })); } catch (error) { ui.error(error); }
  ui.status(supported ? 'Model selected. Load it to begin; cached models can load offline.' : 'This device cannot run WebGPU models.');
}
element<HTMLSelectElement>('mode-select').addEventListener('change', event => {
  const next = (event.target as HTMLSelectElement).value as Mode; select(next, remembered[next]);
});
element<HTMLSelectElement>('model-select').addEventListener('change', event => select(mode, (event.target as HTMLSelectElement).value));
updateSelection(); ui.network();
window.addEventListener('online', () => ui.network()); window.addEventListener('offline', () => ui.network());
void cacheApp().then(() => {
  appCached = !import.meta.env.DEV;
  element('app-cache').textContent = appCached ? 'App cache: complete' : 'App cache: disabled in development';
  offlineReadiness();
}).catch(error => { element('app-cache').textContent = 'App cache: failed'; ui.error(error); });
void detectDevice().then(device => {
  supported = true; element('gpu').textContent = device;
  ui.status('Ready to load a model. All generation runs on this device.'); controls();
}).catch(error => { element('gpu').textContent = 'WebGPU unavailable'; ui.status('This device cannot run WebGPU models.'); ui.error(error); controls(); });

element('load').addEventListener('click', async () => {
  if (busy || laborerLocked) return;
  busy = true; ui.clearError(); controls();
  const progress = element<HTMLProgressElement>('progress'); progress.hidden = false; progress.removeAttribute('value');
  try {
    await refreshStorage(true);
    if (mode === 'text') {
      if (getModel(selected).requiresF16) {
        const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter?.features.has('shader-f16')) throw new Error('This model requires GPU float16 support. Select a standard text model on this device.');
      }
      const allocation = textModel(selected).vram_required_MB;
      ui.status(`Loading ${getModel(selected).name}. Estimated GPU allocation: ~${allocation?.toFixed(0)} MB.`);
      await inference.load(selected, report => { ui.status(report.text); progress.value = report.progress; });
    } else {
      await imageInference.load(selected, report => {
        ui.status(report.text);
        if (report.progress === undefined) progress.removeAttribute('value'); else progress.value = report.progress;
      });
    }
    loaded = true; element('load').textContent = 'Model loaded';
    ui.status(getModel(selected).stagedLoading ? 'Ready. Image weights cached; each drawing loads one network at a time locally.' : 'Ready. All inference runs locally.');
    await refreshStorage();
  } catch (error) {
    loaded = false; inference.unload(); imageInference.unload();
    ui.error(error); ui.status('Model loading failed. Check free memory and storage, then retry or select another model.');
  } finally { busy = false; progress.hidden = true; controls(); }
});

element<HTMLFormElement>('chat').addEventListener('submit', async event => {
  event.preventDefault();
  const prompt = element<HTMLTextAreaElement>('prompt'); const text = prompt.value.trim();
  if (!text || busy || laborerLocked || !loaded) return;
  ui.clearError(); stopped = false;
  busy = true; controls(true); ui.status('Generating locally… Slow generations can run as long as they need.');
  element('speed').textContent = 'Measuring…'; prompt.value = '';
  const start = performance.now(), elapsed = () => ui.elapsed((performance.now() - start) / 1000);
  elapsed(); const timer = window.setInterval(elapsed, 250);
  let answer: Message | undefined;
  try {
    if (mode === 'image') {
      const result = await imageInference.generate(text, report => {
        ui.status(report.text);
        if (report.tokensPerSecond !== undefined) element('speed').textContent = `${report.tokensPerSecond.toFixed(2)} image tokens/s · ${report.tokens} tokens`;
      });
      const image: SavedImage = { id: crypto.randomUUID(), prompt: text, model: getModel(selected).name, blob: result.blob, seconds: result.seconds, created: Date.now() };
      images.push(image); ui.renderImages(images);
      element('speed').textContent = `${(60 / Math.max(result.seconds, .001)).toFixed(2)} images/min · ${result.seconds.toFixed(1)} s/image`;
      try { await saveImage(image); ui.status('Ready. Image saved on this device.'); }
      catch (error) { ui.error(new Error(`Image generated, but could not be saved: ${String(error)}. Download the PNG before closing this page.`)); ui.status('Image generated. Download it to keep a copy.'); }
    } else {
      const user: Message = { role: 'user', content: text };
      answer = { role: 'assistant', content: '' }; const input = [...messages, user];
      messages.push(user, answer); persist(); ui.render(messages);
      let checkpoint = performance.now();
      const reason = await inference.generate(input, delta => {
        answer!.content += delta; ui.append(delta);
        if (performance.now() - checkpoint > 1000) { persist(); checkpoint = performance.now(); }
      }, usage => { element('speed').textContent = `${usage.extra.decode_tokens_per_s.toFixed(2)} tokens/s · ${usage.completion_tokens} tokens`; });
      const model = getModel(selected);
      ui.status(reason === 'length' ? `Reached the response or context limit (${(model.maxOutputTokens ?? MAX_OUTPUT_TOKENS).toLocaleString()} output / ${(model.contextTokens ?? CONTEXT_SIZE).toLocaleString()} total tokens). Continue or start a new chat as needed.` : 'Ready.');
    }
  } catch (error) {
    if (stopped && mode === 'image') ui.status('Drawing stopped. Reload the cached model to draw again.');
    else { ui.error(error); ui.status('Generation failed. Reload the model or choose a smaller model if memory is limited.'); }
    loaded = false; element('load').textContent = 'Reload model'; inference.unload(); imageInference.unload();
  } finally {
    window.clearInterval(timer); elapsed();
    if (answer) {
      if (!answer.content) { answer.content = '[No response — generation was interrupted.]'; ui.render(messages); }
      persist();
    }
    busy = false; controls(); prompt.focus();
    if (element('speed').textContent === 'Measuring…') element('speed').textContent = 'Unavailable for this generation';
    void refreshStorage();
  }
});
function persist() { try { saveChat(messages); } catch (error) { ui.error(new Error(`Conversation could not be saved: ${String(error)}`)); } }
element('prompt').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); element<HTMLFormElement>('chat').requestSubmit(); }
});
element('stop').addEventListener('click', () => {
  stopped = true;
  if (mode === 'image') { loaded = false; imageInference.unload(); }
  else { ui.status('Stopping after the current inference step…'); void inference.stop().catch(error => ui.error(error)); }
});
element('clear').addEventListener('click', async () => {
  if (busy || laborerLocked) return;
  busy = true; controls();
  try {
    if (mode === 'image') { await clearImages(); images = []; ui.renderImages(images); }
    else { clearChat(); messages = []; ui.render(messages); }
    ui.clearError(); ui.status(loaded ? 'Ready.' : 'Load the selected model to begin.');
  } catch (error) { ui.error(error); }
  finally { busy = false; controls(); }
});

async function generateJob(job: Pick<Job, 'id' | 'instructions' | 'input' | 'maxTokens'>, onText: (text: string) => void, temperatureOverride?: number, choices?: readonly string[]) {
  if (!loaded || mode !== 'text') throw new Error('Load a text model to process jobs.');
  const requestedTokens = Math.floor(job.maxTokens);
  if (!Number.isFinite(requestedTokens) || requestedTokens < 1 || requestedTokens > 2048) throw new Error('Max output tokens must be between 1 and 2048.');
  const model = getModel(selected);
  const tokens = Math.min(requestedTokens, model.maxOutputTokens ?? MAX_OUTPUT_TOKENS);
  const limit = model.contextTokens ?? CONTEXT_SIZE;
  const comicJob = job.id.startsWith('comic-');
  const temperatureTag = job.instructions.match(/^\[temperature=(0(?:\.\d+)?|1(?:\.\d+)?|2(?:\.0+)?)\]\s*/);
  const assignedTemperature = temperatureTag ? Number(temperatureTag[1]) : job.id.startsWith('neurobook-') ? 0.9 : comicJob ? 1.1 : 0.1;
  const temperature = temperatureOverride ?? assignedTemperature;
  const instructions = temperatureTag ? job.instructions.slice(temperatureTag[0].length).trim() : job.instructions.trim();
  const jobInput = comicJob ? job.input.trim().slice(0, 140) : job.input.trim();
  const choiceLiterals = choices?.map(choice => JSON.stringify(choice));
  const choiceInstruction = choiceLiterals ? `Return exactly one of these choices: ${choiceLiterals.join(', ')}.` : '';
  const input = [instructions, jobInput, choiceInstruction].filter(Boolean).join('\n\n');
  // Conservative byte bound; the runtime tokenizer remains authoritative.
  if (new TextEncoder().encode(input).length + tokens + 128 > limit) throw new Error('Job is too large for this model. Split the input into smaller rows.');
  const start = performance.now();
  const timer = window.setInterval(() => ui.elapsed((performance.now() - start) / 1000), 250);
  try {
    const finishReason = await inference.generate([{ role: 'user', content: input }], onText,
      usage => { element('speed').textContent = `${usage.extra.decode_tokens_per_s.toFixed(2)} tokens/s · ${usage.completion_tokens} tokens`; },
      {
        system: null, maxTokens: tokens, temperature,
        responseFormat: choiceLiterals ? { type: 'grammar', grammar: `root ::= ${choiceLiterals.join(' | ')}` } : undefined,
      });
    return { finishReason, model: selected };
  } finally { clearInterval(timer); ui.elapsed((performance.now() - start) / 1000); }
}

const laborer = installLaborer({
  available: () => supported && loaded && mode === 'text' && !busy,
  lock: value => { laborerLocked = value; controls(); },
  generate: generateJob,
});

element('scene-start').addEventListener('click', async () => {
  if (!loaded || mode !== 'text' || busy || laborerLocked) return;
  const status = element('scene-status');
  const trace = element('scene-trace');
  const connect = element<HTMLButtonElement>('queue-connect');
  busy = true;
  connect.disabled = true;
  controls();
  trace.replaceChildren();
  const runId = crypto.randomUUID();
  let step = 1;
  let record: ((event: SceneEvent) => Promise<unknown>) | undefined;
  try {
    status.textContent = 'Opening scene memory in Sheets…';
    const request = laborer.sceneSession();
    await runSceneInquiry({
      contextLimit: getModel(selected).contextTokens ?? CONTEXT_SIZE,
      recall: async () => {
        const reply = await request('sceneRecall');
        if (typeof reply.guidance !== 'string') throw new Error('Sheets did not return scene memory.');
        return reply.guidance;
      },
      record: record = async event => {
        const reply = await request('sceneRecord', { runId, step, model: selected, ...event });
        if (!reply.sceneMemory) throw new Error('Sheets did not acknowledge the scene step.');
        step++;
        const item = document.createElement('li');
        item.textContent = [event.phase, event.detail, event.result].filter(Boolean).join(' — ');
        trace.append(item);
        return reply.sceneMemory;
      },
      generate: async (instructions, input, maxTokens, choices) => {
        status.textContent = 'Thinking about the scene…';
        const limit = getModel(selected).contextTokens ?? CONTEXT_SIZE;
        const inputBytes = new TextEncoder().encode([instructions.trim(), input.trim()].filter(Boolean).join('\n\n')).length;
        const retryTokens = Math.max(maxTokens, Math.min(maxTokens * 2, limit - inputBytes - 128));
        for (const [tokens, temperature] of [[maxTokens, 0.1], [retryTokens, 0.4]]) {
          let output = '';
          const reply = await generateJob({ id: 'scene-inquiry', instructions, input, maxTokens: tokens }, delta => { output += delta; }, temperature, choices);
          if (output.trim() && reply.finishReason === 'stop') return output.trim();
          const failure = output.trim() ? 'incomplete output' : 'empty output';
          const detail = `${reply.model} returned ${failure} (finish reason: ${reply.finishReason ?? 'unknown'}).`;
          if (temperature === 0.4) throw new Error(detail);
          status.textContent = `${detail} Retrying…`;
        }
        throw new Error('Scene inquiry generation did not complete.');
      },
    });
    status.textContent = 'Scene inquiry complete. The trace and description are saved in Sheets.';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    status.textContent = message;
    await record?.({ phase: 'Error', detail: message.slice(0, 500) }).catch(() => {});
  } finally {
    busy = false;
    connect.disabled = false;
    controls();
  }
});

element('recipe-start').addEventListener('click', async () => {
  if (!loaded || mode !== 'text' || busy || laborerLocked) return;
  const input = element<HTMLInputElement>('recipe-query');
  const query = input.value.trim();
  const status = element('recipe-status');
  if (!query) { status.textContent = 'Enter a search query.'; return; }
  const trace = element('recipe-trace');
  trace.replaceChildren();
  busy = true;
  input.disabled = true;
  controls();
  try {
    await laborer.checkRecipeLog();
    const recipe = await findRecipe(query, async (ingredients, page) => {
      const id = crypto.randomUUID();
      status.textContent = 'Analyzing the full ingredient list…';
      let explanation = '';
      const analysis = await generateJob({
        id: 'recipe-analysis',
        instructions: 'Read the entire ingredient list. Identify any peanuts, tree nuts, or ingredients that explicitly contain either, including optional ingredients. Explain what you found in your own words.',
        input: ingredients,
        maxTokens: 256,
      }, text => { explanation += text; });
      const saved = await laborer.recipeLog('recipeSave', {
        id, ...page, query, ingredients, explanation, model: analysis.model,
      });
      if (typeof saved.explanation !== 'string') throw new Error('Sheets did not return the saved explanation.');

      status.textContent = 'Interpreting the explanation read back from Sheets…';
      let reply = '';
      const interpretation = await generateJob({
        id: 'recipe-verdict',
        instructions: 'Does this explanation say the recipe contains peanuts or tree nuts? Reply YES if it says they are present, NO if it says neither is present, or UNCERTAIN if it is ambiguous.',
        input: saved.explanation,
        maxTokens: 24,
      }, text => { reply += text; });
      const analysisComplete = analysis.finishReason === 'stop' && Boolean(saved.explanation.trim());
      let verdict = analysisComplete && interpretation.finishReason === 'stop' ? parseVerdict(reply) : 'UNCERTAIN';
      if (verdict === 'UNCERTAIN') {
        status.textContent = 'Retrying the verdict at temperature 0.5…';
        let retryReply = '';
        const retry = await generateJob({
          id: 'recipe-verdict-retry',
          instructions: '[temperature=0.5] Does this explanation say the recipe contains peanuts or tree nuts, including optional ingredients? Reply with exactly one word: YES or NO.',
          input: saved.explanation,
          maxTokens: 24,
        }, text => { retryReply += text; });
        verdict = analysisComplete && retry.finishReason === 'stop' ? parseVerdict(retryReply) : 'UNCERTAIN';
        reply = `First reply: ${reply}\n\nRetry at temperature 0.5: ${retryReply}`;
      }
      const result = await laborer.recipeLog('recipeFinish', { id, verdict, reply });
      if (!result.ok) throw new Error('Sheets did not acknowledge the saved verdict.');
      return verdict;
    }, (message, page) => {
      const row = document.createElement('li');
      row.textContent = message;
      if (page) {
        const link = document.createElement('a');
        link.textContent = page.title;
        link.href = page.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        row.append(' · ', link);
      }
      trace.append(row);
      status.textContent = message;
    });
    status.textContent = recipe ? 'Stopped at the first NO. Ingredients are shown below.' : 'Search ended without a NO.';
    if (recipe) {
      const result = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = 'Ingredients';
      const list = document.createElement('ul');
      for (const ingredient of recipe.ingredients.split('\n')) {
        const line = document.createElement('li');
        line.textContent = ingredient;
        list.append(line);
      }
      result.append(label, list);
      trace.append(result);
    }
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    busy = false;
    input.disabled = false;
    controls();
  }
});
