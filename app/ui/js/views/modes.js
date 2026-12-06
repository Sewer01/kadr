import { API, postJSON } from '../core/net.js';
import { $, $$, GB, ICON_AUD, ICON_IMG, ICON_VID, confirmBox, copyText, foldSlots, isImage, normItem, noteMsg, paintRange, sceneReconcile, sharedAudioCtx, toast, warn, warnSoon, watchSlots } from '../core/util.js';
import { REF_HINT, STUDIO_CAPS, studioCaps } from '../core/modes.js';
import { LIB, MEM, QUEUE, abuf, audioName, byId, memFile, memSave, openId, openItem, registerViews, setClipAudio, setUpJob, views } from '../core/state.js';
import { goTo, onNav } from '../core/tabs.js';
import { AudioRow, AudioTrimmer, VideoTrimmer, actx, onAnyCuts, trims, wavSlice, setActx } from '../ui/audio.js';
import { ASPECTS, QUALITY, QUALITY_ALL, loraForm, mountLoras, paramsCard, r32, resFor, seedForm, sizeForm, useSeed } from '../ui/params.js';
import { previewPanel } from '../ui/preview.js';
import { audioTokens, ownWords, scenarioResolvers, scenarioSheetResolvers, scenarioTagRow, scenarioWindow, sceneAudioPlan, stripSceneTags, studioTagSet } from '../ui/scenario.js';
import { fitAspect, fitSlot, repeatRefs, resetSlot, wireDrop, wireSlotSwap } from '../ui/slots.js';
import { AG, agAttachFile, agCarry, agCtx, agDraftOut, agGenerate, agGo, agMakeBtn, agPickTarget, agRefWarn, agScenesText, agStatus, agWords, agWordsFor, hGrip, hGripAfter, setChatAudio, showAudioBox, speechReady, WORDS_MAX, wordsCap, wordsIntoPrompt } from './agent.js';
import { transcribeWav } from '../ui/mic.js';
import { addToLib, closeViewer, openUpscale, openViewer, renderLib, setFav } from './library.js';
import { mdStart } from './models.js';
import { PR, presetsHave, presetsPaint } from './presets.js';
import { errSay, jobView } from './queue.js';
import { libToFile } from './workflows.js';

/* ---------- VIDEO view ---------- */
export const V = { aspect: '16:9', q: '720p', dur: 5, first: false, last: false, len: () => V.dur };
export const vPrev = previewPanel($('#vPreview'), V, {
  extraLabel: 'Режим',
  extra: () => V.first && V.last ? 'Кадр -> кадр' : V.first ? 'Изображение -> видео' : 'Текст -> видео',
  validate: () => !$('#vPrompt').value.trim() ? 'Напишите промпт' : '',
  passes: () => [V.accel === 'sla' ? 4 : 8],
  target: () => $('#dFirst img'),
  real: {
    url: '/api/generate/video',
    form: () => {
      const fd = new FormData();
      fd.append('prompt', $('#vPrompt').value.trim());
      fd.append('note', ownWords($('#vPrompt')));      // our own words from the scenario field
      sizeForm(V, fd); fd.append('aspect', V.aspect); fd.append('quality', V.q); fd.append('duration', V.dur);
      seedForm(V, fd);
      if ($('#dFirst')._file) fd.append('first', $('#dFirst')._file);
      fd.append('accel', V.accel === 'sla' ? 'sla' : '');
      const loop = $('#vLoop').checked && $('#dFirst')._file;
      if (loop) fd.append('loop', '1');
      else if ($('#dFirst')._file && $('#dLast')._file) fd.append('last', $('#dLast')._file);
      return fd;
    },
  },
  meta: () => ({ mode: 'video', prompt: $('#vPrompt').value.trim(), sub: $('#vLoop').checked && V.first ? 'Зацикленное видео' : V.first && V.last ? 'Кадр -> кадр' : V.first ? 'Изображение -> видео' : 'Текст -> видео' }),
  onDone: item => addToLib(item),
});
$('#vLoop').onchange = () => { $('#dLast').style.opacity = $('#vLoop').checked ? .4 : ''; vPrev(); };
export const vUpd = paramsCard($('#vParams'), V, { n: 3, duration: true, onChange: () => { vPrev(); vMode(); try { agCtx(); } catch (e) {} },
  extraRow: `<div class="row"><div class="row-l">Ускорение <span class="hint">для слабых видеокарт</span></div>
    <div class="seg v-accel" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><button type="button" data-ac="normal">Обычное<small>как раньше</small></button><button type="button" data-ac="sla">Быстрый черновик<small>в 1,3 раза быстрее, качество ниже</small></button></div>
    <div class="hint v-achint" hidden></div><div class="hint" style="margin-top:6px">«Быстрый черновик» нужен для проб: это скорость, а не увеличение размера. Для готового ролика выбирайте «Обычное».</div></div>` });
export function vAccUpd() { $$('.v-accel button').forEach(b => b.classList.toggle('on', (b.dataset.ac === 'sla') === (V.accel === 'sla'))); }
export async function vAccCheck() {
  const hint = $('.v-achint'); hint.hidden = true; hint.innerHTML = '';
  if (V.accel !== 'sla') return;
  try {
    const st = await (await fetch('/api/status')).json();
    const m = (st.models || []).find(x => x.role === 'sla_lora');
    if (m && !m.have) {
      hint.hidden = false;
      hint.innerHTML = `Для быстрого режима нужен файл ускорения (${GB(m.size)}). <button class="btn mini pri" type="button" id="vAccDl">Скачать</button> <span class="hint" id="vAccProg"></span>`;
      $('#vAccDl').onclick = () => { mdStart(['sla_lora']); };
    }
  } catch {}
}
$('#vParams').addEventListener('click', e => {
  const b = e.target.closest('.v-accel button'); if (!b) return;
  V.accel = b.dataset.ac; vAccUpd(); vAccCheck(); vPrev();
});
vAccUpd(); vAccCheck();
export function vMode() {
  $('#vMode').textContent = 'Режим: ' + (V.first && V.last ? 'видео между двумя кадрами' : V.first ? 'изображение -> видео' : 'видео по тексту');
  $('#dLast').classList.toggle('disabled', !V.first);
  $('#lastHint').textContent = V.first ? 'необязательно' : 'сначала загрузите первый';
  /* Ряд тегов окна «Сценарий»: плашки только для загруженных кадров. Кадров нет -
     ряда нет вовсе, серых заготовок человек просил не показывать. */
  { const tk = $('.v-tokens');
    if (tk) {
      tk.innerHTML = [['Первый кадр', !!$('#dFirst')._file, 1], ['Последний кадр', !!$('#dLast')._file, 2]]
        .filter(p => p[1]).map(p => `<button class="token" type="button" data-pic="${p[2]}" title="&lt;Picture ${p[2]}&gt; - ${p[0]}: нажмите, чтобы вставить тег в текст сценария">&lt;Picture ${p[2]}&gt;</button>`).join('');
      const f = tk.closest('.ta-foot'); if (f) f.hidden = !tk.children.length;
    } }
}
{ const vw = $('#view-video');
  if (vw) vw.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.v-tokens button');
    if (!b) return;
    if (b.disabled) { toast('Кадр ещё не загружен'); return; }
    const ta = $('#vPrompt'), tag = `<Picture ${b.dataset.pic}> `;
    const p = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
    ta.value = ta.value.slice(0, p) + tag + ta.value.slice(ta.selectionEnd || p);
    ta.focus(); ta.selectionStart = ta.selectionEnd = p + tag.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }); }
export const lastDrop = wireDrop($('#dLast'), on => { V.last = on; vUpd(); });
// the first frame decides the composition, so the format always follows it
wireDrop($('#dFirst'), (on, img) => { V.first = on; if (!on) lastDrop.clear(); vUpd(); if (on) fitAspect(V, img, vUpd, true); });
$('#vPrompt').oninput = e => $('#vCount').textContent = e.target.value.length + ' символов';
// one click instead of picking the page apart by hand
$('#vClear').onclick = () => {
  const pics = ['#dFirst', '#dLast'].filter(s => $(s).classList.contains('filled')), txt = $('#vPrompt').value.trim();
  if (!pics.length && !txt) { toast('Здесь и так пусто'); return; }
  confirmBox('Очистить «Видео»?',
    `Уберём${pics.length ? ' картинки (' + pics.length + ' шт.) и' : ''} промпт. Готовые видео в Библиотеке останутся.`, 'Очистить', () => {
      pics.forEach(s => $(s + ' .x').click());
      $('#vPrompt').value = ''; $('#vPrompt').oninput({ target: $('#vPrompt') });
      const lp = $('#vLoop'); if (lp && lp.checked) { lp.checked = false; lp.dispatchEvent(new Event('change', { bubbles: true })); }   // «зациклить» - тоже поле раздела
      const prev = $('#vPreview'); if (prev && prev._reset) prev._reset();   // and the preview panel with the result
      toast('Раздел очищен');
    });
};
vUpd();

/* ---------- LIPSYNC view ---------- */
/* Больше стольких сцен лента не держит: это уже больше часа расчёта и лента, которую человек не прочтёт. */
export const SCENES_MAX = 80;
/* Секунды человек видит десятых долей, а не тем, что насчитала машина: «3.5771637550251 с»
   в карточке ничего не значит, «3,6 с» - значит. Одна функция на все места, чтобы карточка,
   лента и подсказки не показывали одно и то же число по-разному. */
export const secText = s => (Math.round((+s || 0) * 10) / 10).toString().replace('.', ',') + ' с';

/* Номера карточек идут по DOM-порядку; карточка без номера места не занимает.
   Правило вынесено сюда: обход, навешанный на секцию, не всегда доходит до
   карточки, которую добавили позже сборки страницы. */
export const renumberCards = scope => {
  let num = 0;
  (scope || document).querySelectorAll('.card').forEach(c2 => {
    const nn = c2.querySelector('.card-h .n'); if (!nn) return;
    const want = String(++num);
    if (nn.textContent !== want) nn.textContent = want;
  });
};

export const L = { aspect: '9:16', q: '1080p', refSize: 'max', start: 0, end: 0, dur0: 0, refs: 0, len: () => Math.max(0, L.end - L.start) };
export const MAX_LEN = 15, REC_LEN = 12;
export const lPrev = previewPanel($('#lPreview'), L, {
  extraLabel: 'Проходы',
  extra: () => {
    const [w, h] = resFor(L.aspect, L.q), s = QUALITY_ALL.find(x => x.id === L.q).px >= 1824 * 1024 ? 2 : 1.5;
    return `${r32(w / s)}×${r32(h / s)} -> ×${s}`;
  },
  passes: () => [8, 4],
  twoPass: true,
  real: {
    url: '/api/generate/lipsync',
    form: () => {
      const fd = new FormData();
      fd.append('prompt', wordsIntoPrompt($('#lPrompt').value.trim(), [], CL_HEARD.text ? [{ words: CL_HEARD.text, lang: CL_HEARD.lang }] : []));
      fd.append('note', ownWords($('#lPrompt')));      // our own words from the scenario field
      sizeForm(L, fd); fd.append('aspect', L.aspect); fd.append('quality', L.q); fd.append('ref_size', L.refSize);
      loraForm(L, fd); seedForm(L, fd);
      fd.append('audio', new File([wavSlice(abuf, L.start, L.end)], 'clip.wav', { type: 'audio/wav' }));
      fd.append('audio_len', L.len().toFixed(3));
      $$('.ref', refsEl).filter(r => r._file).forEach((r, i) => fd.append('ref' + i, r._file));
      return fd;
    },
  },
  target: () => $('#refs .ref img'),
  meta: () => ({ mode: 'lipsync', prompt: $('#lPrompt').value.trim(), sub: `${L.refs} реф. · аудио ${L.len().toFixed(1)} с` }),
  onDone: item => addToLib(item),
  validate: () => !L.dur0 ? 'Загрузите аудио' : !L.refs ? 'Добавьте хотя бы один референс — лицо персонажа' : L.len() > MAX_LEN ? `Фрагмент длиннее ${MAX_LEN} с — укоротите` : !$('#lPrompt').value.trim() ? 'Напишите промпт' : '',
});
export const lUpd = paramsCard($('#lParams'), L, {
  n: 4, duration: false, onChange: () => {
    lPrev();
    $('#refHint').textContent = REF_HINT[L.refSize];
  },
  extraRow: `
    <div class="row">
      <div class="row-l">Точность переноса с изображений</div>
      <div class="seg" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
        <button data-r="match">Быстро<small>изображения уменьшаются</small></button>
        <button data-r="max">Максимум<small>лучшее сходство</small></button>
      </div>
      <div class="hint" id="refHint"></div>
    </div>
    <div id="lLoras"></div>`,
});
lUpd();
mountLoras($('#lLoras'), L, ['realism']);

// refs
export const MAX_REFS = 9;
export const refsEl = $('#refs');
watchSlots(refsEl);   // here too: one free plate, not a wall of them
for (let i = 1; i <= MAX_REFS; i++) {
  const r = document.createElement('label');
  r.className = 'ref';
  r.innerHTML = `<input type="file" accept="image/*"><div class="plus"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>${i === 1 ? 'Персонаж' : 'Референс'}</div><i class="cnt">${i}/${MAX_REFS}</i>
    <span class="tag" hidden>Picture ${i}</span><button class="x" type="button">✕</button>`;
  refsEl.append(r);
  const input = $('input', r);
  const set = f => {
    if (!isImage(f)) return;
    $('img', r)?.remove(); $('select', r)?.remove();
    r._file = f;
    const img = document.createElement('img'); img.src = URL.createObjectURL(f); r.prepend(img);
    fitSlot(r, img);
    if (!$$('.ref.filled', refsEl).length) fitAspect(L, img, lUpd);
    const sel = document.createElement('select');
    sel.innerHTML = ['Персонаж', 'Локация', 'Одежда', 'Предмет', 'Стиль'].map(o => `<option>${o}</option>`).join('');
    if (i > 1) sel.selectedIndex = 1;
    sel.onclick = e => e.preventDefault();
    sel.onmousedown = e => e.stopPropagation();
    r.append(sel);
    r.classList.add('filled'); $('.plus', r).hidden = true; $('.tag', r).hidden = false;
    refsChanged();
  };
  input.onchange = () => set(input.files[0]);
  r.addEventListener('dragover', e => e.preventDefault());
  r.addEventListener('drop', e => { e.preventDefault(); set(e.dataTransfer.files[0]); });
  $('.x', r).onclick = e => {
    e.preventDefault(); e.stopPropagation();
    $('img', r)?.remove(); $('select', r)?.remove(); input.value = ''; r._file = null; resetSlot(r);
    r.classList.remove('filled'); $('.plus', r).hidden = false; $('.tag', r).hidden = true; refsChanged();
  };
}
// ряд референсов «Клипа» тоже можно растянуть, как кадры в «Видео»
hGripAfter(refsEl, 'h3.refh.lipsync', { h: '--tk', base: 148, min: 110, max: 420, host: $('#view-lipsync') });
/* The song in «Клип» is the driving sound, not a numbered reference: a tag for it would promise
   something the mode does not do. What a person needs here is the lyric, so the song is listened to
   as soon as it lands, and the heard line becomes a chip that puts it into the text. */
export let CL_HEARD = { name: '', text: '', lang: '', busy: false, why: '', edited: false, key: '' };
export const clEsc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/* Ключ памяти слов: имя + длительность. Одного имени мало - один и тот же файл, нарезанный
   по-разному, носит то же имя. Поле edited отличает правку человека от того, что услышала
   машина: без него следующее распознавание затирало бы вычитанное руками молча. */
const clKey = (nm, dur) => nm + '|' + Math.round((+dur || 0) * 10);
const clCache = key => { try { const c = JSON.parse(localStorage.getItem('h3-cl-heard') || 'null'); return c && c.key === key ? c : null; } catch (e) { return null; } };
const clCachePut = o => { try { localStorage.setItem('h3-cl-heard', JSON.stringify(o)); } catch (e) { } };
/* Что знает «Клип» о словах своей песни: текст (возможно, поправленный руками) и язык.
   Тому, кто уносит звук к сценаристу, нужны оба: без языка промпт не знает, на чём слова. */
export const clHeardWords = () => ({ words: String(CL_HEARD.text || '').trim(), lang: CL_HEARD.lang || '' });
/* Поправил слова здесь - правка доходит и до строки в чате: две разные строки одной песни
   человек замечает только по готовому клипу. Чужую запись не подменяем - только эту песню. */
function clToChat() {
  try {
    const list = (typeof AG !== 'undefined' && AG.audios) || [];
    if (!list.length) return;
    const strip = s => String(s || '').replace(/\.[^.]+$/, '').toLowerCase();
    const a = list.find(x => /Клип/.test(x.where || '') && strip(x.name) === strip(CL_HEARD.name))
      || list.find(x => /фрагмент из «клипа»/.test(strip(x.name)));
    if (!a) return;
    a.text = String(CL_HEARD.text || '').trim();
    if (a.text) a.busy = false;
    if (!a.langName && CL_HEARD.lang) a.langName = CL_HEARD.lang;
    try { showAudioBox(); } catch (e) { }
  } catch (e) { }
}
/* Строка слов живёт в общем слоте аудио-прибора (at-words) - ровно как у сцен Киностудии:
   режим только кладёт туда своё поле, прибор про «Клип» ничего не знает. Слот ищем по DOM,
   а не через lTrim: теги слов рисуются раньше, чем стенд создан, и обращение к нему на этом
   шаге падало бы «Cannot access 'lTrim' before initialization». */
export function clWordsPaint() {
  const host = document.querySelector('#lTrim .at-words');
  if (!host) return;
  const ed = document.getElementById('aEd');
  if (!ed || !ed.classList.contains('on') || !L.dur0) { host.hidden = true; host.innerHTML = ''; host.dataset.n = ''; return; }
  host.hidden = false;
  if (host.dataset.n !== CL_HEARD.name) {
    host.dataset.n = CL_HEARD.name;
    host.innerHTML = '<div class="hint" style="font-size:11.5px">Слова песни — можно поправить, их читает модель и их же видит сценарист</div>'
      + '<textarea rows="1" spellcheck="false" placeholder="Слова появятся здесь, когда песня будет услышана; можно вписать свои"></textarea>'
      + '<div class="sc-wordbtns"><button class="btn mini" type="button" data-cw="again">переслушать</button>'
      + '<button class="btn mini" type="button" data-cw="clear">стереть слова</button></div>'
      + '<div class="hint cl-wst" style="font-size:11.5px"></div>';
    $('textarea', host).oninput = e => clWordsEdit(e.target.value);
    $$('button[data-cw]', host).forEach(b => {
      b.onclick = async () => {
        if (b.dataset.cw === 'clear') { clWordsEdit(''); toast('Слова стёрты: модель будет петь на свой слух'); return; }
        // прослушивание спит, пока машина слушает песню; отпускаем в любом исходе
        lTrim.heardLock(true);
        try { await clipHeard(lTrim, true); } finally { lTrim.heardLock(false); }
      };
    });
  }
  const ta = $('textarea', host);
  if (ta && document.activeElement !== ta && ta.value !== (CL_HEARD.text || '')) ta.value = CL_HEARD.text || '';
  if (ta) ta.disabled = !!CL_HEARD.busy;   // во время распознавания поле не пишут: его сейчас заполнят
  const st = $('.cl-wst', host);
  if (st) st.textContent = CL_HEARD.busy ? 'слушаю песню…'
    : CL_HEARD.text ? (CL_HEARD.edited ? 'ваша правка: её читает модель и её же видит сценарист'
      : 'услышано ' + CL_HEARD.text.length + ' символов' + (CL_HEARD.lang ? ' · ' + CL_HEARD.lang : '') + ' — можно поправить')
    : 'слов не слышно: ' + (CL_HEARD.why || 'в этом аудио нет речи');
  $$('button[data-cw]', host).forEach(b => {
    b.disabled = !!CL_HEARD.busy;
    if (b.dataset.cw === 'again') b.textContent = CL_HEARD.busy ? 'слушаю песню…' : 'переслушать';
  });
}
/* Правка человека - единственный источник правды: отсюда слова берут плашка «вставить слова
   песни», промпт прогона и запись в чате сценариста. */
export function clWordsEdit(v) {
  const text = String(v == null ? '' : v).trim();
  CL_HEARD = { ...CL_HEARD, text, why: '', edited: true };
  clCachePut({ key: CL_HEARD.key || clKey(CL_HEARD.name, L.dur0), name: CL_HEARD.name, text, lang: CL_HEARD.lang, edited: true });
  clToChat();
  refsChanged();
  try { memSave(); } catch (e) { }
}
export async function clipHeard(tr, force) {
  const nm = (tr && tr.name) || '';
  if (!nm || !tr.dur0 || !tr.buf || CL_HEARD.busy) return;
  if (!force && CL_HEARD.name === nm && (CL_HEARD.text || !CL_HEARD.busy)) return;
  const key = clKey(nm, tr.dur0);
  CL_HEARD = { name: nm, text: '', lang: '', busy: true, why: '', edited: false, key };
  refsChanged();
  try {
    const keep = clCache(key);
    /* Правка человека важнее любого распознавания: новый прогон всегда может вернуть другую
       строку, и вычитанное руками затиралось молча. */
    if (!force && keep && keep.edited) {
      CL_HEARD = { name: nm, text: String(keep.text || '').trim(), lang: keep.lang || '', busy: false, why: '', edited: true, key };
      if (!CL_HEARD.text) CL_HEARD.why = 'слова стёрты руками — нажмите «переслушать»';
      clToChat(); refsChanged();
      noteMsg('Клип: слова взяты из памяти (правка человека), ' + CL_HEARD.text.length + ' символов — ' + nm);
      return;
    }
    const known = force ? null : ((typeof AG !== 'undefined' && ((AG.audios || []).find(a => a.name === nm && (a.text || '').trim()))) || null);
    if (known) { CL_HEARD = { name: nm, text: known.text.trim(), lang: known.langName || known.lang || '', busy: false, why: '', edited: false, key }; refsChanged(); return; }
    /* Та же песня уже была услышана в прошлый раз: помним её слова между
       запусками. Без этой памяти каждый перезапуск программы поднимал
       распознавание заново - несколько минут свинца в процессоре молча. */
    if (!force && keep && (keep.text || '').trim()) {
      CL_HEARD = { name: nm, text: keep.text.trim(), lang: keep.lang || '', busy: false, why: '', edited: false, key };
      refsChanged();
      noteMsg('Клип: слова взяты из памяти прошлого распознавания, ' + CL_HEARD.text.length + ' символов — ' + nm);
      return;
    }
    if (!AG.status || !AG.status.speech_ready) await agStatus();
    if (!AG.status || !AG.status.speech_ready) {
      CL_HEARD = { name: nm, text: '', lang: '', busy: false, why: 'распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста»', edited: false, key };
      noteMsg('Клип: слова не слушали — ' + CL_HEARD.why + ' — ' + nm);
      refsChanged(); return;
    }
    const j = await transcribeWav(wavSlice(tr.buf, 0, tr.dur0), 'auto');
    CL_HEARD = { name: nm, text: String(j.text || '').trim(), lang: j.lang_name || j.lang || '', busy: false, why: '', edited: false, key };
    if (CL_HEARD.text) clCachePut({ key, name: nm, text: CL_HEARD.text, lang: CL_HEARD.lang, edited: false });
    // причину молчания ищут по журналу: без этой строки «пусто» ничем не объяснить
    noteMsg(CL_HEARD.text ? ('Клип: услышано ' + CL_HEARD.text.length + ' символов слов' + (CL_HEARD.lang ? ' (' + CL_HEARD.lang + ')' : '') + ' — ' + nm)
      : ('Клип: услышано 0 символов — распознавание вернуло пусто: в звуке нет слов (музыка без пения или тишина) — ' + nm));
    if (force) clToChat();   // переслушали по просьбе: и в чате должна лежать та же строка
  } catch (e) {
    const m = (e && e.message) ? e.message : String(e);
    CL_HEARD = { name: nm, text: '', lang: '', busy: false, why: 'распознавание не ответило: ' + m, edited: false, key };
    noteMsg('Клип: распознавание слов не ответило — ' + m + ' — ' + nm);
  }
  refsChanged();
}

export function refsChanged() {
  // H3 numbers references without gaps, so tags follow the order of filled slots
  const slots = $$('.ref.filled', refsEl);
  slots.forEach((r, i) => $('.tag', r).textContent = `Picture ${i + 1}`);
  const filled = slots.map((_, i) => i + 1);
  L.refs = filled.length;
  $('#rCount').textContent = `${L.refs} / ${MAX_REFS}`;
  const words = CL_HEARD.busy
    ? '<button class="token" type="button" disabled>слушаю песню…</button>'
    : CL_HEARD.text
      ? '<button class="token" type="button" data-ins="' + clEsc('<d>[' + (CL_HEARD.lang || 'язык аудио') + '] ' + CL_HEARD.text + '</d>') + '" title="' + clEsc(CL_HEARD.text) + '">вставить слова песни</button>'
      : '';
  const song = L.dur0 ? '<span class="hint" style="font-size:11.5px;flex:1 1 160px">песня в этом режиме - движущий звук: её не называют тегом' + (CL_HEARD.text ? ', а слова вставляются кнопкой' : CL_HEARD.busy ? ', слова слушаю' : ', слов не слышно - проверьте распознавание речи в разделе «Сценарист»') + '</span>' : '';
  $('#tokens').innerHTML = filled.map(n => `<button class="token" type="button">&lt;Picture ${n}&gt;</button>`).join('') + words + song;
  // референсов нет - ряда тегов нет: пустых заготовок человек просил не показывать
  { const f = $('#tokens').closest('.ta-foot'); if (f) f.hidden = !$('#tokens').children.length; }
  /* Строка слов внутри аудио-редактора дорисовывается здесь: плашка и поле обязаны показывать
     одну и ту же строку в один и тот же момент, иначе человек видит два разных текста. */
  try { clWordsPaint(); } catch (e) { }
}
$('#tokens').onclick = e => {
  const t = e.target.closest('.token'); if (!t) return;
  const ta = $('#lPrompt'), s = ta.selectionStart, txt = (t.dataset.ins || t.textContent) + ' ';   // the words chip carries a whole line
  ta.value = ta.value.slice(0, s) + txt + ta.value.slice(ta.selectionEnd);
  ta.focus(); ta.selectionStart = ta.selectionEnd = s + txt.length;
};
refsChanged();

// abuf, peaks и audioName (звук «Клипа») лежат в core/state.js: их читают ещё «Сценарист» и «Workflow»
export const aFile = $('#aFile');
// one click: audio, pictures and the prompt of this section
$('#lClear').onclick = () => {
  const pics = $$('.ref.filled .x', refsEl), hasAudio = !!audioName, txt = $('#lPrompt').value.trim();
  if (!pics.length && !hasAudio && !txt) { toast('Здесь и так пусто'); return; }
  confirmBox('Очистить «Клип»?',
    `Уберём${hasAudio ? ' аудио,' : ''}${pics.length ? ' картинки (' + pics.length + ' шт.) и' : ''} промпт. Готовые клипы в Библиотеке останутся.`,
    'Очистить', () => {
      if (hasAudio) removeClipAudio();   // one function, whatever the button is called today
      CL_HEARD = { name: '', text: '', lang: '', busy: false }; refsChanged();   // плашка «вставить слова песни» - тоже часть аудио
      pics.forEach(x => x.click());
      $('#lPrompt').value = ''; $('#lPrompt').dispatchEvent(new Event('input', { bubbles: true }));
      const prev = $('#lPreview'); if (prev && prev._reset) prev._reset();
      toast('Раздел очищен');
    });
};
aFile.onchange = () => loadAudio(aFile.files[0]);
export const aDrop = $('#aDrop');
aDrop.addEventListener('dragover', e => { e.preventDefault(); aDrop.classList.add('over'); });
aDrop.addEventListener('dragleave', () => aDrop.classList.remove('over'));
aDrop.addEventListener('drop', e => { e.preventDefault(); aDrop.classList.remove('over'); loadAudio(e.dataTransfer.files[0]); });

/* Аудио-вид. Один объект = одна карточка с полноценной работой со звуком: проигрывание, волна с
   рамкой выделения, приближение, два режима (что оставить в клипе / что вырезать), «убрать паузы»,
   «отделить голос», «отменить», поля «Начало/Конец» с длиной и предупреждением про лимит.
   Никакого состояния режима он не знает: ему дают куда встроиться, лимит в секундах и функцию,
   которой вернуть готовый файл. Сама обработка звука - общие функции keepRanges, findPauses,
   shiftAfter, wavSlice, так что логика срезов живёт в одном месте. */
/* The film bench for reference video: a strip of frames, a marker you drag, and scissors on both sides of
   it. Cutting is done by the program itself (a real decoder), because a browser cannot cut what it did not
   encode, and a cut on keyframes alone would leave a frozen start exactly where the clip should begin. */
// a piece of sound, taken out of a clip, goes to the library the same way a frame does
export async function soundOut(blob, name, from, at, notice) {
  try {
    const r = await fetch('/api/library/add?kind=audio&name=' + encodeURIComponent(name) +
      '&from=' + encodeURIComponent(from || '') + '&at=' + encodeURIComponent(at || ''),
      { method: 'POST', body: blob });
    if (!r.ok) { notice('Звук не принят в библиотеку (ответ ' + r.status + ') - нужна версия 1.5.3 или новее'); return null; }
    try { await window.h3ReloadLibrary?.(); } catch (e) { }
    try { window.trayFill?.(); } catch (e) { }
    notice('Звук сохранён в библиотеку: ' + name);
    return await r.json();
  } catch (e) {
    notice('Звук не ушёл в библиотеку: нужна более новая версия программы');
    return null;
  }
}

// the same for every video bench: the frame becomes a picture of this place, and a copy goes to the
// library, because a project can be cleared while the frame was made to be kept and reused elsewhere
export async function frameOut(f, rootEl, notice) {
  const free = rootEl ? $$('.rm-imgs .ref:not(.filled) input', rootEl)[0] : null;
  let where;
  if (!rootEl) where = '';
  else if (free) {
    const dt = new DataTransfer(); dt.items.add(f);
    free.files = dt.files; free.dispatchEvent(new Event('change'));
    where = 'в картинки';
  } else where = 'места под картинку нет';
  let lib;
  try {
    const r = await fetch('/api/library/add?name=' + encodeURIComponent(f.name) +
      '&from=' + encodeURIComponent(f.__from || '') + '&at=' + encodeURIComponent(f.__at || ''),
      { method: 'POST', body: f });
    lib = r.ok ? ' + копия в библиотеке' : ' · в библиотеку не принял ответ ' + r.status + ' (нужна версия 1.5.3 или новее)';
    if (r.ok) { try { await window.h3ReloadLibrary?.(); } catch (e) { } try { window.trayFill?.(); } catch (e) { } }
  } catch (e) { lib = ' · в библиотеку не ушёл: нужна более новая версия программы'; }
  notice('Кадр ' + (where ? where + ' ' : '') + lib.trim() + ': ' + f.name);
}

export let vocalsOk = null;
export const lTrim = new AudioTrimmer({
  mount: $('#lTrim'), limit: MAX_LEN, preselect: REC_LEN, warnOver: REC_LEN,
  lenLabel: 'Длина видео', agentTarget: 'lipsync',
  whereLabel: () => 'аудио из «Клипа», тег <Audio 1>',
  /* Разрезанный кусок надо запоминать самим. Без этого с прошлого запуска возвращался ЦЕЛЫЙ
     файл, а метки куска прилагались к его началу - выбор выглядел сброшенным в 0,0 - и при
     каждом старте заново раскодировалась вся песня (433 с - это ~74 МБ в памяти страницы и
     главный поток на пиках волны). Кусок весит секунды: с ним старт дешёвый, а целый файл
     лежит в хранилище и нужен только кнопке «Откат». */
  onBuf: tr => { MEM.piece = tr.currentFile(); memSave(); },
  getOrig: () => memFile('get', 'lipsync/audio'),
  /* «Сохранить» в приборе = кусок зафиксирован: его слова дослушиваются ровно один раз, как
     в сценах Киностудии. Пока прибор слушает, ▶ спит (об этом заботится общая функция
     прибора heardLock), а причина молчания говорится человеку, а не только в журнал. */
  onHeard: async tr => {
    await clipHeard(tr, true);
    if (CL_HEARD.why) toast('Слов не слышно: ' + CL_HEARD.why);
    else if (!CL_HEARD.text) toast('В этом куске слов не слышно: в звуке нет пения или он тихий');
    else toast('Слова песни услышаны заново: ' + CL_HEARD.text.length + ' символов'
      + (CL_HEARD.lang ? ' · ' + CL_HEARD.lang : '') + ' - строку под волной можно поправить');
  },
  // the voice model may be missing in this installation: the server knows, and says why
  canVocals: async () => {
    if (!API) return 'ComfyUI не запущен: отделить голос нельзя.';
    try { vocalsOk = await (await fetch('/api/audio/info')).json(); }
    catch { vocalsOk = { available: false, reason: 'ComfyUI не ответил.' }; }
    return vocalsOk.available ? '' : 'Отделить голос нельзя: ' + (vocalsOk.reason || 'модель не установлена');
  },
  // the editor knows the selection; the Clip reads it from L, so the two stay in step
  onState: tr => {
    setClipAudio(tr.buf, tr.peaks, tr.name || '');
    clipHeard(tr);   // as soon as the song is in the bench, its words are worth knowing
    L.dur0 = tr.dur0; L.start = tr.start; L.end = tr.end;
    const nt = $('#aNote');
    if (nt) {
      const len = tr.len();
      const txt = len > MAX_LEN ? 'Максимум ' + MAX_LEN + ' секунд — укоротите фрагмент.'
        : len > REC_LEN ? 'Лучше держать фрагмент до ' + REC_LEN + ' секунд — так синхронизация губ точнее. Длиннее можно, но надёжнее короче.'
        : 'Оставьте небольшую паузу до и после слов — так губы начинают и заканчивают движение естественно.';
      nt.className = 'note' + (len > REC_LEN ? ' warn' : '');
      nt.querySelector('span').textContent = txt;
    }
    try { lUpd(); lPrev(); } catch (e) { }
  },
});
// the Clip's own two buttons stand in the editor's line: one editor, no second set of controls
(() => {
  const top = lTrim.el.querySelector('.at-top');
  const mk = (cls, txt, title, fn, id) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = txt; b.title = title; b.id = id;
    b.onclick = fn; top.append(b); return b;
  };
  // пилюля та же, что кнопки «Монтажа» (btn mini): в строке прибора больших кнопок быть не должно
  mk('btn mini a-change', 'Заменить', 'Выбрать другой файл; то, что уже поправили, останется', () => aFile.click());
  mk('btn mini a-change a-del', 'Удалить', 'Убрать аудио из этого раздела', () => { removeClipAudio(); toast('Аудио удалено'); });
})();
export function removeClipAudio() {
  lTrim.clear();
  setClipAudio(null, [], '');
  L.dur0 = 0; L.start = 0; L.end = 0; MEM.audio = null; aFile.value = '';
  $('#aEd').classList.remove('on'); aDrop.style.display = '';
  // звука нет - нет и строки слов с плашкой: память слов остаётся, вернёмся к этой песне - она вернётся
  CL_HEARD = { name: '', text: '', lang: '', busy: false, why: '', edited: false, key: '' };
  refsChanged();
  lUpd(); memSave();
}
export async function loadAudio(f) {
  if (!f) return;
  MEM.audio = f;
  await lTrim.setFile(f);
  if (!lTrim.dur0) return;                 // a file the browser cannot decode: the zone stays
  aDrop.style.display = 'none'; $('#aEd').classList.add('on');
  // стенд показали только сейчас: строка слов появляется вместе с ним, а не с первым движком метки
  try { clWordsPaint(); } catch (e) { }
}
/* Кусок из прошлого запуска: раскодируем только его - секунды вместо всей песни, - и метки
   остаются метками куска, а не началом песни. Целый файл лежит в хранилище и понадобится
   только кнопке «Откат». Имя несём оригинальное: по нему и длительности считается ключ
   услышанных слов, а с именем «...-фрагмент.wav» машина слушала бы песню заново. */
export async function loadPiece(f, orig) {
  if (!f) return;
  MEM.audio = orig || null; MEM.piece = f;
  await lTrim.setFile(f, true, { name: (orig && orig.name) || f.name });
  if (!lTrim.dur0) return;
  aDrop.style.display = 'none'; $('#aEd').classList.add('on');
  try { clWordsPaint(); } catch (e) { }
}
// names the rest of the page still uses: they point at the shared editor now
export function syncSel() {
  if (lTrim.dur0 && (Math.abs(lTrim.start - L.start) > .01 || Math.abs(lTrim.end - L.end) > .01)) {
    lTrim.start = L.start; lTrim.end = L.end;                 // a saved selection comes back
    lTrim._loaded = { start: L.start, end: L.end };
  }
  lTrim._sync();
}
export function syncCut() { lTrim._sync(); }
export function stop() { lTrim.stop(); }

/* Sound editing, shared by every editor in the program: the studio slots, the film bench and the Clip
   all go through AudioTrimmer, and these four functions are the arithmetic behind it. They sit next to
   wavSlice so that cutting, fading and quiet-passing live in exactly one place. */
export let MP4_LINE = null;
document.addEventListener('change', async e => {
  const inp = e.target;
  if (!inp || inp.type !== 'file') return;
  const f = inp.files && inp.files[0];
  if (!f || !/\.(mp4|m4v|mov)$/i.test(f.name) || f.size > 120 * 1048576) return;
  let j = null;
  try { j = await (await fetch('/api/mp4tag', { method: 'POST', body: f })).json(); } catch (err) { return; }
  const t = j && j.tag;
  if (!t) return;
  if (MP4_LINE) { MP4_LINE.remove(); MP4_LINE = null; }
  const line = document.createElement('div');
  line.className = 'note';
  line.style.cssText = 'margin-top:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap';
  const ours = j.made_by === 'kadr';
  const nm = (typeof MODE_NAME !== 'undefined' && MODE_NAME[t.mode]) || t.mode || '';
  const words = String(t.prompt || '').replace(/\s+/g, ' ').slice(0, 150);
  const span = document.createElement('span');
  span.innerHTML = (ours ? 'Этот клип делала программа: <b>' + esc(nm || 'не помнит режим') + '</b>'
    : 'В файле лежит промпт, которым его сделали')
    + (t.seed ? ', сид ' + esc(String(t.seed)) : '') + (t.res ? ', ' + esc(String(t.res)) : '')
    + (words ? ' · «' + esc(words) + (String(t.prompt || '').length > 150 ? '…' : '') + '»' : '');
  line.append(span);
  if (t.prompt) {
    const cp = document.createElement('button');
    cp.className = 'btn mini'; cp.type = 'button'; cp.textContent = 'Скопировать промпт';
    cp.onclick = () => { copyText(t.prompt, 'Промпт скопирован'); };
    line.append(cp);
  }
  const host = inp.closest('.lm-srcpick') || inp.closest('.row') || (inp.closest('label') || {}).parentElement;
  if (host) host.insertAdjacentElement('afterend', line);
  MP4_LINE = line;
}, true);

// Library: own copies of the results (settings)
export async function resLoad(s) {
  if (!API) return;
  try { s = s || await (await fetch('/api/results')).json(); } catch { return; }
  $('#resKeep').checked = s.keep; if (!$('#resDir').value || s.dir) $('#resDir').value = s.dir;
  $('#resBadge').textContent = s.lost ? `· файлов не найдено: ${s.lost}` : '';
  $('#resInfo').textContent = `Без копии: ${s.nocopy} · записей без файла: ${s.lost}`;
  $('#resBackfill').disabled = !s.nocopy; $('#resClean').disabled = !s.lost;
}
$('#resBox').addEventListener('toggle', () => { if ($('#resBox').open) resLoad(); });
$('#resKeep').onchange = async e => { try { resLoad(await postJSON('/api/results', { keep: e.target.checked })); toast(e.target.checked ? 'Копии включены' : 'Копии выключены'); } catch (err) { toast(err.message); } };
$('#resApply').onclick = async () => { try { resLoad(await postJSON('/api/results', { dir: $('#resDir').value })); toast('Папка копий сохранена: новые результаты пойдут туда'); } catch (err) { toast(err.message); } };
$('#resBackfill').onclick = async () => { $('#resBackfill').disabled = true; try { const r = await postJSON('/api/results/backfill'); resLoad(r); toast(`Скопировано файлов: ${r.copied}`); } catch (err) { toast(err.message); } };
$('#resClean').onclick = async () => { if (!confirm('Убрать из Библиотеки записи, у которых нет файла? Файлы на диске не затрагиваются.')) return; try { const r = await postJSON('/api/results/clean'); resLoad(r); toast(`Убрано записей: ${r.removed}`); const items = await (await fetch('/api/library')).json(); LIB.length = 0; items.forEach(it => LIB.push(normItem(it))); renderLib(); } catch (err) { toast(err.message); } };
if (API) resLoad();
// «Ретушь»: any file of the user, not only the ones made in the program
export let UP_FILE = null;   // UP_JOB и setUpJob (какое задание апскейла показывать) лежат в core/state.js
export function upProgress(j) {
  const line = document.querySelector('#upParams .up-run'); if (!line) return;
  const t = $('.up-run-t', line); if (!t) return;
  const v = jobView(j);
  t.textContent = (v.txt || v.label || 'работаем') + ' · ' + Math.round((v.p || 0) * 100) + '%';
}
export function upFinished(j) {
  const line = document.querySelector('#upParams .up-run'), box = document.getElementById('upParams');
  if (j.state === 'error') {
    if (line) line.innerHTML = '<b style="color:var(--pink)">Не получилось.</b> <span>' + esc(errSay(j.raw || j.msg)) + '</span>' +
      '<button class="btn mini" type="button" data-a="again">Убрать и попробовать иначе</button>';
    const ag = line && $('[data-a="again"]', line); if (ag) ag.onclick = upClear;
    if (box) {
      box.querySelectorAll('.up-s, input[type=range]').forEach(b => { b.disabled = false; });
      [...box.querySelectorAll('input[type=range]')].forEach(paintRange);
    }
    toast('Увеличение не получилось: ' + errSay(j.raw || j.msg));
  } else if (line) {
    line.innerHTML = '<b style="color:#3fd18b">Готово.</b> <span>Новый файл в Библиотеке, ваш исходный не тронут.</span>'
      + (j.itemId ? '<button class="btn mini" type="button" data-a="cmp">Показать до и после</button>' : '');
    const cb = line && $('[data-a="cmp"]', line);
    if (cb) cb.onclick = () => openViewer(j.itemId);
    if (j.itemId && $('#viewer').hidden) setTimeout(() => openViewer(j.itemId), 400);   // do not make him hunt for it
    toast('Готово: файл в Библиотеке');
  }
  setUpJob(null);
}
export function upClear() {
  UP_FILE = null; setUpJob(null);      // the page is cleared; the job itself keeps running in the queue
  $('#upInfo').hidden = true; $('#upInfo').innerHTML = '';
  $('#upParamsCard').hidden = true; $('#upParams').innerHTML = '';
  $('#upDrop').hidden = false;
}
export function upPick(f) {
  if (!f) return;
  const isVid = f.type.startsWith('video/'), isImg = f.type.startsWith('image/');
  if (!isVid && !isImg) { toast('Нужен файл видео или изображения'); return; }
  if (f.size > 300 * 1048576) { toast('Файл больше 300 МБ: уменьшите или обрежьте его'); return; }
  UP_FILE = f;
  const info = $('#upInfo'); info.hidden = false; info.innerHTML = `<span class="hint">Читаем файл «${esc(f.name)}»…</span>`;
  const url = URL.createObjectURL(f), el = document.createElement(isVid ? 'video' : 'img');
  const done = (w, h, len) => {
    const it = { kind: isVid ? 'video' : 'image', res: w ? `${w}×${h}` : '', len: len || 0, prompt: '' };
    // the file becomes a chip with a cross, and the settings appear under it - on the same page
    info.innerHTML = `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:9px 11px;border:1px solid var(--line-2);border-radius:12px;background:var(--bg-2)">
      <b style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</b>
      <span class="hint">${it.res || 'размер не читается'}${it.len ? ' · ' + (Math.round(it.len * 10) / 10) + ' с' : ''} · ${Math.round(f.size / 1048576 * 10) / 10} МБ</span>
      <button class="btn mini" type="button" id="upClearBtn" title="Убрать файл и начать заново">✕ Убрать</button></div>`;
    $('#upClearBtn').onclick = upClear;
    $('#upDrop').hidden = true;
    $('#upKind').textContent = it.kind === 'image' ? 'настроки для изображения' : 'настроки для видео';
    const card = $('#upParamsCard'), box = $('#upParams');
    card.hidden = false; box.innerHTML = '<span class="hint">Смотрим, какие способы доступны на вашей видеокарте…</span>';
    openUpscale(it, f, box).catch(err => { box.innerHTML = '<span class="hint" style="color:var(--pink)">' + esc(err.message) + '</span>'; });
  };
  if (isVid) { el.muted = true; el.preload = 'metadata'; el.onloadedmetadata = () => { done(el.videoWidth, el.videoHeight, el.duration); URL.revokeObjectURL(url); }; el.onerror = () => { info.innerHTML = `<span style="color:var(--pink)">Не получилось открыть «${esc(f.name)}» (необычный формат или кодек). Сохраните как обычный MP4 (H.264) и загрузите снова.</span>`; }; }
  else { el.onload = () => { done(el.naturalWidth, el.naturalHeight, 0); URL.revokeObjectURL(url); }; el.onerror = () => { info.innerHTML = `<span style="color:var(--pink)">Не получилось открыть изображение «${esc(f.name)}».</span>`; }; }
  el.src = url;
}
$('#upFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; upPick(f); };
$('#upDrop').addEventListener('dragover', e => e.preventDefault());
$('#upDrop').addEventListener('drop', e => { e.preventDefault(); upPick(e.dataTransfer.files[0]); });
// «Показать по-русски» under any prompt field: the agent model translates it; the text is for reading only, the field is not changed
/* ── Prompt written in a mode, finished by the Agent, without leaving the mode.
   The person drafts the scene in the field where the tags live; this carries the draft and the mode's
   own files into the chat (the same buttons do that by hand), asks the Agent to turn the draft into a
   finished prompt, and puts the answer back into the very same field. The chat keeps both messages, so
   the history shows what was asked and what came out. */
export async function continueLong(it) {
  const L2 = (RM[it.mode] || RM.long).root;   // a clip made in the action studio continues there
  if (!(it.long && it.long.run) || (L2._run !== it.long.run && !(await L2._openRun(it.long.run)))) {
    // a video that was not made here (or whose project is gone): continue from its last frames as a new project
    L2._setSrc({ id: it.id, name: (it.prompt || it.sub || 'видео из Библиотеки').slice(0, 50) });
    goTo('long');
    toast((await L2._ensureFrame())
      ? 'Продолжаем это видео: оно стало основой, режим «продолжить своё видео» включён, его последний кадр стоит отдельной плиткой перед вашими фото. Добавьте референсы (персонаж, локацию…), опишите следующую сцену и нажмите «Сделать эту сцену».'
      : 'Продолжаем это видео: оно стало основой, но последний кадр прочитать не удалось - добавьте изображения героя и места сами.');
    return;
  }
  goTo('long');
  if (L2._mode === 'parts' && L2._ready() >= $$('.sc', L2).length && $$('.sc', L2).length < 12) L2._addScene('', 10);
  toast('Проект открыт: те же изображения и сцены. Опишите следующую сцену и нажмите «Сделать эту сцену».');
}
$('#vwContinue').onclick = () => { const it = (byId(openId) || openItem); if (!it) return; closeViewer(); continueLong(it); };
$('#vwSeed').onclick = () => {
  const it = (byId(openId) || openItem); if (!it || it.seed == null) return;
  const st = it.mode === 'video' ? V : it.mode === 'lipsync' ? L : RM[it.mode]?.S; if (!st) return;
  closeViewer(); useSeed(st, it.seed, it.mode);
};
$('#vwFav').onclick = () => { const it = (byId(openId) || openItem); setFav(it, !it.fav); $('#vwFav').textContent = it.fav ? ' В избранном' : 'В избранное'; renderLib(); };
$('#vwRepeat').onclick = async () => {
  const it = (byId(openId) || openItem); closeViewer();
  if (it.mode === 'custom') { toast('Для своих workflow настройки переносятся вручную: откройте раздел «Свои workflow»'); goTo('custom'); return; }
  // a video studio project keeps its pictures next to the program: repeat means the whole project,
  // scenes, settings AND the pictures - otherwise the texts would point at empty places
  if (studioCaps(it.mode).scenes && it.long && it.long.run) {
    /* сценные студии живут одной механикой: проект целиком (сцены, настройки,
       картинки) переносится в ту студию, откуда ролик, а не только в Студию */
    goTo(RM[it.mode] ? it.mode : 'long');
    try {
      if (await (RM[it.mode] || RM.long).root._openRun(it.long.run)) { toast('Перенесли проект целиком: сцены, настройки и все картинки'); return; }
    } catch { }
    toast('Картинки проекта не нашлись - переносим настройки и тексты');
  }
  const own = it.note != null ? it.note : it.prompt;   // your words, not the sentence the program wrote for the model
  const panel = (views.IMG || {})[it.mode];   // окна картинок заявляют о себе в общем хабе
  if (panel) { panel.fill(it); goTo(it.mode); }
  else if (it.mode === 'video') { Object.assign(V, { aspect: it.aspect, q: it.q, dur: Math.round(it.len) }); $('#vPrompt').value = own; $('#vPrompt').oninput({ target: $('#vPrompt') }); vUpd(); goTo('video'); }
  else if (RM[it.mode]) {
    const r = RM[it.mode]; Object.assign(r.S, { aspect: it.aspect, q: it.q, dur: Math.round(it.len) }, it.steps ? { steps: it.steps } : {});
    const ta = r.prompt(); if (ta) ta.value = own; else toast('Нет поля для описания: откройте раздел и добавьте сцену вручную');
    if (it.mode === 'swap' && r.root) {   // the swap keeps its own fields: who to replace, and where the plans change
      (it.whos || []).forEach((w, k) => { const el = $(`.rm-who[data-i="${k}"]`, r.root); if (el && w) el.value = w; });
      const cu = $('.sw-cuts', r.root); if (cu && (it.cuts || []).length) cu.value = it.cuts.join('; ');
    }
    r.upd(); goTo(it.mode);
  }
  else { Object.assign(L, { aspect: it.aspect, q: it.q, refSize: it.ref_size || L.refSize }); $('#lPrompt').value = own; lUpd(); goTo('lipsync'); }
  const back = await repeatRefs(it);   // the pictures the result was made of come back too
  toast(back ? `Перенесли настройки и вернули картинок: ${back}` : 'Настройки перенесены — можно генерировать');
};

$('#lib').addEventListener('mouseover', e => e.target.closest('.li-th')?.querySelector('video')?.play().catch(() => {}));
$('#lib').addEventListener('mouseout', e => { const v = e.target.closest('.li-th')?.querySelector('video'); if (v && !e.target.closest('.li-th').contains(e.relatedTarget)) v.pause(); });

/* ── ссылка на фото героя ─────────────────────────────────────────────────────
   Движок применяет картинку как героя только там, где она названа в описании
   кадра. Тег, дописанный в хвост текста - после строки «non_diegetic_music: …»
   или в самой этой строке, - модель читает как МУЗЫКУ, а не как лицо: фото
   уезжает в модель мёртвым грузом, и герой дорисовывается свой. Отсюда одно
   правило на весь раздел: ссылка на фото стоит ПЕРВОЙ ФРАЗОЙ текста сцены -
   и когда её пишет Сценарист, и когда её ставит программа. */
function heroPicLine(nums) {
  const t = (nums || []).map(n => +n).filter(n => n > 0).slice(0, 3).map(n => '<Picture ' + n + '>');
  if (!t.length) return '';
  return t.length === 1
    ? t[0] + ' is the character of this scene (keep this face, hair and clothes exactly).'
    : t.join(', ') + ' are the reference pictures of this scene: keep the faces, clothes and the place exactly as shown.';
}
/* Хвост текста сцены, где тег уже не указание на героя: строки полей звука и
   реплики <d>. Возвращает только описание кадра - по нему и судим, назван ли
   герой в тексте. */
function heroZone(txt) {
  return String(txt || '')
    .replace(/(?:^|\n)[ \t]*(?:overall_soundscape|non_diegetic_music|diegetic_sounds|background_music|sound_design)\s*:[^\n]*/gi, ' ')
    .replace(/<\s*d\s*>[\s\S]*?<\s*\/\s*d\s*>/gi, ' ');
}
/* Та же фраза, вставленная в начало: пустой текст - тоже текст сцены. */
function heroFirst(txt, nums) {
  const line = heroPicLine(nums), t = String(txt || '').trim();
  if (!line) return t;
  return t.indexOf(line) === 0 ? t : line + ' ' + t;
}
/* Пол и возраст герой берёт с фото, а не из текста. Напишет Сценарист «The man is
   sitting», а на фото девушка, - модель получает два указания и спорит с текстом:
   лицо с фото уходит, кадр портится. Слово про пол и местоимения меняем на
   «the character»: смысл фразы тот же, глаголы остаются в единственном числе,
   спору с фотографией не остаётся предмета. Заменяем только там, где героя задаёт
   фото, и называем человеку каждое заменённое слово. */
function heroGenderNeutral(txt) {
  const NEUT = { man: 'the character', men: 'the characters', woman: 'the character', women: 'the characters',
    guy: 'the character', guys: 'the characters', boy: 'the character', boys: 'the characters',
    girl: 'the character', girls: 'the characters', gentleman: 'the character', lady: 'the character',
    he: 'the character', him: 'the character', his: "the character's", hers: "the character's",
    himself: 'the character', she: 'the character', her: "the character's", herself: 'the character' };
  const hit = [];
  const out = String(txt || '').replace(
    /\b(woman|women|gentleman|lady|guys|guy|boys|boy|girls|girl|men|man|herself|himself|hers|his|him|he|she|her)\b/gi,
    w => { const k = w.toLowerCase(); if (!NEUT[k]) return w; hit.push(w); return NEUT[k]; });
  return { text: out, words: hit };
}
/* Теги аудио возвращаются в своё законное место - в строку non_diegetic_music,
   где им и положено стоять по правилам раздела, а не в конец текста за ней. */
function putMusicTags(txt, tags) {
  const list = (tags || []).filter(Boolean);
  if (!list.length) return String(txt || '').trim();
  const re = /(^[ \t]*non[-_]diegetic[-_]music[ \t]*:[ \t]*)([^\n]*)/im;
  const s = String(txt || '').trim();
  if (!re.test(s)) return s + (s ? '\n' : '') + 'non_diegetic_music: ' + list.join(' ');
  return s.replace(re, (whole, head, val) => {
    const keep = /^\s*(?:N\/A|none)\s*$/i.test(val) ? '' : String(val).trim() + ' ';
    return head + keep + list.filter(t => s.indexOf(t) < 0).join(' ');
  }).trim();
}

export function makeRefMode(cfg) {
  /* Способности режима объявлены в cfg и записаны в общую таблицу: отсюда их читают
     и этот раздел, и окно сценария, и сценарист. Проверок вида «это Экшн фильм» в
     коде больше нет - студии различаются настройками, а не своим именем.
     Значения по умолчанию подставляются здесь же: ветки читают cfg напрямую, и
     пропущенное свойство должно означать обычное поведение, а не режим без черновика. */
  cfg.graph = cfg.graph || 'single';
  cfg.scenes = !!cfg.scenes;
  cfg.draftPass = cfg.draftPass !== false;
  cfg.baseVideo = cfg.baseVideo !== false;
  cfg.partsOnly = !!cfg.partsOnly;
  cfg.stepsUI = !!cfg.stepsUI; cfg.stepCount = cfg.stepCount || 'graph'; cfg.accel = !!cfg.accel;
  STUDIO_CAPS[cfg.mode] = {
    scenes: cfg.scenes, graph: cfg.graph, draftPass: cfg.draftPass,
    baseVideo: cfg.baseVideo, partsOnly: cfg.partsOnly,
    /* clipScenes читают и за пределами этого файла: сценарист по нему решает, показывать
       ли модели распознанные слова песни (в клипе слова берёт программа, а не сценарист). */
    clipScenes: cfg.clipScenes,
    stepsUI: cfg.stepsUI, stepCount: cfg.stepCount, accel: cfg.accel,
  };
  const root = $('#view-' + cfg.mode);
  const S = { aspect: '16:9', q: 'HD+', dur: cfg.dur, steps: 6, refSize: 'max', accel: 'old', len: () => S.dur };
  root.innerHTML = `
    <div class="head"><div><h1>${cfg.title}</h1><p>${cfg.sub}</p></div><div class="mode-pill"><i></i><span class="rm-pill">${cfg.pill}</span></div></div>
    <div class="grid"><div class="col">
      <div class="card">
        <div class="card-h"><h3><span class="n">1</span>Референсы</h3><span class="counter rm-count"></span>
          <button class="btn mini rm-clear" type="button" title="Убрать всё в этом разделе: картинки, видео, аудио и текст">Очистить всё</button></div>
        <div class="refs rm-imgs"></div>
        ${cfg.frames ? `<div class="sub-l"><span>Первый и последний кадр</span></div>
        <div class="refs rm-frames"></div>
        <small class="media-hint">необязательно: первый кадр - с чего ролик начнётся, последний - чем кончится</small>` : ''}
        <div class="rm-media">
          ${cfg.videos ? `<div><div class="sub-l"><span>Референс-видео</span></div><div class="slots rm-vids"></div><small class="media-hint">движение, камера, хореография · 2–15 с</small></div>` : ''}
          <div><div class="sub-l"><span>Референс-аудио</span></div><div class="slots rm-auds"></div><small class="media-hint">голос, ритм, атмосфера · до 15 с</small></div>
        </div>
        <div class="note" style="margin-top:12px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8h0M11 12h1v5h1"/></svg>
          <span>${cfg.refHint}</span></div>
      </div>
      <div class="card" data-scenarobox="mode"></div>
      <div class="card rm-params"></div>
    </div><div class="preview rm-preview"></div></div>`;
  /* Окно «Сценарий» ставит общий модуль: поле, ряд кнопок тегов и подписи собираются одним
     кодом во всех разделах. В студиях сцен это место занимает карточка «Сцены» - поле
     живёт в карточке каждой сцены, а общий ряд картинок остаётся под списком сцен. */
  const scBox = $('[data-scenarobox="mode"]', root);
  let scWin = null;
  if (!cfg.scenes && !cfg.swap) {
    scWin = scenarioWindow(scBox, {
      kind: 'mode', num: 2, hint: 'можно написать в разделе «Сценарист»',
      placeholder: cfg.placeholder, cls: 'rm-prompt', chips: 'below', chipsCls: 'rm-tokens',
      generate: { mode: cfg.mode, text: () => ($('.rm-prompt', root) || {}).value },
    });
  }
  const imgsEl = $('.rm-imgs', root), vidsEl = $('.rm-vids', root), audsEl = $('.rm-auds', root), framesEl = $('.rm-frames', root);

  // one button instead of clicking every ✕ by hand: pictures, video, audio, text and scenes at once
  $('.rm-clear', root).onclick = () => {
    const ta = $('.rm-prompt', root) || root._ta;
    /* окно «Сценарий» в студиях - не .rm-prompt: его поле живёт в карточке сценариста,
       и общее «Очистить всё» до него не дотягивалось - текст оставался */
    const sheet = root._srWin && root._srWin.sc;
    const files = $$('.ref.filled .x, .slot.filled .x, .drop.filled .x', root);
    const text = (ta ? ta.value : '').trim() || (sheet ? String(sheet.value || '').trim() : '') || (root._hasText ? root._hasText() : '');
    // фон ролика живёт в своём ряду, а не на плите: без учёта него кнопка отвечала «пусто», хотя трек был
    const extra = (root._filmFiles && root._filmFiles().some(Boolean)) || root._snd === 'own'
      || (cfg.swap && $$('.rm-who', root).some(w => w.value.trim()));   // в «Замене» ещё и поля «кого меняем»
    if (!files.length && !text && !extra) { toast('Здесь и так пусто'); return; }
    confirmBox(`Очистить «${cfg.title}»?`,
      `Уберём загруженное (${files.length} шт.), текст${cfg.scenes ? ', сцены и фон ролика со всеми его полями' : ''}. Видео и картинки в Библиотеке останутся.`, 'Очистить', () => {
        /* Каждый шаг сам за себя. Раньше один крестик, уронивший свою перерисовку,
           обрывал весь список: часть убралась, а текст и сцены стояли на месте, и
           человек дочищал их кнопками карточек. */
        const step = fn => { try { fn(); } catch (e) { } };
        files.forEach(x => step(() => x.click()));
        // chips and thumbnails of the reference video and audio stand in cards of their own and are
        // redrawn only by their own painter: without this the files were gone but the chips stayed
        (root._mediaPaint || []).forEach(fn => step(fn));
        if (ta) step(() => { ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); });
        if (sheet) step(() => { sheet.value = ''; sheet.dispatchEvent(new Event('input', { bubbles: true })); });
        if (root._clearScenes) step(() => root._clearScenes());
        if (root._clearExtra) step(() => root._clearExtra());   // фон ролика, его поля, режим счёта, волна
        if (cfg.swap) step(() => { $$('.rm-who', root).forEach(w => { w.value = ''; }); const cu = $('.sw-cuts', root); if (cu) cu.value = ''; });
        if (root._setSrc) step(() => root._setSrc(null));   // the "we continue a finished video" plate goes away with the rest
        root._target = null; root._chainPart = 0;
        const prev = $('.rm-preview', root); if (prev && prev._reset) step(() => prev._reset());   // the mini preview goes empty too
        toast('Раздел очищен');
      });
  };

  // the numbers belong to the places: an empty place keeps its number, nothing shifts

  // picture slots (same behaviour as Lipsync)
  /* Кадры начала и конца ролика - те же плиты, что и референсы: тот же вид, тот же крест,
     то же перетаскивание файла. Отличаются надписью и тем, что уходят на сервер в поля
     first и last, как в режиме «Видео». Первый кадр - с чего ролик начнётся, последний -
     чем кончится; оба не обязательны. */
  const FRAME_PLACES = cfg.frames ? [['Первый кадр', 'первый', 'first'], ['Последний кадр', 'последний', 'last']] : [];
  const framePlates = [];
  for (let i = 0; i < cfg.maxImages + FRAME_PLACES.length; i++) {
    const r = document.createElement('label'); r.className = 'ref';
    r.innerHTML = `<input type="file" accept="image/*"><div class="plus">${ICON_IMG}${i === 0 ? 'Главный' : 'Референс'}</div><i class="cnt">${i + 1}/${cfg.maxImages}</i><span class="tag" hidden></span><button class="x" type="button">✕</button>`;
    const fr = i >= cfg.maxImages ? FRAME_PLACES[i - cfg.maxImages] : null;   // плита кадра стоит в своём ряду
    (fr ? framesEl : imgsEl).append(r);
    if (fr) {
      r.classList.add('frame'); r._frameKey = fr[2];
      $('.plus', r).lastChild.textContent = fr[0];
      $('.cnt', r).textContent = (i - cfg.maxImages + 1) + '/' + FRAME_PLACES.length;
      $('.tag', r).textContent = fr[1];   // подпись видна и когда плита уже занята
      framePlates.push(r);
    }
    const input = $('input', r);
    const set = f => {
      if (!isImage(f)) return;
      $('img', r)?.remove(); r._file = f;
      const img = document.createElement('img'); img.src = URL.createObjectURL(f); r.prepend(img);
      fitSlot(r, img);
      if (!$$('.ref.filled', imgsEl).length) fitAspect(S, img, () => upd());
      r.classList.add('filled'); $('.plus', r).hidden = true; $('.tag', r).hidden = false;
      changed();   // the number of this place does not depend on the others
    };
    input.onchange = () => set(input.files[0]);
    r.addEventListener('dragover', e => e.preventDefault());
    r.addEventListener('drop', e => { e.preventDefault(); set(e.dataTransfer.files[0]); });
    $('.x', r).onclick = e => {
      e.preventDefault(); e.stopPropagation();
      $('img', r)?.remove(); input.value = ''; r._file = null; resetSlot(r); r.classList.remove('filled'); $('.plus', r).hidden = false; $('.tag', r).hidden = true;
      changed();   // the place keeps its number; its chip only goes inactive
    };
  }
  wireSlotSwap($$('.ref', imgsEl), changed);
  hGripAfter(imgsEl, 'h3.refh.' + cfg.mode, { h: '--tk', base: 148, min: 110, max: 420, host: root });
  // a second button that threw away the whole row by one careless click is not needed: every plate
  // has its own cross, and the section has «Очистить всё»


  // video / audio slots
  const mkSlots = (el, n, accept, icon, label) => {
    for (let i = 0; i < n; i++) {
      const s = document.createElement('label'); s.className = 'slot';
      s.innerHTML = `<input type="file" accept="${accept}" hidden>${icon}<i class="cnt">${i + 1}/${n}</i><span>${label} ${i + 1}</span><small></small><button class="x" type="button">✕</button>`;
      el.append(s);
      const input = $('input', s);
        s.addEventListener('dragover', e => { e.preventDefault(); s.classList.add('over'); });
        s.addEventListener('dragleave', () => s.classList.remove('over'));
        s.addEventListener('drop', e => {
          e.preventDefault(); e.stopPropagation(); s.classList.remove('over');
          const f = e.dataTransfer.files[0]; if (!f) return;
          const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change'));
        });
      input.onchange = () => {
        const f = input.files[0]; if (!f) { clear(); return; }   // файла нет - значит его убрали
        s._file = f; s.classList.add('filled'); $('span', s).textContent = accept.startsWith('video') ? '. Видео загружено' : f.name;
        const media = document.createElement(accept.startsWith('video') ? 'video' : 'audio');
        media.preload = 'auto'; media.muted = true; media.src = URL.createObjectURL(f);
        if (accept.startsWith('video')) {   // a frame of the video in the slot, like a picture: it is clear at a glance that the video is there
          s.classList.add('vthumb'); s.style.backgroundImage = '';
          media.addEventListener('loadeddata', () => { try { media.currentTime = Math.min(0.3, (media.duration || 1) / 2); } catch {} });
          media.addEventListener('seeked', () => {
            const c = document.createElement('canvas'), w = 240; c.width = w; c.height = Math.round(w * (media.videoHeight || 3) / (media.videoWidth || 4));
            try { c.getContext('2d').drawImage(media, 0, 0, c.width, c.height); s.style.backgroundImage = `linear-gradient(rgba(0,0,0,.35),rgba(0,0,0,.6)),url(${c.toDataURL('image/jpeg', 0.8)})`; } catch {}
          }, { once: true });
        }
        const isVid = accept.startsWith('video'), mh = (el._hint || el.parentElement.querySelector('.media-hint')), mh0 = mh && (mh._t0 = mh._t0 || mh.textContent);
        const say = (txt, bad) => { if (!mh) return; mh.textContent = txt; mh.style.color = bad ? 'var(--pink)' : 'var(--green, #4ade80)'; };
        if (mh) say(`Загружается: ${f.name}…`, false);
        media.onloadedmetadata = () => {
          s._dur = media.duration; s.classList.remove('bad'); $('small', s).textContent = media.duration.toFixed(1) + ' с';
          if (isVid && media.videoWidth) {   // like a picture slot: a vertical video gets a vertical slot, a horizontal one a wide slot
            const ratio = Math.min(16 / 9, Math.max(9 / 16, media.videoWidth / media.videoHeight));
            s.style.aspectRatio = ratio.toFixed(4); s.classList.toggle('wide', ratio > 1.2);
          }
          say(`. Загружено: ${f.name} · ${media.duration.toFixed(1)} с${isVid && media.videoWidth ? ` · ${media.videoWidth}×${media.videoHeight}` : ''} · ${(f.size / 1048576).toFixed(1)} МБ`, false); changed();
        };
        media.onerror = () => {
          s._dur = 0; s.classList.add('bad'); $('small', s).textContent = 'не открылось'; if (isVid) $('span', s).textContent = ' Видео не открылось';
          say(`Не получилось открыть «${f.name}» в программе (возможно, необычный формат или кодек). Попробуйте сохранить файл как обычный MP4 (H.264) и загрузить снова.`, true);
          toast('Файл не открылся: ' + f.name);
        };
        changed();
      };
      /* Пустой выбор файла - это тоже действие, а не ничто. В студиях сцен ряд «Аудио» скрыт
         и служит зеркалом фона ролика: когда фон убирают кнопке ряда, зеркалу приходится
         прислать пустой выбор. Раньше он молча отбрасывался, и в скрытом слоте продолжал
         жить удалённый трек: плашка <Audio 1> под «Сценарием» не гасла, имя фона висело в
         шапке карточки (она читает трек отсюда), тег оставался в текстах сцен, а удалённый
         файл всё равно уезжал в расчёт клипа. */
      const clear = () => { const mh = (el._hint || el.parentElement.querySelector('.media-hint')); if (mh && mh._t0) { mh.textContent = mh._t0; mh.style.color = ''; } s.classList.remove('bad', 'vthumb', 'wide'); s.style.backgroundImage = ''; s.style.aspectRatio = ''; s._file = null; s._dur = 0; input.value = ''; s.classList.remove('filled'); $('span', s).textContent = `${label} ${i + 1}`; $('small', s).textContent = ''; changed(); };
      $('.x', s).onclick = e => { e.preventDefault(); e.stopPropagation(); clear(); };
    }
  };
  if (vidsEl) mkSlots(vidsEl, cfg.swap ? 1 : 3, 'video/*', ICON_VID, 'Видео');
  if (cfg.swap) audsEl.parentElement.hidden = true;
  async function detectCuts(file) {   // looks at the video 10 times a second and finds hard cuts (sudden change of the picture)
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = URL.createObjectURL(file);
    await new Promise(r => { v.onloadedmetadata = r; v.onerror = r; });
    const dur = v.duration || 0; if (!(dur > 2)) return [];
    const c = document.createElement('canvas'); c.width = 32; c.height = 24; const g = c.getContext('2d', { willReadFrequently: true });
    const diffs = []; let prev = null;
    for (let t = 0; t < Math.min(dur, 15); t += 0.1) {
      v.currentTime = t; await new Promise(r => { v.onseeked = r; setTimeout(r, 600); });
      g.drawImage(v, 0, 0, 32, 24); const d = g.getImageData(0, 0, 32, 24).data, cur = new Uint8Array(32 * 24);
      for (let i = 0; i < cur.length; i++) cur[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
      if (prev) { let sum = 0; for (let i = 0; i < cur.length; i++) sum += Math.abs(cur[i] - prev[i]); diffs.push([t, sum / cur.length]); }
      prev = cur;
    }
    URL.revokeObjectURL(v.src);
    const med = diffs.map(x => x[1]).sort((a, b) => a - b)[Math.floor(diffs.length / 2)] || 0;
    const cuts = [];
    diffs.forEach(([t, d]) => { if (d > Math.max(28, med * 5) && (!cuts.length || t - cuts[cuts.length - 1] > 1.5)) cuts.push(+t.toFixed(2)); });
    return cuts;
  }
  mkSlots(audsEl, cfg.scenes ? 1 : 3, 'audio/*', ICON_AUD, cfg.scenes ? 'Музыка' : 'Аудио');   // в студиях сцен этот ряд скрыт: звук там живёт в своей карточке
  // twelve empty plates are noise: only the filled ones and one free slot stay visible
  [imgsEl, vidsEl, audsEl].forEach(b => { watchSlots(b); foldSlots(b); });
  // Reference audio in Референсы, Актёр and Экшн-видео: the same window the studio uses, instead of a bare
  // tile. The tiles stay in the page - the run collects them by selector - they only stop showing, and
  // whatever the window does is written back into the tile, so the calculation cannot tell the difference.
  // Reference audio in Референсы, Актёр and Экшн-видео: its own numbered card, and the files are ADDED
  // one by one the way a scene adds them - three empty planks at once only made people load something
  // they did not need. The tiles stay in the page: the run collects them by selector, so the card writes
  // into them and the calculation cannot tell the difference.
  if (!cfg.scenes && !cfg.swap) refAudioCard();
  // the video card is put in SECOND: both ask to stand right after the first card, so the one that
  // comes later ends up nearer the top - and he wants «Референс-видео» to be the second card
  if (!cfg.scenes && !cfg.swap && vidsEl && $$('.slot', vidsEl).length) refVideoCard();
  if (cfg.swap) swapVideoBench();   // the same bench for the video a person is replacing a face in
  // The card for reference video: same way of growing as the audio card has - nothing stands empty, a
  // file appears when the person adds it - and its «Монтаж» window cuts the clip with a marker, scissors
  // on both sides of it and a zoom, because finding the right second in a 20-second film by numbers is
  // hopeless. The limit is what the model actually looks at.
  // The swap mode had a bare tile: a two-minute phone video went to the model whole, and the first
  // seconds of it decided everything. The bench under the tile is the same class the reference card
  // uses, so nothing new is learned twice.
  function swapVideoBench() {
    const esc = s => String(s).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]));
    const slot = $('.rm-vids .slot', root);
    if (!slot || typeof VideoTrimmer !== 'function') return;
    const card = slot.closest('.card');
    if (!card) return;
    // a bench that appears out of nowhere is hard to find: the video gets the same chip as in the
    // reference card - its number, its name, its length, the scissors and the cross
    const chips = document.createElement('div');
    chips.className = 'ra-row sw-chips';
    const media = $('.rm-media', root);
    (media || card).after(chips);
    const box = document.createElement('div');
    box.className = 'sw-bench'; box.hidden = true;
    box.innerHTML = '<div class="hint" style="margin:10px 0 6px">Отрежьте лишнее: в расчёт пойдёт только выбранное время.' +
      ' Дальше <b>25 секунд</b> модель не смотрит. Двойной клик по ленте возвращает целый клип.</div>';
    card.append(box);
    const tr = root._vtrim = new VideoTrimmer({
      mount: box, limit: 25, agentTarget: 'swap',
      onFile: (f, q) => {
        const src = slot._src || slot._file;
        slot._src = slot._src || slot._file;
        slot._file = f;
        slot._vsel = { start: q.start, end: q.end, of: src ? src.name : f.name };
        slot._dur = q.len();
        $('span', slot).textContent = f.name;
        paint();
        try { changed(); } catch (e) {}
        if (root._save) root._save();
      },
      onWhole: () => {
        if (!slot._src) return;
        slot._file = slot._src; slot._vsel = null;
        slot._dur = 0;
        $('span', slot).textContent = slot._src.name;
        const m = document.createElement('video');
        m.preload = 'metadata'; m.src = URL.createObjectURL(slot._src);
        m.onloadedmetadata = () => { slot._dur = m.duration || 0; paint(); try { changed(); } catch (e) {} URL.revokeObjectURL(m.src); };
      },
      onRemove: () => { const x = $('.x', slot); if (x) x.click(); box.hidden = true; syncChip(); },
      // the same rule here: a frame is meant to be reused, so it goes to the pictures of this place
      // and to the library - a file nobody can find again is not a result
      onFrame: f => frameOut(f, root, toast)
    });
    const syncChip = () => {
      const f = slot._file;
      if (!f) { chips.innerHTML = ''; chips.hidden = true; return; }
      chips.hidden = false;
      const dur = slot._dur ? (Math.round(slot._dur * 10) / 10 + '').replace('.', ',') + ' с' : '...';
      chips.innerHTML = '<span class="token"><button class="tk" type="button" data-video="1" title="вставить метку в текст">&lt;Video 1&gt;</button>' +
        '<span class="tk-n">' + esc(f.name) + '</span><span class="tk-d">' + dur + '</span>' +
        '<button class="tk-e" data-a="montage" type="button" title="открыть верстак монтажа">&#9986; Монтаж</button></span>' +
        '<span class="ra-count">1 / 1</span>';
    };
    // the tile's own cross is the app's removal path and it does not know about the chip: listen there too
    // capture, because the cross stops the event from bubbling and the chip would stay behind
    slot.addEventListener('click', () => setTimeout(syncChip, 80), true);
    chips.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.video) {
        const ta = $('.rm-prompt', root);
        if (ta) {
          const p = ta.selectionStart ?? ta.value.length;
          ta.value = ta.value.slice(0, p) + '<Video 1>' + ta.value.slice(p);
          ta.dispatchEvent(new Event('input', { bubbles: true })); ta.focus();
        }
        return;
      }
      if (b.dataset.a === 'montage') {
        if (!slot._file) return;
        box.hidden = !box.hidden;
        if (!box.hidden) { try { box.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e2) {} }
      }
    });
    const paint = () => {
      syncChip();
      box.hidden = !slot._file;
      if (box.hidden) return;
      const src = slot._file;                          // the piece is what the run will take
      if (tr._loaded !== src) {
        tr._loaded = src;
        tr.origFile = slot._src || null;
        tr.isPiece = !!slot._src;
        tr.setFile(src, true);
        const sel = slot._vsel;
        if (sel && slot._src) setTimeout(() => {
          tr.start = sel.start; tr.end = sel.end; tr.cut = { s: sel.start, e: sel.end }; tr._sync();
        }, 600);
      }
    };
    $('input', slot).addEventListener('change', () => {
      slot._src = null; slot._vsel = null; slot._dur = 0;   // the new file has its own length
      tr._loaded = null; tr._srcFile = null; paint();
      const f = slot._file;
      if (f) {
        const m = document.createElement('video');
        m.preload = 'metadata'; m.src = URL.createObjectURL(f);
        m.onloadedmetadata = () => { if (slot._file === f) { slot._dur = m.duration || 0; paint(); try { changed(); } catch (e) {} } URL.revokeObjectURL(m.src); };
      }
    });
    const x = $('.x', slot);
    if (x) x.addEventListener('click', () => { slot._src = null; slot._vsel = null; tr._loaded = null; box.hidden = true; });
  }

  function refVideoCard() {
    const slots = [...$$('.slot', vidsEl)];
    if (!slots.length || typeof VideoTrimmer !== 'function') return;
    const refCard = vidsEl.closest('.card');
    if (!refCard) return;
    const newEl = cls => { const e = document.createElement('div'); if (cls) e.className = cls; return e; };
    const esc = s => String(s).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]));
    const LIMIT = 25;                                  // seconds: the model does not look further
    vidsEl.parentElement.classList.add('ra-tiles');    // the old block: storage only
    const card = newEl('card');
    card.innerHTML = '<div class="card-h"><h3><span class="n">2</span>Референс-видео</h3></div>' +
      '<div class="vthumbs" hidden></div><div class="hresize" hidden title="Потяните вниз или вверх, чтобы рассмотреть эскизы. Двойной клик — вернуть как было"></div>' +
      '<div class="hint" style="margin-bottom:9px">Видео-пример для модели: она берёт из него движение и кадр.' +
      ' <b>Не длиннее ' + LIMIT + ' секунд</b> - дальше модель просто не смотрит, поэтому лишнее лучше отрезать.' +
      ' Кнопка «Монтаж» открывает верстак: лента кадров, маркер, ножницы с двух сторон от него и приближение.</div>' +
      '<div class="ra-row"></div>';
    refCard.after(card);
    const row = $('.ra-row', card), host = newEl('ra-host'); host.hidden = true;
    const thumbs = $('.vthumbs', card), tbar = $('.hresize', card);
    // the grip under the thumbnails rides the same scale as the one under the pictures; it has to be
    // wired here, where the card exists - earlier in this section there was nothing to find yet
    hGrip(tbar, thumbs, 'h3.refh.' + cfg.mode, { h: '--tk', base: 148, min: 110, max: 420, host: root });
    card.append(host);
    // the button stands on this card, not on the old caption row: the row is storage only and hidden
    {
      const vb = agMakeBtn($('.card-h', card), '🎞', 'видео-пример - Сценарист получит его кадрами');
      if (vb) {
        vb._agCount = () => slots.filter(s => s._src || s._file).length;
        vb.onclick = async () => {
          const list = slots.map(s => s._src || s._file).filter(Boolean);
          if (!list.length) { toast('Референс-видео нет - сначала добавьте его'); return; }
          let added = 0, again = 0;
          const moved = agPickTarget(cfg.mode);
          try {
            for (const f of list) {
              if (AG.att.some(a => a.frame && a.vname === f.name)) { again++; continue; }
              if (await agAttachFile(f)) added++; else again++;
            }
            agGo();
            toast(added ? ('В чат сценариста добавлено видео (кадрами): ' + added + (again ? ' · ' + again + ' уже лежало' : '') + moved)
                        : 'Это видео уже лежит в чате сценариста');
          } catch (err) { toast('Не удалось передать видео сценаристу: ' + (err && err.message ? err.message : '')); }
        };
      }
    }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'video/*,.mp4,.mov,.mkv,.webm,.m4v'; inp.hidden = true; card.append(inp);
    // a clip dragged from the library panel lands on this card and goes through the same input
    card.classList.add('h3vdrop'); card.__h3input = inp;
    card.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('text/h3lib')) { e.preventDefault(); card.style.outline = '2px dashed var(--accent)'; } });
    card.addEventListener('dragleave', () => { card.style.outline = ''; });
    card.addEventListener('drop', () => { card.style.outline = ''; });
    const MODE_NAME = { refs: 'Видеостудия', actor: 'Актёр', action: 'Экшн-видео', long: 'Киностудия', actionsc: 'Экшн фильм', clipsc: 'Большой музыкальный клип' }[cfg.mode] || cfg.mode;
    let turls = [];
    const paintThumbs = () => {
      turls.forEach(u2 => { try { URL.revokeObjectURL(u2); } catch (e) { } }); turls = [];
      const have = slots.filter(s => s._file);
      thumbs.hidden = tbar.hidden = !have.length;
      if (!have.length) { thumbs.innerHTML = ''; return; }
      thumbs.innerHTML = have.map(s => {
        const p = slots.indexOf(s);
        return `<div class="vt2" data-j="${p}" title="&lt;Video ${p + 1}&gt; · ${esc(s._file.name)}"><video muted playsinline preload="metadata"></video><b>&lt;Video ${p + 1}&gt;</b><small>${esc(s._file.name.slice(0, 20))}</small></div>`;
      }).join('');
      $$('.vt2', thumbs).forEach(el => {
        const s = slots[+el.dataset.j], v = el.querySelector('video');
        if (!s || !s._file || !v) return;
        const url = URL.createObjectURL(s._file); turls.push(url); v.src = url;
        // the first frame of a clip is usually black: step a little inside it
        v.addEventListener('loadeddata', () => { try { v.currentTime = Math.min(0.6, (v.duration || 1) * .06); } catch (e) { } }, { once: true });
      });
    };
    let tr = null, cur = -1, pick = -1;
    const fmt = x => (Math.round(x * 10) / 10 + '').replace('.', ',');
    const paint = () => {
      const full = slots.filter(s => s._file).length >= slots.length;
      row.innerHTML = '<button class="btn mini" type="button" data-a="add"' + (full ? ' disabled' : '') +
        ' title="Видео-пример: до ' + slots.length + ' файлов, каждый не длиннее ' + LIMIT + ' с">Добавить видео</button>' +
        '<span class="counter" title="Сколько референс-видео допускается">' + slots.filter(s => s._file).length + ' / ' + slots.length + '</span>' +
        slots.map((s, i) => s._file
          ? `<span class="token" data-j="${i}" title="Тег вставится в текст по нажатию">&lt;Video ${i + 1}&gt; ${esc(s._file.name.slice(0, 22))}` +
            (s._dur ? ' · <small style="opacity:.75">' + fmt(s._dur) + ' с' + (s._vsel ? ' · нарезано' : '') + '</small>' : '') +
            (s._dur > LIMIT + .1 ? ' <small style="color:var(--pink)">длиннее ' + LIMIT + ' с</small>' : '') +
            ` <button class="btn mini" type="button" data-a="edit" data-j="${i}" title="Лента кадров, маркер и ножницы">✂ Монтаж</button>` +
            `<button class="btn mini" type="button" data-a="del" data-j="${i}" title="Убрать этот файл">✕</button></span>`
          : '').join('') +
        (full ? '<span class="hint" style="font-size:12px">' + slots.length + ' видео - максимум</span>' : '');
      paintThumbs();
    };
    const closeWin = () => { host.hidden = true; cur = -1; };
    const onFile = (f, q) => {                         // the cut replaces the file in the tile; the original stays
      const i = q._slot, s = slots[i]; if (!s) return;
      s._src = s._src || s._file;
      s._file = f;
      s._vsel = { start: q.start, end: q.end, of: s._src.name };
      s._dur = q.len();
      $('span', s).textContent = f.name;
      $('small', s).textContent = Math.round(s._dur) + ' с';
      paint();
      try { changed(); } catch (e) {}
      if (root._save) root._save();
    };
    const openTrim = i => {
      const s = slots[i];
      if (!s._file) return;
      if (!host.hidden && cur === i) { closeWin(); return; }
      host.hidden = false;
      if (!tr) tr = root._vtrim = new VideoTrimmer({
        mount: host, limit: LIMIT, agentTarget: cfg.mode, onFile,
        whereLabel: q => 'раздел «' + MODE_NAME + '», референс-видео ' + (q._slot + 1) + ', тег <Video ' + (q._slot + 1) + '>',
        onRemove: q => {                       // the cross on the block does the same as ✕ in the chip
          const s = slots[q._slot]; if (!s) return;
          const x = $('.x', s); if (x) x.click();
          s._src = null; s._vsel = null;
          closeWin(); paint();
          if (root._save) root._save();
        },
        onWhole: q => { const s = slots[q._slot]; if (s) { s._vsel = null; paint(); } },
        // a frame of the reference video is a reference picture: it goes to the first free place, and the
        // person sees it right there - a file nobody sees is not a result
        onFrame: f => frameOut(f, root, toast)
      });
      const src = s._file;                            // what is stored now: the piece, if it was cut
      // the same place can hold ANOTHER video: then it has to be loaded again, however the marks stood -
      // otherwise the bench keeps showing the file that was there before, which is what it did
      if (tr._slot !== i || !tr.dur0 || tr._srcFile !== src) {
        tr._slot = i;
        tr._srcFile = src;
        tr.origFile = s._src || null;                  // «Вернуть целый» must know the original
        tr.isPiece = !!s._src;
        tr.setFile(src, true);
        const sel = s._vsel;
        if (sel && src === s._src && sel.end <= (tr.dur0 || sel.end) + .2) {
          const fix = () => { tr.start = sel.start; tr.end = sel.end; tr.cut = { s: sel.start, e: sel.end }; tr._sync(); };
          if (tr.dur0) fix(); else setTimeout(fix, 500);
        }
      }
      cur = i;
      host.scrollIntoView({ block: 'nearest' });
    };
    const put = (f, i) => {
      const free = slots.findIndex(x => !x._file);
      const s = slots[i < 0 ? free : i];
      if (!s) { toast('Больше ' + slots.length + ' референс-видео нельзя'); return; }
      const e2 = new DataTransfer(); e2.items.add(f);
      const input = $('input', s);
      input.files = e2.files; input.dispatchEvent(new Event('change'));
    };
    row.onclick = e => {
      const b = e.target.closest('button'), j = e.target.closest('.token');
      if (b && b.dataset.a === 'add') { pick = -1; inp.click(); return; }
      if (b && b.dataset.a === 'edit') { openTrim(+b.dataset.j); return; }
      if (b && b.dataset.a === 'del') {
        const s = slots[+b.dataset.j], x = $('.x', s);
        if (x) x.click();
        s._src = null; s._vsel = null;
        if (cur === +b.dataset.j) closeWin();
        paint();
        if (root._save) root._save();
        return;
      }
      if (j && !b) {
        const ta = $('textarea', root), tag = '<Video ' + (+j.dataset.j + 1) + '>';
        if (!ta) { toast('Тег ' + tag + ' - в этом режиме текста нет'); return; }
        const p = ta.selectionStart || 0;
        ta.value = ta.value.slice(0, p) + tag + ta.value.slice(p);
        ta.focus(); ta.selectionStart = ta.selectionEnd = p + tag.length;
        if (root._save) root._save();
      }
    };
    thumbs.onclick = e => { const cc = e.target.closest('.vt2'); if (cc) openTrim(+cc.dataset.j); };
    root._mediaPaint = (root._mediaPaint || []).concat(paint);   // the section's «Очистить всё» calls this too
    inp.onchange = () => {
      const f = inp.files && inp.files[0], i = pick; pick = -1;
      inp.value = '';
      if (f) put(f, i);
    };
    slots.forEach((s, i) => $('input', s).addEventListener('change', () => {
      s._src = null; s._vsel = null; s._dur = 0;    // the length of the previous file must not survive it
      if (cur === i) closeWin();
      paint();
      const f = s._file;
      if (f && !s._dur) {                 // the length arrives a moment later than the file itself
        const m = document.createElement('video');
        m.preload = 'metadata'; m.src = URL.createObjectURL(f);
        m.onloadedmetadata = () => {
          if (s._file === f) { s._dur = m.duration || 0; paint(); }
          URL.revokeObjectURL(m.src);
        };
      }
    }));
    row.addEventListener('dragover', e => { e.preventDefault(); row.classList.add('over'); });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', e => {
      e.preventDefault(); row.classList.remove('over');
      const f = e.dataTransfer.files[0]; if (f) put(f, -1);
    });
    paint();
  }

  function refAudioCard() {
    const slots = [...$$('.slot', audsEl)];
    if (!slots.length || typeof AudioTrimmer !== 'function') return;
    const refCard = audsEl.closest('.card');
    if (!refCard) return;
    const newEl = (cls) => { const e = document.createElement('div'); if (cls) e.className = cls; return e; };
    const esc = s => String(s).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]));
    audsEl.parentElement.classList.add('ra-tiles');   // the old block with its caption: storage only
    const card = newEl('card');
    card.innerHTML = '<div class="card-h"><h3><span class="n">2</span>Аудио</h3></div>' +
      '<div class="hint" style="margin-bottom:9px">Модель получает ваши аудио как <b>ссылки</b> и берёт их там, где вы упомянули файл тегом в тексте. Не упомянули - звук она делает сама. До трёх файлов, каждый можно обрезать до 15 секунд.</div>' +
      '<div class="ra-row"></div>';
    refCard.after(card);
    const row = $('.ra-row', card), host = newEl('ra-host'); host.hidden = true;
    card.append(host);
    // same here: this card is what the person sees, the old row is hidden storage
    {
      const ab = agMakeBtn($('.card-h', card), '🎧', 'весь референс-аудио: Сценарист распознает слова и вставит их в промпт');
      if (ab) {
        ab._agCount = () => slots.filter(s => s._file).length;
        ab.onclick = async () => {
          const list = slots.map(s => s._file).filter(Boolean);
          if (!list.length) { toast('Референс-аудио нет - сначала добавьте его'); return; }
          if (await speechReady()) return;
          let added = 0, again = 0;
          for (let j = 0; j < list.length; j++) {
            const f = list[j];
            try {
              const ac = setActx();
              const buf = await ac.decodeAudioData(await f.arrayBuffer());
              const e = Math.min(buf.duration, 15);
              const where = 'референс-аудио ' + (j + 1) + ', тег <Audio ' + (j + 1) + '>'
                + (buf.duration > 15 ? ' (берём первые 15 с)' : '');
              if (await setChatAudio(wavSlice(buf, 0, e), f.name, e, where)) added++; else again++;
            } catch (err) { toast('Не удалось передать «' + f.name + '»: ' + (err && err.message ? err.message : '')); }
          }
          const moved = agPickTarget(cfg.mode);   // цель включается до перехода: тост должен о ней сказать
          agGo();
          toast(added ? ('В чат сценариста добавлено аудио: ' + added + (again ? ' · ' + again + ' уже лежало' : '') + moved)
                      : 'Всё это аудио уже лежит в чате сценариста' + moved);
        };
      }
    }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = 'audio/*,.wav,.mp3,.ogg,.flac,.m4a'; inp.hidden = true; card.append(inp);
    let tr = null, cur = -1, pick = -1;               // pick: the chip whose button opened the dialog
    const paint = () => {
      const full = slots.filter(s => s._file).length >= slots.length;
      row.innerHTML = '<button class="btn mini" type="button" data-a="add"' + (full ? ' disabled' : '') +
        ' title="Голос, ритм, атмосфера: до ' + slots.length + ' файлов. Обрезать можно до 15 секунд.">Загрузить аудио</button>' +
        '<span class="counter" title="Сколько аудио допускается в этом режиме">' + slots.filter(s => s._file).length + ' / ' + slots.length + '</span>' +
        slots.map((s, i) => s._file
          ? `<span class="token" data-j="${i}" title="Тег вставится в текст по нажатию">&lt;Audio ${i + 1}&gt; ${esc(s._file.name.slice(0, 22))}` +
            (s._dur ? ' · <small style="opacity:.75">' + (Math.round(s._dur * 10) / 10 + '').replace('.', ',') + ' с' + (s._sel ? ' · вырезано' : '') + '</small>' : '') +
            ` <button class="btn mini" type="button" data-a="trim" data-j="${i}" title="Послушать и обрезать: окно под строкой">Обрезать</button>` +
            `<button class="btn mini" type="button" data-a="del" data-j="${i}" title="Убрать этот файл">✕</button></span>`
          : '').join('') +
        (full ? '<span class="hint" style="font-size:12px">' + slots.length + ' аудио - максимум</span>' : '') +
        (slots.some(s => s._file && s._dur > 15.2) ? '<span class="hint" style="font-size:12px;color:var(--pink)">есть длиннее 15 с - обрежьте, иначе модель возьмёт начало</span>' : '');
    };
    const closeWin = () => { host.hidden = true; cur = -1; };
    const onFile = f => {                             // the editor hands over the cut; the tile is what the run reads
      const i = tr._slot, s = slots[i]; if (!s) return;
      const src = s._src || s._file;
      s._src = src;                                   // the original stays, so a second cut is possible
      s._file = new File([f], src.name.replace(/\.[a-z0-9]+$/i, '') + '.wav', { type: 'audio/wav' });
      s._sel = { start: tr.start, end: tr.end, of: src.name };
      s._dur = tr.len();
      $('span', s).textContent = s._file.name;
      $('small', s).textContent = Math.round(s._dur) + ' с';
      paint();
      try { changed(); } catch (e) {}
      if (root._save) root._save();
    };
    const openTrim = i => {
      const s = slots[i];
      if (!s._file) return;
      if (!host.hidden && cur === i) {                // the same button closes it: what you highlighted is what you get
        const keep = s._sel || (tr && tr._loaded) || { start: 0, end: (tr && tr.dur0) || 0 };
        if (tr && tr.dur0 && (Math.abs(tr.start - keep.start) > .05 || Math.abs(tr.end - keep.end) > .05)) tr.out();
        closeWin();
        return;
      }
      host.hidden = false;
      const MODE_NAME = { refs: 'Видеостудия', actor: 'Актёр', action: 'Экшн-видео', long: 'Киностудия', actionsc: 'Экшн фильм', clipsc: 'Большой музыкальный клип' }[cfg.mode] || cfg.mode;
      if (!tr) tr = root._raTrim = new AudioTrimmer({ mount: host, limit: 15, agentTarget: cfg.mode, onFile,
        whereLabel: q => 'раздел «' + MODE_NAME + '», аудио ' + (q._slot + 1) + ', тег <Audio ' + (q._slot + 1) + '>, ' + slots.length + ' места в разделе' });
      const src = s._src || s._file;
      if (tr._slot !== i || !tr.dur0) {
        tr._slot = i;
        tr.setFile(src, true);                        // the ORIGINAL always opens
        const sel = s._sel;
        if (sel && src === s._src && sel.end <= tr.dur0 + .2) {
          tr.start = sel.start; tr.end = Math.min(sel.end, tr.dur0);
          tr._loaded = { start: sel.start, end: tr.end }; tr._sync();
        }
      }
      cur = i;
      host.scrollIntoView({ block: 'nearest' });
    };
    const put = (f, i) => {                           // the tile is filled through its own input: its handlers stay in charge
      const s = slots[i < 0 ? slots.findIndex(x => !x._file) : i];
      if (!s) { toast('Больше ' + slots.length + ' аудио нельзя'); return; }
      const e2 = new DataTransfer(); e2.items.add(f);
      const input = $('input', s);
      input.files = e2.files; input.dispatchEvent(new Event('change'));
    };
    row.onclick = e => {
      const b = e.target.closest('button');
      const j = e.target.closest('.token');
      if (b && b.dataset.a === 'add') { pick = -1; inp.click(); return; }
      if (b && b.dataset.a === 'trim') { openTrim(+b.dataset.j); return; }
      if (b && b.dataset.a === 'del') {
        const s = slots[+b.dataset.j], x = $('.x', s);
        if (x) x.click();
        s._src = null; s._sel = null;
        if (cur === +b.dataset.j) closeWin();
        paint();
        if (root._save) root._save();
        return;
      }
      if (j && !b) {                                  // a click on the chip itself puts the tag into the text
        const ta = $('textarea', root), tag = '<Audio ' + (+j.dataset.j + 1) + '>';
        if (!ta) { toast('Тег ' + tag + ' - в этом режиме текста нет'); return; }
        const p = ta.selectionStart || 0;
        ta.value = ta.value.slice(0, p) + tag + ta.value.slice(p);
        ta.focus(); ta.selectionStart = ta.selectionEnd = p + tag.length;
        if (root._save) root._save();
      }
    };
    inp.onchange = () => {
      const f = inp.files && inp.files[0], i = pick; pick = -1;
      inp.value = '';
      if (!f) return;
      put(f, i);
    };
    // a file may arrive without the button: dropped on the row, or put back from a saved project
    slots.forEach((s, i) => $('input', s).addEventListener('change', () => {
      s._src = null; s._sel = null;
      if (cur === i) closeWin();
      paint();
      const f = s._file;
      if (f && !s._dur) {                 // the tile learns the length from a media element a moment later;
        const m = new Audio(URL.createObjectURL(f));   // the chip waits for it, otherwise it shows no length
        m.preload = 'metadata';
        m.onloadedmetadata = () => { if (s._file === f) { s._dur = m.duration || 0; paint(); } URL.revokeObjectURL(m.src); };
      }
    }));
    row.addEventListener('dragover', e => { e.preventDefault(); row.classList.add('over'); });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', e => {
      e.preventDefault(); row.classList.remove('over');
      const f = e.dataTransfer.files[0]; if (f) put(f, -1);
    });
    root._mediaPaint = (root._mediaPaint || []).concat(paint);   // the section's «Очистить всё» calls this too
    // the cards after the new one used to be «2», «3» and so on: they all move one step. The whole
    // section is walked, not only this column - «Параметры» stands in another one and stayed a «3»
    // «Параметры» is built later than this point, so renumbering once here is not enough: the section
    // keeps the job as a function and calls it again when everything stands in place
    const renumber = () => {
      let num = 0;
      [...(root.closest('.view') || root).querySelectorAll('.card')].forEach(c2 => {
        const nn = c2.querySelector('.card-h .n'); if (!nn) return;   // a card without a number takes no place
        const want = String(++num);
        if (nn.textContent !== want) nn.textContent = want;           // touch it only when it really differs
      });
    };
    renumber();
    const viewEl = root.closest('.view') || root;
    viewEl._h3Renumber = renumber;
    setTimeout(renumber, 700);          // the settings card and any later card are numbered too
    setTimeout(renumber, 2500);
    paint();
  }
  if (cfg.swap) $('.rm-vids input', root).addEventListener('change', async e => {
    const f = e.target.files[0]; if (!f) return;
    const box = $('.sw-cuts', root); box.value = '';
    try { const c = await detectCuts(f); box.value = c.join(', '); } catch { /* one piece then */ }
  });
  let onScenes = () => {};
  const promptEl = () => $('.rm-prompt', root) || (cfg.scenes ? ($$('.sc textarea', root).find(t => t.value.trim()) || $('.sc textarea', root)) : (root._ta || $('.sc textarea', root)));   // video studio: the first scene that has a text (the focused field may be a stale one)
  if (cfg.swap) {   // beginner form: who to replace instead of a prompt; the program writes the prompt itself
    scWin = scenarioWindow(scBox, {
      kind: 'swap', num: 2, hint: 'можно написать в разделе «Сценарист»',
      placeholder: 'Напишите обычным промптом, кого на кого заменить. Например: Replace the man in the white shirt in <Video 1> with the character from <Picture 1>. Keep the background, camera and movements of the video.',
      cls: 'rm-prompt', chips: 'below', chipsCls: 'rm-tokens',
      generate: { mode: cfg.mode, text: () => ($('.rm-prompt', root) || {}).value },
      tail: `<div class="hint" style="margin-top:6px">Изображения называются <b>Picture 1</b>, <b>Picture 2</b> (по порядку слотов), видео — <b>Video 1</b>. Если оставить пустым, программа сама заменит главного человека в видео на героя с первого изображения.</div>
      <div hidden>
        <input class="sw-cuts"><input class="rm-who" data-i="0"><input class="rm-who" data-i="1">
      </div>`,
    });
    /* Кнопка примера - не тег, а кнопка поля: она встаёт в ряд кнопок окна, перед очисткой. */
    if (scWin && scWin.buttons) {
      const ex = document.createElement('button');
      ex.type = 'button'; ex.className = 'btn sw-example';
      ex.style.cssText = 'padding:3px 10px;font-size:12px';
      ex.title = 'Если поле промпта пустое - впишет готовый текст замены: «замените человека в &lt;Video 1&gt; на героя из &lt;Picture 1&gt;…». Поле с вашим текстом не тронет - пример вставляется только в пустое поле. Текст можно править как обычно.';
      ex.textContent = 'Вставить пример';
      scWin.buttons.append(ex);
    }
    $('.sw-example', root).onclick = () => { const t = $('.rm-prompt', root); if (!t.value.trim()) { t.value = 'Replace the person in <Video 1> with the character from <Picture 1>. Retain the identity, attire and style of the character from <Picture 1>. Preserve the camera angle, background, lighting and the movements of the original video. Do not display the reference images or their backgrounds.'; t.dispatchEvent(new Event('input', { bubbles: true })); } };
    $('.rm-media .sub-l span', root).textContent = 'Видео, в котором меняем';
    $('.rm-media .media-hint', root).textContent = 'одно видео · брать можно до 25 секунд · лучше один непрерывный план · лишнее отрежьте: ✂ Монтаж под плитками';
    $$('.rm-imgs .plus', root).forEach((pl, i) => { pl.lastChild.textContent = i ? 'Персонаж 2' : 'Персонаж 1'; });
    // the video sits in the same row as the pictures (third slot); its status line goes under the row
    vidsEl._hint = $('.rm-media .media-hint', root); vidsEl.style.display = 'contents'; imgsEl.append(vidsEl);
    imgsEl.closest('.card').insertBefore(vidsEl._hint, $('.note', imgsEl.closest('.card'))); vidsEl._hint.style.margin = '8px 0 0';
    $('.rm-media', root).hidden = true;
    // «how it works» sits right after the references, before the prompt
    imgsEl.closest('.card').insertAdjacentHTML('beforeend', `<details class="agvar" style="margin:10px 0 0"><summary>Как работает и советы</summary>
      <div class="hint" style="font-size:12.5px;line-height:1.5">Берём ваше видео и заменяем в нём выбранного человека на героя с изображения: поза, движения, камера и фон остаются прежними. Лучше всего на коротком непрерывном плане; лицо и мелкие детали иногда «плывут», тогда нажмите «Другой вариант».</div>
      <div class="hint" style="font-size:12.5px;line-height:1.5;margin-top:6px"><b>Советы.</b> Изображение с одним героем и простым фоном. Качество задаёт размер результата, а не размер вашего видео. Для пробы выберите самый быстрый размер, понравилось — «В хорошем качестве» под результатом. Ориентир: около минуты расчёта на секунду видео на RTX 4060 Ti 16 ГБ при 864×480.</div>
      <div class="hint" style="font-size:11.5px;margin-top:6px">Основа: рабочий процесс Smart Bobo и LoRA akatz-ai.</div></details>`);
  }
  // which scenes start as a NEW SHOT: the ones marked by hand, and automatically every 4th continuation in a row
  // (a long chain of continuations wears the picture out; a new shot is built from the references again, so the quality stays the same)
  const MAX_CHAIN = 3;
  const freshAt = () => { let run = 0; return $$('.sc', root).map((c, i) => { if (!i) { run = 0; return false; } const hand = !!$('.sc-fresh', c)?.checked; if (hand || run >= MAX_CHAIN) { run = 0; return true; } run++; return false; }); };
  root._freshAt = freshAt;   // журнал пуска читает настоящую смену плана, а не только галку: автоматическую было не видно
  /* Метка сцены: что в ней происходит. Кнопки две: «поёт» и «танцует», обе - независимые
     включатели. Отдельной кнопки «проигрыш» больше нет: её смысл несёт ВЫКЛЮЧЕННАЯ «поёт» -
     персонаж не поёт и не говорит, слова сцены в модель не уходят, голос трека на это время
     не держится. Внутренние ключи (sing, dance, inst) не переименовываем: они лежат в
     сохранённых проектах, где inst ещё стоит; теперь это просто отсутствие sing. */
  const SC_TAGS = [{ id: 'sing', name: 'поёт', tip: 'Персонаж поёт под голос: губы попадают в слова. Выключено - сцена идёт проигрышем: не поёт и не говорит, слова в модель не уходят, модель держит тишину, поэтому рот закрыт, а в ролике играет трек' },
    { id: 'dance', name: 'танцует', tip: 'Персонаж танцует под ритм музыки' }];
  /* Что метка дописывает к тексту сцены. Строки английские: видеомодель читает промпт
     по-английски, русскими остаются только подписи кнопок для человека. */
  const SC_TAG_TXT = {
    sing: 'The character sings to the camera: clear lip-sync to the vocal, expressive face.',
    dance: 'The character dances to the music with rhythmic movement of the whole body.',
    inst: 'Instrumental part without vocals: the character does not sing and does not speak, mouth closed.',
  };
  const tagOn = (c, id) => !!(c._tags && c._tags.has(id));
  /* Проигрыш - не метка, а отсутствие «поёт»: один и тот же смысл держат обе дороги, и в
     старых проектах inst ещё лежит в наборе. Строку про закрытый рот пишем только в клипе:
     в Киностудии и «Экшн фильме» сцены разговорные, и «не говорит, рот закрыт» там врёт. */
  const instOn = c => !tagOn(c, 'sing');
  /* Слова, которые сцена поёт: их слышит распознавание аудио сцены, человек может вписать
     сам. Если их нет в тексте сцены, модель получает их отдельной строкой, иначе губы
     попадают в неизвестно что. */
  const singWords = (c, fieldToo) => ((c._audWords || []).map(x => String(x || '').trim()).filter(Boolean).join(' ')
    || (c._auds || []).map((f, j) => f ? String(agWordsFor(c, j) || '').trim() : '').filter(Boolean).join(' ')
    /* В клипе у сцены нет своего аудио - её песня это кусок общего фона. Его слова слышит
       «Сцены по треку»; без них сцена пела бы неизвестно что, и подсказка под меткой врала.
       Слова ПОЛЯ сцены добавляем только когда им можно идти в модель (fieldToo не false):
       при включённом флаге сцены «только для информации» цитировать их в промпте нельзя. */
    || (fieldToo === false ? '' : String((c._segWords || {}).words || '').trim()));
  /* Флаг САМОЙ СЦЕНЫ «Слова <Audio 1> этой сцены, только для информации».
     ВКЛЮЧЁН (умолчание) - слова из поля в модель НЕ уходят, сцена поёт под аудио 1;
     ВЫКЛЮЧЕН - слова уходят в модель репликой <d> (нынешний путь).
     Умолчание - включён у новой сцены и у сцены старого проекта: записи нет = включён.
     В Большом музыкальном клипе это ЕДИНСТВЕННОЕ решение про слова: карточных флагов
     пения в разделе больше нет, поле слов сцены видно всегда. В Киностудии и «Экшн
     фильме» карточный флаг «Рот открывается под <Audio 1>» остался как был: там поле
     видно только с ним, и без него решение по-прежнему за карточкой. */
  const wInfoOn = c => !c || c._wInfo !== false;
  /* Распознанные слова участка ложатся в поле сцены, но НЕ затирают то, что человек
     правил руками: признак правки - c._wEd (ставится в wta.oninput, помнится в проекте
     ключом swe). Правка - это решение, включая «я поле очистил»: авто-распознавание
     такое поле не трогает вовсе. */
  const putSegWords = (c, g0) => {
    if (!g0 || c._wEd) return false;
    c._segWords = Object.assign({}, c._segWords || {}, g0);
    return true;
  };
  /* Аудио 1, под которое сцена может петь: свой файл в ряду фона, и фон не выключен
     кнопкой в шапке карточки «Аудио». Без него прижимать голос нечего. */
  const aud1Live = () => root._snd === 'own' && !(root._bedOn && !root._bedOn())
    && ($$('.rm-auds .slot', root).some(s => !!s._file) || !!(root._faudRow && root._faudRow.files[0]));
  /* Единственный источник правды про слова этой сцены: по нему пишет и подпись под
     чекбоксом, и журнал пуска, и сборка промпта - иначе подпись обещала бы одно, а в
     FormData легло другое. hold === null значит «сцена им не распоряжается». */
  const wPlan = c => {
    /* card - видно ли поле слов: в клипе всегда (карточных флагов пения нет), в
       студиях - только при включённом «Рот открывается под <Audio 1>». */
    const card = cfg.clipScenes || !!(root._scSing && root._scSing());
    const info = wInfoOn(c);
    const live = aud1Live();
    const perScene = root._mode === 'parts';           // прижатие на ОДНУ сцену возможно только в «По частях»
    /* hold === null - прижатие не трогает сцену: в «Весь ролик» поле vocals одно на весь
       запрос, и там в клипе его решают флаги всех сцен вместе (см. сборку FormData), а в
       студиях - карточный флаг.
       Выключенная «поёт» (проигрыш) стоит НАД обоими флагами: в проигрыше персонаж не поёт
       и не говорит, поэтому слова в модель не идут (send) и голос трека не держится (hold) -
       иначе прижатие само открывало ей рот, чего человек и не просил. */
    /* Аудио 1 в запрос не едет (в клипе фон кладётся в монтаже) - модель музыку не слышит:
       скажи ей «поёт» и не дай слов, и она споёт своё. Значит без аудио слова обязаны идти
       в модель репликой, как бы ни стоял флаг «только для информации». */
    return { card, info, live, perScene, inst: instOn(c),
      send: card && !instOn(c) && (!info || !live),
      forced: card && !instOn(c) && info && !live,
      hold: card && perScene ? (info && live && !instOn(c)) : null };
  };
  /* Строка, которая честно говорит, что случится с этой сценой. Её читает карточка и её
     же печатает журнал пуска. */
  const wPlanText = pl => !pl.card ? ''
    : pl.inst ? '«поёт» выключена - сцена идёт проигрышем: слова в модель НЕ уходят, модель держит тишину, поэтому рот закрыт, а в ролике играет трек'
      + (!pl.live ? ' · аудио 1 в запрос и так не едет'
        : !pl.perScene ? ' · прижатие на одну сцену работает в режиме «По частям»; сейчас «Весь ролик» - рот закроет общий флаг' : '')
    : pl.forced ? 'слова из поля уходят в модель репликой <d>: аудио 1 в запрос не едет, а без слов модель споёт своё - '
      + 'флаг «только для информации» здесь не действует, прижимать голос нечего'
    : (pl.info
      ? 'слова из поля в модель НЕ уходят - сцена поёт под аудио 1'
      : 'слова из поля уходят в модель репликой <d>')
      + (!pl.live ? ' · аудио 1 в запрос не едет, прижимать голос не к чему'
        : !pl.perScene ? ' · прижатие голоса на одну сцену работает в режиме «По частям»; сейчас «Весь ролик» - прижатие одно на весь ролик'
          + (cfg.clipScenes ? ' и решают его флаги сцен' : ' и решает его флаг в «Сценарии»')
          : pl.info ? ' · голос трека прижимается' : ' · прижатие голоса трека для этой сцены не ставится');
  /* Подпись под полем слов зависит от режима пуска, карточного флага и от того, едет ли
     аудио 1: перевешаем её на каждой такой перемене, иначе она начнёт врать. */
  root._wRepaint = () => { try { $$('.sc', root).forEach(cc => cc._paintSegWords && cc._paintSegWords()); } catch (e) { } };
  /* Распознавание слов (своего куска трека в клипе, аудио 1 в студиях) идёт минутами, а
     на экране было тихо: человек не видел ни хода, ни причины и успевал запустить сцену без
     слов. Теперь: строка о ходе рядом с кнопками пуска, сами кнопки на это время блокированы,
     а наведение говорит, что происходит и когда можно будет. */
  root._wBusyTip = () => 'Идёт распознавание слов: ' + (root._wRunTxt || 'слушаю куски аудио')
    + '. Запуск генерации на это время заблокирован, чтобы сцена не ушла без слов.';
  root._wBusyBlock = () => {
    if (!root._wordsBusy && !root._scBusy) return false;
    toast(root._wBusyTip()); return true;
  };
  root._wBusyPaint = () => {
    const busy = !!(root._wordsBusy || root._scBusy);
    [$('.lm-chain', root), $('.lm-final', root), $('.go', root)].concat($$('.sc-do', root), $$('.sc-redogo', root))
      .forEach(b => {
        if (!b) return;
        if (busy) {
          if (b.dataset.wHold !== '1') { b.dataset.wHold = '1'; b.dataset.wDis = b.disabled ? '1' : ''; b.dataset.wTip = b.title || ''; }
          b.disabled = true; b.title = root._wBusyTip();
        } else if (b.dataset.wHold === '1') {
          b.disabled = b.dataset.wDis === '1'; b.title = b.dataset.wTip || '';
          ['wHold', 'wDis', 'wTip'].forEach(k => delete b.dataset[k]);
        }
      });
    const h = $('.lm-wrun', root);
    if (h) { h.hidden = !busy; h.textContent = busy ? (root._wRunTxt || 'Идёт распознавание слов…')
      + ' - запуск генерации сцен на это время блокирован.' : ''; }
  };
  root._wRunSay = t => { root._wRunTxt = t || ''; root._wBusyPaint(); };
  const tagTxt = (c, txt) => {
    if (!txt || !c._tags) return txt;
    const on = SC_TAGS.filter(t => tagOn(c, t.id)).map(t => SC_TAG_TXT[t.id]);
    /* В клипе выключенная «поёт» - это проигрыш, и модель обязана узнать про закрытый рот:
       здесь каждая сцена - кусок трека. В Киностудии и «Экшн фильме» текст не трогаем: там
       герой говорит, и «does not speak, mouth closed» было бы ложью. */
    if (cfg.clipScenes && instOn(c)) on.push(SC_TAG_TXT.inst);
    const line = on.join(' ');
    if (!line) return txt;
    const w = singWords(c, wPlan(c).send);
    const known = w && txt.toLowerCase().indexOf(w.slice(0, 24).toLowerCase()) >= 0;
    /* Строку «вот её слова» можно писать только рядом со словами, которые реально уходят в
       модель: в клипе это решает флаг самой сцены (wPlan), в студиях - карточный флаг
       держания голоса. Иначе подпись «the exact words she sings» превращает пение в чтение,
       а вокал участка и так держится. */
    const quote = w && (cfg.clipScenes ? wPlan(c).send : true);
    return txt + ' ' + line + (tagOn(c, 'sing') && quote && !known
      ? ' The exact words she sings: "' + w + '". Her lips match these words.' : '');
  };
  const sceneList = () => { const fr = freshAt(); return $$('.sc', root).map((c, i) => ({ prompt: $('textarea', c).value.trim(), sec: +$('input[type=range]', c).value, lng: !!c._longSec, fresh: fr[i] })); };
  if (cfg.scenes) {
    const card = scBox;                      // то же место в колонке, где у остальных режимов окно
    card.removeAttribute('data-scenarobox');
    card.innerHTML = `<div class="card-h"><h3><span class="n">4</span>Сцены</h3><span class="counter lm-total"></span></div>
      <div class="tl-player"><video class="tl-vid" controls playsinline loop hidden></video><div class="hint tl-empty">Здесь покажется готовая сцена. Выберите фрагмент на ленте ниже и нажмите «Сделать эту сцену».</div></div>
      <div style="display:flex;gap:8px;margin-bottom:6px;flex-wrap:wrap"><button class="btn pri tl-all" type="button" title="Готовые сцены подряд, как один ролик: первая, вторая, третья...">▶ Смотреть готовые сцены подряд</button><button class="btn pri tl-join" type="button" title="Все готовые сцены по порядку отправляются в «Монтаж»: там остаётся нажать «Сохранить», и весь ролик одним файлом появится в Библиотеке, откуда его можно сохранить"> вниз Собрать весь ролик и сохранить</button><span class="hint tl-note" style="align-self:center"></span></div>
      <div class="tl" title="Фрагменты ролика по порядку. Тяните внутри фрагмента, чтобы задать его длину. Ручкой слева переставляйте сцены"></div>
      <div class="hint" style="margin:-6px 0 10px;font-size:12px">Нажмите на фрагмент, чтобы открыть его. Тяните внутри фрагмента - задаёте время сцены, за правый край - тоже, но с шагом. Ручка слева переставляет сцены местами, крестик убирает сцену целиком.</div>
      <div class="lm-scenes"></div>
      <div class="seg lm-q" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);margin:10px 0 6px"><button type="button" data-mq="draft">Черновик<small>4 шага, быстро: посмотреть, что получится</small></button><button type="button" data-mq="final">Хорошее качество<small>8 шагов: итоговые сцены</small></button></div>
      <div class="hint lm-q-hint" style="margin-bottom:10px"></div>
      <div class="seg lm-mode" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);margin-bottom:6px"><button type="button" data-m="parts">По частям<small>сцена за сценой</small></button><button type="button" data-m="all">Весь ролик<small>одним файлом</small></button></div>
      <div class="hint lm-mode-hint" style="margin-bottom:10px"></div>
      <div class="seg lm-base" style="margin-bottom:6px"><button type="button" data-b="own" class="on" title="Новые сцены - считать всё с нуля по вашим описаниям">Новые сцены</button><button type="button" data-b="cont" title="Продолжить своё видео - берём конец вашего файла, и сцена идёт дальше от него">Продолжить видео</button></div>
      <div class="hint lm-base-hint" style="margin-bottom:10px"></div>
      <div class="note lm-wrun" hidden style="margin-bottom:8px"></div>
      <button class="btn pri lm-chain" type="button" style="width:100%;padding:12px" title="Сцены считаются одна за другой сами: следующая запускается, когда предыдущая готова. Можно оставить компьютер на ночь: каждая сцена сохраняется в Библиотеку отдельным клипом.">Сделать все сцены</button>
      <button class="btn pri lm-final" type="button" hidden style="width:100%;padding:12px" title="Все сцены считаются заново с теми же текстами и тем же seed, но на 8 шагах: детали станут лучше. Один в один они не будут."> Всё готово? Сделать всё в хорошем качестве</button>
      <div class="note lm-src" hidden style="margin-bottom:10px"><span><b>Продолжаем готовое видео:</b> <span class="lm-srcname"></span>. Первая сцена продолжит его конец, как будто это была прошлая сцена.</span> <button class="btn lm-srcx" type="button" style="padding:2px 9px;margin-left:8px">Убрать</button></div>
      <button class="btn" type="button" id="lmAdd" style="margin-top:10px">+ Добавить сцену</button>
      <div class="lm-srcpick" hidden>
        <div class="hint" style="margin:0 0 6px">Загрузи своё видео</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <label class="btn" style="cursor:pointer" title="Видео с телефона, из монтажника, от другой модели: возьмём его последние кадры, и первая сцена продолжит их">С компьютера…<input type="file" accept="video/*" class="lm-srcfile" hidden></label>
          <button class="btn lm-srclib" type="button" title="Взять ролик, который вы уже делали здесь">Из Библиотеки…</button>
        </div>
      </div>
      <div data-tagrow></div>
      <div class="note" style="margin-top:12px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8h0M11 12h1v5h1"/></svg><span>Изображения героя необязательны: без них ролик строится только по тексту (например, про Древний Рим). Сцены идут одна за другой, каждая продолжает прошлую: герой, место и звук переходят дальше. Но при каждом продолжении изображение немного портится, поэтому при смене плана или места ставьте у сцены галочку «Новый план»: она строится заново по вашим изображениям, и качество остаётся как в первой сцене. В каждой сцене опишите героя, что он делает и как движется камера. Длину сцены задаёт ползунок. Текст сцены можно составить в разделе «Сценарист».</span></div>`;
    /* Общий ряд картинок студий сцен даёт тот же модуль окна, что и поля: ряд собирается
       одним кодом, а ряды отдельных сцен помечены иначе, чтобы их не перепутать. */
    const sharedRow = scenarioTagRow('rm-tokens');
    sharedRow.row.dataset.tagrow = '1';
    $('[data-tagrow]', card).replaceWith(sharedRow.row);
    const c1 = $('.rm-imgs', root).closest('.card');
    $('h3', c1).innerHTML = '<span class="n">1</span>Референсы';
    $('.rm-count', root).hidden = true;
    $$('.rm-imgs .plus', root).forEach((pl, i) => { pl.lastChild.textContent = 'Референс'; });
    $('.rm-media .sub-l span', root).textContent = 'Песня или фрагмент';
    $('.rm-media .media-hint', root).textContent = 'любой длины: каждая сцена берёт свой кусок по порядку';
    const box = $('.lm-scenes', root);
    const snap = v => { v = Math.max(5, Math.round(v * 24)); return v + (5 - v % 17 + 17) % 17; };
    const accs = () => {  // frames of the finished video after each scene (same arithmetic as the server)
      const out = []; let acc = 0;
      const fr = freshAt(); $$('.sc input[type=range]', root).forEach((r, k) => { const seg = snap(+r.value); if (!k) acc = seg; else if (fr[k]) acc += seg; else { const t = snap((seg + snap(1)) / 24), ov = snap((t - seg) / 24); acc += t - ov; } out.push(acc); });
      return out;
    };
    const total = () => { const a = accs(); return a.length ? a[a.length - 1] / 24 : 0; };
    const mmss = t => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
    const recount = () => {
      const all = $$('.sc', root), a = accs(), own = root._snd === 'own';
      all.forEach(x => x._counter?.());   // a tag inserted by a chip does not fire "input": count on every recount
      root._paintSrTags?.();   // у окна «Сценарий» теги собраны со всех сцен, их тоже надо обновить
      root._lockBase?.();   // a fresh scene must inherit what the continuation forbids
      const st = Math.max(0, parseFloat($('.lm-start', root)?.value) || 0);
      const spans = [];   // кусок аудио 1 у каждой сцены: по ним прижатие голоса и слова из файла
      all.forEach((c, i) => {

      paintRange($('input[type=range]', c));   // the blue fill follows the handle, also on a freshly added scene
        const from = i ? a[i - 1] / 24 : 0, to = a[i] / 24;
        spans.push([st + from, st + to]);
        /* The number of the scene belongs on the card, not only on the ribbon: with twenty scenes
           the person must see at a glance which one they are looking at. The length of the clip
           stands right after the plus, the same in both studios - where the action studio used to
           print the piece of its own song. That time is not lost: it lives in the tooltip. */
        const no = $('.sc-no', c), se = $('.sc-sec', c);
        if (no) no.textContent = i + 1;
        const sec = +$('input[type=range]', c).value;
        if (se) {
          se.textContent = secText(sec);
          // за 15 секунд качество держится хуже: пусть это будет видно без наведения
          se.style.color = sec > 15 ? 'var(--pink)' : '';
          se.title = `Длительность этой сцены: ${secText(sec)}` + (sec > 15 ? ' · длинный режим: модель обучена до 15 с' : '') + (own ? ` · кусок аудио ${mmss(st + from)}–${mmss(st + to)}` : '');
        }
        /* В клипе герой - трек, поэтому карточка сцены говорит, какой её кусок музыки:
           по этим границам сцены режет «Сцены по треку» и по ним же сцена берёт звук.
           Другим режимам эта строка не нужна - там она пустая, как была. */
        $('.sc-win', c).textContent = (cfg.clipScenes && own && (root._scTrack || st))
          ? 'трек ' + mmss(st + from) + '-' + mmss(st + to) : '';
      });
      root._audioSpans = spans;
      /* Секунды сцен, как их выбрал человек (без округления под кадры): по этой сумме
         «Сохранить общее время клипа» понимает, сколько сцена только что забрала или отдала. */
      root._clipSec = all.reduce((q, c) => q + (+$('input[type=range]', c).value || 0), 0);
      root._fitSliders && root._fitSliders();   // с флагом ползунки держат длину куска, без него - свободны
      const t = total(); $('.lm-total', root).textContent = `≈ ${Math.round(t)} с в итоге`; S.dur = Math.round(t);
      const dur = root._adur;
      const w = $('.lm-warn', root); if (w) { w.hidden = !(own && dur && st + t > dur + 0.5); w.textContent = `Аудио короче, чем нужно: ролик на ${Math.round(t)} с, а от выбранного места в треке осталось ${Math.max(0, Math.round(dur - st))} с. Сократите сцены или начните трек раньше.`; }
      root._renderTL?.(); changed(); onScenes(); refreshStates(); if (root._save && !root._restoring) root._save();
    };
    root._recount = recount;
    root._mode = 'parts'; root._run = Math.random().toString(36).slice(2, 12);
    /* Подпись сцены - это то, что реально уезжает в модель: секунды, текст сцены,
       её фото и песни, общие фото героев, фон ролика и тот клип, который сцена
       продолжает. Раньше здесь лежали только секунды: человек правил промпт или
       менял фото, а сцена всё ещё считалась «готовой», большая кнопка её не звала,
       а следующие сцены продолжали старый клип - и модель дорисовывала по-своему.
       Старые проекты (подпись из одной-двух цифр) сравниваются по-прежнему, только
       по секундам: правка их тоже сделает неготовыми, но весь фильм сам не вскроется. */
    const sig = c => {
      const all = $$('.sc', root), i = all.indexOf(c);
      const ta = (c._win && c._win.ta) || $('textarea', c);
      const nm = a => (a || []).map(x => x ? x.name + ':' + (x.size | 0) : '').join(',');
      const shelf = $$('.ref:not(.frame):not(.own)', $('.rm-imgs', root) || root).filter(r => r._file).map(r => r._file);
      const prev = i > 0 ? all[i - 1] : null;
      const goOn = !!($('.sc-fresh', c) || {}).checked;
      const line = prev && !goOn ? String((prev._done && (prev._done.id || prev._done.url)) || '') : '';
      return JSON.stringify([+$('input[type=range]', c).value, String((ta && ta.value) || '').trim(),
        nm(c._files), nm(c._auds), nm(shelf), nm((root._filmFiles && root._filmFiles()) || []),
        goOn, i === 0 ? String(root._src ? (root._src.id || root._src.file || 1) : '') : line]);
    };
    const secOf = sg => { try { const a = JSON.parse(sg); return a.length === 1 ? a[0] : a[1]; } catch { return null; } };   // old saved projects had [text, seconds, file]
    const sigOk = c => {
      if (!c._done) return false;
      const got = String(c._done.sig || '');
      if (got === sig(c)) return true;
      try { const a = JSON.parse(got); if (Array.isArray(a) && a.length <= 2) return String(secOf(got)) === String(+$('input[type=range]', c).value); } catch (e) { }
      return false;
    };
    function readyUpTo() {   // how many scenes from the start are done and unchanged
      let n = 0; for (const c of $$('.sc', root)) { if (sigOk(c)) n++; else break; } return n;
    }
    function refreshStates() {
      const parts = root._mode === 'parts', ready = readyUpTo();
      $$('.sc', root).forEach((c, i) => {
        $('.sc-act', c).hidden = !parts;
        const done = sigOk(c);
        const stale = c._done && !done;
        $('.sc-state', c).textContent = done ? ', готова, клип в Библиотеке' + (c._done.text != null && c._done.text.trim() !== $('textarea', c).value.trim() ? ' · текст изменён после генерации, клип прежний' : '') : stale ? 'сцену меняли (текст, фото, длина): переделайте эту и все следующие' : i > 0 && !root._canGo(i) ? `сцена ${i} ещё не готова: эта будет сделана как новый план` : '';
        $('.sc-state', c).style.color = done ? 'var(--ok, #7bd88f)' : stale ? 'var(--pink)' : '';
        const b = $('.sc-do', c); b.disabled = false; b.style.opacity = ''; $('.sc-undo', c).hidden = !(root._undo && root._undo.length); b.textContent = done ? 'Переделать' : 'Сделать эту сцену';
        const rg = $('.sc-redogo', c); if (rg) rg.hidden = !(done && parts && i < $$('.sc', root).length - 1);
      });
      const r = $('.lm-reset', root); if (r) r.hidden = !parts || !ready;
      const ch = $('.lm-chain', root); if (ch) { ch.textContent = 'Сделать все сцены'; }   // видимость блока кнопок правит root._memo - одним местом
      root._memo?.();   // the quality and the counting mode are said once, above the run buttons
      root._wBusyPaint?.();   // перерисовка кнопок не должна снимать блокировку пуска на время распознавания
      $('.rm-preview', root)._syncLabel?.();   // and the button shows the scene you are on
      const lf = $('.lm-final', root);
      if (lf) {   // кнопка живёт в блоке запуска: её слот сохраняется, чтобы панель не ездила
        const show = parts && root._q === 'draft' && ready >= $$('.sc', root).length;
        lf.style.visibility = show ? '' : 'hidden'; lf.disabled = !show;
      }
      root._renderTL?.();
      onScenes();
      if (root._save && !root._restoring) root._save();
    }
    root._ready = readyUpTo; root._sig = sig;
    /* Пуск сцены: её прежний клип убирается с глаз в тот же миг, а не когда придёт новый.
       Иначе человек смотрит на старый ролик с плашкой «готово» и не понимает, что расчёт
       уже пошёл. Убирается только показ в сцене - проигрыватель ленты, плашка «готово»,
       «старая версия»; файл на диске и карточка в Библиотеке остаются как были. Старое
       видео не прячется «до лучших времён»: после неудачи оно не вернётся, и это честно -
       сцена всё равно делается заново. */
    root._clearRun = (from, to) => {
      const cards = $$('.sc', root);
      const a = Math.max(0, from | 0), b = to === 'end' ? cards.length - 1 : Math.max(a, to | 0);
      let n = 0;
      for (let i = a; i <= b && i < cards.length; i++) {
        const c = cards[i]; if (!c) continue;
        if ((c._dn && (c._dn.draft || c._dn.final)) || (c._old && (c._old.draft || c._old.final))) n++;
        c._dn = { draft: null, final: null }; c._old = null;
      }
      /* Перерисовываем и когда в памяти клипа не было: плеер ленты мог держать прежний ролик
         (например, после возврата проекта), а человек судит о сбросе именно по картинке. */
      renderTL(); showClip(); refreshStates();
      if (root._save && !root._restoring) root._save();
      return n;
    };
    root._canGo = i => i === 0 || freshAt()[i] || sigOk($$('.sc', root)[i - 1]);   // a scene may start when it needs no previous one, or the previous one is ready
    S.onSizeChange = kind => {   // another size (or format): the ready scenes were made in the old one, they stay on the ribbon as an old version
      const modes = kind === 'aspect' ? ['draft', 'final'] : [root._q]; let any = false;
      $$('.sc', root).forEach(c => modes.forEach(m => { if (c._dn[m]) { c._old = { ...(c._old || {}), [m]: c._dn[m] }; c._dn[m] = null; any = true; } }));
      root._paintQ?.(); refreshStates(); root._renderTL?.();
      if (any) toast('Размер изменён. Готовые сцены остались на ленте как «старая версия»: сделайте их заново в новом размере.');
    };
    root._chainPart = null;   // scene number started by "make all scenes in a row": only its result starts the next one
    root._chainAll = null;    // «Сделать все сцены»: идти по индексам 0..N, не пропуская готовые
    const made = c => !!(c && (sigOk(c) || (c._dn && (c._dn.draft || c._dn.final))));   // у сцены уже есть клип
    const chainNext = () => {
      const all = $$('.sc', root);
      /* Кнопка «Сделать все сцены» не имеет права пропускать готовые сцены: она обещает
         переделать ВСЕ. Поэтому для неё следующий шаг - номер только что готовой сцены плюс
         один, а не «первая неготовая» (readyUpTo на ленте, где всё готово, сразу выдаёт конец,
         и кнопка ограничивалась одной сценой). Одиночный пуск сцены идёт по-прежнему. */
      const k = root._chainAll ? (root._chainPart == null ? 0 : root._chainPart + 1) : readyUpTo();
      /* Пустые сцены, пройденные молча, - чтобы сказать о них один раз в конце. */
      const skipSay = () => {
        const s = root._chainSkip || []; root._chainSkip = null;
        return s.length ? ' Без ' + s.length + ' пустых сцен: ' + s.join(', ') + '-я. Опишите их и запустите сцену под её текстом.' : '';
      };
      if (root._chainEnd != null && k > root._chainEnd) {
        const s = skipSay();
        root._chainPart = null; root._chainEnd = null; root._chainAll = null;
        if (s) toast(s.trim());
        return;
      }
      if (k >= all.length) {
        root._chainPart = null; root._chainEnd = null; root._chainAll = null;
        toast('Все описанные сцены готовы. Клипы лежат в Библиотеке: склейте их в «Монтаже». Память всё ещё держит ComfyUI - «Освободить память» в карточке сцен.' + skipSay());
        return;
      }
      if (!all[k].querySelector('textarea').value.trim()) {
        /* Пустая сцена не имеет права останавливать всю ленту: «Сделать все сцены» делает те,
           что описаны. Одиночный пуск без текста по-прежнему говорит причину сразу. */
        (root._chainSkip = root._chainSkip || []).push(k + 1);
        if (!root._chainAll) { root._chainPart = null; root._chainAll = null; toast(`Сцена ${k + 1} пустая: опишите её, и нажмите «Сделать все сцены» снова.`); return; }
        root._chainPart = k;
        return chainNext();
      }
      if (root._chainAll && made(all[k])) all[k]._var = (all[k]._var || 0) + 1;   // новый вариант, а не молча затёртый прежний клип
      root._chainPart = k; root._target = k; $('.go', $('.rm-preview', root)).click();
    };
    root._chainFail = msg => {   // стоп цепочки с внятной причиной вместо тишины
      if (root._chainPart == null) return;
      const num = root._chainPart + 1;
      root._chainPart = null; root._chainEnd = null; root._chainAll = null;
      const txt = `Сцена ${num} из ${$$('.sc', root).length} не получилась: ${msg}`;
      /* «Сделать все сцены» всегда ведёт ленту с первой сцены (см. chainNext), поэтому здесь
         честно говорим, чем продолжение заплатит, и даём более дешёвый путь - одну сцену. */
      warn(txt + ' - цепочка остановлена. Почините причину, а потом либо «Сделать все сцены» - она пойдёт с первой '
                + 'сцены, а готовые пересчитаются в новый вариант; либо «Сделать эту сцену» под её текстом, '
                + 'и дальше по сцене той же кнопкой.'); warnSoon('Внимание', 900);
    };
    root._chainNext = chainNext;
    $('.lm-chain', root).onclick = () => {
      if (root._wBusyBlock()) return;   // слова ещё слушаются: цепочка ушла бы без слов
      if (root._mode !== 'parts') return;
      /* вторая тычка по той же кнопке не должна заводить второй заказ той же сцены */
      if (root._chainPart != null && QUEUE.some(j => j.mode === cfg.mode && (j.state === 'queued' || j.state === 'running'))) {
        toast('Сцены уже делаются подряд: жду сцену ' + (root._chainPart + 1)); return;
      }
      const all = $$('.sc', root);
      if (!all.length) { toast('Сцен нет: сначала напишите сценарий или добавьте сцену'); return; }
      const first = all.findIndex(c => (c.querySelector('textarea').value || '').trim());
      if (first < 0) { toast('Все сцены пустые: опишите хотя бы одну, и нажмите «Сделать все сцены» снова.'); return; }
      /* Кнопка называется «Сделать ВСЕ сцены» - она ведёт ленту с первой до последней,
         даже если все сцены уже готовы. Прежнее «переделать выбранную» оставляло человеку
         ощущение, что кнопка запустила «только третью». Пустые сцены лента проходит молча
         и называет их в конце: из-за одной пустой карточки вся лента не вставала. */
      root._chainEnd = null; root._chainAll = true; root._chainPart = first - 1;
      root._chainSkip = first > 0 ? all.slice(0, first).map((_, i) => i + 1) : [];
      chainNext();
      toast('Переделываем все сцены заново: с первой до последней (' + all.length + ')'
        + (first > 0 ? ', пропущено пустых в начале: ' + first : '') + ', даже если клип уже есть.');
    };
    root._next = () => { const n = $$('.sc', root).length; return Math.min(n - 1, root._target != null ? root._target : readyUpTo()); };
    S.len = () => { if (root._mode !== 'parts') return total(); const r = $$('.sc input[type=range]', root)[root._next()]; return r ? +r.value : total(); };
    root._src = null;
    const lastFrameFile = async file => {   // the last picture of a video file from the computer
      // ask the program first: it has a real decoder, so HEVC and odd containers work there
      try {
        const r = await fetch('/api/video/lastframe?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
        if (r.ok) { const b = await r.blob(); if (b && b.size > 512) return new File([b], 'last_frame.png', { type: 'image/png' }); }
      } catch (e) { /* the window method below still has a chance */ }
      const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.src = URL.createObjectURL(file);
      const fail = new Error(`Браузер не открыл это видео (${file.name}): обычно так ведут себя HEVC или редкий контейнер. Сохраните его как MP4 (H.264).`);
      const open = await new Promise(res => { v.onloadedmetadata = () => res(true); v.onerror = () => res(false); setTimeout(() => res(v.readyState > 0), 15000); });
      if (!open) { URL.revokeObjectURL(v.src); throw fail; }
      // some files (webm especially) do not know their length until you ask for the end
      if (!isFinite(v.duration) || !v.duration) {
        v.currentTime = 1e6;
        await new Promise(res => { v.ondurationchange = () => res(); setTimeout(res, 4000); });
      }
      v.currentTime = Math.max(0, (v.duration || 1) - 0.12);
      await new Promise(res => { v.onseeked = res; setTimeout(res, 4000); });
      if (!v.videoWidth || !v.videoHeight) { URL.revokeObjectURL(v.src); throw fail; }
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext('2d').drawImage(v, 0, 0);
      const blob = await new Promise(r => c.toBlob(r, 'image/png')); URL.revokeObjectURL(v.src);
      if (!blob) throw fail;
      return new File([blob], 'last_frame.png', { type: 'image/png' });
    };
    // the last frame of a continued video is a picture of its own: it stands in front of your five,
    // is not one of them and cannot be called by a number - it just always goes to the model
    const frameTile = async file => {
      let tile = $('.srf', imgsEl);
      if (!tile) {
        tile = document.createElement('div'); tile.className = 'srf';
        tile.innerHTML = '<img alt=""><i class="srfl">кадр видео</i>';
        imgsEl.prepend(tile);
      }
      $('img', tile).src = URL.createObjectURL(file);
      root._srcFrame = tile; root._srcFrameFile = file;
      $$('.sc', root).forEach(x => x._counter?.());
      return tile;
    };
    root._ensureFrame = async () => {
      /* The last frame of the base video is what a continuation really starts from, so it must be
         visible - not only when you pick the video by hand, but after a project is reopened from the
         library and after the Agent hands a video over. One door for all of them. */
      const s = root._src; if (!s) return null;
      if (root._srcFrame && root._srcFrame.isConnected) return root._srcFrame;
      try {
        const f = s.file instanceof File ? s.file
          : s.id ? await libToFile((typeof LIB !== 'undefined' ? LIB : []).find(x => x.id === s.id)) : null;
        if (!(f instanceof File)) return null;
        return await frameTile(await lastFrameFile(f));
      } catch { return null; }
    };
    root._setSrc = (src, fresh = true) => {   // src: { id } of a library clip or { file } from the computer; null removes it
      root._src = src || null;
      /* Продолжение готового ролика выбирает человек руками, и только на этот запуск.
         Отмечаем это: пластинка, вернувшаяся из сохранённого проекта, свежей не считается. */
      root._srcFresh = !!src && !!fresh;
      $('.lm-src', root).hidden = !src; $('.lm-srcname', root).textContent = src ? src.name : '';
      $('.lm-srcx', root).hidden = !src;   // the button stands with the source buttons, so it hides itself
      if (!src && root._srcFrame) { root._srcFrame?.remove?.(); root._srcFrame = null; root._srcFrameFile = null; $$('.sc', root).forEach(x => x._counter?.()); }   // the frame tile leaves together with the video
      if (src && fresh) { root._run = Math.random().toString(36).slice(2, 12); $$('.sc', root).forEach(c => { c._dn = { draft: null, final: null }; }); }
      if (src) setMode('parts');
      $('.lm-mode [data-m="all"]', root).disabled = !!src;
      if (src && root._base !== 'cont') { root._base = 'cont'; setBase('cont'); }
      if (src) root._ensureFrame();   // the frame in front of the photos belongs to the base, whoever set it   // a saved project that continues a video shows that choice
      refreshStates();
    };
    // nine pictures in a scene, counted from the text; a chip for a picture the text does not call
    // has no right to add itself when all nine places are taken
      root._free = (k, sc) => {
      if (!sc || !sc._used) return true;
      const cap = sc._cap || 9;
      if (sc._used.size < cap || sc._used.has(k)) return true;
      toast(`В сцене занято все ${cap} мест${sc._frame ? ' (кадр вашего видео идёт отдельно)' : ''}. Уберите из текста другой тег - тогда это фото освободит себе место.`);
      return false;
    };
    root._takeVideo = async f => {
      /* The base video of a continuation, whole: the file, the mode that continues it, and the last
         frame standing in front of your photos. The Agent hands videos over the same door, so the
         frame appears there too - before, the transfer only remembered the file. */
      let frame = null, why = '';
      try { frame = await lastFrameFile(f); } catch (err) { why = err.message; }
      root._setSrc({ file: f, name: f.name });   // the video itself is usable even when its last frame cannot be read
      if (frame) await frameTile(frame);
      return { frame, why };
    };
    $('.lm-srcx', root).onclick = () => root._setSrc(null);
    // the same continuation can be taken from what you already made here
    const useLibVideo = async it => {
      root._setSrc({ id: it.id, name: (it.label || it.prompt || it.sub || 'видео из Библиотеки').slice(0, 50) });
      if (root._base !== 'cont') setBase('cont');
      if (await root._ensureFrame()) toast('Взяли видео из Библиотеки: его последний кадр встал отдельной плиткой перед вашими фото, ваших мест 8.');
      else toast('Видео принято. Последний кадр прочитать не удалось - добавьте изображения героя и места сами.');
    };
    $('.lm-srclib', root).onclick = () => {
      let m = $('#lmLibM'); if (!m) { m = document.createElement('div'); m.className = 'modal'; m.id = 'lmLibM'; document.body.append(m); }
      m.hidden = false;
      // a lot of older records carry no kind at all: anything that is not a picture continues a scene
      const vids = LIB.filter(it => !it.missing && it.url && it.kind !== 'image').sort((a, b) => (b.date || 0) - (a.date || 0)).slice(0, 120);
      m.innerHTML = '<div class="box" style="padding:20px;max-height:80vh;overflow:auto"><div class="card-h"><h3>Продолжить видео из Библиотеки</h3><button class="btn" data-x type="button">Закрыть</button></div>'
        + (vids.length ? `<div class="cw-pickgrid">${vids.map(it => `<button class="cw-th" data-id="${it.id}" type="button" title="${esc((it.prompt || '').slice(0, 90))}" style="width:100%;aspect-ratio:auto;display:block;padding:0;overflow:hidden;text-align:left">
            <span style="display:block;height:96px;background:#0d0d10"><video src="${it.url}#t=0.5" preload="metadata" muted loop playsinline style="width:100%;height:100%;object-fit:cover;display:block"></video></span>
            <span style="display:block;padding:7px 9px"><b>${it.date ? new Date(it.date).toLocaleDateString('ru-RU') : 'без даты'}</b>${it.label || it.sub ? `<small class="hint" style="display:block">${esc((it.label || it.sub || '').slice(0, 34))}</small>` : ''}<small class="hint" style="display:block;font-size:11px">${esc((it.prompt || '').slice(0, 48))}</small></span></button>`).join('')}</div>`
          : '<div class="hint" style="padding:20px 4px">Видео в Библиотеке пока нет - загрузите с компьютера.</div>') + '</div>';
      m.onclick = ev => {
        if (ev.target === m || ev.target.closest('[data-x]')) { m.hidden = true; return; }
        const th = ev.target.closest('.cw-th'); if (!th) return;
        const it = LIB.find(x => x.id === th.dataset.id); if (!it) return;
        m.hidden = true; useLibVideo(it);
      };
    };
    $('.lm-srcfile', root).onchange = async e => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try {
        const { frame, why } = await root._takeVideo(f);
        if (frame) toast('Видео загружено. Его последний кадр встал отдельной плиткой перед вашими фото (помечен «кадр видео»), выбрать его номером нельзя - ваших мест 8.');
        else toast((why || 'Кадр взять не удалось') + ' Видео принято - сцена продолжит его, но кадр отдельной плиткой не встал: ваших мест тогда 9.');
      } catch (err) { toast(err.message); }
    };
    /* Подгонка длин сцен, которые вернул Сценарист, к тому, что выбрал человек: каждая
       сцена в границах min..max, сцен не больше cnt, а их общая длина равна длине куска
       W, когда она известна (клип режут из трека, и хвост или пустое место в конце ни к
       чему). Секунды перетекают между сценами: короткая растёт первой, длинная
       укорачивается первой, поэтому порядок сцен и их тексты не меняются. Число сцен
       функция умеет только сокращать - самая короткая отдаёт свои секунды соседней, - и
       никогда не растит, так что предел ленты SCENES_MAX ей не страшен. Верхнюю границу
       человек задал сам, и выше неё длины не поднимаются. */
    const fitScenes = (sc, W, mn, mx, cnt) => {
      mn = Math.min(mn, mx); mx = Math.max(mn, mx);
      sc.forEach(x => { x.sec = Math.max(mn, Math.min(mx, Math.round(x.sec) || mn)); });
      const sum = () => sc.reduce((q, x) => q + x.sec, 0);
      while (cnt && sc.length > cnt && sc.length > 1) {   // сцен больше, чем просили: самая короткая уходит к соседней
        let k = 0;
        sc.forEach((x, i) => { if (x.sec < sc[k].sec) k = i; });
        const gone = sc.splice(k, 1)[0], nb = sc[Math.max(0, k - 1)];
        nb.sec = Math.min(mx, nb.sec + gone.sec);
      }
      if (!W) return sc;
      W = Math.round(W);
      while (sc.length > 1 && sum() - sc[sc.length - 1].sec >= W) sc.pop();   // сцены, начинающиеся за концом куска
      let diff = W - sum();
      for (let g = 0; g < 400 && diff !== 0; g++) {   // по секунде за разом
        const order = sc.map((x, i) => i).sort((a, b) => diff > 0 ? sc[a].sec - sc[b].sec : sc[b].sec - sc[a].sec);
        let moved = false;
        for (const i of order) {
          if (diff > 0 && sc[i].sec < mx) { sc[i].sec++; diff--; moved = true; }
          else if (diff < 0 && sc[i].sec > mn) { sc[i].sec--; diff++; moved = true; }
          if (!diff) break;
        }
        if (!moved) break;   // все сцены упёрлись в выбранные границы: двигать нечем
      }
      while (sc.length > 1 && sum() - sc[sc.length - 1].sec >= W) sc.pop();
      return sc;
    };
    /* Куски между маркерами. Красная линия - это начало сцены, и правка длины сцены его
       не сдвигает: секунды перекладываются внутри своего куска. Кусок, который программа
       разбила сама (дальше 25 с модель в сцену не смотрит), правится руками как обычные
       сцены - просто все они держат длину куска. Маркеров нет - весь клип один кусок,
       и правится всё. */
    const scSec = i => +(($('input[type=range]', $$('.sc', root)[i]) || {}).value) || 0;
    const scSecs = () => $$('.sc', root).map(c => +($('input[type=range]', c) || {}).value || 0);
    /* Расложить total секунд по сценам одного куска: пропорционально тому, что было,
       с пределами сцены (3 с снизу, 15 с, или 25 с со своим флагом). Остаток, который
       некуда положить, возвращается числом секунд - о нём говорится прямо. */
    const pieceFit = (idxs, total) => {
      const cards = $$('.sc', root);
      const rgs = idxs.map(i => $('input[type=range]', cards[i]));
      if (!rgs.length || rgs.some(r => !r)) return 0;
      const caps = idxs.map(i => window.sceneCap(cards[i]) || SCENE_MAX);
      const cur = idxs.map(scSec), sum = cur.reduce((a, b) => a + b, 0) || rgs.length;
      const T = Math.max(3 * rgs.length, Math.round(total));
      const v = rgs.map((r, k) => Math.max(3, Math.min(caps[k], Math.round(cur[k] * T / sum))));
      let diff = T - v.reduce((a, b) => a + b, 0);
      for (let g = 0; g < 800 && diff; g++) {   // по секунде за разом, от самой короткой
        const ord = v.map((x, k) => k).sort((a, b) => diff > 0 ? v[a] - v[b] : v[b] - v[a]);
        let moved = false;
        for (const k of ord) {
          if (diff > 0 && v[k] < caps[k]) { v[k]++; diff--; moved = true; }
          else if (diff < 0 && v[k] > 3) { v[k]--; diff++; moved = true; }
          if (!diff) break;
        }
        if (!moved) break;   // все сцены куска упёрлись в свой предел
      }
      rgs.forEach((r, k) => { r.value = String(v[k]); });
      return Math.abs(diff);
    };
    /* Ответ Сценариста лёг поверх разметки человека: сцены ответа относятся к кускам между
       линиями ПО ПОРЯДКУ, а не по секундам агента - он никогда не укладывает свою сумму
       в длину трека, и из-за этого кусок мог остаться без своей сцены (карточка с таймингом
       и пустым текстом). Если сцен в ответе не меньше, чем кусков, каждому куску достаётся
       хотя бы одна; лишние внутри куска сливаются в текст, недостающие - пустая сцена, и
       про то говорится прямо. Секунды карточек задаёт кусок, а не числа агента. */
    const fitListToPieces = (list, marks, d) => {
      const mk = (marks || []).map(t => Math.round(t * 10) / 10).filter(t => t > 0 && t < d).sort((a, b) => a - b);
      if (!(d > 0) || !mk.length || !list.length) return null;
      const edges = [0].concat(mk, [d]);
      const P = edges.length - 1, K = list.length;
      const lens = []; for (let p = 0; p < P; p++) lens.push(Math.max(.1, edges[p + 1] - edges[p]));
      const sumL = lens.reduce((a, b) => a + b, 0) || P;
      const minEach = K >= P ? 1 : 0;
      const give = lens.map(l => Math.max(minEach, Math.round(K * l / sumL)));
      let diff = K - give.reduce((a, b) => a + b, 0);
      for (let g = 0; g < 400 && diff; g++) {   // остаток - куску, у которого больше всего прав на него
        const ord = lens.map((l, p) => p).sort((a, b) => diff > 0 ? (give[b] / lens[b]) - (give[a] / lens[a]) : give[a] - give[b]);
        let moved = false;
        for (const p of ord) {
          if (diff > 0) { give[p]++; diff--; moved = true; }
          else if (diff < 0 && give[p] > minEach) { give[p]--; diff++; moved = true; }
          if (!diff) break;
        }
        if (!moved) break;
      }
      const own = [];
      let cur = 0;
      for (let p = 0; p < P; p++) { own[p] = []; for (let j = 0; j < give[p] && cur < K; j++, cur++) own[p].push(cur); }
      while (cur < K) (own[P - 1] = own[P - 1] || []).push(cur++);   // хвост ответа - в последний кусок
      /* Сцен в куске столько, сколько требует правило куска (минимум сцен с пределом
         25 с), а не столько, сколько их напридумывал Сценарист: иначе в шестисекундный
         кусок вставали две сцены по 3 с, и разметка сыпалась. Лишние тексты
         сливаются в один, нехватка остаётся пустой сценой - про то говорится прямо. */
      const out = [], notes = [];
      for (let p = 0; p < edges.length - 1; p++) {
        const len = Math.max(3, Math.round((edges[p + 1] - edges[p]) * 10) / 10);
        const k = pieceScenes(len).k;
        const idxs = own[p] || [];
        if (!idxs.length) notes.push('между ' + secText(edges[p]) + ' и ' + secText(edges[p + 1]) + ' с ни одной сцены ответа не осталось - сцена пуста');
        else if (idxs.length > k) notes.push('кусок ' + secText(len) + ': сцен ответа ' + idxs.length + ', а по правилу хватает ' + k + ' - тексты слиты');
        else if (idxs.length < k) notes.push('куску ' + secText(len) + ' нужно ' + k + ' сцен, в ответе ' + idxs.length + ' - недостающие пустые');
        const per = Math.round((len / k) * 10) / 10;
        for (let j = 0; j < k; j++) {
          const mine = idxs.filter((q, i) => i % k === j);
          const item = Object.assign({}, list[mine.length ? mine[0] : 0] || {});
          item.sec = j === k - 1 ? Math.round((len - per * (k - 1)) * 10) / 10 : per;
          item.prompt = mine.length > 1
            ? mine.map(q => (list[q] || {}).prompt || '').filter(Boolean).join('\n\n')
            : (mine.length ? ((list[mine[0]] || {}).prompt || '') : '');
          item._piece = p;
          out.push(item);
        }
      }
      return { list: out, notes, pieces: edges.length - 1, lens: out.map(x => x.sec), pieceLens: edges.slice(1).map((x, i) => Math.round((x - edges[i]) * 10) / 10) };
    };
    /* «Сохранить общее время клипа»: правка одной сцены не меняет длины клипа - разница
       перетекает в сцены своего куска. Сначала идут сцены после этой, потом - до неё
       (дальше начала куска не уйти: там маркер). Уперлась в свой предел (15 с, или 25 с
       с флагом «25 с») - секунды идут дальше по порядку; если и они не берут, остаток
       показывается честно. Порядок сцен и их тексты не меняются. */
    const cascadeFrom = idx => {
      const cards = $$('.sc', root), rgs = cards.map(cc => $('input[type=range]', cc));
      if (idx < 0 || cards.length < 2 || !root._clipSec || rgs.some(r => !r)) return;
      const now = rgs.reduce((q, r) => q + (+r.value || 0), 0);
      /* Разница берётся в десятых: шаг шкалы с флагом - тоже десятые, а округление до целой
         секунды съедало каждый шаг перетаскивания (0,1 с -> 0), пересчёт тут же обновлял
         запас, и сцены одного куска жили независимо - «связь не работает вообще». */
      let need = Math.round((now - root._clipSec) * 10) / 10;   // > 0: правка добавила секунд - следующие отдают; < 0: принимают
      if (Math.abs(need) < .05) return;
      const secs = scSecs(), old = secs.slice();
      /* Кусок ищется по Секундам ДО правки: правка сдвинула границу своей сцены, и
         искать линию по уже сдвинутым секундам значило бы «потерять» маркер и залезть
         в чужой кусок - начало сцены на линии тогда уехало бы. */
      old[idx] = Math.max(0, old[idx] - need);
      const grp = pieceRanges(old).find(p => idx >= p.from && idx <= p.to) || { from: 0, to: cards.length - 1 };
      const order = [];
      for (let i = idx + 1; i <= grp.to; i++) order.push(i);
      for (let i = idx - 1; i >= grp.from; i--) order.push(i);
      for (const i of order) {
        if (!need) break;
        const cc = cards[i], r = rgs[i], v = +r.value || 0;
        /* Границы берутся у самой шкалы: с флагом ей заданы пол и потолок куска, и лезть за
           них нельзя - браузер всё равно вернул бы значение обратно, а остаток повис бы. */
        const lo = +r.min > 0 ? +r.min : 3, hi = +r.max > 0 ? +r.max : (window.sceneCap(cc) || SCENE_MAX);
        if (need > 0) {
          const take = Math.min(need, Math.max(0, Math.round((v - lo) * 10) / 10));
          if (take > 0) { r.value = String(Math.round((v - take) * 10) / 10); need = Math.round((need - take) * 10) / 10; }
        } else {
          if (hi < 25 && v - need > 15) window.sceneLongOn(cc, true);   // длиннее 15 сцена умеет только со своим флагом
          const cap = Math.max(window.sceneCap(cc) || SCENE_MAX, hi), give = Math.min(-need, Math.max(0, Math.round((cap - v) * 10) / 10));
          if (give > 0) { r.value = String(Math.min(cap, Math.round((v + give) * 10) / 10)); need = Math.round((need + give) * 10) / 10; }
        }
      }
      root._cascadeMoved = true;
      root._cascadeLeft = Math.abs(need);
      root._cascadeMarked = (root._clMarks || []).length > 0;
    };
    /* Куски как их видит страница: сцены, собранные между маркерами. Маркер считается
       стоящим на границе, если он на ней стоит (в пределах 1,5 с - линия тянется
       рукой). Маркеров нет - один кусок на весь клип, и правится всё.
       Возвращает [{ from, to }] - индексы первой и последней сцены куска. */
    const boundarySecs = secs => {
      const bnd = []; let acc = 0;
      secs.forEach((v, i) => { if (i < secs.length - 1) { acc += v; bnd.push(acc); } });
      return bnd;
    };
    const pieceRanges = secs => {
      const cards = $$('.sc', root);
      if (cards.length < 2) return [{ from: 0, to: Math.max(0, cards.length - 1) }];
      const cuts = markerCuts(secs);
      if (!cuts.length) return [{ from: 0, to: cards.length - 1 }];
      const edges = [0].concat(cuts.map(k => k + 1)).concat([cards.length]);
      const out = [];
      for (let p = 0; p < edges.length - 1; p++) if (edges[p + 1] > edges[p]) out.push({ from: edges[p], to: edges[p + 1] - 1 });
      return out.length ? out : [{ from: 0, to: cards.length - 1 }];
    };
    /* Индексы границ сцен, на которых стоят линии (граница k - это после сцены k;
       секунды сцен - секунды трека, «Начать с» в них не входит). */
    const markerCuts = secs => anchorPairs(secs).map(o => o.k).sort((a, b) => a - b);
    const anchorPairs = secs => {
      const marks = (root._clMarks || []).slice().sort((a, b) => a - b);
      if (!marks.length) return [];
      const bnd = boundarySecs(secs);
      const out = [];
      marks.forEach((m, j) => {
        let best = -1, bd = 1.5;
        bnd.forEach((b, k) => { const dd = Math.abs(b - m); if (dd < bd) { bd = dd; best = k; } });
        if (best >= 0 && !out.some(o => o.k === best)) out.push({ j, k: best });
      });
      return out.sort((a, b) => a.k - b.k);
    };
    /* Снимок привязки: берётся в тот миг, когда линию берут рукой. Дальше линия едет,
       а привязка «линия j - граница k» остаётся: иначе сдвинутая линия на первом же
       движении «потеряла бы» свою сцену и куски переложились бы не туда. */
    root._markAnchors = () => anchorPairs(scSecs());
    /* Меньше 3 с сцена не собирается, поэтому и кусок между линиями (как и от края
       трека до линии) короче 3 с быть не может: такую линию не ставим и не пускаем в
       это место при перетаскивании. Пустая строка - можно, строка - почему нельзя. */
    const MARK_MIN = 3;
    root._markMin = MARK_MIN;
    root._markClash = (t, list, d) => {
      if (!(d > 0)) return '';
      /* Кусок, из которого собирается клип, - выделенное место дорожки, а не весь файл:
         правило 3 с меряется от его краёв, иначе у границы выделения оставался хвост,
         в сцену не влезающий. */
      const sel = (root._clSel && root._clSel[1] - root._clSel[0] > 2) ? root._clSel : [0, d];
      const near = (list || []).map(x => Math.abs(x - t)).sort((a, b) => a - b)[0];
      if (t - sel[0] < MARK_MIN) return 'от начала куска меньше ' + MARK_MIN + ' с';
      if (sel[1] - t < MARK_MIN) return 'до конца куска меньше ' + MARK_MIN + ' с';
      if (near != null && near < MARK_MIN) return 'до соседней линии меньше ' + MARK_MIN + ' с';
      return '';
    };
    /* Длина куска между линиями - единственная правда о времени клипа: левый край - линия
       (или начало выделенного куска), правый - линия (или его конец). Брать её из суммы
       карточек нельзя: тогда ограничение кормит само себя и шкалы схлопываются. */
    const t10 = v => Math.round(v * 10) / 10;
    const pieceEdges = secs => {
      const markAt = {};
      anchorPairs(secs).forEach(o => { const m = (root._clMarks || [])[o.j]; if (m != null) markAt[o.k] = m; });
      const sel = (root._clSel && root._clSel[1] > root._clSel[0]) ? root._clSel : null;
      const a0 = sel ? sel[0] : 0;
      const b0 = sel ? sel[1] : (+root._scTrack || 0);
      const sumTo = i => { let s = 0; for (let k = 0; k <= i && k < secs.length; k++) s += secs[k]; return s; };
      return pieceRanges(secs).map(g => {
        const left = markAt[g.from - 1] != null ? markAt[g.from - 1] : (g.from === 0 ? a0 : sumTo(g.from - 1));
        let right = markAt[g.to] != null ? markAt[g.to] : (g.to === secs.length - 1 ? b0 : sumTo(g.to));
        if (!(right > left)) right = b0 > left ? b0 : sumTo(g.to);
        const k = g.to - g.from + 1;
        return { from: g.from, to: g.to, left, right, len: t10(Math.max(3 * k, right - left)) };
      });
    };
    const pieceAt = (edges, i) => edges.find(e => i >= e.from && i <= e.to) || null;
    /* Сколько сцен нужно куску длиной L и какими им быть:
       до 15 с   - одна обычная сцена;
       15-25 с   - ОДНА сцена с флагом «25 с» (модель тянет 25 с, резать пополам незачем);
       больше 25 с - МИНИМАЛЬНОЕ число сцен с пределом 25 с: 30 с = 2 х 15, 40 с = 2 х 20,
       60 с = 3 х 20. Делится поровну - так не остаётся хвоста короче 3 с. */
    const pieceScenes = L => {
      const l = +L || 0;
      if (!(l > 0)) return { k: 0, sec: 0, long: false };
      const k = Math.max(1, Math.ceil(l / SCENE_MAX_LONG)), sec = t10(l / k);
      return { k, sec, long: sec > SCENE_MAX };
    };
    root._pieceScenes = pieceScenes;
    /* Убрать сцену внутри куска можно, только если кусок раскладывается на оставшиеся
       сцены. Иначе привязанная к маркеру сцена остаётся на месте: без неё разметка
       сыплется, а человек потом пересобирает весь клип. */
    root._removeGuard = idx => {
      if (!(cfg.clipScenes && root._keepLim && root._keepLim())) return '';
      const cs = $$('.sc', root);
      if (cs.length < 2) return '';
      const e = pieceAt(pieceEdges(scSecs()), Math.max(0, Math.min(cs.length - 1, idx | 0)));
      if (!e) return '';
      const left = e.to - e.from;   // столько сцен останется в куске
      if (left < 1) return 'В куске между линиями осталась одна сцена: убрать её нельзя, кусок без сцены не соберётся. Чтобы убрать сцену совсем, выключите флаг «Сохранить общее время клипа».';
      const need = pieceScenes(e.len).k;
      if (left < need) return 'Сцена привязана к маркеру: кусок ' + secText(e.len) + ' требует минимум ' + need + ' сцен, а после удаления останется ' + left + ' - разметка собьётся. Выключите флаг «Сохранить общее время клипа» (в «Сценарии», под кнопками) - тогда сцену можно убрать.';
      return '';
    };
    /* Границы кусков между линиями (линии уже отфильтрованы правилами волны). */
    const pieceBounds = (mk, dd) => {
      const e = [0].concat((mk || []).filter(t => t > 0 && t < dd).sort((a, b) => a - b), [dd]), out = [];
      for (let i = 0; i + 1 < e.length; i++) out.push([t10(e[i]), t10(e[i + 1])]);
      return out;
    };
    root._pieceBounds = pieceBounds;
    /* Разложить len секунд между сценами from..to поровну, но в пределах сцены: кусок 60 с
       на три сцены даёт по 20 с, а сцена длиннее 15 с (25 с с флагом «25 с») не собирается -
       остаток расходится по тем, у кого ещё есть место. Возвращает, сколько некуда положить. */
    const splitRange = (from, to, len) => {
      const cs = $$('.sc', root), idxs = [];
      for (let i = from; i <= to && i < cs.length; i++) if ($('input[type=range]', cs[i])) idxs.push(i);
      if (!idxs.length) return 0;
      /* Сцене длиннее 15 с нужен флаг «25 с» - включаем его сами: без него шкала не
         пустила бы дальше 15 с, и секунды куска «некуда положить» оказались бы враньём. */
      const each = t10(len / idxs.length);
      if (each > SCENE_MAX && each <= SCENE_MAX_LONG) idxs.forEach(i => {
        try { if ((window.sceneCap(cs[i]) || SCENE_MAX) <= SCENE_MAX) { window.sceneLongOn(cs[i], true); cs[i]._longFlagged = 1; } } catch (e) { }
      });
      const caps = idxs.map(i => window.sceneCap(cs[i]) || SCENE_MAX);
      const v = idxs.map((i, j) => Math.min(caps[j], Math.max(MARK_MIN, each)));
      let diff = t10(len - v.reduce((a, b) => a + b, 0));
      for (let g = 0; g < 200 && Math.abs(diff) >= .05; g++) {
        const ord = v.map((x, j) => j).sort((a, b) => diff > 0 ? v[a] - v[b] : v[b] - v[a]);
        let moved = false;
        for (const j of ord) {
          if (diff > .04 && v[j] < caps[j]) { const step = Math.min(diff, t10(caps[j] - v[j])); v[j] = t10(v[j] + step); diff = t10(diff - step); moved = true; }
          else if (diff < -.04 && v[j] > MARK_MIN) { const step = Math.min(-diff, t10(v[j] - MARK_MIN)); v[j] = t10(v[j] - step); diff = t10(diff + step); moved = true; }
          if (Math.abs(diff) < .05) break;
        }
        if (!moved) break;
      }
      idxs.forEach((i, j) => { const r = $('input[type=range]', cs[i]); r.value = String(v[j]); });
      return Math.abs(diff);
    };
    root._splitRange = splitRange;
    /* «+» в клипе не приносит своих секунд: кусок делится поровну между своими сценами.
       Если на сцену выходит меньше 3 с - добавление блокируется, короче сцена не строится. */
    root._piecePlan = idx => {
      const cards = $$('.sc', root), secs = scSecs();
      if (!cards.length) return null;
      const e = pieceAt(pieceEdges(secs), Math.max(0, Math.min(cards.length - 1, idx | 0)));
      if (!e || !(e.len > 0)) return null;
      const k = (e.to - e.from + 1) + 1;
      if (e.len / k < MARK_MIN) return { len: e.len, block: 'Кусок ' + secText(e.len) + ' на ' + k + ' сцены не делится: на каждую выходит меньше ' + MARK_MIN + ' с, а короче сцена не собирается. Поставьте линию - она разобьёт кусок.' };
      return { len: e.len, each: t10(Math.floor((e.len / k) * 10) / 10), split: () => splitRange(e.from, e.to + 1, e.len) };
    };
    /* Убрали сцену - кусок не изменился: его секунды делятся между оставшимися поровну,
       иначе из куска 26 с после удаления сцены осталось бы 16, а волна бы молчала. */
    root._resplitPiece = idx => {
      if (!(cfg.clipScenes && root._keepLim && root._keepLim())) return;
      const cs = $$('.sc', root); if (!cs.length) return;
      const e = pieceAt(pieceEdges(scSecs()), Math.max(0, Math.min(cs.length - 1, idx | 0)));
      if (!e || !(e.len > 0)) return;
      if (e.len / (e.to - e.from + 1) < MARK_MIN) return;
      splitRange(e.from, e.to, e.len);
    };
    /* Линии на волне передвинули (или нажали «Сохранить» в редакторе аудио), а привязанных
       сцен программа не нашла - например, сцены построены без флага. Кусок всё равно остаётся
       куском: его секунды делятся между его сценами заново, иначе тайминги живут старыми
       границами, а волна уже другая. */
    root._relayoutPieces = () => {
      const cs = $$('.sc', root), secs = scSecs();
      if (!(cfg.clipScenes && root._keepLim && root._keepLim()) || cs.length < 1) return { done: 0, left: 0 };
      let left = 0, done = 0;
      pieceEdges(secs).forEach(e => {
        if (!(e.len > 0) || e.to < e.from) return;
        if (e.len / (e.to - e.from + 1) < MARK_MIN) { left += e.len; return; }
        left += splitRange(e.from, e.to, e.len);
        done++;   // кусок принят таким, какой он есть: молчать после «Сохранить» нельзя
      });
      return { done, left: t10(left) };
    };
    /* С флагом «Сохранить общее время клипа» ползунок сцены не ездит мимо общей длины:
       потолок ему - сколько могут отдать остальные сцены того же куска, пол - сколько они
       могут принять. Без флага ползунок свободен, как был. */
    root._fitSliders = () => {
      const cards = $$('.sc', root);
      if (!cards.length) return;
      const keep = !!(root._keepLim && root._keepLim());
      const secs = scSecs();
      if (!keep) {
        cards.forEach(c => { const r = $('input[type=range]', c); if (r) { r.min = '3'; r.max = String(window.sceneCap(c) || SCENE_MAX); } });
        return;
      }
      pieceEdges(secs).forEach(g => {
        const len = g.len;
        const k = g.to - g.from + 1;
        let capSum = 0;
        for (let j = g.from; j <= g.to; j++) capSum += window.sceneCap(cards[j]) || SCENE_MAX;
        for (let i = g.from; i <= g.to; i++) {
          const r = $('input[type=range]', cards[i]); if (!r) continue;
          const cap = window.sceneCap(cards[i]) || SCENE_MAX;
          const hi = t10(Math.max(3, Math.min(cap, len - 3 * (k - 1))));
          /* Пол - сколько могут принять соседние сцены СВОЕГО куска. Если весь кусок в них
             не влезает (capSum < len), пола нет: пусть человек делает короче, а не упирается
             в цифру, которую карточки физически не могут держать. Ровно впритык (кусок 30 с
             на две сцены по 15 с) - пол есть, и он равен потолку: иначе сумма уползает. */
          const lo = capSum >= len ? t10(Math.max(3, Math.min(hi, len - (capSum - cap)))) : 3;
          /* Шаг шкалы - те же десятые, что и границы куска: иначе ползунок перескакивает
             через край куска, и человек видит секунды, которых между линиями нет. */
          r.step = '0.1'; r.min = String(lo); r.max = String(hi);
          r.value = String(t10(Math.max(lo, Math.min(hi, +r.value || lo))));
        }
      });
    };
    /* Линию передвинули - длины сцен соседних кусков перекладываются тотчас: начало
       сцены на линии остаётся на линии, а длина клипа не меняется - у одного куска
       убавилось ровно столько, сколько прибавилось у следующего. Конец клипа держит
       свою длину: последний кусок догоняет движение последней линии, а не растёт. */
    root._marksToScenes = anchors => {
      const cards = $$('.sc', root);
      const secs = scSecs(), total = secs.reduce((a, b) => a + b, 0);
      const marks = (root._clMarks || []).slice().sort((a, b) => a - b);
      const cut = (anchors || []).filter(o => marks[o.j] != null && o.k >= 0 && o.k < secs.length - 1);
      if (cards.length < 2 || !total || !cut.length) return null;
      const edges = [0].concat(cut.map(o => Math.max(1, Math.min(total - 1, Math.round(marks[o.j]))))).concat([total]);
      for (let i = 1; i < edges.length - 1; i++) edges[i] = Math.max(edges[i], edges[i - 1] + 3);
      /* Сцены куска берутся по индексу границы, а не по её новой секунде: линия
         передвигает границу между теми же сценами, иначе соседняя сцена «переехала» бы
         в чужой кусок и длина ролика изменилась бы. */
      let left = 0, done = 0, from = 0;
      for (let p = 0; p <= cut.length; p++) {
        const till = p < cut.length ? cut[p].k + 1 : secs.length;   // сцена till начинает следующий кусок
        const idxs = []; for (let i = from; i < till; i++) idxs.push(i);
        const len = edges[p + 1] - edges[p];
        if (idxs.length && len >= 3) { left += pieceFit(idxs, len); done++; }
        from = till;
      }
      return done ? { done, left } : null;
    };
    root._setScenes = list => {   // from the agent: replace all scenes
      if (!list.length) return 0;
      /* «Дописать пустые сцены» - не перестройка ленты, а текст в пустые карточки.
         Ответ приходит списком на все сцены, и прежняя перекладка (границы, дубли,
         раскладка по кускам трека) ломала разметку: сцены менялись местами, секунды
         уезжали, написанное съезжало на чужие карточки. Здесь берутся только тексты
         пустых сцен; секунды, порядок, линии и уже написанные тексты не трогаются. */
      if (root._fillOnly) {
        const keepTxt = root._fillKeep || [];
        root._fillOnly = 0; root._fillKeep = null;
        const cards = $$('.sc', root);
        /* Пустые карточки на момент просьбы - именно они и есть адрес ответа. Сценарист
           отвечает по-разному: иногда списком на все сцены, иногда только тем, что дописал.
           По одному индексу на все карточки такой ответ не разложить: в прогоне ответ был
           из одной сцены, она ушла бы в первую карточку, а пятая осталась пустой. */
        const empt = [];
        cards.forEach((c, i) => { if (!String(((c._win && c._win.ta) || {}).value || keepTxt[i] || '').trim()) empt.push(i); });
        const byNo = list.map(x => +((x && (x.no || x.scene)) || 0) - 1);
        let targets, how;
        if (list.length === empt.length) { targets = empt; how = 'по числу пустых'; }
        else if (list.length === cards.length) { targets = cards.map((_, i) => i); how = 'по порядку сцен'; }
        else if (byNo.length && byNo.every(v => v >= 0 && v < cards.length) && new Set(byNo).size === byNo.length) { targets = byNo; how = 'по номерам сцен в ответе'; }
        else { targets = empt.slice(0, list.length); how = 'по первым пустым'; }
        const word = n2 => (n2 % 10 === 1 && n2 % 100 !== 11) ? 'сцену' : ([2, 3, 4].includes(n2 % 10) && ![12, 13, 14].includes(n2 % 100)) ? 'сцены' : 'сцен';
        let wrote = 0, held = 0, missed = 0;
        list.forEach((x, j) => {
          const i = targets[j], c = cards[i];
          if (c == null) { missed++; return; }
          const ta = c._win && c._win.ta, old = String(keepTxt[i] || '');
          if (old.trim()) {
            if (ta && ta.value !== old) { ta.value = old; ta.dispatchEvent(new Event('input', { bubbles: true })); held++; }
            return;
          }
          const t = String((x && (x.prompt || x.text)) || '');
          if (!t.trim() || !ta) { missed++; return; }
          if (ta.value.trim()) return;
          ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); wrote++;
        });
        queueMicrotask(() => { try { root.renumber?.(); if (root._save) root._save(); } catch (e) { } });
        toast('Сценарист дописал ' + wrote + ' ' + word(wrote) + ' (' + how + ')'
          + (held ? ', ' + held + ' написанных не тронуты' : '')
          + (missed ? ', а ' + missed + ' ' + word(missed) + ' остались без текста: в ответе их нет - допишите руками или нажмите кнопку снова' : '')
          + (wrote ? '. «Сделать все сцены» пойдёт по описанным' : ''));
        return cards.length;
      }
      /* Границы сцен человек задаёт в карточке «Сценарий». Сюда приходит ответ
         Сценариста, и он обязан уложиться: иначе «не больше 4 сцен по 8 секунд»
         значит «сколько модель посчитала». Других путей сюда нет - загрузка
         проекта список сцен через эту функцию не проходит. */
      if (list.length > SCENES_MAX) { warn('Лента держит ' + SCENES_MAX + ' сцен: лишние убраны - это уже больше часа расчёта'); warnSoon('Сценарист изменил ленту'); }
      list = list.slice(0, SCENES_MAX);
      const sl = (root._scLimits && root._scLimits()) || null;
      if (sl) {
        if (sl.cnt && list.length > sl.cnt) { warn('Сценарист вернул ' + list.length + ' сцен, а вы просили не больше ' + sl.cnt + ': лишние убраны'); warnSoon('Сценарист изменил ленту'); }
        list = list.slice(0, sl.cnt || list.length)
          .map(x => (x && Object.assign({}, x, { sec: Math.max(sl.min, Math.min(sl.max, Math.round(x.sec) || sl.min)) })) || x);
      }
      /* Модель на длинных списках зацикливается: сцены 4..20 - один и тот же кадр
         другими словами. Точное сравнение такое не ловит, поэтому сцены сравниваются
         по набору слов: очень похожая на уже оставленную считается повтором и
         убирается, первая остаётся; о том, что убрано, говорится прямо. */
      {
        const norm = s => String((s && s.prompt) || '').toLowerCase().replace(/<[^>]+>/g, ' ').replace(/\W+/g, ' ').trim();
        const words = k => new Set(k.split(' ').filter(w => w.length > 2));
        const jac = (a, b) => { let inter = 0; a.forEach(w => { if (b.has(w)) inter++; }); return inter / (a.size + b.size - inter || 1); };
        const kept = [], seen = [], dup = [];
        list.forEach((x, i) => {
          const k = norm(x);
          if (!k) { kept.push(Object.assign({}, x, { _no: i + 1 })); return; }
          const ws = words(k);
          let twin = -1;
          for (let j = 0; j < seen.length; j++) {
            const s = seen[j];
            if (s.k === k || (s.ws.size >= 12 && ws.size >= 12 && jac(s.ws, ws) >= 0.75)) { twin = j; break; }
          }
          if (twin >= 0) { dup.push((i + 1) + ' как ' + kept[twin]._no); return; }
          kept.push(Object.assign({}, x, { _no: i + 1 }));
          seen.push({ k, ws });
        });
        if (dup.length) {
          list = kept.map(x => { const y = Object.assign({}, x); delete y._no; return y; });
          warn('Сценарист повторил сцены ' + dup.join(', ') + ': текст почти как у уже стоящей сцены - повторы убраны, первая осталась');
          warnSoon('Сценарист повторился');
        }
      }
      /* Большой музыкальный клип режет клип из куска трека, и ответ Сценариста обязан закрыть этот
         кусок: иначе клип окажется короче музыки или длиннее её. Тут длины сцен
         подтягиваются друг к другу до длины куска, а выбранные границы длин и число
         сцен остаются нетронутыми: выше верхней границы ни одна сцена не растёт и новых
         сцен не появляется. */
      if (cfg.clipScenes && !root._fillOnly && list.length > 1) {
        const W = Math.round(root._scSpan || root._scTrack || 0);
        const clean = list.filter(x => x && typeof x.prompt === 'string');
        const plan = root._scForce || null;   // участки, по которым человек звал «Сцены по треку»
        root._scForce = null;                 // план одноразовый: следующие правки длин решает человек
        if (plan && clean.length === plan.length) {
          /* Участки уже посчитаны и слова розданы сценам по ним: длительность берём из плана,
             иначе модель своими числами сдвинет границы, и строка песни уедет в соседний кусок. */
          list = clean.map((x, i) => Object.assign({}, x, { sec: plan[i].sec }));
        } else if (W > 0 && clean.length > 1) {
          list = fitScenes(clean.map(x => Object.assign({}, x)), W, sl ? sl.min : 3, sl ? sl.max : 15, sl ? sl.cnt : 0);
        }
        /* Линии человека важнее чисел Сценариста: сцены раскладываются по кускам между
           линиями, чтобы начало сцены стояло на линии, а не там, где агенту показалось. */
        const mkNow = (root._clMarks || []).slice();
        if (mkNow.length && root._scTrack) {
          const laid = fitListToPieces(list, mkNow, root._scTrack);
          if (laid && laid.list) {
            list = laid.list;
            warn('Сцены разложены по кускам трека: ' + (laid.pieceLens || []).map(x => secText(x)).join(' + ') + '; сцен ' + laid.list.length
              + (laid.notes.length ? '. ' + laid.notes.join('. ') : '.'));
          }
        }
      }
      /* The usual round trip is the same scenes with better texts. Rebuilding the cards for it threw
         away what the person had put in them - a photo gone from a scene was the price of a cleaner
         sentence. When the number of scenes is the same, only the words change: the text and the
         length are written into the cards that already stand there, and shelves, songs, cuts, typed
         lyrics and the decade are not touched at all. */
      const same = $$('.sc', root);
      if (same.length === list.length && list.every(x => x && typeof x.prompt === 'string')) {
        const tags = s => new Set(((s || '').match(/<(?:Audio|Picture)\s*\d+>/g) || []));
        const real = studioTagSet(root);   // полки, под которыми правда лежит файл
        const key = t => String(t).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        const back = [], neutral = [];
        same.forEach((c, i) => {
          const x = list[i], ta = $('textarea', c); if (!ta) return;
          const had = tags(ta.value), got = tags(x.prompt);
          /* Потерянный тег возвращается в текст только если под ним лежит файл: тег без файла
             возвращать нельзя - на нём движок останавливает запуск. Куда он возвращается -
             важно не меньше: ТЕГИ ФОТА идут ПЕРВОЙ ФРАЗОЙ (heroFirst). Раньше их просто
             приклеивали в хвост, они попадали в строку «non_diegetic_music: …», и модель
             читала ссылку на героя как музыку - лицо не бралось. Теги аудио возвращаются
             в свою строку non_diegetic_music, а не в конец текста. */
          const lost = Array.from(had).filter(t => !got.has(t) && real.has(key(t)));
          const lostP = lost.filter(t => /Picture/i.test(t)).map(t => +t.replace(/\D+/g, '')).filter(n => n > 0);
          const lostA = lost.filter(t => !/Picture/i.test(t));
          let txt = String(x.prompt).trim();
          if (lostP.length) txt = heroFirst(txt, lostP);
          if (lostA.length) txt = putMusicTags(txt, lostA);
          /* Пол и внешность герой берёт с фото, а не из текста: «the man» Сценариста
             спорит с фотографией девушки, и модель портит лицо. Слово про пол и
             местоимения становятся нейтральными, и человек видит - что заменено. */
          if (cfg.clipScenes && (lostP.length || Array.from(got).some(t => /Picture/i.test(t) && real.has(key(t))))) {
            const gn = heroGenderNeutral(txt);
            if (gn.words.length) { txt = gn.text; neutral.push('сцена ' + (i + 1) + ': ' + gn.words.map(w => '«' + w + '»').join(', ')); }
          }
          ta.value = txt;
          if (Math.round(x.sec) > 15) window.sceneLongOn(c, true);
          const sec = Math.min(window.sceneCap(c), Math.max(3, Math.round(x.sec) || 0));
          if (sec) { const r = $('input[type=range]', c); if (r) { r.value = sec; } }
          if (x.fresh !== undefined) { const fb = $('.sc-fresh', c); if (fb) fb.checked = !!x.fresh; }
          if (lost.length) back.push('сцена ' + (i + 1) + ': ' + (lostP.length ? 'фото - первой фразой (' + lostP.map(n => '<Picture ' + n + '>').join(', ') + ')' : '') + (lostP.length && lostA.length ? ', ' : '') + (lostA.length ? 'аудио - в строку non_diegetic_music (' + lostA.join(', ') + ')' : ''));
          /* Распознанные слова участка живут в памяти всегда, а В ПОЛЕ сцены попадают
             тоже всегда: разрешать их больше нечем. Одно исключение - поле правил
             человек (c._wEd), его авто-распознавание не трогает. */
          if (cfg.clipScenes && (root._scSegs || [])[i]) putSegWords(c, root._scSegs[i]);
          if (cfg.clipScenes && !c._tagsTouched) {
            /* Метку никто не трогал - значит она живёт по тексту новой сцены: речевая реплика
               «<d>» означает, что сцена не поёт. Там, где человек метку ставил сам, ответ
               Сценариста её не перекраивает. Петь нечего, если в участке трека слов нет:
               герой поёт голос участка, а не выдуманное, - такая сцена идёт проигрышем. */
            const g1 = (root._scSegs || [])[i] || c._segWords;
            const noSing = /<\s*d\s*[ >]/i.test(ta.value) || !!(g1 && !g1.words);
            c._tags = new Set(noSing ? [] : ['sing']);
          }
          c._paint?.();
          c._paintTags?.();   // текст сцены сменился: строка под метками должна соответствовать ему
        });
        renumber(); sceneReconcile(root); recount(); refreshStates(); renderTL(); showClip(); if (root._save) root._save();
        if (back.length) { warn('Возврат из чата дописал потерянные теги: ' + back.join(' · ')); warnSoon('Сценарист изменил ленту'); }
        /* О замене слова про пол молчать нельзя: текст сцены стал другим, и человек
           должен видеть каким - вдруг герой в сцене не один и слово было нужно. */
        if (neutral.length) { warn('Герой задан фото, а Сценарист назвал его по полу - текст стал нейтральным: ' + neutral.join(' · ')
          + '. Внешность и пол модель берёт с фотографии; если слово про пол было нужно, поправьте текст сцены.'); }
        root._autoWords?.();   // сцены написаны: слова аудио 1 (в клипе - своего куска трека) слушаются по их границам
        return same.length;
      }
      /* The person's own photos and songs hang on the scene cards. Rebuilding the list without
         saving them threw everything away: a draft sent to the Agent came back without a single
         picture, and the numbers in the text pointed at nothing. Cards are matched by their place,
         so the usual round trip - the same scenes with better texts - keeps every shelf filled. */
      const keep = $$('.sc', root).map(c => ({
        files: (c._files || []).slice(), auds: (c._auds || []).slice(), src: (c._audSrc || []).slice(),
        sel: (c._audSel || []).slice(), dur: (c._audDur || []).slice(), fresh: !!$('.sc-fresh', c)?.checked,
        base: c._baseFixed || 0, words: (c._audWords || []).slice(), tags: [...(c._tags || [])], touched: !!c._tagsTouched,
        winfo: c._wInfo !== false,   // флаг «слова только для информации» не должен теряться при раскладке ответа
        wed: !!c._wEd,               // и правка слов руками не должна теряться: авто-распознавание обходит такую сцену
        prompt: ($('textarea', c) || {}).value || "",
      }));
      /* Файл сцены живёт под её номером места: у второй сцены десятки от 20. Когда ответов
       приходит больше или меньше, чем карточек, место съезжает и полка остаётся пустой, хотя
       человек ничего не выбрасывал. Поэтому файл ищем сначала по номеру, который новый текст
       сам называет, и только потом - по совпадению мест. */
      const wantBase = txt => {
        const n = [...String(txt || '').matchAll(/<(?:Picture|Audio)\s*(\d{2,})>/g)].map(m => Math.floor(+m[1] / 10) * 10);
        return n.length ? n.sort((x, y) => x - y)[0] : 0;
      };
      $$('.sc', root).forEach(c => c.remove());
      /* Номер места решается до того, как карточка появилась. Новый текст сам называет номер
         своих файлов: если его позвала сцена, этот номер за ней и закрепляется, а прежняя
         владелица получает свободный. Так подпись плитки и тег в тексте всегда одинаковы. */
      const fresh = list.slice(0, SCENES_MAX);
      const used0 = new Set();
      const baseFor = fresh.map(() => 0);
      // очереди: сначала те, кого текст назвал сам, потом прежний номер сцены, и лишь потом свободный
      fresh.forEach((x, i) => {
        const called = wantBase(x.prompt);
        if (called && !used0.has(called)) { used0.add(called); baseFor[i] = called; }
      });
      fresh.forEach((x, i) => {
        if (baseFor[i]) return;
        const mine = (keep[i] && keep[i].base) || 0;
        if (mine && !used0.has(mine)) { used0.add(mine); baseFor[i] = mine; }
      });
      let free0 = 10;
      const alloc = () => { while (used0.has(free0)) free0 += 10; const v = free0; free0 += 10; return v; };
      fresh.forEach((x, i) => { if (!baseFor[i]) baseFor[i] = alloc(); });
      fresh.forEach((x, i) => addScene(x.prompt, Math.min(25, Math.max(3, Math.round(x.sec) || 10)),
        x.fresh === undefined ? !!(keep[i] && keep[i].fresh) : !!x.fresh, baseFor[i]));
      /* Метки человек ставил руками, Сценарист про них не знает: поэтому карточка,
         вставшая на то же место, получает метки прежней сцены этого места. */
      $$('.sc', root).forEach((c, i) => {
        /* Метки возвращаются только там, где их трогал человек, - даже пустой набор есть его
           решение («поёт» он сам снял). Нетронутая карточка получает умолчание заново: оно
           зависит от текста новой сцены, и правка Сценариста не должна его перекрывать. */
        const k0 = keep[i] || {};
        if (k0.touched) { c._tags = new Set(k0.tags || []); c._tagsTouched = 1; c._paintTags?.(); }
      });
      /* Клип: сцена, у участка которой услышаны слова, получает метку «поёт» - она
         дописывает в текст модели «sings to the camera, clear lip-sync», и человек видит
         метку на карточке, а не только в расчёте. Проигрыш метку не получает, как и сцена,
         где человек сам поставил «проигрыш». Карточка при этом запоминает свой участок
         трека - по ней подсказка под метками и говорит, что слышно. */
      if (cfg.clipScenes && (root._scSegs || []).length) {
        $$('.sc', root).forEach((c, i) => {
          const g0 = root._scSegs[i];
          if (!g0) return;
          /* Карточка знает про свой участок трека: по ней подсказка под метками скажет
             правду - слова услышаны, участок без слов или слова разобрать не удалось.
             В ПОЛЕ текста песни слова лежат всегда; поле, правленное руками, не трогается. */
          if (!(keep[i] || {}).wed) putSegWords(c, g0);
          /* «Поёт» живёт по тому, есть ли в участке слова: без слов петь нечего, и кнопка
             гаснет - сцена идёт проигрышем. Флаг самой сцены «Слова <Audio 1> этой сцены,
             только для информации» на это не влияет: он решает только, уйдут ли слова в
             модель. Метку, возвращённую с прежней карточки, не трогаем - её выбрал человек. */
          if (!g0.words) {
            if (c._tags && c._tags.has('sing') && !(keep[i] || {}).touched) c._tags.delete('sing');
            c._paintTags?.(); return;
          }
          c._tags = c._tags || new Set();
          if (!(keep[i] || {}).touched) c._tags.delete('inst');   // слова есть - сцена поёт
          c._tags.add('sing'); c._paintTags?.();
        });
      }
      let back = 0; const lostBack = [], neutral = [];
      /* Перенос в два прохода. Сначала каждая сцена забирает файлы того номера места, который
         назван в её новом тексте: так фото и песня едут вместе со своим тегом, даже если сцены
         в ответе встали в другом порядке. Только то, что никто не позвал, достаётся по месту.
         одним проходом те же файлы оказывались в двух сценах сразу. */
      const cards = $$('.sc', root);
      const called0 = new Array(keep.length).fill(false);
      const take = new Array(cards.length).fill(null);
      cards.forEach((c, i) => {
        const want = wantBase((list[i] && list[i].prompt) || '');
        if (!want) return;
        const j = keep.findIndex((k0, n) => !called0[n] && k0.base === want);
        if (j < 0) return;
        called0[j] = true; take[i] = keep[j];   // файлы едут к той сцене, которая их позвала
      });
      cards.forEach((c, i) => { if (!take[i] && keep[i] && !called0[i]) take[i] = keep[i]; });
      /* Сцен убрали больше, чем карточек осталось: снимок с файлами некому достался. Молча
         выбросить то, что человек принёс, - худший из исходов, поэтому бесхозные файлы
         уходят первой пустой сцене, а её текст пополняется их номерами. */
      keep.forEach((k0, j) => {
        if (called0[j] || !(k0.files.some(Boolean) || k0.auds.some(Boolean))) return;
        const empty = n => cards[n] && !(cards[n]._files || []).some(Boolean) && !(cards[n]._auds || []).some(Boolean)
          && !(take[n] && (take[n].files || []).some(Boolean) || take[n] && (take[n].auds || []).some(Boolean));
        const i = take.findIndex(empty);
        if (i < 0) return;
        called0[j] = true; take[i] = k0;   // снимок без файлов уступает место снимку с файлами
        if (k0.base && !cards[i]._baseFixed) { cards[i]._baseFixed = k0.base; cards[i]._base = k0.base; }
      });
      cards.forEach((c, i) => {
        const k = take[i];
        /* Флаг сцены «слова только для информации» - решение человека: едет вместе со
           снимком её сцены (той же парой карточек, что файлы); без пары считается
           включённым, как у новой сцены. */
        c._wInfo = ((k || keep[i] || {}).winfo) !== false;
        /* Слова, правленные руками, - тоже решение человека: новый флаг сцены наследует
           признак правки, иначе следующее распознавание затёр бы их. */
        c._wEd = !!((k || keep[i] || {}).wed);
        c._paintSegWords?.();
        if (!k) return;
        /* The rewritten text often forgets the media tags of the scene it came from: the agent
           answers beautifully and the song or the object disappears with the tag. Tags the draft
           carried and the answer dropped are put back - the files are still on the shelves, so a
           text without their numbers would leave them unused. */
        const tags = s => new Set(((s || '').match(/<(?:Audio|Picture)\s*\d+>/g) || []));
        const had = tags(k.prompt), got = tags((list[i] && list[i].prompt) || '');
        const lost = Array.from(had).filter(x => !got.has(x));
        /* Пол и внешность герой берёт с фото: «the man» в ответе Сценариста спорит с
           фотографией девушки, и лицо в кадре портится. Текст становится нейтральным,
           замена называется человеку прямо. */
        if (cfg.clipScenes) {
          const ta0 = $('textarea', c);
          if (ta0 && Array.from(got).some(t => /Picture/i.test(t))) {
            const gn = heroGenderNeutral(ta0.value);
            if (gn.words.length) { ta0.value = gn.text; neutral.push('сцена ' + (i + 1) + ': ' + gn.words.map(w => '«' + w + '»').join(', ')); }
          }
        }
        if (lost.length) {
          const ta = $('textarea', c);
          /* То же правило, что выше: фото - ПЕРВОЙ ФРАЗОЙ, аудио - в строку звука.
             В хвост теги больше не клеятся: ссылка на героя в строке музыки движок
             читает как музыку, и сцена уходила с чужим лицом. */
          const lostP = lost.filter(t => /Picture/i.test(t)).map(t => +t.replace(/\D+/g, '')).filter(n => n > 0);
          const lostA = lost.filter(t => !/Picture/i.test(t));
          if (ta) {
            let t2 = String(ta.value || '').trim();
            if (lostP.length) t2 = heroFirst(t2, lostP);
            if (lostA.length) t2 = putMusicTags(t2, lostA);
            ta.value = t2;
            lostBack.push('сцена ' + (i + 1) + ': ' + (lostP.length ? 'фото - первой фразой (' + lostP.map(n => '<Picture ' + n + '>').join(', ') + ')' : '') + (lostP.length && lostA.length ? ', ' : '') + (lostA.length ? 'аудио - в строку non_diegetic_music (' + lostA.join(', ') + ')' : ''));
            c._paint?.();
          }
        }
        if ((k.files || []).some(Boolean)) { c._files = k.files.slice(0, 9); c._paint?.(); back++; }
        if ((k.auds || []).some(Boolean)) {
          c._auds = k.auds.slice(); c._audSrc = (k.src || []).slice(); c._audSel = (k.sel || []).slice();
          if (c._audDur) c._audDur = (k.dur || []).slice();
          c._audWords = (k.words || []).slice();   // the line the person fixed must outlive the rewrite
          c._paintAuds?.(); back++;
        }
      });
      root._sel = 0;
      renumber(); sceneReconcile(root);   // номера мест не спорят друг с другом и согласуются с текстом
      root._run = Math.random().toString(36).slice(2, 12); recount(); refreshStates();
      if (lostBack.length) { warn('Возврат из чата дописал потерянные теги: ' + lostBack.join(' · ')); warnSoon('Сценарист изменил ленту'); }
      if (neutral.length) { warn('Герой задан фото, а Сценарист назвал его по полу - текст стал нейтральным: ' + neutral.join(' · ')
        + '. Внешность и пол модель берёт с фотографии; если слово про пол было нужно, поправьте текст сцены.'); }
      root._autoWords?.();   // сцены написаны: слова аудио 1 (в клипе - своего куска трека) слушаются по их границам
      return back;
    };
    /* Клип мог вернуться уже после того, как страница пересобралась: номер прогона живой, а карточки
     новые. Раньше такой результат молча выбрасывался - человек видел ролик в предпросмотре, полоса
     сцен оставалась пустой, а в журнале не было ни слова. Теперь причина пишется, а клип находится
     в Библиотеке по номеру проекта (см. root._adopt). */
    root._adopt = () => {   // what the Library already holds for THIS project goes back into the tiles
      try {
        const all = (typeof LIB !== 'undefined' && LIB) || [];
        let took = 0;
        all.forEach(it => {
          const lg = it && it.long;
          if (!lg || lg.all || lg.test || lg.run !== root._run || it.missing) return;
          const c = $$('.sc', root)[lg.part]; if (!c) return;
          const mk = lg.draft ? 'draft' : 'final';
          if (c._dn && !c._dn[mk]) {
            c._dn[mk] = { sig: root._sig(c), url: it.url, id: it.id, sec: +it.len || 0, text: ($('textarea', c) || {}).value || '' };
            (root._doneIds = root._doneIds || new Set()).add(it.id);
            took++;
          }
        });
        if (took) { refreshStates(); noteMsg(`студия ${cfg.mode}: нашлось в Библиотеке готовых сцен: ${took}`); }
        return took;
      } catch (e) { return 0; }
    };
    /* Экшн фильм понимает только живое описание того, что происходит в кадре. Тексты, которые
     раньше писал помощник для другого раздела, тащат за собой поля вида overall_soundscape:,
     non_diegetic_music:, integrated_multimodal_description:, служебные фразы «For the target video,
     at 0.00 seconds ...» и метки [Shot 1]; модель читает их как содержимое кадра и начинает
     дорисовывать лишние фигуры. Кнопка «почистить» убирает служебное и оставляем описание. */
  const cleanScene = (txt, pics, c) => {
    let s = String(txt || '');
    // sound and music fields belong to another section: drop the field and its value to the line end
    /* A sound field belongs to another section, but its VALUE may be a tag the person put there by
       hand - <Audio 20> is the scene's own song. The field name goes, the tag stays: eating it used to
       leave the song on the shelf and the model singing its own music. */
    s = s.replace(/[ \t]*(?:overall_soundscape|non_diegetic_music|diegetic_sounds|background_music|sound_design)\s*:\s*([^\n]*)/gi,
      (whole, val) => { const tg = (val.match(/<\s*(?:Picture|Audio)\s*\d+\s*>/gi) || []); return tg.length ? ' ' + tg.join(' ') + ' ' : ' '; });
    // a heading label of its own: keep the description standing after it
    s = s.replace(/[ \t]*(?:integrated_multimodal_description|shot_description|subject_action|camera_movement)\s*:\s*/gi, ' ');
    // the legacy sentence «<Picture 3> (from [Shot 1]) is fully referenced.» - the model has no such pictures
    s = s.replace(/<\s*Picture\s*\d+\s*>\s*\(?\s*(?:from\s*)?\[\s*Shot\s*\d+\s*\]\s*\)?\s*is\s+fully\s+referenced\s*\.?/gi, ' ');
    s = s.replace(/For the target video\s*,?\s*(?:at\s+\d+(?:\.\d+)?\s+seconds\s+into\s+the\s+target\s+video\s*)?,?\s*/gi, ' ');
    s = s.replace(/at\s+\d+(?:\.\d+)?\s+seconds\s+into\s+the\s+target\s+video\s*,?\s*/gi, ' ');
    s = s.replace(/\(?\s*(?:from\s*)?\[\s*Shot\s*\d+\s*\]\s*\)?\s*(?:is\s+fully\s+referenced\s*)?\.?/gi, ' ');
    s = s.replace(/\(\s*\)/g, ' ').replace(/\bis\s+fully\s+referenced\s*\.?/gi, ' ');
    if (pics > 0) {
      /* The count of common references says nothing about the scene's OWN photos, which carry numbers
         of the scene's decade: <Picture 30> was deleted as "more pictures than we have", although the
         file was sitting on the scene's shelf and travelling to the model. A tag with a file behind it
         is never junk. */
      const own = (c && c._baseFixed) || 0, slots = (c && c._files) || [], auds = (c && c._auds) || [];
      s = s.replace(/<\s*(Picture|Audio)\s*(\d+)\s*>/gi, (m, kind, d) => {
        d = +d;
        if (kind.toLowerCase() === 'audio') return (own && d >= own && d < own + 3 && auds[d - own]) ? '<Audio ' + d + '>' : (d < 10 ? '<Audio ' + d + '>' : '');
        if (d <= pics) return '<Picture ' + d + '>';
        const j = own ? d - own : -1;
        return (j >= 0 && j < 9 && slots[j]) ? '<Picture ' + d + '>' : '';
      });
    }
    return s.replace(/[ \t]{2,}/g, ' ').replace(/\s*\n\s*/g, '\n').replace(/^\s+|\s+$/g, '').replace(/\.\s*\./g, '.');
  };
  const sceneJunk = txt => {
    const s = String(txt || '');
    const bad = [];
    if (/(?:overall_soundscape|non_diegetic_music|integrated_multimodal_description|diegetic_sounds)\s*:/i.test(s)) bad.push('поля звука и описания из другого раздела');
    if (/\[[A-Za-z]+\s*\d+\]/.test(s)) bad.push('метки [Shot N]');
    if (/for the target video|fully referenced|seconds into the target video/i.test(s)) bad.push('служебные фразы про «целевой ролик»');
    return bad;
  };
  root._cleanScene = cleanScene;
  root._sceneJunk = sceneJunk;
  // плашка с предупреждением: ставим её под списком сцен и обновляем, когда тексты меняются
  const junkBar = document.createElement('div');
  junkBar.className = 'hint lm-junk';
  junkBar.style.cssText = 'margin:8px 0 0;line-height:1.5';
  junkBar.hidden = true;
  try { ($('.lm-scenes', root) || root).appendChild(junkBar); } catch (e) { }
  const junkPaint = () => {
    try {
      const pics = $$('.ref.filled', root).length;
      const who = $$('.sc', root).map((c, i) => ({ i, why: sceneJunk((c.querySelector('textarea') || {}).value) })).filter(x => x.why.length);
      if (!who.length) { junkBar.hidden = true; junkBar.innerHTML = ''; return; }
      junkBar.hidden = false;
      junkBar.innerHTML = '<b>В тексте ' + who.map(x => 'сцены ' + (x.i + 1)).join(', ') + ' есть лишнее для этого раздела</b> · ' +
        who.map(x => x.why.join(', ')).filter((v, k, arr) => arr.indexOf(v) === k).join(' · ') +
        ' — модель читает это как содержимое кадра и может дорисовать лишние фигуры.' +
        ' <button class="btn mini lm-junkgo" type="button">Почистить тексты</button>';
      const b = $('.lm-junkgo', junkBar);
      if (b) b.onclick = () => {
        $$('.sc', root).forEach(c => {
          const ta = c.querySelector('textarea'); if (!ta) return;
          const v = cleanScene(ta.value, pics, c);
          if (v !== ta.value) { ta.value = v; ta.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        warn('Тексты починены: осталось только то, что происходит в кадре'); warnSoon('Сценарист изменил ленту');
        junkPaint();
        if (typeof changed === 'function') changed();
      };
    } catch (e) { }
  };
  root._junkPaint = junkPaint;
  setTimeout(junkPaint, 1200);
  root.addEventListener('input', e => { if (e.target && e.target.tagName === 'TEXTAREA') junkPaint(); });
  root._partDone = item => {
      let lg = item && item.long;
      if (!lg && item && item.id) {           // the same clip seen through another door: take the real one
        const real = (typeof LIB !== 'undefined' ? LIB : []).find(x => x.id === item.id);
        if (real && real.long) { lg = real.long; item = real; }
      }
      if (!lg || lg.run !== root._run) {
        if (cfg.scenes) noteMsg(lg
          ? `студия ${cfg.mode}: пришёл клип сцены ${lg.part + 1} из проекта ${lg.run}, а сейчас открыт проект ${root._run} - заберём из Библиотеки`
          : `студия ${cfg.mode}: пришло готовое задание без метки сцены (${item && item.id || 'без id'}) - лента не обновится`);
        return;
      }
      if (root._doneIds && root._doneIds.has(item.id)) return;   // the same result can arrive twice (panel and queue)
      (root._doneIds = root._doneIds || new Set()).add(item.id);
      if (lg.all) {   // the whole video at once: every scene is done, the last one can be continued
        $$('.sc', root).forEach(c => { c._dn.final = { sig: root._sig(c), url: item.url, id: item.id, sec: +item.len || 0, text: $('textarea', c).value }; });
        refreshStates(); toast('Ролик готов. Чтобы продлить его, добавьте сцену и нажмите «Сделать эту сцену» (режим «По частям»).'); return;
      }
      const c = $$('.sc', root)[lg.part]; if (!c) return;
      if (lg.test) { c._tests.push({ res: item.res, url: item.url, id: item.id }); c._paintTests(); toast(`Проба сцены ${lg.part + 1} в размере ${item.res} готова: кнопка под сценой`); return; }
      c._dn[lg.draft ? 'draft' : 'final'] = { sig: (root._sent && root._sent[lg.part]) || root._sig(c), url: item.url, id: item.id, sec: +item.len || 0, text: root._sentText && root._sentText[lg.part] != null ? root._sentText[lg.part] : $('textarea', c).value };
      { const fr = freshAt(), all = $$('.sc', root), mk = lg.draft ? 'draft' : 'final'; for (let j = lg.part + 1; j < all.length && !fr[j]; j++) { const x = all[j]; if (x._dn[mk]) x._old = { ...(x._old || {}), [mk]: x._dn[mk] }; x._dn[mk] = null; } c._old = { ...(c._old || {}), [mk]: null }; }   // the scenes that continued the old one, up to the next new shot
      refreshStates();
      // почему цепочка встала, видно только из этих чисел: что было запланировано, сколько готово, какой проект
      noteMsg(`студия ${cfg.mode}: сцена ${lg.part + 1} из ${lg.n} готова · цепочка=${root._chainPart} · готово до ${readyUpTo()} · проект ${root._run}` + (root._chainPart !== lg.part ? ' · цепочка не совпала: продолжения не будет' : ''));
      if (root._chainPart === lg.part) { toast(`Сцена ${lg.part + 1} готова. Запускаю следующую…`); setTimeout(root._chainNext, 800); return; }
      toast(`Сцена ${lg.part + 1} готова` + (lg.part + 1 < lg.n ? '. Можно делать следующую.' : '. Все сцены готовы: склейте клипы в «Монтаже».'));
    };
    const MODE_HINT = { parts: 'Каждая сцена считается отдельно и сохраняется в Библиотеку своим клипом. Можно посмотреть первую, потом сделать следующую, а неудачную переделать, не трогая остальные. Клипы встают встык без повторов: склейте их в любом видеоредакторе.', all: 'Все сцены считаются подряд и склеиваются в один файл. Удобно, когда уверены в тексте, но если что-то не получится, ждать придётся заново целиком.' };
    // what the work is built on: new scenes, or the continuation of a video from the computer. The
    // second choice decides the rest of the page for you, so nothing has to be remembered
    const baseSeg = $('.lm-base', root), baseHint = $('.lm-base-hint', root);
    const ownBox = $('.lm-srcpick', root);
    // what the continuation forbids, stays on the screen but inactive - so it is visible why it is off
    root._lockBase = () => {
      const cont = root._base === 'cont', seg = $('.lm-mode', root);
      if (seg) {
        seg.style.opacity = cont ? '.45' : ''; seg.style.pointerEvents = cont ? 'none' : '';
        $$('button', seg).forEach(b => { b.disabled = cont && b.dataset.m !== 'parts'; });
      }
      $$('.sc', root).forEach((x, i) => {
        const box = x.querySelector('.sc-fl'), cb = $('.sc-fresh', x); if (!box || !cb) return;
        if (!box.dataset.otitle) box.dataset.otitle = box.title;
        const lock = cont && i === 0;
        if (lock) cb.checked = false;
        cb.disabled = lock;
        box.style.opacity = lock ? '.45' : '';
        box.title = lock ? 'Первая сцена как раз продолжает ваше видео - смену плана здесь не ставят' : box.dataset.otitle;
      });
    };
    const setBase = b => {
      root._base = b;
      $$('button', baseSeg).forEach(x => x.classList.toggle('on', x.dataset.b === b));
      if (ownBox) ownBox.hidden = b !== 'cont';
      if (b === 'cont') setMode('parts');
      root._lockBase();
      baseHint.innerHTML = b === 'cont'
        ? '<b>«Продолжить своё видео»</b>: программа берёт последние кадры вашего файла, и первая сцена продолжает их, как будто это была прошлая сцена. Считается только по частям - режим «весь ролик» здесь не нужен и скрыт. Конец файла встаёт отдельной плиткой перед вашими изображениями (помечен «кадр видео»): он уходит в модель всегда, номером вызвать его нельзя, и потому ваших мест в сцене 8, а не 9. Нажмите «Загрузи своё видео» под выбором: «С компьютера…» или «Из Библиотеки…».'
        : '<b>«Новые сцены»</b>: ролик строится с нуля по описаниям сцен, доступны оба режима счёта - «по частям» и «весь ролик». Общая картинка сцены и её собственные фото делят 9 мест: сначала идут общие (<Picture 1>…), затем свои (<Picture 10>…).';
      if (b !== 'cont') root._setSrc(null);
      refreshStates();
    };
    baseSeg.onclick = e => { const b = e.target.closest('button'); if (b) setBase(b.dataset.b); };
    const setMode = v => { if (cfg.partsOnly) v = 'parts';   // this studio has one way to run: scene after scene
      root._mode = v; $$('.lm-mode button', root).forEach(b => b.classList.toggle('on', b.dataset.m === v)); $('.lm-mode-hint', root).textContent = MODE_HINT[v]; refreshStates();
      root._wRepaint && root._wRepaint(); };   // подпись под полем слов зависит от режима пуска
    $('.lm-mode', root).onclick = e => { const b = e.target.closest('button'); if (b) setMode(b.dataset.m); };
    queueMicrotask(() => setMode('parts'));
    queueMicrotask(() => setBase('own'));

    /* --- the project survives a restart: scenes, pictures of scenes, sound choice, which scenes are done --- */
    /* every studio keeps its own projects: the action one used to open the video studio's last
       scene list, which looked like a copy of the section (the old key stays for the video studio,
       so projects saved before this are not lost) */
    const PKEY = 'h3-long-projects' + (cfg.mode === 'long' ? '' : '-' + cfg.mode), LASTKEY = 'h3-long-last' + (cfg.mode === 'long' ? '' : '-' + cfg.mode), fsig = {};
    const loadAll = () => { try { return JSON.parse(localStorage.getItem(PKEY) || '{}'); } catch { return {}; } };
    const putFile = (key, f) => { const sg = f ? `${f.name}|${f.size}|${f.lastModified}` : ''; if (fsig[key] === sg) return; fsig[key] = sg; if (f) memFile('put', key, f); else memFile('delete', key); };
    let saveT = null;
    function saveNow() {
      /* «Ничего не сохраняем, пока не лёг последний проект»: проверка жила только в местах вызова,
         а сценарист зовёт сохранение сам. Пока лента ещё раскладывается, полка фонового трека
         пуста, и такое сохранение стирало «аудио 1» из памяти программы - трек пропадал навсегда.
         Не потеряем и само сохранение: оно дождётся конца раскладки. */
      if (root._restoring) { root._save(); return; }
      try {
        const run = root._run, slotA = $('.rm-auds .slot', root);
        const proj = { run, t: Date.now(), sec: cfg.mode, mode: root._mode, qm: root._q, qBy: { ...(root._qBy || {}), [root._q]: S.q }, snd: root._snd, loop: root._loop !== false, start: $('.lm-start', root).value, vocals: $('.lm-vocals', root).checked,
          bed: $('.lm-beddb', root).value, bednorm: !!$('.lm-bednorm', root).checked,   // уровень музыки и выравнивание: их помним тоже
          aspect: S.aspect, q: S.q, cw: S.cw || 0, ch: S.ch || 0, src: root._src ? { id: root._src.id || '', name: root._src.name } : null,
          fw: { 1: (root._faudWords || [])[1] || '', 2: (root._faudWords || [])[2] || '' },   // слова общих образцов: их тоже помним
          scenes: $$('.sc', root).map(c => ({ prompt: $('textarea', c).value, sec: +$('input[type=range]', c).value, lng: !!c._longSec, fresh: !!$('.sc-fresh', c)?.checked, nimg: 9, var: c._var || 0, tags: [...(c._tags || [])], words: (c._audWords || []).slice(),
            sw: ((c._segWords && { a: +c._segWords.a || 0, b: +c._segWords.b || 0, lang: c._segWords.lang || '', words: c._segWords.words }) || null),   // слова своего участка трека: они видны на карточке
            swi: c._wInfo !== false,   // флаг сцены «слова только для информации»: пишем всегда; в старом проекте его нет = включён
            ...(cfg.clipScenes ? { swe: !!c._wEd } : {}),   // в клипе: поле слов правил человек - по этому признаку авто-распознавание его обходит
            base: c._baseFixed || 0,
            done: c._dn.final ? { sig: c._dn.final.sig, url: c._dn.final.url, id: c._dn.final.id, text: c._dn.final.text } : null,
            draftDone: c._dn.draft ? { sig: c._dn.draft.sig, url: c._dn.draft.url, id: c._dn.draft.id, text: c._dn.draft.text } : null })) };
        const all = loadAll(); all[run] = proj;
        Object.keys(all).sort((a, b) => all[b].t - all[a].t).slice(8).forEach(k => delete all[k]);   // the 8 latest projects
        localStorage.setItem(PKEY, JSON.stringify(all)); localStorage.setItem(LASTKEY, run);
        fetch('/api/long/project', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run, project: proj }) }).catch(() => {});
        $$('.ref', imgsEl).forEach((r, i) => putFile(`long/${run}/img${i}`, r._file));
        putFile(`long/${run}/aud0`, (root._faudRow ? root._faudRow.files[0] : null) || (slotA ? slotA._file : null));
        putFile(`long/${run}/faud1`, root._faudRow ? root._faudRow.files[1] : null);
        putFile(`long/${run}/faud2`, root._faudRow ? root._faudRow.files[2] : null);
        putFile(`long/${run}/src`, root._src && root._src.file ? root._src.file : null);
        $$('.sc', root).forEach((c, i) => { for (let j = 0; j < 9; j++) putFile(`long/${run}/simg${i}_${j}`, c._files[j] || null); });
          $$('.sc', root).forEach((c, i) => { for (let j = 0; j < 3; j++) putFile(`long/${run}/saudio${i}_${j}`, (c._auds || [])[j] || null); });
      } catch {}
    }
    root._save = () => { clearTimeout(saveT); saveT = setTimeout(saveNow, 700); };
    /* «Очистить всё» должно очищать по-настоящему: старый проект оставался в памяти браузера
       и на сервере, а указатель на него - на месте, и после перезапуска стёртая лента
       возвращалась целиком. Забываем старый проект везде и заводим новый пустой. */
    root._forgetProject = () => {
      const old = root._run;
      try {
        const all = loadAll(); delete all[old];
        root._run = Math.random().toString(36).slice(2, 12);
        localStorage.setItem(PKEY, JSON.stringify(all)); localStorage.setItem(LASTKEY, root._run);
        ['img0', 'img1', 'img2', 'img3', 'img4', 'aud0', 'faud1', 'faud2', 'src'].forEach(k => { delete fsig['long/' + old + '/' + k]; memFile('delete', `long/${old}/${k}`); });
        for (let i = 0; i < 24; i++) {
          for (let j = 0; j < 9; j++) { delete fsig[`long/${old}/simg${i}_${j}`]; memFile('delete', `long/${old}/simg${i}_${j}`); }
          for (let j = 0; j < 3; j++) { delete fsig[`long/${old}/saudio${i}_${j}`]; memFile('delete', `long/${old}/saudio${i}_${j}`); }
        }
        fetch('/api/long/project', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ run: old, project: { run: old, t: Date.now(), sec: cfg.mode, snd: 'none', scenes: [] } }) }).catch(() => { });
      } catch { root._run = Math.random().toString(36).slice(2, 12); }
      root._save();
    };
    root._snap = () => { saveNow(); return JSON.parse(JSON.stringify(loadAll()[root._run] || null)); };   // a stage of the work: the whole project as it is now
    root._openStage = async (proj, sid) => {
      let r = {}; try { r = await (await fetch('/api/long/stage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ run: proj.run, id: sid, action: 'restore' }) })).json(); } catch {}
      const all = loadAll(); all[proj.run] = { ...proj, t: Date.now() }; localStorage.setItem(PKEY, JSON.stringify(all));
      root._diskRefs = !!r.refs; try { const ok = await root._openRun(proj.run); return { ok, files: !!r.ok }; } finally { root._diskRefs = false; }
    };
    const putInto = async (input, f) => { if (!input || !(f instanceof File)) return; const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change')); };
    root._openRun = async run => {   // load a saved project (from the library: continue this video)
      let p = loadAll()[run], onDisk = null;
      try { onDisk = await (await fetch('/api/long/project?run=' + run)).json(); } catch {}
      if (!p && onDisk && onDisk.project) p = onDisk.project;
      if (!p) return false;
      // A project belongs to the studio that made it. Projects saved before the sections existed were
      // the video studio's (both studios read the same "last" one, which is how a scene list appeared
      // in two places), so an untagged project is only taken by the video studio.
      if (p.sec ? p.sec !== cfg.mode : cfg.mode !== "long") return false;
      const getRef = async key => {   // a picture of the project: the browser's memory, else the copy kept by the program (after a stage is opened: the copy first)
        if (!root._diskRefs) { const f = await memFile('get', `long/${run}/${key}`); if (f instanceof File) return f; }
        const nm = ((onDisk && onDisk.refs) || []).find(x => x.startsWith(key + '.')); if (!nm) return null;
        try { const r = await fetch(`/api/long/ref/${run}/${nm}`); if (!r.ok) return null; return new File([await r.blob()], nm, { type: r.headers.get('content-type') || 'image/png' }); } catch { return null; }
      };
      root._run = run; root._restoring = true;
      const okQ = v => QUALITY_ALL.some(x => x.id === v) ? v : '720p';   // a broken saved value (a mode name instead of a size) must not get through
      Object.assign(S, { aspect: ASPECTS.some(a => a.id === p.aspect) ? p.aspect : S.aspect, q: okQ(p.q || S.q), cw: p.cw || 0, ch: p.ch || 0 });
      $$('.ref .x', imgsEl).forEach(x => x.click());
      for (let i = 0; i < 5; i++) await putInto($$('.ref input', imgsEl)[i], await getRef('img' + i));
      const slotA = $('.rm-auds .slot', root); $('.x', slotA)?.click();
      const aud = await getRef('aud0');
      if (aud instanceof File) {
        /* Фон кладём прямо в ряд: старый тайл асинхронный, и ряд мог собраться раньше,
           чем тайл узнает файл, - тогда фон терялся до следующего перезапуска. */
        if (root._faudRow) root._faudRow.set(0, aud); else await putInto($('input', slotA), aud);
      }
      const f1 = await getRef('faud1'), f2 = await getRef('faud2');
      if (root._faudRow) { if (f1 instanceof File) root._faudRow.set(1, f1); if (f2 instanceof File) root._faudRow.set(2, f2); }
      if (p.fw && root._faudWords) {
        root._faudWords[1] = String(p.fw[1] || ''); root._faudWords[2] = String(p.fw[2] || '');
        try { root._paintFaudWords && root._paintFaudWords(); } catch {}
      }
      root._loop = p.loop !== false; setSnd(p.snd || 'none'); $('.lm-start', root).value = p.start || '0'; $('.lm-vocals', root).checked = !!p.vocals;
      /* Подсказка флага «Рот открывается под <Audio 1>» зависит от галки, а её ставит проект. */
      try { if (!cfg.clipScenes && root._vocFlagSync) root._vocFlagSync(); } catch (e) { }
      /* Галка держания голоса (.lm-vocals) в клипе - только зеркало,
          которым пользуется форма пуска: её ставим по флагам сцен, а не по сохранённому
          значению, - проект мог сохраниться до того, как карточные флаги убрали. */
      try { if (cfg.clipScenes && root._singSync) root._singSync(); } catch (e) { }
      /* Фон вернулся в ряд напрямую, а зеркало в старый тайл за ним не успело:
          ряд зовёт syncFilm только когда его собирают заново. Зеркалим сами -
          иначе сервер не увидит трек и честно скажет «<Audio 1> нет». */
      if (aud instanceof File && root._faudsSync) { try { root._faudsSync(); } catch (e) { } }
      setSndState(root._snd);   // подсказка про звук зависит от галочки, а её ставим только что
      // сохранённый уровень музыки ставим в границах ползунка: проект мог быть записан другой версией
      const bdb = Number.isFinite(+p.bed) ? Math.max(-30, Math.min(6, Math.round(+p.bed))) : -10;
      $('.lm-beddb', root).value = bdb; $('.lm-beddbv', root).textContent = String(bdb); $('.lm-bednorm', root).checked = p.bednorm === true;
      $$('.sc', root).forEach(c => c.remove());
      for (const x of p.scenes) addScene(x.prompt, Math.min(x.lng ? 25 : 15, x.sec), !!x.fresh, x.base || 0);
      renumber(); sceneReconcile(root);   // в проекте номер места не хранится: его надо поделить заново
      /* Метки сцены лежат в проекте рядом с её длиной: лента с «поёт» и «проигрыш»
         возвращается такой, какой человек её оставил. */
      $$('.sc', root).forEach((c, i) => {
        c._var = (p.scenes[i] || {}).var || 0;
        /* Слова участка трека возвращаются на карточку вместе с проектом: без них сцена после
           перезапуска пела бы «неизвестно что», а поле под метками стояло бы пустым. */
        const sw = (p.scenes[i] || {}).sw;
        c._segWords = sw && String(sw.words || '').trim() ? { a: +sw.a || 0, b: +sw.b || 0, lang: sw.lang || '', heard: 'word', words: String(sw.words) } : null;
        /* Флаг «слова только для информации» возвращается вместе со словами; проект,
           сохранённый до него, трактуют как включённый флаг. */
        c._wInfo = (p.scenes[i] || {}).swi !== false;
        /* Признак ручной правки слов возвращается из проекта: без него первое же
           распознавание затёр бы то, что человек вписал сам. */
        c._wEd = (p.scenes[i] || {}).swe === true;
        c._paintSegWords?.();
      });
      $$('.sc', root).forEach((c, i) => {
        c._tags = new Set((p.scenes[i] || {}).tags || []);
        /* Старый проект мог принести метку «проигрыш»: теперь это просто выключенная «поёт»,
           отдельной кнопки больше нет. В клипе набор мог быть пустым - тогда выбор догадываем
           по словам участка; метку, которую ставил человек, не меняем. */
        c._tags.delete('inst');
        if (cfg.clipScenes && !c._tags.has('sing') && !(p.scenes[i] || {}).touched
          && String(((p.scenes[i] || {}).sw || {}).words || '').trim()
          && !/<\s*d\s*[ >]/i.test(String((p.scenes[i] || {}).prompt || ''))) c._tags.add('sing');
        c._paintTags?.();
      });
      root._sel = 0;
      const cards = $$('.sc', root);
      root._restoring = true;   // shelves fill in asynchronously: while they are empty, no check may call a true tag a lie
      for (const [i, x] of p.scenes.entries()) {
        const n = x.nimg || (x.img ? 1 : 0);   // an old project kept one picture per scene under another name
        for (let j = 0; j < 9; j++) { const f = await getRef(x.nimg ? `simg${i}_${j}` : 'simg' + i); if (f instanceof File) cards[i]._files[j] = f; }   // back to the same place
        cards[i]._paint();
        /* What lies in the project is the piece that went to the model, not the whole song: it has
           to be the editor's source too, or opening the scene shows a seven minute wave and the
           person thinks his cut has burned. The typed words come back with it. */
        const wsel = ((p.scenes[i] || {}).words || []);
        cards[i]._audWords = [0, 1, 2].map(j => wsel[j] || null);
        for (let j = 0; j < 3; j++) {
          const f = await getRef(`saudio${i}_${j}`);
          if (f instanceof File) { cards[i]._auds[j] = f; cards[i]._audSrc[j] = f; cards[i]._audSel[j] = null; if (!f.__key) window.audioKey(f); }
        }
        cards[i]._paintAuds && cards[i]._paintAuds();
        cards[i]._paintRefs && cards[i]._paintRefs();
      }
      root._restoring = false;
      let srcLost = false;
      if (p.src) {
        const sf = p.src.id ? null : await memFile('get', `long/${run}/src`);
        const got = p.src.id ? { id: p.src.id, name: p.src.name } : sf instanceof File ? { file: sf, name: p.src.name } : null;
        // a video from the computer lived only in the browser's memory: if it is gone, say it - the
        // scenes would otherwise continue nothing, and the frame tile would be missing without a word
        if (!got) srcLost = true;
        root._setSrc(got, false);
      }
      else root._setSrc(null, false);
      if (srcLost) { warn(`Видео-основа «${p.src.name}» не сохранилось: возьмите видео заново кнопкой «С компьютера…» или «Из Библиотеки…», иначе сцены пойдут как новые.`); warnSoon('Внимание', 900); }
      const okDone = d => d && byId(d.id) ? { sig: d.sig, url: d.url, id: d.id, text: d.text } : null;
      p.scenes.forEach((x, i) => { cards[i]._dn = { final: okDone(x.done), draft: okDone(x.draftDone) }; });
      // the continuation point of the last finished scene must still be on the disk (for the finished row and for the draft row)
      let st = {}; try { st = await (await fetch('/api/long/state?run=' + run)).json(); } catch {}
      for (const mk of ['final', 'draft']) {
        root._q = mk; const ready = readyUpTo(), parts = (mk === 'draft' ? st.draft_parts : st.parts) || [];
        if (ready && !parts.includes(ready - 1)) { cards.forEach(c => { c._dn[mk] = null; }); warn('Точка продолжения не найдена на диске: сцены нужно сделать заново.'); warnSoon('Внимание', 900); }
      }
      { const tgt = p.qm === 'draft' && root._dmad !== false ? 'draft' : 'final'; root._qBy = { draft: S.q, final: S.q, ...(p.qBy || {}) }; root._qBy.draft = okQ(root._qBy.draft); root._qBy.final = okQ(root._qBy.final); S.q = root._qBy[tgt]; setQ(tgt, true); }
      setMode(p.mode || 'parts'); root._restoring = false; recount(); refreshStates(); RM[cfg.mode]?.upd?.(); root._adopt?.();   // clips that finished while the page was elsewhere come back to their tiles   // the section that owns this project refreshes its own summary
      return true;
    };
    root._restoring = true;   // nothing is saved until the last project has been put back
    setTimeout(async () => {
      try {
        let last = localStorage.getItem(LASTKEY);
        if (last) {   // the disk says which studio a project belongs to: if it disagrees, the local
                      // pointer came from the time when both studios shared one list - forget it
          try {
            const od = await (await fetch('/api/long/project?run=' + last)).json();
            const sec = od && od.project && od.project.sec;
            if (sec && sec !== cfg.mode) {
              const all = loadAll(); delete all[last];
              localStorage.setItem(PKEY, JSON.stringify(all)); localStorage.removeItem(LASTKEY); last = '';
            }
          } catch {}
        }
        if (!last) { const r = await (await fetch('/api/long/project?last=1&sec=' + cfg.mode)).json(); last = r.run || ''; }
        if (last) await root._openRun(last);
      } catch {}
      root._restoring = false; root._save(); root._adopt?.();
    }, 2500);

    const rst = document.createElement('button'); rst.className = 'btn lm-reset'; rst.type = 'button'; rst.hidden = true; rst.textContent = 'Начать заново';
    rst.title = 'Забыть сделанные сцены. Нужно, если меняете изображения героя, размер или звук: следующие сцены не должны продолжать старые.';
    rst.onclick = () => { root._run = Math.random().toString(36).slice(2, 12); $$('.sc', root).forEach(c => { c._dn = { draft: null, final: null }; }); refreshStates(); toast('Начинаем сначала'); };
    $('#lmAdd', root).after(rst);
    /* A scene's decade is given once and never taken back: numbers in the texts stay true after
       the person adds, removes or moves scenes, and the send step translates them into positions. */
    const guessBase = txt => {
      const t = {};
      ((txt || '').match(/<Picture\s*(\d+)>|<Audio\s*(\d+)>/g) || []).forEach(s => {
        const v = +s.replace(/\D+/g, ''); if (v >= 10) { const b = Math.floor(v / 10) * 10; t[b] = (t[b] || 0) + 1; }
      });
      let best = 0, k = 0;
      Object.keys(t).forEach(x => { if (t[x] > best) { best = t[x]; k = +x; } });
      return k;
    };
    const nextBase = () => { let b = 10; $$('.sc', root).forEach(x => { const v = +x._baseFixed || 0; if (v >= b) b = v + 10; }); return b; };
    /* Две сцены с одним номером места тянут одни и те же фото: чипы гаснут, теги в тексте указывают
       не туда, и человеку кажется, что картина и песня «не загрузились». Номера сверяются по порядку
       после всякой пересборки списка и после открытия проекта. */
    const renumber = () => {
      const taken = new Set();
      $$('.sc', root).forEach(c => {
        let b = +c._baseFixed || 0;
        if (!b || taken.has(b)) { b = nextBase(); c._baseFixed = b; }
        taken.add(b); c._base = b;
        c._paint?.(); c._paintAuds?.();
      });
      return taken.size;
    };
    /* Модель обучена примерно до 15 секунд, поэтому длинная сцена - не общее
       настроечное окно, а решение про одну конкретную сцену: включили галочку в её
       ряду - и ползунок, и плюс, и лента считают время только этой сцены до 25 секунд.
       Соседние сцены своего предела не замечают. */
    const SCENE_MAX = 15, SCENE_MAX_LONG = 25;
    window.sceneCap = c => {
      if (!c) return SCENE_MAX;
      const r = $('input[type=range]', c);
      return (c._longSec || (+((r || {}).value) || 0) > SCENE_MAX) ? SCENE_MAX_LONG : SCENE_MAX;
    };
    window.sceneLongOn = (c, on) => {
      if (!c) return;
      c._longSec = !!on;
      const box = $('.sc-long-c', c); if (box) { box.checked = !!on; (box.closest('.sc-long') || box).classList.toggle('on', !!on); }
      const r = $('input[type=range]', c);
      if (r) { r.max = String(on ? SCENE_MAX_LONG : SCENE_MAX); if (!on && +r.value > SCENE_MAX) r.value = String(SCENE_MAX); }
    };
    const addScene = (txt = '', sec = 10, fresh = false, base = 0) => {
      const c = document.createElement('div'); c.className = 'sc'; c._dn = { draft: null, final: null };
      Object.defineProperty(c, '_done', { get: () => c._dn[root._q || 'final'], set: v => { c._dn[root._q || 'final'] = v; }, configurable: true });
      c.style.cssText = 'margin:0 0 10px;padding:12px;border:1px solid var(--line);border-radius:12px';
      c.innerHTML = `<div style="display:flex;align-items:center;gap:10px;margin-bottom:8px"><i class="sc-nav" data-dir="-1" title="К предыдущей сцене">‹</i><b class="sc-no" title="Номер сцены: под ним она лежит на ленте и в Библиотеке"></b><i class="sc-nav" data-dir="1" title="К следующей сцене">›</i><input type="range" min="3" max="15" step="1" value="${sec}" style="display:none"><button class="btn sc-m" type="button" title="Короче на секунду" style="padding:2px 9px">−</button><button class="btn sc-p" type="button" title="Длиннее на секунду" style="padding:2px 9px">+</button><output class="sc-sec" title="Длительность этой сцены"></output><label class="sc-long" title="Только для этой сцены: разрешить до 25 секунд. Модель обучена примерно до 15 с, дальше качество держит хуже, а расчёт идёт дольше; соседние сцены не меняются."><input type="checkbox" class="sc-long-c"> 25 с</label><span class="hint sc-win" style="flex:1"></span></div>
        <div data-scenarobox="scene"></div>
<details class="sc-tdet" style="margin-top:8px"><summary class="hint" style="cursor:pointer;font-size:12px">Проба размера для этой сцены</summary><div class="sc-tst" style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span class="hint" style="font-size:12px">Попробовать только эту сцену в другом размере (остальные не меняются):</span><select class="sc-tq">${QUALITY.map(q => `<option value="${q.id}">${q.res}</option>`).join('')}</select><button class="btn sc-tbtn" type="button" title="Сцена считается отдельно, в выбранном размере, на 8 шагов. Результат появится ниже и в Библиотеке, остальные сцены не затрагиваются.">Сделать пробу</button></div><div class="sc-tests" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div></details>
        <div class="sc-refs" style="margin-top:8px"><div class="hint sc-rhint" style="font-size:12px"></div><div class="sc-thumbs" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:6px"></div></div>`;
      /* Окно «Сценарий» этой сцены: поле, ряд плашек и подпись - всё даёт общий модуль.
         Ряд картинок и аудио у сцены свой, счётчик занятых мест стоит в подписи окна. */
      const scWin = scenarioWindow($('[data-scenarobox="scene"]', c), {
        card: false, kind: 'scene', min: '90px',
        placeholder: 'Что происходит в этой сцене…',
        counter: { cls: 'hint sc-left', text: '' },
        chips: 'below', chipsCls: 'sc-tokens', buttons: true,
      });
      c._win = scWin;
      /* «Переписать сцену» встала под текстовое окно сцены: карточка просит сценариста
         переписать только эту сцену. Лист возвращается целиком - так сцены не путаются
         номерами, а остальные модель обязана вернуть слово в слово. */
      const bRew = document.createElement('button');
      bRew.type = 'button'; bRew.className = 'btn mini sc-rewrite';
      bRew.textContent = 'Переписать сцену';
      bRew.title = 'Сценарист перепишет текст только этой сцены - сделает его готовым промптом режима. Остальные сцены вернутся без изменений.';
      bRew.onclick = () => {
        const iR = $$('.sc', root).indexOf(c);
        agGenerate(bRew, { mode: cfg.mode, scenes: true,
          text: () => ((c._win && c._win.ta) || {}).value || '',
          instruction: 'Перепиши сцену ' + (iR + 1) + ' как готовый промпт этого режима: сильный, точный кадр на её секунды. Верни ВЕСЬ лист: все заголовки SCENE N с той же длительностью, тексты остальных сцен - слово в слово, ничего от себя не добавляй, все теги (<Picture N>, <Video N>, <Audio N>) и их номера сохрани.\n\n' + agScenesText(root) });
      };
      { const hbR = scWin.buttons || $('.field-btns', scWin.el);
        const clrR = hbR ? Array.prototype.slice.call(hbR.children).find(x => x.textContent.trim() === 'Очистить текст') : null;
        if (hbR) hbR.insertBefore(bRew, clrR || null); else c.appendChild(bRew); }
      { const r0 = $('input[type=range]', c);
        if (r0 && sec > 15) { r0.max = '25'; r0.value = String(Math.min(25, sec)); window.sceneLongOn(c, true); } }
      // nine places of their own, made like the common ones: an empty place offers itself, a filled
      // one shows the picture with its number and a cross, and a photo can be dropped right into it
      const box0 = $('.sc-thumbs', c);
      c._ownTiles = [];
      for (let j = 0; j < 9; j++) {
        const lb = document.createElement('label'); lb.className = 'ref own'; lb.dataset.own = j;
        lb.innerHTML = `<input type="file" accept="image/*" hidden><div class="plus">${j + 1}/9<span>Референс сцены</span></div><span class="tag" hidden></span><button class="x" type="button" title="Убрать это фото">✕</button>`;
        lb.style.cssText = 'position:relative;width:64px;height:64px;flex:0 0 64px;border:1.5px dashed var(--line-2);border-radius:8px;cursor:pointer;background:var(--surface-2)';
        const inp = $('input', lb);
        inp.onchange = () => { const f = inp.files[0]; inp.value = ''; if (f) c._setOwn(j, f); };
        lb.querySelector('.x').onclick = e => { e.preventDefault(); e.stopPropagation(); c._setOwn(j, null); };
        lb.addEventListener('dragover', e => e.preventDefault());
        lb.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer.files[0]; if (f) c._setOwn(j, f); });
        box0.append(lb); c._ownTiles.push(lb);
      }
      c._setOwn = (j, f) => {
        if (f) {
          if (!c._files[j] && $$('.ref.filled', imgsEl).length + c._files.filter(Boolean).length >= 9) {
            toast('В сцену входит девять фото: уберите одно или очистите место'); return;
          }
          c._files[j] = f;
        } else { c._files[j] = null; }
        c._paint(); refreshStates();
      };
      c._tests = [];
      c._paintTests = () => { $('.sc-tests', c).innerHTML = c._tests.map((t, j) => `<button class="btn sc-tt" type="button" data-j="${j}" style="padding:3px 9px;font-size:12px">▶ ${esc(t.res || '')}</button>`).join(''); };
      $('.sc-tq', c).value = S.q; $('.sc-tq', c).onchange = e => { e.target._touched = true; };
      $('.sc-tests', c).onclick = e => { const b = e.target.closest('.sc-tt'); const t = b && c._tests[+b.dataset.j]; if (!t) return; root._sel = $$('.sc', root).indexOf(c); const v = $('.tl-vid', root); v.src = t.url; v.hidden = false; $('.tl-empty', root).hidden = true; v.play().catch(() => {}); };
      $('.sc-tbtn', c).onclick = () => { root._test = { q: $('.sc-tq', c).value }; root._chainPart = null; root._chainAll = null; root._target = $$('.sc', root).indexOf(c); $('.go', $('.rm-preview', root)).click(); };
      c._files = new Array(9).fill(null);   // nine places of their own, an empty one keeps its number
      c._baseFixed = +base > 0 ? +base : (guessBase(txt) || nextBase());
      c._base = c._baseFixed;   // ряд аудио и счётчик мест читают номер до первой отрисовки
      const ownBase = () => c._baseFixed || (c._baseFixed = nextBase());   // the scene's own decade, not its place
      const paintRefs = c._paint = () => {
        const bsHere = ownBase();   // номер места: в первой сцене 10-е, во второй 20-е; подпись плитки обязана
                                    // показывать ровно то число, которое вставляется в текст, а не вечную десятку
        (c._ownTiles || []).forEach((lb, j) => {
          const f = c._files[j], im0 = $('img', lb), plus = $('.plus', lb), tag = $('.tag', lb);
          im0?.remove();
          lb.classList.toggle('filled', !!f);
          if (f) {
            const im = document.createElement('img'); im.src = URL.createObjectURL(f); im.title = `<Picture ${bsHere + j}>`;
            im.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:7px;display:block';
            lb.prepend(im); plus.hidden = true; tag.hidden = false; tag.textContent = `Pic ${bsHere + j}`;
            tag.style.cssText = 'position:absolute;left:4px;bottom:4px;font-size:9.5px;padding:1px 4px;border-radius:6px;background:rgba(0,0,0,.68);color:#fff';
            lb.style.borderStyle = 'solid'; $('.x', lb).style.display = '';
          } else { plus.hidden = false; tag.hidden = true; lb.style.borderStyle = 'dashed'; $('.x', lb).style.display = 'none'; }
        });
        const last = c._files.reduce((a, f, j) => (f ? j : a), -1), shown = Math.min(9, Math.max(1, last + 2));   // ряд тегов под окном сцены не гаснет совсем: первый номер виден всегда
        (c._ownTiles || []).forEach((lb, j) => { lb.hidden = j >= shown; });   // лишние пустые места не светятся
        const tk = $('.sc-tokens', c);
        const bs = ownBase();
        if (tk) tk.innerHTML = c._files.map((f, j) => f ? `<button class="token" type="button" data-ins="&lt;Picture ${bs + j}&gt;" title="Вставить в текст тег <Picture ${bs + j}> - ваше фото номер ${j + 1} этой сцены">&lt;Pic ${bs + j}&gt;</button>` : '').join('')
          + audioTokens(c, bs, root._fauds || []).join('');
        // своих фото и песен нет - ряда тегов у сцены тоже нет: пустых заготовок не показываем
        { const fRow = tk ? tk.closest('.ta-foot') : null; if (fRow) fRow.hidden = !tk.children.length; }
        c._base = bs; c._counter?.();
        // копия ряда у окна «Сценарий» обязана жить вместе с рядом сцены: удалил аудио
        // или фото - плашки исчезают сразу, а не до первой загрузки нового файла
        root._paintSrTags?.();
        const n = c._files.filter(Boolean).length;
        $('.sc-rhint', c).textContent = n ? `Своих фото в этой сцене: ${n} (мест до девяти). Номера идут десятками по сценам: в первой <Picture 10>, <Picture 11>, во второй <Picture 20>, <Picture 21> - поэтому в Сценаристе число сразу говорит, о какой сцене речь. Аудио этой сцены зовётся так же: <Audio 10>, <Audio 20>... Общие изображения остаются <Picture 1…5>, фон всего ролика - <Audio 1>. Ссылаться можно и на файл другой сцены: назовите его тег в тексте, и файл поедет в эту сцену, не сдвигаясь с чужой полки.` : 'Своих фото нет: сцена возьмёт общие. У своих мест номера не меняются, даже если убрать другое фото.';
      };
      // (the places take pictures themselves: click a tile or drop a photo into it)
      paintRefs();

      c.querySelectorAll('.sc-nav').forEach(n => {
      n.onclick = () => {
        const all = $$('.sc', root), at = all.indexOf(c), to = at + (+n.dataset.dir);
        if (!all[to]) { toast(n.title); return; }
        root._sel = to; root._target = to; root._q = root._q || 'final';
        renderTL(); showClip(); refreshStates(); recount();
        if (root._save && !root._restoring) root._save();
        all[to].scrollIntoView({ block: 'nearest' });
      };
    });
  $('.sc-m', c).onclick = () => { const r = $('input[type=range]', c); r.value = Math.max(3, +r.value - 1); r.dispatchEvent(new Event('input')); };
      $('.sc-p', c).onclick = () => { const r = $('input[type=range]', c); r.value = Math.min(window.sceneCap(c), +r.value + 1); r.dispatchEvent(new Event('input')); };
      const lbox = $('.sc-long-c', c);
      if (lbox) lbox.onchange = () => {
        const r = $('input[type=range]', c);
        const back = !lbox.checked && +r.value > SCENE_MAX;
        window.sceneLongOn(c, lbox.checked);
        if (back) { r.dispatchEvent(new Event('input')); renderTL(); recount(); refreshStates(); if (root._save && !root._restoring) root._save(); toast('Сцена вернулась к 15 с: выключили длинный режим'); return; }
        renderTL(); recount(); refreshStates();
        if (root._save && !root._restoring) root._save();
      };
      scWin.ta.value = txt;
      /* Ряд плашек этой сцены даёт окно «Сценарий», поэтому сюда добавляются только полки
         аудио: сначала плашки тегов и ряд кнопок работы с текстом, а полки аудио - под ними. */
      { const btnR = scWin.buttons || $('.field-btns', scWin.el) || scWin.foot;
        btnR.insertAdjacentHTML('afterend', '<div class="sc-auds" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px"></div><div class="sc-trimhost" hidden style="margin-top:8px"></div>'); }
      // - - - audio of THIS scene: up to three files, trimmed with the same instrument as the
      // shared track. They reach the model as references; the text decides where one is used.
      c._auds = c._auds || [null, null, null]; c._audWords = c._audWords || [null, null, null];
      c._audSrc = c._audSrc || [null, null, null];   // the file as it was loaded - never overwritten
      c._audSel = c._audSel || [null, null, null];   // what was cut out of it, so the next edit starts from the full wave
      const esc2 = s => String(s).replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]));
      const ainp = document.createElement('input');
      ainp.type = 'file'; ainp.accept = 'audio/*,.wav,.mp3,.ogg,.flac,.m4a'; ainp.hidden = true; c.append(ainp);
      let apick = -1;                       // which free slot the file dialog should fill
      const applyTrim = () => { if (c._trim && c._trim.dur0) c._trim.out(); };
      const openTrim = j => {
        const host = $('.sc-trimhost', c);
        // «Обрезать» ещё раз по тому же файлу = закрыть; что выделили - то и применили
        if (!host.hidden && c._trim && c._trim._slot === j) {   // повторное нажатие закрывает
          const keep = c._audSel[j] || c._trim._loaded || { start: 0, end: c._trim.dur0 };
          if (c._trim.dur0 && (Math.abs(c._trim.start - keep.start) > .05 || Math.abs(c._trim.end - keep.end) > .05)) applyTrim();
          host.hidden = true;
          c._paintWords && c._paintWords();
          return;
        }
        host.hidden = false;
        if (!c._trim) {
          c._trim = new AudioTrimmer({
            mount: host, limit: 15, agentTarget: cfg.mode,
            whereLabel: q => {                    // in this scope the scenes hang off root, not off R
              const all = $$('.sc', root), at = all.indexOf(c);
              const bs = c._baseFixed || c._base || 10 * ((at < 0 ? all.length : at) + 1);
              return 'сцена ' + (at < 0 ? '?' : at + 1) + ', аудио ' + (q._slot + 1) + ', тег <Audio ' + (bs + q._slot) + '>';
            },
            onFile: f => {
              const j2 = c._trim._slot, src = c._audSrc[j2] || f;
              (c._audDur = c._audDur || [])[j2] = c._trim.len();   // what the model will actually get
              // the name stays the person's own: a cut of the file is still the same song
              c._auds[j2] = new File([f], src.name.replace(/\.[a-z0-9]+$/i, '') + '.wav', { type: 'audio/wav' });
        c._auds[j2]._dur = c._trim.len();
        window.audioKey(c._auds[j2]);   // подпись считается сразу: слова этой сцены - только её
              c._audSel[j2] = { start: c._trim.start, end: c._trim.end, of: src.name };
              c._paintAuds(); paintRefs();
              if (root._save) root._save();
              /* Слова слушает только кнопка «Сохранить» (и «переслушать» руками):
                 раньше каждое применение обрезки запускало распознавание, и пока
                 человек двигал метки, несколько whisper-процессов грузили машину. */
            },
            onHeard: tr => { const j2 = tr._slot; return (j2 >= 0 && c._auds[j2] && c._heardNow) ? c._heardNow(j2) : null; },
            onState: tr2 => {
              const j3 = tr2._slot;
              if (j3 >= 0 && tr2.dur0 && !c._audSel[j3]) (c._audDur = c._audDur || [])[j3] = tr2.dur0;   // full length of an untouched file
            }
          });
        }
        const src = c._audSrc[j] || c._auds[j];
        if (src && (c._trim._slot !== j || !c._trim.dur0)) {
          c._trim._slot = j;
          c._trim.setFile(src, true);   // the ORIGINAL always opens, so a second cut is possible
          const sel = c._audSel[j];
          if (sel && src === c._audSrc[j] && sel.end <= c._trim.dur0 + .2) {
            c._trim.start = sel.start; c._trim.end = Math.min(sel.end, c._trim.dur0); c._trim._loaded = { start: sel.start, end: c._trim.end };
            c._trim._sync();
          }
        }
        c._paintWords && c._paintWords();   // the editor now shows another song: the words follow
      };
      /* The words of this scene's song live at the bottom of the music editor, right under the
         seconds: that is where the person is when they choose what the scene sings. One scrollable
         line, the same as in the Agent. Fixed words win over what the machine heard, and the Agent
         is told about both. */
      /* After the Agent has rewritten the scene texts, the heard lyric must stand in the card
         itself: a person must see with his eyes that the words are there, and the model gets them
         from the text, not from a favour. Nothing is invented - only what was heard is added. */
      c._carryWords = () => {
        const ta = $('textarea', c); if (!ta) return [];
        const bs = c._baseFixed || c._base || 10;
        const done = [];
        (c._auds || []).forEach((f, j) => {
          if (!f) return;
          const words = agWordsFor(c, j); if (!words) return;
          if (ta.value.toLowerCase().indexOf(words.slice(0, 24).toLowerCase()) >= 0) return;
          const x = agWords(f, Math.max(1, Math.round(bs / 10))) || {};
          ta.value = ta.value.trim() + '\n<d>[' + (x.lang || 'язык аудио') + '] ' + words + '</d>';
          done.push('<Audio ' + (bs + j) + '>');
        });
        if (done.length) { c._counter?.(); refreshStates(); if (root._save) root._save(); }
        return done;
      };
      c._paintWords = () => {
        const trim = c._trim, host = trim ? trim.q('.at-words') : null;
        if (!host) return;
        const slot = trim._slot, f = (slot >= 0 && c._auds) ? c._auds[slot] : null;
        if (!f || ($('.sc-trimhost', c) && $('.sc-trimhost', c).hidden)) { host.hidden = true; host.innerHTML = ''; host.dataset.slot = ''; return; }
        host.hidden = false;
        if (host.dataset.slot !== String(slot)) {
          host.dataset.slot = String(slot);
          host.innerHTML = '<textarea data-w="' + slot + '" rows="1" placeholder="Что поёт эта сцена - модель возьмёт текст отсюда; можно поправить руками"></textarea>'
            + '<div class="sc-wordbtns"><button class="btn mini" type="button" data-again="ru">переслушать по-русски</button>'
            + '<button class="btn mini" type="button" data-again="en">переслушать по-английски</button>'
            + '<button class="btn mini" type="button" data-again="clear">стереть слова</button></div>';
          const ta0 = $('textarea', host);
          ta0.oninput = () => { c._audWords = c._audWords || []; c._audWords[+ta0.dataset.w] = ta0.value; (c._audWordsAuto = c._audWordsAuto || [])[+ta0.dataset.w] = false; c._paintTags?.(); if (root._save) root._save(); };
          $$('button[data-again]', host).forEach(b => {
            b.onclick = async () => {
              const j = +host.dataset.slot, file = c._auds[j]; if (!file) return;
              c._audWords = c._audWords || [];
              const put = v => { c._audWords[j] = v; const t2 = $('textarea', host); if (t2) t2.value = v; };
              if (b.dataset.again === 'clear') { put(''); if (root._save) root._save(); toast('Слова стёрты: модель будет петь на свой слух'); return; }
              if (!AG.status || !AG.status.speech_ready) { try { await agStatus(); } catch (e) { } }
              if (!AG.status || !AG.status.speech_ready) { toast('Распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста»'); return; }
              const was = b.textContent; b.disabled = true; b.textContent = 'слушаю…';
              // ▶ этого же прибора спит на всё распознавание - общей функцией, а не копией логики
              if (c._trim) c._trim.heardLock(true);
              try {
                const j2 = await transcribeWav(file, b.dataset.again);
                put((j2.text || '').trim());
                const myKey = await window.audioKey(file);
    const hit = (AG.audios || []).find(a => a.key === myKey)
      || (AG.audios || []).find(a => a.name === file.name && Math.abs((a.dur || 0) - (+file._dur || 0)) < .2);
                if (hit) { hit.text = c._audWords[j]; hit.lang = j2.lang; hit.langName = j2.lang_name; }
                if (typeof showAudioBox === 'function') showAudioBox();
                if (root._save) root._save();
                toast(c._audWords[j] ? ('Услышано заново (' + (j2.lang_name || b.dataset.again) + '): ' + c._audWords[j].slice(0, 60)) : 'Песня не разобралась: слов не слышно');
              } catch (e) { toast('Не удалось переслушать: ' + (e && e.message ? e.message : e)); }
              if (c._trim) c._trim.heardLock(false);
              b.disabled = false; b.textContent = was;
            };
          });
        }
        const ta = $('textarea', host), now = (c._audWords || [])[slot] || agWordsFor(c, slot) || '';
        if (ta && document.activeElement !== ta && ta.value !== now) ta.value = now;
      };
      c._paintAuds = () => {
        const row = $('.sc-auds', c); if (!row) return;
        const full = c._auds.filter(Boolean).length >= 3;
        row.innerHTML = '<button class="btn mini" type="button" data-a="add"' + (full ? ' disabled' : '') +
          ' title="Аудио отдельной сцены: до трёх файлов. Модель получает их как ссылки и применяет там, где вы упомянули файл тегом в тексте сцены; не упомянули - звук делает сама. Обрезать можно до 15 секунд.">Загрузить аудио сцены</button>' +
          '<span class="counter" title="Аудио в этой сцене: не больше трёх">' + c._auds.filter(Boolean).length + ' / 3</span>' +
          c._auds.map((f, j) => f ? `<span class="token" style="display:inline-flex;gap:6px;align-items:center">&lt;Audio ${(c._baseFixed || c._base || 10) + j}&gt; ${esc2(f.name.slice(0, 18))}${c._audSel[j] ? ' <small style="opacity:.75">с ' + c._audSel[j].start.toFixed(1).replace('.', ',') + ' по ' + c._audSel[j].end.toFixed(1).replace('.', ',') + ' с</small>' : ''} <button class="btn mini" type="button" data-a="trim" data-j="${j}" title="Послушать и обрезать: прибор под строкой">Обрезать</button><button class="btn mini" type="button" data-a="del" data-j="${j}" title="Убрать этот файл из сцены">×</button></span>` : '').join('') +
          (full ? '<span class="hint" style="font-size:12px">три аудио в сцене - максимум</span>' : '');
        c._paintWords && c._paintWords();
      };
      /* Песня легла в сцену - её слова нужно слышать сразу, а не после ручного
         «переслушать»: человек ждёт, что текст песни подставится сам. Молчим, если
         распознавание не готово или слова уже есть (из чата, из сохранения, руками). */
      const autoHeard = async (j, f, force) => {
        try {
          if (!force && ((c._audWords || [])[j] || '').trim()) return;
          if (!AG.status || !AG.status.speech_ready) { try { await agStatus(); } catch (e) { return; } }
          if (!AG.status || !AG.status.speech_ready) return;
          const j2 = await transcribeWav(f, 'auto');
          const words = String(j2.text || '').trim();
          if (!words || c._auds[j] !== f) return;   // файл уже сменился - эти слова не к нему
          (c._audWords = c._audWords || [])[j] = words;
          (c._audWordsAuto = c._audWordsAuto || [])[j] = true;   // услышано машиной: обрезка переслушает
          c._paintWords?.(); c._paintTags?.();
          if (root._save && !root._restoring) root._save();
          toast('Слова песни услышаны и встанут в текст сцены: ' + words.slice(0, 60));
        } catch (e) { }
      };
      c._autoHeard = autoHeard;   // «Всё к сценаристу» слушает кусок здесь, а не заново в чате
      /* «Сохранить» в приборе: слушаем зафиксированный кусок ровно один раз, а
         кнопки «переслушать» на это время замолкают - второе распознавание поверх
         первого только грузит компьютер. */
      c._heardNow = async (j) => {
        const host = c._trim ? c._trim.q('.at-words') : null;
        const btns = host ? $$('button[data-again]', host).filter(b => b.dataset.again !== 'clear') : [];
        btns.forEach(b => { b.disabled = true; b.textContent = 'слушаю…'; });
        await autoHeard(j, c._auds[j], true);
        btns.forEach(b => { b.disabled = false; b.textContent = b.dataset.again === 'ru' ? 'переслушать по-русски' : 'переслушать по-английски'; });
      };
      ainp.onchange = () => {
        const f = ainp.files && ainp.files[0];
        let j = apick; apick = -1;
        ainp.value = '';
        if (!f) return;
        if (j < 0) j = c._auds.findIndex(x => !x);   // a file may arrive without the button (drag, restore)
        if (j < 0) { toast('Больше трёх аудио в одной сцене нельзя'); return; }
        c._auds[j] = f; c._audSrc[j] = f; c._audSel[j] = null; if (c._audDur) c._audDur[j] = null;
        if (f && !f.__key) { f._dur = f._dur || (c._audDur || [])[j] || 0; window.audioKey(f); }   // своей подписью файл узнаётся с любого входа
        c._paintAuds(); paintRefs();
        if (root._save) root._save();
        toast('Аудио <Audio ' + ((c._baseFixed || c._base || 10) + j) + '> в сцене: ' + f.name + ' - обрежьте и нажмите «Сохранить», тогда услышим слова');
      };
      if (!$('.sc-auds', c)) {
        ($('.field-btns', c) || $('textarea', c)).insertAdjacentHTML('afterend', '<div class="sc-auds" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px"></div><div class="sc-trimhost" hidden style="margin-top:8px"></div>');
      }
      if (!$('.sc-trimhost', c)) {
        $('.sc-auds', c).insertAdjacentHTML('afterend', '<div class="sc-trimhost" hidden style="margin-top:8px"></div>');
      }
      /* Метки этой сцены: «поёт» и «танцует» - два независимых включателя, ряд стоит сразу
         за полками аудио: сначала загружают файлы, потом отмечают, что в сцене происходит.
         «Поёт» погашена - сцена идёт проигрышем: слов в модели нет, рот не открывается. */
      if (!$('.sc-tags', c)) {
        $('.sc-auds', c).insertAdjacentHTML('afterend', '<div class="sc-tags"><span class="hint" style="font-size:12px">В этой сцене:</span>'
          + SC_TAGS.map(t => `<button class="btn mini sc-tag" type="button" data-tag="${t.id}" title="${t.tip}">${t.name}</button>`).join('')
          + '<span class="hint sc-tag-st" style="font-size:12px"></span></div>');
        $('.sc-tags', c).onclick = e => {
          const b = e.target.closest('.sc-tag'); if (!b) return;
          const id = b.dataset.tag;
          c._tags = c._tags || new Set();
          c._tagsTouched = 1;   // метку трогал человек: сценарист и умолчание её больше не меняют
          /* Обе кнопки - независимые включатели: клик по горящей её гасит, и погасшая «поёт»
             означает проигрыш. Старую отдельную метку «проигрыш» снимаем при первом же
             касании ряда: её место занимает погасшая «поёт». */
          c._tags.delete('inst');
          if (c._tags.has(id)) c._tags.delete(id); else c._tags.add(id);
          c._paintTags?.();
          if (root._save && !root._restoring) root._save();
        };
        /* Честная строка рядом с меткой «поёт». Слов в тексте нет - ещё не беда: движок
           держит аудио сцены (в клипе - её кусок трека), и по нему модель и поёт, человек
           это проверил. Врать про «петь без слов» при живом аудио нельзя; правду говорим
           только когда нет ни аудио, ни слов. */
        c._paintTags = () => {
          const tg = c._tags || new Set();
          tg.delete('inst');   // отдельной метки «проигрыш» больше нет: это погасшая «поёт»
          $$('.sc-tag', c).forEach(b => b.classList.toggle('on', tg.has(b.dataset.tag)));
          c._paintSegWords?.();   // поле слов и его строка живут тем же wPlan, что и промпт
          const st = $('.sc-tag-st', c); if (!st) return;
          const g0 = c._segWords;
          if (g0 && g0.heard === 'fail') { st.textContent = 'слов разобрать не удалось - сцена без слов'; return; }
          if (!tg.has('sing')) { st.textContent = ''; return; }
          /* Флаг сцены «только для информации»: слова в поле есть, но в модель они не
             идут - сцена поёт аудио 1. Это надо сказать раньше всех жалоб на пустоту. */
          const pl0 = wPlan(c);
          if (pl0.card && pl0.info && String((g0 || {}).words || '').trim()) {
            st.textContent = pl0.forced
              ? 'слова поля идут в модель репликой: аудио 1 в запрос не едет, а без слов модель спела бы своё'
              : 'слова поля - только для информации: в модель не идут, сцена поёт под аудио 1';
            return;
          }
          const hasWords = !!singWords(c, pl0.send) || /<\s*d\s*>/i.test(($('textarea', c) || {}).value || '');
          if (hasWords) { st.textContent = ''; return; }
          const hasAud = (c._auds || []).some(Boolean) || !!(root._filmFiles && root._filmFiles()[0]);
          /* Слов в тексте нет - ещё не беда: когда флаг сцены «только для информации»
             включён, модель ведёт рот по аудио (в клипе - по своему куску трека), и человек
             это проверил. Врать про «петь без слов» при живом аудио нельзя. */
          st.textContent = hasAud
            ? (cfg.clipScenes
              ? (pl0.live
                ? 'слов в поле нет - их ещё не слушаны или их сняли руками; пока модель поёт по аудио сцены'
                : 'слов в поле нет, а аудио 1 в модель не едет: на «поёт» модель споёт своё - послушай слова участка или выключи «поёт»')
              : 'слов в тексте нет - модель поёт по аудио сцены и держит его вокал')
            : 'ни аудио, ни слов - модель поёт без слов';
        };
        c._paintTags();
        /* Слова своего участка трека живут на карточке сцены: их слышит распознавание, их
           поёт герой. В клипе ПОЛЕ ВИДНО ВСЕГДА: слова слушаются сами, а что с ними делать,
           решает флаг самой сцены под полем. В Киностудии и «Экшн фильме» поле зовёт
           карточный флаг «Рот открывается под <Audio 1>» - там всё осталось как было.
           Поле правится руками - в модель уходит именно оно. */
        {
          const mm0 = s => Math.floor((+s || 0) / 60) + ':' + String(Math.round((+s || 0) % 60)).padStart(2, '0');
          const wbox = document.createElement('div');
          wbox.className = 'sc-seg'; wbox.hidden = true;
          /* Под полем слов - свой флаг сцены, тем же стилем, что соседний флаг карточки
             («Сменить план здесь»). Он важнее карточного флага для ЭТОЙ сцены. */
          wbox.innerHTML = '<div class="hint sc-seg-l" style="font-size:12px;margin-top:6px"></div>'
            + '<textarea class="sc-seg-ta" rows="2" placeholder="Впишите слова, которые поёт герой в этой сцене"></textarea>'
            + '<label class="sc-fl sc-seg-wi"><input type="checkbox" class="sc-seg-wi-cb" checked>'
            + '<span>Слова &lt;Audio 1&gt; этой сцены, только для информации</span></label>'
            + '<div class="hint sc-seg-wi-st"></div>';
          $('.sc-tags', c).after(wbox);
          const wlbl = $('.sc-seg-l', wbox);
          const wta = $('.sc-seg-ta', wbox);
          const wic = $('.sc-seg-wi-cb', wbox), wilst = $('.sc-seg-wi-st', wbox);
          /* Состояние сразу по флагу сцены: карточка могла вернуться из проекта с
             выключенным флагом, а поле в момент восстановления ещё скрыто. */
          wic.checked = wInfoOn(c);
          $('.sc-seg-wi', wbox).title = cfg.clipScenes
            ? 'Включено (так по умолчанию и в старых проектах): слова из этого поля в модель НЕ уходят, сцена поёт под аудио 1 - программа прижимает голос трека на время сцены. Выключено: слова из поля уходят в модель репликой <d>, и прижатие голоса для этой сцены не ставится. Это единственное решение про слова в клипе: карточных флагов пения больше нет, поле слов видно всегда и слова слушаются сами. Прижатие голоса на одну сцену работает в режиме «По частям»: в «Весь ролик» оно одно на весь ролик - там его решают флаги всех сцен. Если аудио 1 в запрос не едет (в клипе фон кладётся в монтаже), слова уходят в модель всегда, как бы ни стоял этот флаг: без слов модель поёт своё.'
            : 'Включено (так по умолчанию и в старых проектах): слова из этого поля в модель НЕ уходят - сцена идёт звуком из аудио 1, как решает карточный флаг. Выключено: слова из поля уходят в модель репликой <d>. Поле слов видно, только когда в «Сценарии» включён флаг «Рот открывается под <Audio 1>». Прижатие голоса на одну сцену работает в режиме «По частям»: в «Весь ролик» оно одно на весь ролик.';
          // в студиях поле про голос из аудио 1, а не про песню: подпись поля говорит это же
          if (!cfg.clipScenes) wta.placeholder = 'Слова этой сцены из аудио 1 - программа слышит их сама, их можно поправить';
          wic.onchange = () => {
            c._wInfo = wic.checked;   // false = слова уходят в модель; undefined/true = только для информации
            c._paintSegWords?.(); c._paintTags?.();
            /* Зеркало галки vocals, её подпись и подсказка в «Аудио» считаются по флагам
               всех сцен - значит перевешивать их надо на всякой правке этого флага. */
            try { if (cfg.clipScenes && root._singSync) root._singSync(); } catch (e) { }
            if (root._save && !root._restoring) root._save();
          };
          wta.oninput = () => {
            /* Поле менял человек, а не программа: помним это (c._wEd) и в проекте (swe),
               иначе следующее распознавание затёр бы его правку. */
            c._wEd = 1;
            c._segWords = Object.assign({ a: 0, b: 0, heard: 'man' }, c._segWords || {}, { words: wta.value });
            c._paintTags?.();
            if (root._save && !root._restoring) root._save();
          };
          c._paintSegWords = () => {
            const g0 = c._segWords, has = !!(g0 && String(g0.words || '').trim());
            const sing = !!(root._scSing && root._scSing());
            /* В клипе поле видно всегда: слова своего куска слушаются сами, а что с ними
               делать - решает флаг под полем. В Киностудии и «Экшн фильме» тот же смысл -
               держание голоса: включён «Рот открывается под <Audio 1>» - поле нужно, в него
               ложатся слова, услышанные из аудио 1 на времени этой сцены. Выключен флаг -
               поля нет: слова ни в модель не идут, ни кого учить не должны; в проекте они
               остаются и вернутся вместе с флагом. */
            wbox.hidden = !cfg.clipScenes && !sing;
            if (wbox.hidden) return;
            if (document.activeElement !== wta) wta.value = has ? String(g0.words || '') : '';
            /* Флаг сцены и его честная строка: тот же wPlan читает сборка промпта и журнал,
               поэтому подпись не может разойтись с FormData. */
            wic.checked = wInfoOn(c);
            wilst.textContent = 'сейчас: ' + wPlanText(wPlan(c));
            const going = wPlan(c).send;
            const gA = g0 && g0.a != null ? g0.a : (g0 && g0.start) || 0, gB = g0 && g0.b != null ? g0.b : (g0 && g0.end) || 0;
            const seg = (g0 && (g0.a != null || g0.b != null))
              ? ' ' + (cfg.clipScenes ? 'участка трека ' : 'на ') + mm0(gA) + '–' + mm0(gB) + (g0.lang ? ' (' + g0.lang + ')' : '') : '';
            wlbl.textContent = (cfg.clipScenes ? 'Слова, которые поёт герой в этой сцене'
                                               : 'Слова из <Audio 1>, которые звучат в этой сцене') + seg + ' - '
              + (root._wordsBusy && !has ? 'слушаю этот кусок аудио…'
                 : has ? (going ? 'правятся руками: в модель уходят репликой, герой говорит именно их'
                                : 'правятся руками: в модель НЕ уходят (флаг «только для информации» включён), сцена поёт аудио 1')
                   : (g0 && g0.heard === 'fail'
                     ? 'слов этого куска разобрать не удалось - впишите сами, если герой должен говорить'
                     : cfg.clipScenes
                       ? 'слов здесь пока нет: программа их ещё не слушала (нет трека, распознавание не готово или слова были сняты) - впишите сами, если герой должен петь'
                       : (!g0 || !g0.heard
                         ? 'слов здесь пока нет: программа их ещё не слышала (нет аудио 1, распознавание не готово или слова были сняты) - впишите сами, если герой должен говорить'
                         : 'слов в этом куске не услышано - впишите сами, если герой должен говорить')));
          };
          c._paintSegWords();
        }
        /* В клипе трек - голос сцены: новая сцена по умолчанию «поёт»; сцена с речевой
           репликой <d> не поёт - погасшая кнопка и есть проигрыш. В Киностудии и «Экшн
           фильме» новая сцена петь не должна: там «поёт» по умолчанию выключена. */
        if (cfg.clipScenes && !c._tags) {
          c._tags = new Set(/<\s*d\s*[ >]/i.test(String(txt || '')) ? [] : ['sing']);
          c._paintTags(); c._paintSegWords?.();
        }
      }
      $('.sc-auds', c).onclick = e => {
        const b = e.target.closest('[data-a]'); if (!b) return;
        const j = +b.dataset.j;
        if (b.dataset.a === 'add') {
          apick = c._auds.findIndex(x => !x);
          if (apick < 0) { toast('Больше трёх аудио в одной сцене нельзя'); return; }
          ainp.click();
        } else if (b.dataset.a === 'del') {
          c._auds[j] = null; c._audSrc[j] = null; c._audSel[j] = null; if (c._audDur) c._audDur[j] = null;
          if (c._trim && c._trim._slot === j) { c._trim.clear(); c._trim._slot = -1; $('.sc-trimhost', c).hidden = true; c._paintWords && c._paintWords(); }
          c._paintAuds(); paintRefs();
          if (root._save) root._save();
        } else if (b.dataset.a === 'trim') openTrim(j);
      };
      c._paintAuds(); c._paintRefs = paintRefs;
      $('textarea', c).addEventListener('input', () => { try { paintRefs(); } catch (e) { } });   // the chips learn which tags the text already holds
      paintRefs();   // the chips row now knows about restored scene audio
      box.append(c);
      c._counter = () => {   // what counts is what the text calls; the frame of your video holds <Picture 1>
        const el = $('.sc-left', c); if (!el) return;
        const places = $$('.ref', imgsEl).map(r => !!r._file), ownPlaces = (c._files || []).map(f => !!f);
        const common = places.filter(Boolean).length, own = ownPlaces.filter(Boolean).length;
        const frame = !!root._srcFrame, cap = frame ? 8 : 9;   // the frame of the video rides along: yours are eight
        const used = new Set();
        ($('textarea', c).value.match(/<\s*Picture\s*(\d+)\s*>/g) || []).forEach(x => {
          const k = +x.replace(/\D+/g, '');
          const bs0 = c._baseFixed || c._base || 10;
          if (k < 10 ? !!places[k - 1] : (k >= bs0 && k < bs0 + 10 && !!ownPlaces[k - bs0])) used.add(k);   // свои номера - своя декада
        });
        c._used = used; c._cap = cap; c._frame = frame;
        const n = used.size, left = cap - n;
        el.textContent = (n > cap ? `в тексте ${n} разных фото - в модель войдут первые ${cap}, новых тегов не берите`
          : n === 0 ? `свободно все ${cap} фото (загружено: общих ${common}, своих ${own})`
          : left > 2 ? `занято ${n} из ${cap} фото`
          : left > 0 ? `занято ${n} из ${cap} - свободно ещё ${left}`
          : `все ${cap} мест заняты - уберите тег, чтобы добавить другое фото`)
          + (frame ? ' · кадр вашего видео идёт сверх этого, отдельно' : '');
        el.style.color = left <= 0 ? 'var(--pink)' : left <= 2 ? 'var(--warn, #e8a31d)' : '';
        // only the scene you write in owns the shared row of common chips: the hidden scenes
        // must not re-enable it from their own texts after every recount
        const owner = (root._ta && root._ta.closest && root._ta.closest('.sc')) || $$('.sc', root)[root._sel];
        const mine = owner === c || c.offsetParent !== null;
        const mark = host => $$('.token', host).forEach(b => {
          if (b.dataset.audio) { b.disabled = false; b.style.opacity = ''; b.style.cursor = ''; return; }   // the audio tag is not one of the nine places
          const k = +(b.textContent.match(/\d+/) || [0])[0];
          if (!b.dataset.otitle) b.dataset.otitle = b.title;
          const bs1 = c._baseFixed || c._base || 10;
          const filled = k < 10 ? !!places[k - 1] : (k >= bs1 && k < bs1 + 10 ? !!ownPlaces[k - bs1] : false);
          const free = filled && (used.has(k) || left > 0);   // a place without a picture never wakes up
          b.disabled = !free;
          b.style.opacity = free ? '' : '.38';
          b.style.cursor = free ? '' : 'not-allowed';
          b.title = free ? b.dataset.otitle : `Мест нет: все ${cap} заняты. Уберите из текста другой тег`;
        });
        mark($('.sc-tokens', c) || document.createElement('i'));
        if (mine) mark($('.rm-tokens', root) || document.createElement('i'));
      };
      $('.sc-tokens', c).onclick = e => {   // a chip puts its tag where the cursor stands
        const b = e.target.closest('[data-ins]'); if (!b) return;
        if (b.disabled) { toast('В это место ещё не загружено своё фото'); return; }
        if (!b.dataset.audio && root._free && !root._free(+b.dataset.ins.replace(/\D+/g, ''), c)) return;   // an audio tag owns no picture place
        const ta = $('textarea', c), at = ta.selectionStart == null ? ta.value.length : ta.selectionStart, add = b.dataset.ins + ' ';
        ta.value = ta.value.slice(0, at) + add + ta.value.slice(at);
        ta.focus(); ta.selectionStart = ta.selectionEnd = at + add.length; recount(); c._counter?.();
        /* Вставка тега плашкой тоже меняет текст сцены: без этого вставленный тег жил до
           ближайшего набора букв и терялся при закрытии программы. */
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        if (root._save && !root._restoring) root._save();
      };
      c.insertAdjacentHTML('beforeend', `<label class="sc-fl" style="display:flex;gap:6px;align-items:center;margin-top:8px;font-size:12.5px" title="Как смена плана в кино: сцена не продолжает прошлую, а строится заново по вашим изображениям. Качество в ней как в первой сцене. Программа делает так сама после трёх продолжений подряд."><input type="checkbox" class="sc-fresh"> Сменить план здесь (кино-склейка)</label><div class="hint sc-auto" hidden style="font-size:12px;margin-top:6px">Программа сама сделает здесь смену плана: цепочка продолжений стала длинной, а так качество не падает.</div><div class="sc-act" style="display:flex;gap:10px;align-items:center;margin-top:8px"><button class="btn mini sc-do" type="button" title="Сделать только эту сцену">Сделать эту сцену</button><button class="btn sc-undo" type="button" hidden title="Вернуть то, что было стёрто или удалено (то же, что Ctrl+Z)">↶ Отменить действие</button><button class="btn mini sc-redogo" type="button" hidden title="Эта сцена считается заново, а потом сами пересчитаются все следующие, уже продолжая новую версию">Переделать и продолжить</button><span class="hint sc-state"></span></div>`);
      $('.sc-fresh', c).checked = !!fresh;
      $('.sc-fresh', c).onchange = () => { c._done = null; recount(); };
      $('.sc-redogo', c).onclick = () => { const i = $$('.sc', root).indexOf(c); c._var = (c._var || 0) + 1; root._chainEnd = null; root._chainAll = null; root._chainPart = i; root._target = i; $('.go', $('.rm-preview', root)).click(); };
      $('.sc-do', c).onclick = () => {
        if (root._wBusyBlock()) return;   // слова ещё слушаются: сцена ушла бы без слов
        const i = $$('.sc', root).indexOf(c), ready = readyUpTo();
        const active = QUEUE.some(j => j.mode === cfg.mode && (j.state === 'queued' || j.state === 'running'));
        if (!root._canGo(i)) {   // the previous scene is not ready
          if (active && root._pending && i === root._pending.k + 1) { root._chainPart = root._pending.k; root._chainEnd = i; toast(`Сцена ${i + 1} запустится сама, когда будет готова сцена ${i}.`); return; }
          $('.sc-fresh', c).checked = true; recount();   // it does not wait: it is made as a new shot (not continuing the previous scene)
          toast(`Сцена ${i + 1} сделается как новый план: сцена ${i} ещё не готова, продолжать нечего.`);
        }
        if (sigOk(c)) c._var = (c._var || 0) + 1;   // «Переделать»: another variant of this scene, not the same clip again
        if (root._chainPart !== i || root._chainAll) { root._chainPart = null; root._chainAll = null; }   // ручная кнопка сцены снимает режим «все сцены»; повтор той же сцены цепочку не убивает
        root._target = i; $('.go', $('.rm-preview', root)).click(); };
      $('.sc-undo', c).onclick = () => root._doUndo?.();
      $('textarea', c).addEventListener('input', () => { refreshStates(); c._counter?.(); c._paintTags?.(); });   // first the rebuild, then the count and the lock
      $('textarea', c).addEventListener('focus', e => { root._ta = e.target; c._counter?.(); });   // the row of common chips follows the scene you picked up
      /* Длина сцены - правка человека. Если в этот момент идёт цепочка «Сделать все
         сцены подряд», сцена уезжала в расчёт сама, без нажатия: правка длины гасит
         цепочку, и продолжение идёт только с кнопки. */
      const onDur = () => {
        if (root._chainPart != null || root._pending) {
          root._chainPart = null; root._chainEnd = null; root._chainAll = null; root._pending = null;
          toast('Цепочка остановлена: вы меняли сцену. Продолжить - кнопкой «Сделать все сцены» (она пойдёт с первой '
                + 'сцены) или «Сделать эту сцену» под её текстом.');
        }
        /* «Сохранить общее время клипа» (флаг в ряду «Сцены»): соседние сцены догоняют
           правку ДО пересчёта - иначе лента и «≈ N с» посчитали бы промежуточное состояние,
           где клип стал длиннее самого себя. */
        /* Флаг читаем через крючок: сам `lim` живёт в другом блоке, и `typeof lim` в этом
           месте всегда давал 'undefined' - перенос секунд молча не запускался ни разу. */
        if (cfg.clipScenes && root._keepLim && root._keepLim()) cascadeFrom($$('.sc', root).indexOf(c));
        recount();
      };
      $('input[type=range]', c).oninput = onDur;
      /* Границы сцен сдвинулись - слова участков слушались для старых. Окна в подписях
           правим по новым границам (карточка не должна врать), а переслушивать слова сами
           не зовём: это минуты работы на каждое движение ползунка. */
      $('input[type=range]', c).addEventListener('change', () => {
        if (!(cfg.clipScenes && root._keepLim && root._keepLim()) || !root._cascadeMoved) return;
        root._cascadeMoved = false;
        const sp = root._audioSpans || [], cards = $$('.sc', root);
        (root._scSegs || []).forEach((g, j) => {
          if (!sp[j]) return;
          g.a = sp[j][0]; g.b = sp[j][1]; g.sec = Math.round(sp[j][1] - sp[j][0]);
          const cc = cards[j];
          if (cc && cc._segWords) { cc._segWords.a = g.a; cc._segWords.b = g.b; cc._paintSegWords?.(); }
        });
        toast(root._cascadeLeft
          ? (root._cascadeMarked
            ? 'Кусок между маркерами держится: ' + root._cascadeLeft + ' с некуда переложить - сцены этого куска упёрлись в свой предел (15 с, или 25 с с флагом «25 с»). Либо сдвиньте маркер, либо разбейте кусок ещё сценой.'
            : 'Общее время не удержалось: ' + root._cascadeLeft + ' с некуда переложить - сцены после этой упёрлись в свой предел.')
          : (root._cascadeMarked
            ? 'Длина клипа сохранена: секунды переложились внутри куска между маркерами, начало сцены на линии не сдвинулось. Слова участков слушались для старых границ - переслушать их кнопкой «Сцены по треку».'
            : 'Общее время клипа сохранено: секунды переложились на сцены после этой. Слова участков слушались для старых границ - переслушать их кнопкой «Сцены по треку».'));
      });      /* The cross in the header emptied the text, and the labelled button under the field did the
         same: two controls for one thing, one of them silent. The cross is gone, the button stayed -
         in the row under the field, on one level with the other buttons of the field. A scene is
         still removable: its cross on the ribbon above takes the card out. */
      const clearSceneText = (cc) => {
        root._pushUndo?.();
        const t2 = $('textarea', cc); if (!t2) return;
        t2.value = ''; t2.dispatchEvent(new Event('input', { bubbles: true }));
        cc._paint?.(); recount(); refreshStates();
        if (root._save && !root._restoring) root._save();
        toast('Текст сцены очищен · её фото и песни остались на местах');
      };
      {
        const clr = document.createElement('button');
        clr.type = 'button'; clr.className = 'btn mini ta-clear';
        clr.textContent = 'Очистить текст';
        clr.title = 'Стереть текст этой сцены; её фото и песни останутся на полках, «шаг назад» вернёт текст';
        clr.onclick = () => {
          const ta = $('textarea', c);
          if (!ta || !ta.value.trim()) { toast('В этой сцене текст и так пустой'); return; }
          const idx = $$('.sc', root).indexOf(c) + 1;
          confirmBox('Стереть текст сцены ' + idx + '?',
            'Фотографии и песни сцены останутся на своих полках. «Шаг назад» вернёт текст целиком.', 'Стереть текст', () => {
              clearSceneText(c);
            });
        };
        // очистка - последняя в ряду кнопок окна сцены, у правого края
        if (c._win) c._win.addButton(clr);
      }
      recount();
    };

    $('#lmAdd', root).onclick = () => { if ($$('.sc', root).length >= SCENES_MAX) { toast('Не больше ' + SCENES_MAX + ' сцен: это больше часа расчёта - делайте ролик частями'); return; } root._sel = $$('.sc', root).length; addScene('', 10); };
    queueMicrotask(() => { addScene('', 10); });   // a blank start holds ONE scene; «+» in the ribbon makes the next  // after the rest of the set-up is done
    root._addScene = addScene;
    /* --- video studio: a ribbon of fragments, one fragment is open for settings, a player, draft / finished quality --- */
    root._sel = 0; root._q = 'final'; root._dmad = null;
    const tl = $('.tl', root), vid = $('.tl-vid', root), TL_PPS = 26;   // pixels per second on the ribbon: the length of a fragment is its width
    function renderTL() {
      const all = $$('.sc', root), fr = freshAt(), ready = readyUpTo();
      root._sel = Math.max(0, Math.min(all.length - 1, root._sel || 0));
      all.forEach((c, j) => c.classList.toggle('sel', j === root._sel));
      // стрелки у кружка номера живут соседними сценами: где соседа нет, там стрелка гаснет
      all.forEach((c, i) => {
        $$('.sc-nav', c).forEach(n => {
          const to = i + (+n.dataset.dir);
          const ok = !!all[to];
          n.classList.toggle('off', !ok);
          n.title = ok ? ('К сцене ' + (to + 1)) : (Number(n.dataset.dir) < 0 ? 'Это первая сцена' : 'Это последняя сцена');
        });
      });
      tl.innerHTML = all.map((c, i) => {
        const sec = +$('input[type=range]', c).value, done = sigOk(c), draft = root._q === 'draft', old = !done && !!(c._old || {})[root._q];
        /* How much of the scene really lies in the finished clip: the slider may already show another
           number than what was rendered, and then a person re-renders seconds he already has, or
           believes he has more than he does. A thin red line stands where the ready clip stops; a
           scene that was never made has no line at all. The length also comes from the library card
           of the clip, so scenes rendered before this rule get their line too. */
        const dn = (c._dn || {})[draft ? 'draft' : 'final'] || (c._dn || {}).final || (c._dn || {}).draft;
        const rec = dn && dn.id && typeof byId === 'function' ? byId(dn.id) : null;
        const mkSec = Math.max(0, +(dn && dn.sec) || +(rec && rec.len) || 0);
        const capC = window.sceneCap(c);   // предел длины - у сцены свой: у длинной шкала 3-25
        const mkTxt = mkSec >= 3 && Math.abs(mkSec - sec) > .05 ? ' · в клипе ' + secText(mkSec) : '';
        const mk = mkSec >= 3 ? `<i class="tl-mark" style="width:calc((100% - 42px - 44px) * ${Math.round((Math.min(capC, mkSec) - 3) / (capC - 3) * 100)} / 100)" title="Красная полоска внизу: ${secText(mkSec)} этой сцены уже лежат в готовом клипе"></i>` : '';
        // the filled part of the chip is the scene's length: 3 s at the left edge, 15 s at the right
      const pct = Math.round((sec - 3) / (capC - 3) * 100);
      return `<div class="tl-b${i === root._sel ? ' sel' : ''}${done ? (draft ? ' draft' : ' done') : old ? ' stale' : ''}${fr[i] ? ' cut' : ''}" data-i="${i}" title="${fr[i] ? 'Новый план (смена кадра). ' : ''}Тяните внутри фрагмента - время сцены · за правый край - точно · ручкой слева - порядок"><i class="tl-grip" draggable="true" data-grip="${i}" title="Сцена ${i + 1}. Кружок перетаскивает сцену и открывает её; когда сцена выбрана - кружок залит">${i + 1}</i><i class="tl-fill" style="width:calc((100% - 42px - 44px) * ${pct} / 100)"></i>${mk}<div class="tl-l">${secText(sec)}${done ? (draft ? ' · черновик ✓' : ' · готово ✓') : old ? ' · старая версия' : ''}${mkTxt}${fr[i] ? ' · ✂ новый план' : ''}</div><i class="tl-x" data-scdel="${i}" title="Убрать эту сцену">✕</i><i class="tl-h" title="Тяните: длина сцены"></i></div>`;
      }).join('') + '<div class="tl-b tl-add" data-add="1" style="align-items:center;justify-content:center" title="Добавить фрагмент">+</div>';
      const dmb = $('.lm-q button[data-mq="draft"]', root);
      /* Черновик доступен, только если он у режима есть. Раньше здесь всегда стояло
         «нажимается»: режим перестраивает ленту чаще, чем собирается карточка, и
         кнопка возвращалась живой даже в режиме без черновика - нажатие молча
         сбрасывалось на хорошее качество, а подсказка обещала черновик. */
      dmb.disabled = !cfg.draftPass;
      dmb.classList.toggle('need', cfg.draftPass && root._dmad === false);
      dmb.title = !cfg.draftPass ? 'Черновика в этом режиме нет: сцена сразу считается 8 шагов в уменьшенном кадре и 4 в полном.'
        : (root._dmad === false ? 'Для черновика нужен файл ускорения: нажмите, и программа предложит его скачать' : '')
    }
    root._renderTL = renderTL;
    function showClip() {
      const c = $$('.sc', root)[root._sel], d = c && (c._dn[root._q] || (c._old || {})[root._q] || c._dn[root._q === 'draft' ? 'final' : 'draft']);
      const pl = $('.tl-player', root), em = $('.tl-empty', root);
      const n = root._sel + 1;
      if (d && d.url) { if (!vid.src.endsWith(d.url)) vid.src = d.url; vid.hidden = false; em.hidden = true; pl.classList.remove('empty'); if (root._applyVLoop) root._applyVLoop(); }
      /* Removing the address is not enough: Chromium keeps showing the frame it had already
         buffered, so a cleared project left a clip standing in the player as if nothing happened.
         The element has to be reloaded empty. */
      else { vid.pause(); vid.removeAttribute('src'); vid.load(); vid.hidden = true; em.hidden = false; pl.classList.add('empty'); }
      em.textContent = `Сцена ${n}: здесь появится её готовое видео. Собрать или пересобрать её можно кнопкой «Сделать сцену ${n}».`;
      $('.rm-preview', root)._syncLabel?.();
    }
    root._showClip = showClip;
    tl.addEventListener('pointerdown', e => {   // drag the right edge of a fragment: shorter / longer
      const h = e.target.closest('.tl-h'); if (!h) return; e.preventDefault();
      const i = +h.closest('.tl-b').dataset.i, sl = $('input[type=range]', $$('.sc', root)[i]);
      root._drag = { i, x0: e.clientX, sec0: +sl.value, sl }; tl.setPointerCapture(e.pointerId);
    });
    tl.addEventListener('pointerdown', e => {
      // a press on the body of a chip is a hand on the scene's time: the filled part follows the finger
      const b = e.target.closest('.tl-b');
      if (!b || b.dataset.add || e.target.closest('.tl-h') || e.target.closest('.tl-x') || e.target.closest('[data-grip]')) return;
      const c = $$('.sc', root)[+b.dataset.i]; if (!c) return;
      const sl = $('input[type=range]', c); if (!sl) return;
      e.preventDefault();
      root._dragSec = { i: +b.dataset.i, sl: sl, x0: e.clientX, moved: 0 };
      try { tl.setPointerCapture(e.pointerId); } catch (err) { }
    });
    const secAt = (b, clientX) => {
      // 3 секунды начинаются там, где кончается кружок с номером: полоса времени и рука
      // человека должны считать один и тот же отрезок, иначе минимальная сцена тянется
      // из-под номера и первая треть жеста ничего не меняет
      const r = b.getBoundingClientRect(), off = 42, back = 44;   // the same inset on the right: the cap must not sit on the cross

      const avail = Math.max(1, r.width - off - back);
      const p = Math.min(1, Math.max(0, (clientX - r.left - off) / avail));
      const capC = window.sceneCap($$('.sc', root)[+b.dataset.i] || null);
      return Math.max(3, Math.min(capC, Math.round(3 + p * (capC - 3))));
    };
    tl.addEventListener('pointermove', e => {
      const s = root._dragSec;
      if (s) {
        s.moved += Math.abs(e.clientX - s.x0); s.x0 = e.clientX;
        const b = $$('.tl-b', tl)[s.i]; if (!b) return;
        const sec = secAt(b, e.clientX);
        if (+s.sl.value !== sec) { s.sl.value = sec; s.sl.dispatchEvent(new Event('input')); }
        return;
      }
      const d = root._drag; if (!d) return;
      const sec = Math.max(3, Math.min(window.sceneCap($$('.sc', root)[d.i] || null), Math.round(d.sec0 + (e.clientX - d.x0) / TL_PPS)));
      if (+d.sl.value !== sec) { d.sl.value = sec; d.sl.dispatchEvent(new Event('input')); }
    });
    tl.addEventListener('pointerup', () => { root._drag = null; root._dragSec = null; });
    tl.addEventListener('pointercancel', () => { root._drag = null; root._dragSec = null; });
    /* The order of the scenes is the order of the film, and the hand wants to change it without
       dragging whole cards around: chips of the ribbon carry their scene number, and dropping one
       onto another moves the scene there. Everything keyed by the card itself - its text, photos,
       songs, ready clips - travels with it. */
    let tlDrag = -1;
    const moveScene = (from, to) => {
      const cards = $$('.sc', root), c = cards[from];
      if (!c || from === to || to < 0 || to >= cards.length) return;
      const box = $('.lm-scenes', root) || root, keep = cards[root._sel];
      box.insertBefore(c, to > from ? (cards[to].nextSibling || null) : cards[to]);
      root._sel = Math.max(0, $$('.sc', root).indexOf(keep));
      renderTL(); showClip(); recount(); refreshStates();
      // the decades travel with the scenes, so nothing in the texts has to be rewritten here
      if (root._save && !root._restoring) root._save();
      toast('Сцена ' + (from + 1) + ' переставлена на место ' + (to + 1));
    };
    tl.addEventListener('dragstart', e => {
      const g = e.target.closest('[data-grip]');
      if (!g) { e.preventDefault(); return; }   // the body of a chip belongs to the time, not to the move
      const b = g.closest('.tl-b');
      if (!b || b.dataset.add) { e.preventDefault(); return; }
      tlDrag = +b.dataset.i;
      b.classList.add('dragging');
      try { e.dataTransfer.setData('text/h3scene', String(tlDrag)); e.dataTransfer.effectAllowed = 'move'; } catch (err) { }
    });
    tl.addEventListener('dragend', () => {
      tlDrag = -1; $$('.tl-b', tl).forEach(x => x.classList.remove('dragging', 'over'));
    });
    tl.addEventListener('dragover', e => {
      const b = e.target.closest('.tl-b');
      if (!b || b.dataset.add || tlDrag < 0) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { }
      $$('.tl-b', tl).forEach(x => x.classList.toggle('over', x === b));
    });
    tl.addEventListener('drop', e => {
      const b = e.target.closest('.tl-b');
      if (!b || b.dataset.add) return;
      let from = tlDrag;
      try { const v = +e.dataTransfer.getData('text/h3scene'); if (!isNaN(v) && v >= 0) from = v; } catch (err) { }
      e.preventDefault(); e.stopPropagation();
      $$('.tl-b', tl).forEach(x => x.classList.remove('dragging', 'over'));
      tlDrag = -1;
      if (from < 0) return;
      moveScene(from, +b.dataset.i);
    });
    tl.onclick = e => {
      if (e.target.closest('.tl-h')) return;
      const x = e.target.closest('[data-scdel]');
      if (x) {                          // a scene can be dropped right on the ribbon
        e.stopPropagation();
        if ($$('.sc', root).length < 2) { toast('Оставлена одна сцена - из одной ролик не соберёшь'); return; }
        const idx = +x.dataset.scdel, c = $$('.sc', root)[idx]; if (!c) return;
        /* Сцена, привязанная к маркеру, не убирается молча: без неё кусок не раскладывается
           на сцены, и разметка сыплется - человек правит потом весь клип. */
        const noDel = root._removeGuard ? root._removeGuard(idx) : '';
        if (noDel) { toast(noDel); warnSoon('Сцена привязана к маркеру'); return; }
        /* Removing a scene takes its text with it, and the ribbon does not show what was thrown away.
           The cross now asks first; «Шаг назад» stays the way back if the person changes his mind. */
        confirmBox('Убрать сцену ' + (idx + 1) + ' с ленты?',
          'Текст сцены уйдёт вместе с ней. Её фотографии и песни на полках останутся и дождутся новой сцены, а «Шаг назад» вернёт сцену целиком.',
          'Убрать сцену', async () => {
            root._pushUndo?.(); c.remove(); root._resplitPiece?.(idx); recount(); renderTL(); showClip(); refreshStates();
            if (root._save && !root._restoring) root._save();
            toast('Сцена ' + (idx + 1) + ' убрана с ленты · «Шаг назад» вернёт её');
          });
        return;
      }
      const b = e.target.closest('.tl-b'); if (!b) return;
      if (b.dataset.add) { $('#lmAdd', root).click(); return; }
      root._sel = +b.dataset.i; root._target = root._sel;   // the run button works on the scene you picked
      renderTL(); showClip(); refreshStates();
    };
    $('.tl-join', root).onclick = () => {   // the finished scenes, in order, go to the Montage page: one click there joins them into a single file
      const q = root._q, cards = $$('.sc', root);
      const ids = cards.map(c => (c._dn[q] || {}).id).filter(id => id && byId(id) && !byId(id).missing);
      if (ids.length < 2) { toast(ids.length ? 'Готова только одна сцена: сохранить её можно из Библиотеки. Для ролика нужно хотя бы две готовые сцены.' : 'Пока нет готовых сцен'); return; }
      if (ids.length < cards.length) { warn(`Готово ${ids.length} из ${cards.length} сцен: в Монтаж отправлены только готовые`); warnSoon('Внимание', 900); }
      window.montageLoad(ids); goTo('montage');
    };
    $('.tl-all', root).onclick = () => {   // the finished fragments one after another
      const urls = $$('.sc', root).map(c => (c._dn[root._q] || {}).url).filter(Boolean);
      if (!urls.length) { toast('Пока нет готовых фрагментов'); return; }
      let n = 0; vid.hidden = false; $('.tl-empty', root).hidden = true; $('.tl-player', root).classList.remove('empty');
      const next = () => { if (n >= urls.length) { vid.onended = null; vid.loop = true; return; } vid.loop = false; vid.src = urls[n++]; vid.play().catch(() => {}); };
      vid.onended = next; next();
    };
    const sz = q => resFor(S.aspect, q).join('×');
    const szOf = v => sz(v === root._q ? S.q : (root._qBy || {})[v] || S.q);
    const Q_HINT = v => v === 'draft'
      ? `Черновик: ${szOf('draft')}, 4 шага, быстро. Понравился, его можно просто увеличить или пересчитать кнопкой «Сделать всё в хорошем качестве».`
      : `Хорошее качество: ${szOf('final')}, ${cfg.graph === 'hybrid' ? '8 + 4 шага на гибридной модели' : '8 шагов'}. Размер выбирается ниже, в «Формат» и «Качество».`;
    root._paintQ = () => {
      $('.lm-q button[data-mq="draft"] small', root).textContent = `${szOf('draft')} · 4 шага, быстро`;
      $('.lm-q button[data-mq="final"] small', root).textContent = `${szOf('final')} · 8 шагов, итог`;
      const qn = $('.lm-qnote', root); if (qn) qn.textContent = root._q === 'draft' ? 'Размер ниже выбирается для ЧЕРНОВИКА (режим переключается кнопками в блоке «Сцены»).' : 'Размер ниже выбирается для ХОРОШЕГО КАЧЕСТВА (режим переключается кнопками в блоке «Сцены»).';
      $('.lm-q-hint', root).innerHTML = root._dmad === false
        ? 'Черновику нужен файл ускорения DMAD (340 МБ) - его нет в папке моделей. '
          + '<button class="btn mini lm-dmad" type="button">Скачать и включить черновик</button> Сейчас сцены считаются в хорошем качестве.'
        : Q_HINT(root._q);
      $$('.sc-tq', root).forEach(sel => { if (!sel._touched) sel.value = S.q; });
    };
    root._qBy = { draft: S.q, final: S.q };
    function setQ(v, force) {
      if (!force && v !== root._q) { root._qBy[root._q] = S.q; S.q = QUALITY_ALL.some(x => x.id === root._qBy[v]) ? root._qBy[v] : '720p'; S._upd?.(); }   // the size chosen in «Параметры» belongs to the row that is open
      root._q = cfg.draftPass ? v : 'final';   // the hybrid graph has no draft pass:
    // the switch stays visible so the size is readable, but the draft answer is disabled and explained
    $$('.lm-q button', root).forEach(b => b.classList.toggle('on', b.dataset.mq === v));
      root._paintQ();
      vid.onended = null; vid.loop = true; refreshStates(); renderTL(); showClip(); onScenes();
    }
    root._setQ = setQ;
    const askDmad = () => confirmBox('Черновику нужен файл ускорения',
      'Черновик считается в четыре шага на файле ускорения DMAD (340 МБ). Сейчас его нет в папке моделей вашего ComfyUI. Скачать его прямо сейчас?',
      'Скачать и включить', async () => {
        mdStart(['dmad_lora']);
        toast('Качаем. Черновик включится сам, как только файл появится');
        let tries = 0;
        const timer = setInterval(() => {
          if (++tries > 80) { clearInterval(timer); return; }
          checkDmad(true).then(ok => { if (ok) clearInterval(timer); });
        }, 6000);
      });
    root._askDmad = askDmad;
    $('.lm-q', root).onclick = e => {
      if (e.target.closest('.lm-dmad')) { askDmad(); return; }
      const b = e.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.mq === 'draft' && root._dmad === false) { askDmad(); return; }
      setQ(b.dataset.mq);
    };
    $('.lm-final', root).onclick = () => { setQ('final'); $('.lm-chain', root).click(); };
    const checkDmad = fresh => fetch('/api/models/have?role=dmad_lora' + (fresh ? '&fresh=1' : '')).then(r => r.json()).then(r => {
      const found = !!r.have;   // the same answer generation uses: the file may sit in any subfolder ComfyUI sees
      if (!found && r.slow) { root._dmad = null; root._paintQ?.(); return false; }   // ComfyUI did not answer: that is not "no file", and we must not nag
      const was = root._dmad;
      root._dmad = found;
      if (was === false && found) { setQ('draft'); toast('Файл ускорения на месте - черновик включён'); return true; }
      if (was === null) {
        if (!found) { setQ('final'); }
        else if (!root._restoring && !readyUpTo()) { setQ('draft'); }
        renderTL();
      } else { root._paintQ(); }
      return found;
    }).catch(() => { root._dmad = false; return false; });
    root._checkDmad = checkDmad;
    checkDmad();
    queueMicrotask(() => { setQ('final'); });
    queueMicrotask(() => queueMicrotask(() => {   /* the order of the page: main settings, pictures, scenes; the rare things are folded */
      const col = $('.col', root), top = $('.rm-params', root), refsCard = $('.rm-imgs', root).closest('.card'), musCard = $('.lm-snd', root).closest('.card'), scCard = $('.lm-scenes', root).parentElement;
      const hdr = $('.card-h', top), mk = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; };
      /* Имя трека живёт в ШАПКЕ карточки «Аудио»: карточка, как и все остальные раздела,
         сворачивается под кат, и свёрнутая она обязана говорить, что в ней лежит. Раньше
         её держали раскрытой силой - трек было видно, но клип переставал походить на
         раздел со свёрнутыми карточками. */
      let musFold = null;
      const musFoldSync = () => {
        if (!musFold) return;
        const f = (root._filmFiles && root._filmFiles()[0]) || null;
        musFold.hidden = !f;
        musFold.textContent = f ? 'Фон ролика (Audio 1): ' + f.name
          + (root._scTrack ? ' · ' + Math.floor(root._scTrack / 60) + ':' + String(root._scTrack % 60).padStart(2, '0') : '') : '';
        musFold.title = f ? 'Фон всего ролика лежит в этой карточке: раскройте её, чтобы обрезать трек, поменять «Начать с» или позвать «Сцены по треку»' : '';
      };
      root._musFoldSync = musFoldSync;
      /* Фон ролика человек может выключить, НЕ удаляя трек: трек остаётся на месте, его слова
         по-прежнему распознаются (кнопка «Сцены по треку» и автораспознавание кусков), но в
         модель генерации фоновое аудио 1 не уходит - ни как фон, ни как то, что модель держит
         (рот, прижатие).
         Кнопка стоит в шапке карточки - сразу после заголовка, до плашки с именем файла: карточка
         свёрнута, а состояние всё равно видно. Помнится по разделу; по умолчанию «вкл» - то есть
         ровно прежнее поведение. */
      const bedBtn = document.createElement('button');
      bedBtn.type = 'button';
      bedBtn.className = 'btn mini mus-bed';
      let bedOn = true;
      try { bedOn = localStorage.getItem('h3-bed-' + cfg.mode) !== '0'; } catch (e) { }
      const bedHint = document.createElement('div');
      bedHint.className = 'hint mus-bed-hint';
      bedHint.style.cssText = 'margin:0 0 8px;font-size:12px;line-height:1.45';
      /* Заголовок карточки ниже переставляется целиком (innerHTML с новым номером), поэтому
         кнопку вешает отдельная функция: её зовёт и покраска, и место после заголовка.
         Рядом убираем кнопку прежней сборки раздела: раздел перестраивается при смене режима,
         а старая кнопка, оставшаяся в шапке, переключала бы не то состояние. */
      const bedMount = () => {
        const h = $('h3', musCard); if (!h) return;
        [...h.querySelectorAll('.mus-bed')].forEach(o => { if (o !== bedBtn) o.remove(); });
        if (bedBtn.parentElement !== h) h.append(bedBtn);
      };
      root._bedMount = bedMount;
      const oldHint = $('.mus-bed-hint', musCard); if (oldHint) oldHint.remove();
      $('.card-h', musCard).insertAdjacentElement('afterend', bedHint);
      const bedPaint = () => {
        bedMount();
        bedBtn.classList.toggle('on', bedOn);
        bedBtn.classList.toggle('mus-bed-off', !bedOn);
        bedBtn.textContent = bedOn ? 'Фон вкл' : 'Фон выкл';
        bedBtn.setAttribute('aria-pressed', bedOn ? 'true' : 'false');
        bedBtn.title = bedOn
          ? 'Включено (как было всегда): фон ролика (Audio 1) участвует в расчёте - модель держит из него голос, а сам он играет в ролике тише звука модели. Нажмите, чтобы НЕ отправлять фон в модель: трек останется на месте, его слова будут доступны распознаванию, но фона и прижатия голоса не будет.'
          : 'Выключено: фон ролика не уходит в модель генерации - в ролике играет только звук модели (и своё аудио сцен). Трек остаётся в карточке, распознавание его слов работает. Нажмите, чтобы вернуть фон в расчёт.';
        bedHint.textContent = bedOn
          ? 'Кнопка «Фон вкл»: фоновое аудио 1 участвует в расчёте клипа.'
          : 'Кнопка «Фон выкл»: фоновое аудио 1 НЕ уходит в модель - в ролике играет только сочинённый ею звук, без прижатия голоса из трека. Сам трек лежит на месте, распознавание его слов работает'
            + (cfg.clipScenes ? ', но петь под выключенный фон нельзя: прижимать голос не к чему, а слова из поля уйдут в модель только репликой.' : '.') + ' Нажмите кнопку ещё раз, чтобы вернуть фон в расчёт.';
        musFoldSync();
        try { root._setSndState && root._setSndState(root._snd); } catch (e) { }
      };
      bedBtn.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();   // шапка карточки складывает её, а тут - своя кнопка
        bedOn = !bedOn;
        try { localStorage.setItem('h3-bed-' + cfg.mode, bedOn ? '1' : '0'); } catch (err) { }
        bedPaint();
        noteMsg(bedOn ? 'фон включён: фоновое аудио 1 снова уходит в модель'
          : 'фон выключен человеком: фоновое аудио 1 не уйдёт в модель, трек остаётся на месте и распознаётся');
        try { if (root._save && !root._restoring) root._save(); } catch (err) { }
        root._wRepaint && root._wRepaint();   // с выключенным фоном аудио 1 в запрос не едет
      });
      root._bedOn = () => bedOn;
      bedPaint();
      $('h3', hdr).innerHTML = '<span class="n">5</span>Параметры вывода';
      $('.lm-qnote', root)?.remove();
      const how = $('details.agvar', top); if (how) how.open = false;
      // mode first, then format, quality, sound
      const q = $('.lm-q', root), qh = $('.lm-q-hint', root);
      qh.style.margin = '0 0 4px';
      const rows = $$(':scope > .row', top);
      // found by their caption, not by position: the extra row of the section (the sharpness slider in
      // the action studio) is inserted first, and counting from zero silently shifted every one of
      // these three onto the wrong row - format became the slider, quality became the format
      const byCaption = rx => rows.find(x => rx.test((x.querySelector('.row-l') || {}).textContent || ''));
      const fmt = byCaption(/Формат/), qual = byCaption(/Качество/), own = byCaption(/Свой размер/);
      const snd = $('.lm-snd', root), sh = $('.lm-snd-hint', root);
      // one column, the way every other section shows its settings: the two-column grid of the studio
      // (mode and sound on the left, format and quality on the right) is what made this card look
      // foreign, so the rows simply stand under each other in the usual order
      const modeRow = mk('row', '<div class="row-l">Режим</div>'); modeRow.append(q, qh);
      /* ряда «Звук» больше нет: решает сам файл (об этом говорит карточка «Аудио»),
         переключатель скрыт - оставалась одна подпись висеть артефактом */
      const sndOn = (snd && !snd.hidden) || (sh && !sh.hidden);
      const sndRow = sndOn ? mk('row', '<div class="row-l">Звук</div>') : null;
      if (sndOn) sndRow.append(snd, sh);
      const modeSeg = $('.lm-mode', root), modeHint = $('.lm-mode-hint', root);
      const how2 = mk('row', '<div class="row-l">Как считать</div>'); how2.append(modeSeg, modeHint);
      (how || hdr).after(...[fmt, qual, modeRow, how2, sndRow].filter(Boolean));   // format and quality first, as elsewhere
      // what the work stands on is decided first of all, before the settings it changes
      const baseSeg = $('.lm-base', root), baseHint = $('.lm-base-hint', root), ownBox = $('.lm-srcpick', root);
      if (baseSeg) {
        const baseRow = mk('row', '');   // no caption: the two buttons say everything
        // черновик выключается там же, где и включается: в перерисовке ленты (см. dmb выше)
        if (!cfg.baseVideo) baseRow.classList.add('no-base');   // this studio has no base video yet: the row and its guide would only stand empty
        baseSeg.style.marginBottom = '0';
        baseSeg.style.gridTemplateColumns = '';   // the inline halves made the buttons as wide as the strip
        baseRow.append(baseSeg);
        /* «Очистить всё» belongs to this row of choices, not to the pictures' card. The button cannot
           simply be written here in the markup: its handler is attached while the first template is
           still the whole page, long before this row exists - the markup variant left the handler with
           nothing to attach to and the entire section failed to open. Carrying the node here keeps the
           handler on it. In the action studio this row is hidden, and there the button stays in the
           card, where it is still reachable. */
        { const cbtn = $('.rm-clear', root);
          if (cbtn && cfg.baseVideo) { cbtn.style.marginLeft = 'auto'; cbtn.style.flex = 'none'; baseRow.append(cbtn); } }
        if (ownBox) ownBox.style.marginTop = '8px';   // appended after the guide button, see below
        root._baseHost = baseRow;   // put above the first card once the whole set-up is done
      // the video you continue is part of this choice, so the note with «Убрать» stands right here
      const srcNote = $('.lm-src', root);
      // the button that takes the video off stands with the buttons that put it on
      const unBtn = $('.lm-srcx', root), srcRow = ownBox && [...ownBox.children].find(x => /flex/.test(x.getAttribute('style') || ''));
      if (unBtn && srcRow) { unBtn.style.margin = '0'; srcRow.append(unBtn); }
      if (srcNote) { srcNote.classList.remove('note'); srcNote.classList.add('hint'); srcNote.style.cssText = 'margin:8px 0 0;font-size:12.5px;display:block'; }
      // one mini instruction instead of notes spread over the page: the fold in the settings card
      if (how && !baseRow.contains(how)) baseRow.append(how);   // it must stand with the switch, not in the settings
      const guide = how || (() => { const d = document.createElement('details'); d.className = 'agvar'; d.innerHTML = '<summary>Как работает</summary>'; baseRow.append(d); return d; })();
      const box = document.createElement('div'); box.className = 'lm-guide'; box.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:8px';
      (guide.querySelector('summary') || guide).insertAdjacentElement('afterend', box);
      const scNote = [...scCard.children].filter(x => x.classList.contains('note')).pop();
      const rmNote = [...refsCard.children].filter(x => x.classList.contains('note')).pop();
      [baseHint, scNote, rmNote].filter(Boolean).forEach(n => { n.style.margin = '0'; box.append(n); });
      box.insertAdjacentHTML('beforeend', '<div class="hint" style="font-size:12.5px"><b>Места для фото.</b> Сцена несёт девять картинок: сначала общие (<Picture 1>, <Picture 2>…), потом её собственные (<Picture 10>, <Picture 11>…) - программа сама ставит их в расчёт после общих. Когда вы продолжаете своё видео, его последний кадр идёт отдельной плиткой сверх этих девяти, и ваших мест остаётся восемь. Плашки с номерами стоят под текстом сцены; занятые места гасят те, что текст не вызывает.</div>');
      // the labels and their tooltips live in the markup of the switch itself: these
      // buttons are built later than this point, so code here never reached them
      const gsum = guide.querySelector('summary');
      if (gsum) {
        const gb = document.createElement('button'); gb.type = 'button'; gb.className = 'btn mini lm-howb';
        gb.textContent = 'Как работает студия'; gb.title = 'Открыть объяснение, модели и нюансы режима в отдельном окне';
        const gwrap = document.createElement('div'); gwrap.className = 'lm-guidewrap';
        [...guide.childNodes].forEach(x => { if (x !== gsum) gwrap.append(x); });
        guide.replaceWith(gb);
        gb.onclick = () => {
          let m = document.getElementById('lmHowM');
          if (!m) {
            m = document.createElement('div'); m.className = 'modal'; m.id = 'lmHowM'; document.body.append(m);
            // a window built after the start of the page gets no share of the common closer, so it
            // has to close itself: that is why «Закрыть» did nothing before
            m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-x]')) m.hidden = true; });
          }
          m.hidden = false;
          m.innerHTML = '<div class="box" style="padding:22px;max-width:740px;max-height:calc(var(--vh,1vh)*86);overflow:auto"><div class="card-h"><h3>Как работает студия</h3><button class="btn" data-x type="button">Закрыть</button></div><div class="lm-guide"></div></div>';
          const body = $('.lm-guide', m);
          // --- what the window tells: add a section here, one block per topic ---
          // Всё новое, что мы добавляем в студию, описываем здесь - одним блоком в этом списке.
          const EXTRA = [
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Звук.</b> Переключателя больше нет - решает сам файл. <b>Аудио лежит</b>: видео подстраивается под него, каждая сцена берёт свой кусок по порядку (он подписан в карточке сцены), а в ролике играет ваш трек целиком. <b>Аудио нет</b>: модель сочиняет звук сама по описаниям сцен, и на стыках придуманный звук продолжается, чтобы не было щелчка. Что герои говорят и какая музыка за кадром - пишите в тексте сцен.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Работа со звуком (карточка «Аудио»).</b> Фон ролика кладётся кнопкой «🎵 Фон ролика (Audio 1)», образцы голоса и ритма - кнопкой «🎧 Образец: голос, ритм (Audio 2, Audio 3)» под флагами; все флаги относятся к фону. Файл можно и перетащить на строку. «Обрезать» открывает прибор: волна, <b>рамка выделения с ручками по краям</b> (края тянутся независимо), приближение для точной резки, три режима - «выбор фрагмента», «вырезание», «затухание», кнопки «Оставить выделенное», «Убрать паузы», «Отделить голос», «Откат», «Шаг назад» и «💾 Сохранить». Прибор открывается под тем рядом, к которому относится аудио; у образцов там же поле слов с кнопками переслушать. Готовый фрагмент подставляется вместо файла: расчёт видит обычный загруженный файл.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Тег &lt;Audio 1&gt;.</b> Когда аудио лежит, под текстом сцены появляется плашка &lt;Audio 1&gt; - клик вставляет тег туда, где стоит курсор. Он не выбирает, брать ли ваш файл (файл уже взят), а объясняет модели, что этот звук - фон данной сцены. Плашка не занимает ни одного из девяти мест под картинки; аудио в проекте одно, поэтому тег - всегда &lt;Audio 1&gt;.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Длина фонового звука.</b> Обычное правило «не больше 15 секунд» к общему треку больше не применяется: ролик длиннее сцены, и весь трек выделяется целиком. Если трек короче ролика, включите «пустой фон по кругу» - тогда звук начнётся сначала и дойдёт до конца; с выключенной галкой музыка оборвётся там, где кончился файл. Для аудио отдельной сцены 15 секунд останутся в силе: сцена сама не длиннее.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Аудио отдельной сцены.</b> Под текстом сцены есть кнопка «Загрузить аудио сцены» - до трёх файлов. У каждой сцены свои номера десятками: во второй сцене это &lt;Audio 20&gt;, &lt;Audio 21&gt;, &lt;Audio 22&gt;, в третьей - от 30; первый номер &lt;Audio 1&gt; оставлен фону всего ролика. Модель получает их как ссылки, а применяет там, где вы упомянули файл тегом в тексте сцены: не упомянули - звук в сцене делает модель. Кнопка «Обрезать» открывает тот же прибор, что и в карточке «Аудио», но с правилом 15 секунд - сцена длиннее всё равно не будет. Файлы хранятся вместе с проектом.</div>',
            ,
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Аудио в Референсах, Актёре и Экшн-видео.</b> Здесь у звука своя карточка «Аудио». Файлы не выкладываются тремя пустыми плашками: нажимаете «Загрузить аудио» - и файл становится отдельной меткой с названием, длиной и тегом &lt;Audio 1&gt;, &lt;Audio 2&gt;, &lt;Audio 3&gt;. Нажатие на метку ставит тег в текст, «Обрезать» открывает тот же прибор, что и в Видеостудии: волна, перетаскивание, прослушивание, до 15 секунд. Второе нажатие закрывает окно и применяет выделенное, а открывается снова целый файл - резать можно сколько раз угодно, файл на диске при этом не портится. Больше трёх аудио нельзя: кнопка гаснет сама.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Референс-видео.</b> В Референсах у видео своя карточка, а в «Замене персонажа» под окном видео стоит тот же верстак. Файлы добавляются по одному, каждый подписан &lt;Video 1&gt;, &lt;Video 2&gt;, &lt;Video 3&gt; - нажатие на метку ставит тег в текст. <b>Дальше 25 секунд модель не смотрит</b>, поэтому лишнее стоит отрезать. кнопка «Монтаж» открывает верстак: над лентой окно просмотра, на ленте - сами кадры, жёлтый маркер (в левом верхнем углу ленты всегда показаны его секунды), а прямо у маркера стрелки покадровой прокрутки (один кадр = 1/24 с) и ножницы: левые убирают всё до маркера, правые - всё после. Ползунок и кнопки «−» «+» меняют <b>ширину ленты</b> (сколько пикселей приходится на секунду), «По ширине» возвращает весь клип в окно. Клик по ленте слева от метки играет от начала куска до метки, справа - от метки до конца, а окно просмотра стоит на маркере и показывает его как стоп-кадр. Края выделенного участка тянутся мышью, двойной клик возвращает целый клип, убрать файл совсем можно крестиком на его метке в карточке, «Отменить» шагает назад. «Оставить выбранное» режет по-настоящему, настоящим декодером: в карточке останется кусок, а для новой резки всегда открывается целый файл. «🤖 К сценаристу» отправляет клип сценаристу - он посмотрит на него как на кадры.</div>',
            () => '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>«💾 Сохранить» в приборе аудио.</b> Фиксирует выделенный кусок и один раз слушает его слова. Пока вы просто двигаете метки и слушаете кусок - ничего не распознаётся: раньше каждое движение запускало распознавание, несколько процессов грузили процессор на сто процентов, и компьютер вставал. Переслушать в другом языке - кнопки под строкой слов.</div>',
            () => {
              const mp = root.querySelector('.mdl-pick'); if (!mp) return '';
              const cur = ($('.mp-cur', mp) || {}).textContent || '—';
              const src = ($('.mp-src', mp) || {}).textContent || 'встроенная';
              const l = $('.mp-loras', mp);
              const loras = l ? [...l.querySelectorAll('.mp-l')].map(x => x.textContent.replace(/\s+/g, ' ').trim()).join(' · ') : '';
              return '<div class="hint" style="font-size:12.5px;line-height:1.55"><b>Модели этого режима.</b> Сейчас стоит <b>' + esc(cur) +
                '</b> (' + esc(src) + ').' + (loras ? '<br>LoRA режима: ' + esc(loras) : '') +
                '</div>';
            },
          ];
          EXTRA.forEach(f => { try { const h = f(); if (h) body.insertAdjacentHTML('beforeend', h); } catch (e) {} });
          body.append(gwrap);
        };
      }
      if (ownBox) baseRow.append(ownBox);   // under the buttons: the guide button never moves sideways
      // (the run buttons are placed further down, once the scenes card stopped claiming them)
        // the choice's own words already sit in the guide inside the fold
      }
      // nothing is folded away in the studios: the seed, the size of your own and the memory warning
      // all stand in the open, like everywhere else
      if (qual && own) qual.after(own);
      // pictures right after the settings, then the scenes
      $('h3', refsCard).innerHTML = '<span class="n">1</span>Изображения героя и места';
      $('h3', musCard).innerHTML = '<span class="n">2</span>Аудио';
      if (root._bedMount) root._bedMount();   // заголовок переписан целиком - кнопка возвращается на место
      /* Карточка «3 Сценарий»: одно окно текста. Поля промта здесь нет - промты живут
         в сценах, - зато рядом лежат все теги: общие теги героев и песни студии и теги
         каждой сцены, помеченные номером сцены. Нажатие на тег вставляет его туда, где
         стоит курсор. Ряд ОДИН и стоит он НАД полем: раньше тот же ряд рисовался и над
         полем (копия), и под кнопками (оригинал), и человек считал это дублями -
         «одинокий <Picture 1> под кнопками». Место под кнопками теперь у флагов. */
      const srCard = document.createElement('div');
      srCard.className = 'card rm-scenarist';
      /* карточка и есть окно: заголовок тогда - прямой ребёнок карточки, и общий
         порядок сворачивает её так же, как все остальные карточки («под кат») */
      srCard.dataset.scenarobox = 'scenarist';
      musCard.after(srCard);
      const srWin = scenarioWindow(srCard, {
        promptless: true,
        kind: 'scenarist', num: 3, hint: 'одним текстом: Сценарист разложит его по сценам',
        scPlaceholder: 'Что происходит в ролике: кто, где, что меняется, чем кончается. Можно репликами и по-русски - теги над окном.',
        scRows: 8, scMin: '170px',
        chips: 'above', chipsCls: 'sr-tokens',
        generate: {
          mode: cfg.mode,
          text: () => (srWin.sc || {}).value,
          caption: 'Новый сценарий',
          captionTitle: 'Сценарист прочитает сценарий и вернёт список сцен: каждая строка «SCENE N | секунды» станет отдельной сценой в карточке «Сцены». Картинки героев и песни студии уйдут в чат сами, ответ вернётся в сцены.',
          /* Границы сцен человек задаёт сам, но по умолчанию стоит «авто»: тогда
             Сценарист решает, сколько сцен нужно сюжету, держась только длительности.
             Те же границы действуют и на ответ: строка «SCENE N | секунды» укладывается
             в них, а лишних сцен не становится. */
          get instruction() {
            const a = Math.min(lim.min, lim.max), b = Math.max(lim.min, lim.max);
            /* Две жёсткие вещи, которые Сценарист обязан соблюсти в каждой сцене:
               1) ПЕРВАЯ ФРАЗА - обращение к фото героя её реальным тегом. Без неё движок
                  рисует своё лицо (именно так и теряли героя, когда тег стоял в хвосте).
               2) СЛОВ ПЕСНИ он не пишет: слова живут в поле текста песни на карточке сцены,
                  а в модель они уходят репликой только когда на самой сцене выключен флаг
                  «Слова <Audio 1> этой сцены, только для информации». */
            return 'Сценарий ролика из раздела «' + cfg.title + '». Разложи его на сцены так, чтобы из них можно было собрать ролик: от '
              + a + ' до ' + b + ' секунд на сцену'
              + root._scWords()
              + root._scTagWords()
              + ', в одной сцене одно событие и одно движение камеры, и не повторяй описание одной сцены в другой: каждая сцена - новый кадр, а не тот же кадр другими словами. '
              + 'ПЕРВАЯ ФРАЗА КАЖДОЙ сцены - явное обращение к фото героя её реальным тегом, например '
              + '«<Picture 1> is the character of this scene (keep this face, hair and clothes exactly)»; номер бери ТОЛЬКО из перечисленных программой реальных мест, '
              + 'того же героя во всех сценах зови тем же тегом. Ответ без этой первой фразы не считается готовым: движок применяет фото как героя только там, где оно названо '
              + 'в описании, а тег в конце текста или в строке non_diegetic_music лицом не работает. Фото в разделе нет - первую фразу не выдумывай и тег <Picture N> не ставь. '
              + 'ПОЛ, ВОЗРАСТ И ВНЕШНОСТЬ ГЕРОЯ НЕ НАЗЫВАЙ: их даёт фотография, а «the man» или «the woman» в тексте спорит с фото, и модель портит лицо. '
              + 'Вместо «he», «she», «his», «her», «man», «woman» пиши «the character»; позу, движение, одежду и свет описывай подробно. '
              + 'СЛОВ ПЕСНИ В ТЕКСТ НЕ ПЕРЕНОСИ и реплик <d> про слова песни не пиши вообще: программа берёт слова не от тебя, а из поля текста песни сцены. '
              + 'Верни только список сцен, одним блоком кода, без пояснений до и после: каждая сцена начинается строкой «SCENE N | секунды», ниже идёт описание кадра на английском (60-110 слов) с тегами картинок и звука этого режима (<Picture N>, <Audio N>)'
              + '. Если сценария почти нет, разрежь его на 2-3 сцены по смыслу, но новые имена и события не выдумывай.\n\n';
          },
        },
      });
      root._srWin = srWin;
      /* Сколько сцен и какой длины. «авто» - Сценарист сам решает, сколько нужно сюжету;
         «вручную» - своё число. Старое «без ограничений» не отличалось от «авто»
         (число всё равно решала модель) и уехало в него. Выбор запоминается для каждой студии. */
      const lim = { min: 5, max: 10, how: 'auto', n: 6 };
      root._keepLim = () => !!lim.keep;   // крючок флага: в других блоках lim не виден
      try {
        const s = JSON.parse(localStorage.getItem('h3-scene-limits-' + cfg.mode) || 'null');
        if (s && typeof s.how === 'string') Object.assign(lim, s);
        else if (s && typeof s.cnt === 'number') {   // прежний вид: число в списке «не больше N»
          lim.min = s.min || 5; lim.max = s.max || 10; lim.how = s.cnt ? 'man' : 'auto'; lim.n = s.cnt || 6;
        }
        if (lim.how === 'off') lim.how = 'auto';   // «без ограничений» переехало в «авто»
      } catch (e) { }
      root._scLimits = () => ({
        min: Math.min(lim.min, lim.max), max: Math.max(lim.min, lim.max),
        cnt: lim.how === 'man' ? Math.max(1, Math.min(SCENES_MAX, lim.n | 0)) : 0,
      });
      const fmtSc = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
      /* Участки трека - то, что посчитала кнопка «Сцены по треку»: границы и длительности.
         СЛОВА УЧАСТКОВ Сценаристу НЕ передаются: их место в поле текста песни на карточке
         сцены, а в модель их кладёт программа репликой, только когда на самой сцене выключен
         флаг «Слова <Audio 1> этой сцены, только для информации». В задании остаются только
         границы и честные пометки «проигрыш» / «разобрать не удалось» - чтобы Сценарист не
         сочинял пение там, где петь нечего. */
      const scSegLine = () => {
        const segs = root._scSegs || [];
        const lines = segs.map((g, i) => 'сцена ' + (i + 1) + ' = ' + fmtSc(g.a) + '-' + fmtSc(g.b) + ' (' + g.sec + ' с): '
          + (g.heard === 'fail'
            ? 'этот участок трека без разобранных слов - пения и речи не выдумывай'
            : g.words ? 'в этом участке поют - самих слов ты не знаешь и не выдумывай'
              : 'проигрыш: пения и речи в этом участке нет'));
        return ', режь трек ровно на ' + segs.length + ' сцен по этим участкам и верни ровно ' + segs.length + ' сцен: '
          + lines.join('; ')
          + '. Длительность сцены - ровно длительность участка; описывай движение и пение в ритм музыки,'
          + ' СЛОВ ПЕСНИ В ТЕКСТ НЕ ПЕРЕНОСИ и реплик <d> про слова не пиши - слова программа берёт из поля текста песни сцены, а не от тебя;'
          + ' где сказано «проигрыш» - пения и речи не выдумывай, только движение под музыку';
      };
      /* Куски между линиями человека: Сценарист обязан их увидеть, иначе вернёт своё число
         сцен, и длины не лягут на разметку - человек получит «4 сцены» там, где он разрезал
         трек на три куска. */
      const markSegLine = () => {
        const d = Math.round(root._scTrack || 0);
        const mk = (root._clMarks || []).map(t => Math.round(t)).filter(t => t > 0 && t < d).sort((a, b) => a - b);
        if (!(d > 0) || !mk.length) return '';
        const edges = [0].concat(mk, [d]), lines = [];
        for (let i = 0; i < edges.length - 1; i++) {
          lines.push('кусок ' + (i + 1) + ' = ' + fmtSc(edges[i]) + '-' + fmtSc(edges[i + 1]) + ' (' + secText(edges[i + 1] - edges[i]) + ')');
        }
        return ', трек размечен человеком красными линиями на ' + (edges.length - 1) + ' кусок: ' + lines.join('; ')
          + '. Верни ровно ' + (edges.length - 1) + ' сцен - по одной на кусок: длительность сцены равна длительности её куска, '
          + 'сцена не перелезает через линию, начало сцены стоит на линии; куски короче 3 с не сцен, а ошибка разметки';
      };
      root._scWords = () => root._fillOnly
        ? ', верни список ровно из тех же сцен и в том же порядке: там, где описание уже есть, повтори его слово в слово, а пустые сцены допиши по музыке и общему смыслу клипа'
        : (root._scPlan && (root._scSegs || []).length) ? scSegLine()
          : markSegLine() || (root._scPlan ? (root._clSel && root._scSpan && root._scSpan !== root._scTrack
              ? ', режь на сцены кусок трека с ' + root._clSel[0] + ' по ' + root._clSel[1] + ' секунд: всего '
                + root._scPlan + ' сцен, закрой этот кусок целиком'
              : ', всего ' + root._scPlan + ' сцен на трек длиной ' + root._scTrack + ' секунд - закрой трек целиком')
            : lim.how === 'man' ? ', всего не больше ' + root._scLimits().cnt + ' сцен'
              : ', сколько сцен - реши сам по смыслу: обычно хватает 2-8, больше 10 не пиши, если человек прямо не просил, и не меньше двух');
      /* Что Сценарист должен знать о метках сцен. Сам он их не ставит, но обязан писать
         так, чтобы они не врели: где поют - движение и губы в ритм музыки (слов он не
         знает и не переносит), где проигрыш - пения и речи быть не должно. */
      root._scTagWords = () => {
        const sing = [], dance = [], inst = [];
        $$('.sc', root).forEach((c, i) => {
          if (tagOn(c, 'sing')) sing.push(i + 1);
          if (tagOn(c, 'dance')) dance.push(i + 1);
          else if (cfg.clipScenes && !tagOn(c, 'sing')) inst.push(i + 1);
          /* Проигрыш - это погасшая «поёт», но говорить о нём Сценаристу можно только в клипе:
             в Киностудии и «Экшн фильме» сцена без «поёт» - обычная разговорная сцена, и
             «никто не поёт и не говорит» там было бы ложью. Танец описан своей строкой. */
        });
        const bits = [];
        if (sing.length) bits.push('в сценах ' + sing.join(', ') + ' персонаж поёт в камеру (sings to the camera, clear lip-sync): движение и губы - в ритм этого куска трека,'
          + ' СЛОВ ПЕСНИ В ТЕКСТ НЕ ПЕРЕНОСИ и реплик <d> про слова не пиши - слова программа кладёт из поля текста песни сцены');
        if (dance.length) bits.push('в сценах ' + dance.join(', ') + ' персонаж танцует: движение под ритм, пения там нет');
        if (inst.length) bits.push('в сценах ' + inst.join(', ') + ' проигрыш: никто не поёт и не говорит');
        return bits.length ? '; ' + bits.join('; ') : '';
      };
      const nums = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
      const mkOpt = (v, t, on) => { const o = document.createElement('option'); o.value = v; o.textContent = t; o.selected = !!on; return o; };
      const limRow = document.createElement('div');
      limRow.className = 'row sr-limits';
      limRow.innerHTML = '<div class="row-l">Сцены</div>';
      const box = document.createElement('div');
      box.className = 'sr-limit-in';
      const sMin = document.createElement('select'), sMax = document.createElement('select'), sCnt = document.createElement('select');
      const sNum = document.createElement('input');
      sMin.className = 'sr-min'; sMax.className = 'sr-max'; sCnt.className = 'sr-cnt';
      sNum.type = 'number'; sNum.className = 'sr-cnt-n'; sNum.min = '1'; sNum.max = String(SCENES_MAX); sNum.step = '1';
      sNum.value = String(Math.max(1, Math.min(SCENES_MAX, lim.n | 0)));
      sMin.title = 'Короче этого сцены не будут';
      sMax.title = 'Длиннее этого сцены не будут';
      sCnt.title = '«авто»: Сценарист сам решает, сколько нужно сцен. «вручную»: своё число сцен.';
      sNum.title = 'Сколько сцен максимум. Больше ' + SCENES_MAX + ' лента не держит: это уже больше часа расчёта.';
      nums.forEach(n => { sMin.append(mkOpt(n, n, n === lim.min)); sMax.append(mkOpt(n, n, n === lim.max)); });
      [['auto', 'авто'], ['man', 'вручную']].forEach(o => sCnt.append(mkOpt(o[0], o[1], o[0] === lim.how)));
      const cap = document.createElement('span');
      cap.className = 'hint sr-cnt-cap';
      cap.textContent = 'сцен не больше · максимум ' + SCENES_MAX;
      box.append(document.createTextNode('Сцена от '), sMin, document.createTextNode(' до '), sMax,
        document.createTextNode(' секунд · Кол-во сцен '), sCnt, sNum, cap);
      /* Флаг только в клипе: там длина задаётся треком, и лишняя секунда в сцене - это дырка
         в музыке. В других режимах общая длина ни к чему не привязана, и перекладывать
         секунды между сценами незачем. Ряд «Сцены» его больше не держит: флаг про линии
         разметки и про длины сцен, поэтому стоит своим рядом под кнопками разметки
         (там же, где «⚑ Маркер здесь»), а не правее границ длительности - два места для
         одной галки человек читал как две разные настройки. */
      if (cfg.clipScenes) {
        const kl = document.createElement('label');
        kl.className = 'hint sr-keeptotal';
        kl.style.cssText = 'display:inline-flex;gap:6px;align-items:center;white-space:nowrap';
        const kc = document.createElement('input');
        kc.type = 'checkbox'; kc.className = 'sr-keeptotal-c'; kc.checked = !!lim.keep;
        kc.title = 'Правите одну сцену - клип остаётся той же длины: разница перекладывается на сцены, идущие следом. '
          + 'Красная линия - начало сцены, и правка его не сдвигает: секунды перекладываются внутри куска между линиями. '
          + 'Двигаете линию - длины сцен соседних кусков меняются сразу, длина клипа остаётся той же. '
          + 'Если сцена упёрлась в свой предел (15 с, или 25 с с флагом «25 с»), секунды идут дальше по порядку.';
        kl.append(kc, document.createTextNode(' Сохранить общее время клипа: следующий кусок отдаёт секунды, начало на маркере не двигается'));
        const klRow = document.createElement('div');
        klRow.className = 'row sr-keeptotal-row';
        klRow.style.cssText = 'display:flex;gap:8px;align-items:center;margin-top:6px;flex-wrap:wrap';
        klRow.append(kl);
        root._keepRow = klRow;
        /* Флаг привязки длины - не в карточке «Аудио» и не в ленте: он про то, как сцены
           держат время, и место ему в «Сценарии», сразу под рядом кнопок («Новый сценарий»,
           «Сцены по треку», «Сцены по маркерам»). */
        root._mountKeepRow = () => {
          const bs = $$('button', srCard);
          const hit = bs.find(b => /^Новый сценарий/.test((b.textContent || '').trim()))
            || bs.find(b => /^Сцены по маркерам/.test((b.textContent || '').trim()))
            || bs.find(b => /^Сцены по треку/.test((b.textContent || '').trim()));
          const row = hit && hit.parentElement;
          if (row) { if (klRow.parentElement !== row) row.after(klRow); return true; }
          /* Кнопок разметки ещё нет (карточка собрана без них, или трек ещё не положен):
             ряд не прячем, а живёт в конце карточки «Сценарий» - флаг должен быть виден. */
          if (klRow.parentElement !== srCard) srCard.append(klRow);
          return false;
        };
        queueMicrotask(() => root._mountKeepRow());
        kc.addEventListener('change', () => {
          lim.keep = kc.checked;
          root._fitSliders && root._fitSliders();
          /* Флаг держит то, что набралось на карточках, а не длину трека: если они уже
             разошлись, сказать это прямо - иначе «держится» звучит обещанием, которого нет. */
          if (kc.checked && cfg.clipScenes) {
            const sum = $$('.sc', root).reduce((q, cc) => q + (+$('input[type=range]', cc).value || 0), 0);
            const tk = Math.round(root._scTrack || 0);
            if (tk && Math.abs(sum - tk) > 1) toast('Держу общую длину сцен: сейчас ' + Math.round(sum) + ' с, а трек ' + tk + ' с. Чтобы сцены встали по линиям трека, разложите их кнопкой «Сцены по маркерам» или укоротите сцены.');
          }
          try { localStorage.setItem('h3-scene-limits-' + cfg.mode, JSON.stringify(lim)); } catch (e) { }
          toast(kc.checked
            ? 'Длина клипа держится: секунды перекладываются на следующие сцены своего куска, начало сцены на маркере не двигается. Движение маркера тоже меняет длины сцен сразу.'
            : 'Длина клипа больше не держится: каждая сцена живёт своими секундами, маркер длины не меняет.');
        });
      }
      const showNum = () => { sNum.hidden = cap.hidden = lim.how !== 'man'; };
      limRow.append(box);
      showNum();
      const readLim = () => {
        let a = +sMin.value, b = +sMax.value;
        /* Границы не должны спорить. Двигаем ту, которую человек не трогал: её видно
           по тому, что значение осталось прежним. Прежняя догадка по фокусу подводила:
           без фокуса нижняя граница молча падала до верхней. */
        if (a > b) { if (a !== lim.min) { b = a; sMax.value = String(b); } else { a = b; sMin.value = String(a); } }
        lim.min = a; lim.max = b;
        lim.how = sCnt.value;
        const n = parseInt(sNum.value, 10);
        /* Пустое или бессмысленное поле не превращаем в максимум: оставляем последнее
           хорошее число, иначе опечатка тайком ставит 80 сцен. */
        lim.n = isNaN(n) ? lim.n : Math.max(1, Math.min(SCENES_MAX, n));
        sNum.value = String(lim.n);
        showNum();
        try { localStorage.setItem('h3-scene-limits-' + cfg.mode, JSON.stringify(lim)); } catch (e) { }
      };
      [sMin, sMax, sCnt].forEach(s => s.addEventListener('change', readLim));
      sNum.addEventListener('change', readLim);
      srCard.append(limRow);
      /* Написанный сценарий не должен пропадать: его снимаем с ленты при закрытии
         программы и кладем обратно при открытии - как у карточки «Промпт» в других разделах. */
      const SR_KEY = 'h3-story-' + cfg.mode;
      try {
        const saved = localStorage.getItem(SR_KEY);
        if (saved && srWin.sc && !srWin.sc.value.trim()) srWin.setDraft(saved);
      } catch (e) { }
      let srSave = 0;
      if (srWin.sc) srWin.sc.addEventListener('input', () => {
        clearTimeout(srSave);
        srSave = setTimeout(() => { try { localStorage.setItem(SR_KEY, srWin.sc.value); } catch (e) { } }, 500);
      });
      /* Вставка тега в текст сценария - в то место, где стоит курсор. */
      const srInsert = tag => {
        const field = srWin.sc, t = String(tag || '').trim();
        if (!field || !t) return;
        const p = typeof field.selectionStart === 'number' ? field.selectionStart : field.value.length;
        const glue = (p > 0 && !/[\s>]/.test(field.value[p - 1]) ? ' ' : '') + t + ' ';
        field.value = field.value.slice(0, p) + glue + field.value.slice(field.selectionEnd || p);
        field.focus(); field.selectionStart = field.selectionEnd = p + glue.length;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        root._paintSrTags?.();
      };
      /* Большой музыкальный клип: здесь герой - трек. Карточка «Клип» говорит, что программа видит в
         музыке, и даёт две кнопки Сценаристу: разложить трек на сцены и дописать те
         сцены, где текста ещё нет. Трек кладут в карточку «Музыка»: он один на клип. */
      root._scPlan = 0; root._scTrack = 0; root._fillOnly = 0; root._scSpan = 0;
      root._scSegs = null; root._scForce = null;   // участки трека и их слова от кнопки «Сцены по треку»
      /* Поёт ли клип, а не читает слова: ниже это право решает флаг в разделе клипа,
         остальным студиям режим не нужен - там сцена всегда идёт как описана. */
      root._scSing = () => false;
      if (!cfg.clipScenes) {
        /* Та же галка в Киностудии и «Экшн фильме» делает не «пение», а держание ГОЛОСА:
           файл там - речь, и модель ведёт рот по вашему аудио, а музыка играет фоном.
           Название говорит то, что действительно происходит, и лежит галка теперь в
           карточке «Сценарий» - под рядом кнопок: она про то, как играется сцена,
           а не про звук как таковой. Поведение не менялось. */
        const vb = $('.lm-vocals', root), vlab = vb && vb.closest('label');
        /* Длинная подпись под флагом снята: подробности - в подсказке флага, и та говорит
           ровно два состояния. Под флагом остаётся одна короткая строка текущего. */
        let capEl = null;
        const syncCap = () => {
          if (!vlab) return;
          const on = !!(vb && vb.checked);
          vlab.title = on
            ? 'Модель обыгрывает <Audio 1> в зависимости от флага «Слова <Audio 1> этой сцены, только для информации».'
            : '<Audio 1> только как фон фильма.';
          if (capEl) capEl.textContent = on ? 'Сейчас: <Audio 1> ведёт рот героя.' : 'Сейчас: <Audio 1> только фон фильма.';
        };
        root._vocFlagSync = syncCap;   // восстановление проекта ставит галку руками - строку надо перевесить и там
        if (vlab) {
          const node = [...vlab.childNodes].find(n => n.nodeType === 3 && n.textContent.trim());
          if (node) node.textContent = ' Рот открывается под <Audio 1>';
          const btnRow = srWin && (srWin.scButtons || srWin.buttons);
          if (btnRow) {
            vlab.classList.add('sr-flag');
            vlab.style.marginTop = '';
            const flagRow = document.createElement('div');
            flagRow.className = 'sr-flags';
            capEl = document.createElement('div');
            capEl.className = 'hint sr-flag-cap';
            btnRow.after(flagRow, capEl);
            flagRow.append(vlab);
          }
          syncCap();
        }
        /* «Поёт» для этих студий - держание голоса. Флаг включён - слова из поля сцены уходят
           в модель репликой ровно так же, как в клипе (см. сборку промпта в блоке пуска). */
        const sndFile = () => ($('.rm-auds .slot', root) || {})._file;
        root._scSing = () => !!(vb && vb.checked && root._snd === 'own' && sndFile());
        /* Слова аудио 1 на времени каждой сцены - те же руки, что у клипа: буфер файла режет
           wavSlice, слушает /api/speech/transcribe, живое распознавание одно за разом.
           Границы берутся не из плана трека, а из тех же мест, по которым сцена прижимает
           голос: их считает recount в root._audioSpans. Поле на карточке общее - _paintSegWords. */
        const wkey = f => ((f && f.name) || 'аудио') + '|' + ((f && f.size) || 0);
        const wcache = nm => { try { const c = JSON.parse(localStorage.getItem('h3-studio-segwords') || 'null'); return (c && c.name === nm && c.segs) || {}; } catch (e) { return {}; } };
        const wput = (nm, k, o) => { try { const c = wcache(nm); c[k] = o; localStorage.setItem('h3-studio-segwords', JSON.stringify({ name: nm, segs: c })); } catch (e) { } };
        const sayW = txt => { const el = $('.lm-sndstate', root); if (!el) return; if (txt) el.textContent = txt; else if (root._setSndState) root._setSndState(root._snd); };
        const mmW = s => Math.floor((+s || 0) / 60) + ':' + String(Math.round((+s || 0) % 60)).padStart(2, '0');
        root._autoWords = async () => {
          if (root._wordsBusy || !root._scSing()) return;
          const f = sndFile();
          const all = $$('.sc', root), cards = all.filter(c => String(($('textarea', c) || {}).value || '').trim());
          const spans = root._audioSpans || [];
          if (!f || !cards.length) return;
          if (await speechReady()) { toast('Распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста» - слова аудио 1 не слушаны'); return; }
          let buf;
          try { buf = await sharedAudioCtx().decodeAudioData(await f.arrayBuffer()); }
          catch (e) { toast('Аудио 1 не читается браузером: слова не слушаны'); return; }
          /* Слова человека священны: слушаем только те сцены, где поле пустое. */
          const todo = cards.filter(c => !String(((c._segWords || {}).words) || '').trim());
          if (!todo.length) return;
          const nm = wkey(f), cache = wcache(nm);
          const last = spans.length ? ((spans[Math.min(spans.length - 1, all.length - 1)] || [0, 0])[1]) : 0;
          root._wordsBusy = 1; root._wBusyPaint?.();
          toast('Слушаю слова аудио 1 в ' + todo.length + ' сценах - по одному куску за разом; аудио до '
            + Math.round(last) + ' с, это ' + Math.max(1, Math.round(todo.length * 0.7))
            + '+ минут, страницу не закрывайте. В следующий раз слова возьмутся из памяти.');
          let ok = 0, bad = 0, first = '';
          for (const c of todo) {
            const i = all.indexOf(c), sp = spans[i];
            if (!sp || sp[1] <= sp[0]) continue;
            const b = Math.min(sp[1], buf.duration || sp[1]);
            const k = Math.round(sp[0] * 10) + '-' + Math.round(sp[1] * 10), cc = cache[k];
            if (cc && typeof cc.text === 'string') {   // этот кусок уже слушали: не переслушиваем
              c._segWords = { a: sp[0], b: sp[1], lang: cc.lang || '', heard: cc.text ? 'word' : 'empty', words: cc.text };
              if (cc.text) ok++;
              c._paintSegWords?.();
              if (root._save && !root._restoring) root._save();
              continue;
            }
            root._wRunSay?.('Слушаю слова сцены ' + (i + 1) + ' из ' + all.length); sayW('Слушаю слова сцены ' + (i + 1) + ' из ' + all.length + ': аудио «' + (f.name || '') + '», ' + mmW(sp[0]) + '–' + mmW(b) + '…');
            try {
              const j = await transcribeWav(wavSlice(buf, sp[0], b), 'auto');
              const w = String(j.text || '').trim();
              c._segWords = { a: sp[0], b: sp[1], lang: j.lang_name || j.lang || '', heard: w ? 'word' : 'empty', words: w };
              wput(nm, k, { text: w, lang: c._segWords.lang });
              if (w) ok++;
            } catch (e) {
              bad++; first = first || ((e && e.message) || 'распознавание не ответило');
              c._segWords = Object.assign({}, c._segWords || {}, { a: sp[0], b: sp[1], heard: 'fail' });
            }
            c._paintSegWords?.(); c._paintTags?.();
            if (root._save && !root._restoring) root._save();
          }
          root._wordsBusy = 0; root._wRunSay?.(''); sayW('');
          /* Одна честная строка в журнал: без неё «слов нет» и «слов не услышали» неразличимы. */
          noteMsg('студия ' + cfg.mode + ': слова аудио 1 (' + mmW(0) + '–' + mmW(last) + ') услышаны в ' + ok + ' сценах из '
            + todo.length + (bad ? ', в ' + bad + ' разобрать не удалось (' + first + ') - эти сцены пойдут без слов' : '')
            + '; поля на карточках сцен правятся руками');
          if (root._save && !root._restoring) root._save();
        };
        /* Флаг включили уже после того, как сцены написаны: слова надо услышать сразу,
           иначе человек будет ждать их в пустом поле. */
        if (vb) vb.addEventListener('change', () => {
          syncCap();
          $$('.sc', root).forEach(c => c._paintSegWords?.());
          if (vb.checked) root._autoWords();
        });
      }
      if (cfg.clipScenes) {
        /* Отдельной карточки «Клип» больше нет: кнопка «Сцены по треку» относится
           к фону и встаёт в блоке Audio 1 карточки «Аудио» под строкой «Начать с»,
           там же волна трека, а «Дописать пустые сцены» - в шапке карточки «Сцены»,
           как в Студии. */
        const info = document.createElement('div'); info.className = 'hint cl-info'; info.style.marginBottom = '8px';
        const bPlan = document.createElement('button');
        bPlan.className = 'btn mini'; bPlan.type = 'button';
        bPlan.textContent = 'Сцены по треку';
        bPlan.title = 'Кусок трека (или весь трек) режется на участки по вашим границам длительности; слова каждого участка распознаются и ложатся в поле текста песни на карточке сцены - их можно править руками. Сцены выходят ровно на длительность участка; Сценарист слов песни не видит.';
        const bPlanTip = bPlan.title;
        /* Вторая кнопка режет трек не равными кусками, а по красным линиям человека: там,
           где он поставил маркер, сцена и начинается. Всё остальное - слова участков,
           раскладка ответа, основа текста - общие, поэтому кнопка только меняет способ
           задать границы (clipPlanAndHeard(1)). */
        const bCuts = document.createElement('button');
        bCuts.className = 'btn mini'; bCuts.type = 'button';
        bCuts.textContent = 'Сцены по маркерам';
        bCuts.title = 'Сцены режутся по красным линиям: и тем, что вы поставили на волне в карточке «Аудио», и тем, что стоят на волне того же трека в ряду аудио (фон ролика или аудио сцены, там же «Начало здесь» и «Конец здесь») - начало сцены ровно на линии. Кусок длиннее 25 секунд делится внутри себя равными частями - дальше модель в сцену не смотрит. Слова каждого участка распознаются и ложатся в поле текста песни на карточке сцены.';
        /* Карточных флагов пения в клипе больше нет: их ключи («h3-clip-singwords-…» и
           «h3-clip-read-…») не читаются и не пишутся, ряд с ними не собирается; в старых
           проектах эти ключи просто лежат в памяти и больше ни на что не влияют. Слова
           своего куска трека слушаются всегда (root._autoWords) и всегда лежат в поле на
           карточке сцены; что с ними делать - решает флаг самой сцены «Слова <Audio 1>
           этой сцены, только для информации» (он же wPlan): включён - сцена поёт аудио 1
           и голос трека прижимается, выключен - слова уходят в модель репликой. */
        const vocOf = () => $('.lm-vocals', root);
        root._scSing = () => false;      // карточного флага пения в клипе нет: решает флаг сцены
        /* Держание вокала (поле vocals) - ОДНО на весь запрос. В «По частях» его решает
           сцена, которая считается сейчас (wPlan и сборка FormData); здесь нужна честная
           оценка для «Весь ролик» и для зеркала галки: держим, если хоть одна сцена просит
           петь под аудио 1, то есть носит свой флаг «только для информации». */
        root._scHold = () => $$('.sc', root).some(c => wInfoOn(c));
         /* Галка держания голоса из карточки «Аудио» уехала совсем, но её
            узел остаётся зеркалом держания вокала: им пользуются сохранение проекта и форма
            пуска (vocals). Ряд скрыт - мёртвого места в «Аудио» не остаётся. */
        const vocMirror = () => { const v = vocOf(); if (v) v.checked = root._scHold(); };
        let vocOK = null;
        /* Перекраска всего, что зависит от флагов сцен: зеркало галки и его подпись,
           подсказка про звук, строка в карточке «Аудио», строки под полями слов. Её зовёт
           восстановление проекта, приход трека и всякая правка флага на сцене. */
        const singSync = () => {
          vocMirror();
          const hold = root._scHold(), live = aud1Live();
          const lab = vocOf() && vocOf().closest('label');
          if (lab) lab.title = !live
            ? 'Аудио 1 в запрос не едет (файла нет или фон выключен кнопкой в шапке «Аудио»): прижимать голос не к чему, флаг сцены «Слова <Audio 1> этой сцены, только для информации» ни на что не влияет'
            : (hold
              ? (vocOK === false
                ? 'Держится ВЕСЬ звук участка трека (модели отделения голоса нет: «Настройки», роль «Отделение голоса»)'
                : 'Держится вокал участка трека - рот открывается под песню, минус играет фоном тише')
              : 'Вокал не держится: на всех сценах выключен флаг «Слова <Audio 1> этой сцены, только для информации», слова идут в модель репликой');
          try { root._setSndState && root._setSndState(root._snd); } catch (e) { }
          try { root._audioFlagsHint && root._audioFlagsHint(); } catch (e) { }
          /* Под полем слов сцены написано, куда они пойдут, - значит перевесить надо сразу
             после всякой перемены, а не только когда карточку перерисуют. */
          $$('.sc', root).forEach(cc => { try { cc._paintSegWords && cc._paintSegWords(); cc._paintTags && cc._paintTags(); } catch (e) { } });
        };
        root._vocDefault = vocMirror;   // «Очистить всё» приводит зеркало галки в порядок
        root._singSync = singSync;      // восстановление проекта пересчитывает зеркало после p.vocals
        vocMirror();
        let vocErr = false;
        const vocAsk = async force => {   // есть ли в этом ComfyUI отделение голоса, знает только сервер
          try {
            if (force || !vocalsOk || typeof vocalsOk.available !== 'boolean')
              vocalsOk = await (await fetch('/api/audio/info')).json();
            vocErr = false;
          }
          catch (e) { vocErr = true; vocalsOk = { available: false, reason: 'ComfyUI не ответил' }; }
          vocOK = !!(vocalsOk && vocalsOk.available);
          singSync();
        };
        vocAsk();
        queueMicrotask(singSync);
        /* Волна одна - в ряду аудио: прибор разметки открывается кнопкой «Править» на чипе
           трека. Своя вторая волна в карточке «Аудио» её дублировала: человек видел две
           разметки сразу и правило «кусок не короче 3 с» получал не там, где режет. Здесь
           остаются только данные, которые читают сцены: секунды трека, линии приборов
           разметки и выделенный кусок. */
        root._clMark = null; root._clMarks = [];
        const fmt = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
        const cvHint = document.createElement('div');
        cvHint.className = 'hint cl-wave-hint';
        cvHint.textContent = 'Волна и красные линии - в ряду аудио: нажмите «Править» на чипе трека (фон ролика). Клик по волне ставит жёлтую метку, «⚑ Маркер здесь» рисует на ней красную линию - с этой секунды начнётся сцена; ближе 3 с к другой линии или к краю трека программа не пустит, и скажет почему.';
        root._clHint = cvHint;
        /* Маркер человек ставит там, где ему видно волну: общий редактор звука, ряд фона
           ролика и аудио каждой сцены - это РАЗНЫЕ приборы, и в каждом свои линии. Кнопка
           «Сцены по маркерам» обязана найти их везде, иначе выходит «маркеров нет» прямо
           под нарисованной линией. Берём линии только из тех приборов, где лежит тот же
           целый трек: у вырезанного куска секунды другие, их нельзя подставлять к волне,
           и человек получил бы сцены не там, где их видел. */
        const edTrims = whole => {
          const d = root._scTrack || 0, f = trackFile();
          if (!d || !f) return [];
          const nm = String((f && f.name) || '');
          return trims.filter(t => t && t.dur0 && (t.cuts || []).length
            && (!nm || String(t.name || '') === nm)
            && (whole ? Math.abs(t.dur0 - d) <= 1.5 : Math.abs(t.dur0 - d) > 1.5));
        };
        const edMarks = () => {
          const d = root._scTrack || 0, out = [];
          /* Линия вне выделенного куска - не линия клипа: в клип пойдёт выделенное место,
             поэтому и разметку читаем только внутри него. Секунды линии - десятые: машинные
             доли длины куска человек видеть не должен, от них съезжали ползунки сцен. */
          edTrims(true).forEach(t => {
            const sp = (t.span && t.span()) || [0, d];
            (t.cuts || []).forEach(x => { const v = Math.round((+x || 0) * 10) / 10; if (v > sp[0] + .5 && v < sp[1] - .5) out.push(v); });
          });
          return out.filter(t => t > 1 && t < d - 1).sort((a, b) => a - b);
        };
        const pullEdMarks = () => {
          const d = root._scTrack || 0;
          const live = edTrims(true).filter(t => t && t.dur0 > 0);
          /* Разметку перестраиваем только тогда, когда волну действительно прочитали:
             без длины трека список линий выходит пустым, и прошлые линии пропали бы -
             человек получил бы «маркеров нет» там, где на волне они стоят. */
          if (!live.length || !(d > 0)) return 0;
          const ed = edMarks();
          root._clMarksRaw = ed.slice();   // что человек реально нарисовал - годное и нет
          /* Разметка клипа - это те линии, что стоят на волне СЕЙЧАС. Убранную линию
             держать границей сцены нельзя: в прогоне человек оставил одну линию, а
             расчёт насчитал четыре куска и столько же сцен. */
          const next = ed.filter(t => !root._markClash(t, ed.filter(x => x !== t), d));
          const have = root._clMarks || [];
          const same = next.length === have.length && next.every((x, i) => Math.abs((have[i] || 0) - x) <= .05);
          if (same) return 0;
          root._clMarks = next;
          return next.length;
        };
        /* Секунды трека, линии и выделение читаются из приборов разметки: их на странице
           несколько, и человек рисует там, где ему видно волну. */
        const syncMarks = () => {
          const f = trackFile();
          if (!f) { root._clMarks = []; root._clSel = null; root._scTrack = 0; return 0; }
          if (f._h3dur) root._scTrack = f._h3dur;
          const t = edTrims(true)[0];
          /* Выделение читаем ДО разметки: правило 3 с меряет от краёв куска, а не файла. */
          if (t && t.dur0) root._clSel = (t.start > .02 || t.end < t.dur0 - .02)
            ? [Math.round(t.start * 10) / 10, Math.round(t.end * 10) / 10] : null;
          return pullEdMarks();
        };
        root._syncMarks = syncMarks;
        /* Линию передвинули в любом из приборов - длины сцен соседних кусков перекладываются
           тотчас: начало сцены на линии остаётся на линии, а длина клипа не меняется - у
           одного куска убавилось ровно столько, сколько прибавилось у следующего. */
        if (!root._clCutWatch) {
          root._clCutWatch = 1;
          onAnyCuts(() => {
            try {
              if (!root.isConnected) return;
              /* Привязка «линия - граница сцены» снимается ДО того, как линии переедут:
                 иначе сдвинутая линия потеряла бы свою сцену, и куски переложились бы не туда. */
              const anchors = lim.keep ? root._markAnchors() : null;
              const before = (root._clMarks || []).slice().sort((a, b) => a - b).join(',');
              syncMarks();
              const after = (root._clMarks || []).slice().sort((a, b) => a - b).join(',');
              if (lim.keep && after && after !== before) {
                let r = (anchors && anchors.length) ? root._marksToScenes(anchors) : null;
                if (!r || !r.done) r = root._relayoutPieces();   // привязанных сцен нет - кусок перекладываем по себе
                if (r && r.done) {
                  recount();
                  toast(r.left
                    ? 'Куски между линиями переложились, но ' + r.left + ' с некуда деть: сцены куска упёрлись в свой предел (15 с, или 25 с с флагом «25 с»). Разложите сцены заново кнопкой «Сцены по маркерам» - она возьмёт минимум сцен по 25 с на каждый кусок.'
                    : 'Линии с волны приняты: тайминги сцен переложены, длина клипа та же: ' + secText(root._clipSec || 0) + '. Начало сцены на линии не сдвинулось.');
                }
              }
              clipPaint();
              /* Границы кусков сдвинулись - шкалы сцен должны перестроиться сразу, даже
                 если пересчёт длин не тронул ни одну сцену. */
              root._fitSliders && root._fitSliders();
            } catch (e) { }
          });
        }
        /* Номер карточек переставляем, когда страница собрана: кнопки ещё переезжают
           на свои места, и порядок карточек к этому моменту не окончательный. */
        queueMicrotask(() => renumberCards((root.closest && root.closest('.view')) || root));
        const trackFile = () => (root._filmFiles ? root._filmFiles() : [])[0] || null;
        const trackDur = async () => {
          const f = trackFile();
          if (!f) return 0;
          if (f._h3dur) return f._h3dur;
          let u = '';
          try { u = URL.createObjectURL(f); } catch (e) { return 0; }   // не файл - не читаем
          let done = false;
          try {
            const d = await new Promise(res => {
              const a = new Audio();
              const fin = v => { if (!done) { done = true; res(v); } };
              a.preload = 'metadata';
              a.onloadedmetadata = () => fin(isFinite(a.duration) && a.duration > 0 ? Math.round(a.duration) : 0);
              a.onerror = () => fin(0);
              setTimeout(() => fin(0), 8000);
              a.src = u;
            });
            f._h3dur = d; return d;
          } finally { if (u) URL.revokeObjectURL(u); }
        };
        const clipPaint = () => {
          const f = trackFile();
          /* Длину трека читаем один раз и держим в самом файле: по ней считаются сцены.
             Волну здесь не строим - она одна, в ряду аудио. */
          if (f && !f._h3dur && !root._clLoading) {
            root._clLoading = 1;
            trackDur().then(dd => { root._clLoading = 0; if (dd) root._scTrack = dd; syncMarks(); clipPaint(); });
          }
          if (!f) { root._clSel = null; root._scTrack = 0; root._clPeaks = null; }
          syncMarks();
          info.textContent = f
            ? 'Трек: ' + f.name + (root._scTrack ? ' · ' + Math.floor(root._scTrack / 60) + ':' + String(root._scTrack % 60).padStart(2, '0') : ' · длина читается…')
              + ' · сцена ' + Math.min(lim.min, lim.max) + '-' + Math.max(lim.min, lim.max) + ' с'
              + (root._scPlan ? ' · на трек ' + root._scPlan + ' сцен' : '')
            : 'Трека ещё нет: положите аудио в карточку «Аудио» - оно одно на весь клип, и от него считаются сцены.';
          bPlan.disabled = !!root._scBusy;
          try { musFoldSync(); } catch (e) { }   // имя трека в шапке живёт вместе с карточкой, свёрнута она или нет
          /* Кнопка, которая молча refuses, читается как сломанная: без трека она теперь
             живая и нажатие говорит, чего не хватает, а серой становится только пока
             Сценарист пишет. */
          bPlan.title = f ? bPlanTip : 'Трека в карточке «Аудио» нет: положите музыку туда - она одна на весь клип, и от её длины считаются сцены';
          /* режим «поём» живёт от трека: нет трека - нет и пения, и подсказка под флагом
             должна говорить то, что есть сейчас, а не то, что было при сборке страницы.
             Ответ «отделения голоса нет» мог прийти, когда ComfyUI ещё не стоял: с новым
             треком спрашиваем ещё раз, иначе подсказка врёт до перезапуска страницы. */
          if (f && vocErr) vocAsk(true); else singSync();
        };
        root._clipPaint = clipPaint; clipPaint();
        /* трек из памяти ложится в карточку позже, чем она собрана: строка «Трек: …» и волна
           должны догнать его сами, иначе клип стоит с «трека нет» наяву. */
        const clT = setInterval(() => { if (root._scTrack) { clearInterval(clT); return; } if (trackFile()) clipPaint(); }, 1200);
        setTimeout(() => clearInterval(clT), 300000);
        const gen = () => { const g = $('.field-btns button', srCard); if (g) g.click(); };
        /* Память слов участков - та же мысль, что у «Клипа» со своей песней: ключем служат
           имя трека с его размером и границы куска. Одного имени мало дважды: одна песня
           нарезана по-разному, и - главное - под тем же именем «музыка.mp3» в карточку
           ложится другой файл, а слова старой песни оставались висеть в сценах как
           услышанные, и Сценарист писал клип по чужому тексту. */
        const segKey = f => ((f && f.name) || 'трек') + '|' + ((f && f.size) || 0);
        const segCache = nm => { try { const c = JSON.parse(localStorage.getItem('h3-clip-segwords') || 'null'); return (c && c.name === nm && c.segs) || {}; } catch (e) { return {}; } };
        const segPut = (nm, k, o) => {
          try { const c = segCache(nm); c[k] = o; localStorage.setItem('h3-clip-segwords', JSON.stringify({ name: nm, segs: c })); } catch (e) { }
        };
        /* Слова каждого участка трека. Сервер распознавания меток времени НЕ отдаёт:
           /api/speech/transcribe возвращает одну строку текста без таймкодов, и просить их
           не у чего. Поэтому слушаем каждый участок отдельным запросом - wavSlice режет буфер
           трека ровно по границам сцены, и whisper слышит только этот кусок. Буфер держится
           только время распознавания: трек может быть на пять минут.
           У участка три честных состояния: heard = 'word' (слова есть), 'empty' (слов нет -
           проигрыш) и 'fail' (распознать не удалось). 'fail' - не пустота: это сигнал
           Сценаристу ничего не додумывать. */
        const clipSegWords = async (segs, onStep) => {
          const f = trackFile();
          if (!f) return { ok: 0, bad: 0, why: 'трека в карточке «Аудио» нет' };
          if (await speechReady()) return { ok: 0, bad: 0, why: 'распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста»' };
          let buf = null;
          try { buf = await sharedAudioCtx().decodeAudioData(await f.arrayBuffer()); }
          catch (e) { return { ok: 0, bad: 0, why: 'трек не читается браузером: слова не услышаны' }; }
          const nm = segKey(f), cache = segCache(nm);
          let ok = 0, bad = 0, first = '';
          for (let i = 0; i < segs.length; i++) {
            const g = segs[i], k = Math.round(g.a * 10) + '-' + Math.round(g.b * 10);
            g.heard = ''; g.why = '';
            if (onStep) onStep(i + 1);
            const c = cache[k];
            /* Пустой ответ - тоже ответ: участок без слов не переслушиваем каждый раз.
               Ошибке не верим: её пробуем снова, а не выдаём за проигрыш. */
            if (c && typeof c.text === 'string') {
              g.words = String(c.text).trim(); g.lang = c.lang || '';
              g.heard = g.words ? 'word' : 'empty';
              if (g.words) ok++;
              continue;
            }
            try {
              /* wavSlice берёт (от, до), а не длительность: границы участка - время трека. */
              const j = await transcribeWav(wavSlice(buf, g.a, g.b), 'auto');
              g.words = String(j.text || '').trim();
              g.lang = j.lang_name || j.lang || '';
              g.heard = g.words ? 'word' : 'empty';
              segPut(nm, k, { text: g.words, lang: g.lang });
              if (g.words) ok++;
            } catch (e) {
              bad++; g.words = ''; g.heard = 'fail';
              g.why = (e && e.message) || 'распознавание не ответило';
              if (!first) first = g.why;
            }
          }
          /* Одна честная строка в журнал программы: без неё «слов нет» и «слов не услышали»
             выглядят одинаково, а причина теряется вместе со страницей. */
          if (bad) noteMsg('клип: слова участков разобрать не удалось по ' + bad + ' из ' + segs.length + ' (' + first + ') - эти сцены пойдут без слов');
          else if (!ok) noteMsg('клип: в ' + segs.length + ' участках трека слов не услышано - сцены пойдут без слов, Сценаристу слова не отдаём');
          return { ok: ok, bad: bad, why: bad ? 'распознавание не ответило по ' + bad + ' участкам: ' + first : '' };
        };
        /* Слова своего куска трека слушаются ВСЕГДА, когда есть трек и написанные сцены:
           карточных флагов, которые это разрешали, больше нет. Границы берутся ровно те
           же, по которым сцена берёт свой кусок (recount кладёт их в root._audioSpans),
           кэш - общий с «Сценами по треку» (h3-clip-segwords по имени трека с его
           размером), поэтому повторное распознавание обычно берётся из памяти. Правки
           человека священны: сцена, где поле слов меняли руками (c._wEd), в работу не
           берётся вовсе. Во время восстановления проекта не запускаемся: там слова
           приходят из самого проекта. */
        root._autoWords = async () => {
          if (root._wordsBusy || root._restoring) return;
          const f = trackFile(), all = $$('.sc', root), spans = root._audioSpans || [];
          const todo = [];
          all.forEach((c, i) => {
            const sp = spans[i];
            if (!sp || sp[1] <= sp[0] || c._wEd) return;
            if (String(($('.sc-seg-ta', c) || {}).value || '').trim()) return;   // в поле уже есть слова (ручные или прежние) - не переслушиваем и не затираем, как в Киностудии
            if (!String(($('textarea', c) || {}).value || '').trim()) return;   // сцена не написана - слушать не для чего
            todo.push([c, i, sp]);
          });
          if (!f || !todo.length) return;
          if (await speechReady()) { toast('Распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста» - слова трека не слушаны'); return; }
          let buf;
          try { buf = await sharedAudioCtx().decodeAudioData(await f.arrayBuffer()); }
          catch (e) { toast('Трек не читается браузером: слова не слушаны'); return; }
          const nm = segKey(f), cache = segCache(nm);
          const last = spans.length ? ((spans[Math.min(spans.length - 1, all.length - 1)] || [0, 0])[1]) : 0;
          root._wordsBusy = 1; root._wBusyPaint?.();
          toast('Слушаю слова трека в ' + todo.length + ' сценах - по одному куску за разом; трек до '
            + Math.round(last) + ' с, это ' + Math.max(1, Math.round(todo.length * 0.7))
            + '+ минут, страницу не закрывайте. В следующий раз слова возьмутся из памяти.');
          let ok = 0, bad = 0, first = '';
          for (const [c, i, sp] of todo) {
            /* Пока мы слушали другие куски, это поле могли поправить руками - и тогда
               правку не трогаем: список todo составлен раньше. */
            if (c._wEd || String(($('.sc-seg-ta', c) || {}).value || '').trim()) continue;
            const b = Math.min(sp[1], buf.duration || sp[1]);
            const k = Math.round(sp[0] * 10) + '-' + Math.round(sp[1] * 10), cc = cache[k];
            if (cc && typeof cc.text === 'string') {   // этот кусок уже слушали: не переслушиваем
              c._segWords = { a: sp[0], b: sp[1], lang: cc.lang || '', heard: cc.text ? 'word' : 'empty', words: cc.text };
              if (cc.text) ok++;
            } else {
              root._wRunSay?.('Слушаю слова сцены ' + (i + 1) + ' из ' + all.length); cvHint.textContent = 'Слушаю слова сцены ' + (i + 1) + ' из ' + all.length + ': «' + (f.name || '') + '», ' + fmt(sp[0]) + '–' + fmt(b) + '…';
              try {
                const j = await transcribeWav(wavSlice(buf, sp[0], b), 'auto');
                const w = String(j.text || '').trim();
                c._segWords = { a: sp[0], b: sp[1], lang: j.lang_name || j.lang || '', heard: w ? 'word' : 'empty', words: w };
                segPut(nm, k, { text: w, lang: c._segWords.lang });
                if (w) ok++;
              } catch (e) {
                const m = String((e && e.message) || e || 'распознавание не ответило');
                c._segWords = { a: sp[0], b: sp[1], heard: 'fail', words: '', why: m };
                if (!bad) first = m;
                bad++;
              }
            }
            c._paintSegWords?.(); c._paintTags?.();
            if (root._save && !root._restoring) root._save();
          }
          root._wordsBusy = 0; root._wRunSay?.('');
          cvHint.textContent = bad ? 'Слова трека: в ' + bad + ' сценах разобрать не удалось (' + first + ').'
            : ok ? 'Слова трека легли в поля ' + ok + ' сцен.' : 'Слов в этих кусках трека не услышано.';
          noteMsg('клип: слова своего куска трека (' + fmt(todo.length ? todo[0][2][0] : 0) + '–' + fmt(last) + ') услышаны и легли в поля '
            + ok + ' сцен из ' + todo.length
            + (bad ? ', в ' + bad + ' разобрать не удалось (' + first + ') - эти сцены пойдут без слов' : '')
            + '; поля на карточках сцен правятся руками, правки не затираются');
          if (root._save && !root._restoring) root._save();
        };
        /* Участки трека и их слова - общая работа кнопки «Сцены по треку» и обычного
                   «Нового сценария»: кнопка сама режет трек на участки и слушает их, а обычный
                   сценарий после раскладки ответа зовёт root._autoWords. Возвращает
                   { segs, heard, wcnt, tOff, span } или null, если трек не прочитался. */
        const clipPlanAndHeard = async (byCuts) => {
          if (!trackFile()) { toast('Сцены считаются от трека: положите музыку в карточку «Аудио» - она одна на весь клип'); return null; }
          const d = await trackDur();
          root._scTrack = d;
          if (!d) { toast('Длину трека прочитать не вышло - положите аудио заново'); clipPaint(); return null; }
          const mn = Math.min(lim.min, lim.max), mx = Math.max(lim.min, lim.max);
          /* Выделенный кусок важнее всего трека: человек сам отметил, что его интересует. */
          const sel = root._clSel;
          const useSel = !!(sel && sel[1] - sel[0] >= mx);
          /* Время считаем от трека, а не от начала клипа: «Начать с» сдвигает, откуда клип
             берёт музыку, и границы участков человек должен узнавать на волне. Музыки после
             этого сдвига остаётся меньше, чем весит файл, - на столько и режем. */
          const st0 = Math.max(0, parseFloat(($('.lm-start', root) || {}).value) || 0);
          /* Маркеры человека важнее равных кусков: где он поставил красную линию, там сцена
             и должна начаться. Кусок длиннее 25 секунд (дальше модель в сцену не смотрит)
             делится внутри себя равными частями, но начало сцены остаётся на линии.
             Линии ставятся на общей волне «Аудио», поэтому сверяем её длину с треком:
             маркеры на вырезанном куске дали бы сцены не там, где человек их видел. */
          let cutSegs = null;
          if (byCuts) {
            /* Маркеры человека важнее равных кусков: где он поставил красную линию, там сцена
               и должна начаться. Кусок длиннее 25 секунд (дальше модель в сцену не смотрит)
               делится внутри себя равными частями, но начало сцены остаётся на линии.
               Линии ставятся на волне в ряду аудио (кнопка «Править» на чипе трека): время
               на ней то же, что у трека, поэтому сцены встанут ровно туда, где человек
               видел свою линию. */
            const pulled = syncMarks();
            const marks = (root._clMarks || []).filter(t => t >= 3 && t <= d - 3).sort((a, b) => a - b);
            if (!marks.length) {
              const raw = root._clMarksRaw || [];
              toast(raw.length
                ? 'Линии на волне есть (' + raw.map(t => secText(t)).join(', ') + '), но ни одна не годится в границы сцен: между линиями и от линии до края куска нужно не меньше 3 с. Отодвиньте хотя бы одну - или уберите лишнюю.'
                : 'Маркеров нет: откройте волну трека в ряду аудио (кнопка «Править» на чипе фона), кликните по волне - жёлтая метка, «⚑ Маркер здесь» - красная линия. Ближе 3 с к другой линии или к краю трека линию поставить нельзя.');
              return null;
            }
            if (pulled) toast('Разметка взята с волны: ' + marks.length + ' линия(и), кусков ' + (marks.length + 1) + '.');
            /* Кусок длиннее 25 с программа нарезает сама: минимум сцен по 15 с. Кусок
               15-25 с - одна сцена с флагом «25 с», а не две по 12,5 с. */
            const bounds = pieceBounds(marks, d).filter(([a, b]) => b - a >= 3);
            cutSegs = [];
            bounds.forEach(([a, b]) => {
              const ps = pieceScenes(b - a);
              for (let j = 0; j < ps.k; j++) {
                const a1 = a + (b - a) * j / ps.k, b1 = a + (b - a) * (j + 1) / ps.k;
                cutSegs.push({ sec: Math.max(3, t10(b1 - a1)), a: t10(st0 + a1), b: t10(st0 + b1), long: ps.long });
              }
            });
            const longs = cutSegs.filter(x => x.long).length;
            toast('Куски с волны разложены на сцены: ' + cutSegs.length + ' сцена(и)'
              + (longs ? ', из них ' + longs + ' длиннее 15 с - включён флаг «25 с»' : '') + '.');
          }
          let span, tOff;
          if (cutSegs) { tOff = cutSegs[0].a; span = cutSegs[cutSegs.length - 1].b - tOff; }
          else { span = useSel ? sel[1] - sel[0] : Math.max(mx, d - st0); tOff = st0 + (useSel ? sel[0] : 0); }
          root._scSpan = span;
          const n = Math.max(2, Math.min(SCENES_MAX, Math.round(span / mx)));
          /* Границы участков считает тот же fitScenes, что подгоняет ответ Сценариста под
             длину куска: сцены в сумме закрывают кусок без хвоста и без пустоты. */
          const cut = fitScenes(Array.from({ length: n }, () => ({ sec: Math.max(mn, Math.min(mx, Math.round(span / n))) })),
            Math.round(span), mn, mx, 0);
          let acc = tOff;
          const blank = { words: '', lang: '', heard: '', why: '' };
          const segs = cutSegs
            ? cutSegs.map(g => Object.assign({ sec: g.sec, a: g.a, b: g.b }, blank))
            : cut.map(s => { const g = Object.assign({ sec: s.sec, a: acc, b: acc + s.sec }, blank); acc += s.sec; return g; });
          root._scPlan = segs.length;
          clipPaint();
          root._scBusy = 1; bPlan.disabled = true; bCuts.disabled = true; root._wRunSay?.('считаю сцены по треку и слушаю их слова');
          /* Сначала слушаем слова каждого участка, и только потом зовём Сценариста: без
           услышанных слов он пишет «видеоряд под музыку» и придумывает пение там, где проигрыш. */
          let heard = { ok: 0, bad: 0, why: '' };
          if (segs.length >= 8) {
            /* Распознавание идёт по одному куску (на сервере одно живое распознавание),
               и это минуты: человек должен знать об этом до тишины, а не после. */
            toast('Слушаю слова ' + segs.length + ' участков трека - по одному куску за разом. Это '
              + Math.max(1, Math.round(segs.length * 0.7)) + '+ минут, страницу не закрывайте; в следующий раз слова возьмутся из памяти.');
          }
          try {
            heard = await clipSegWords(segs, k => {
              root._wRunSay?.('Слушаю слова участка ' + k + ' из ' + segs.length); cvHint.textContent = 'Слушаю слова участка ' + k + ' из ' + segs.length + ' (' + fmt(segs[k - 1].a) + '–' + fmt(segs[k - 1].b) + ')…';
            });
          } catch (e) {
            root._scBusy = 0; bPlan.disabled = bCuts.disabled = false; root._wRunSay?.('');
            cvHint.textContent = 'Слова участков не дослушаны: ' + ((e && e.message) || e) + '.';
            toast('Слова участков не дослушаны: ' + ((e && e.message) || e) + '. Сцены можно написать обычной кнопкой «Новый сценарий».');
            return null;
          }
          root._scSegs = segs;
          root._scForce = segs;   // ответ Сценариста обязан сесть ровно на эти участки
          /* Карточек ровно столько, сколько участков: распознанное ложится на них сразу, не
             дожидаясь ответа Сценариста. В ПОЛЕ СЦЕНЫ слова лежат всегда - их больше нечем
             разрешать; поле, правленное человеком, putSegWords не трогает. */
          if ($$('.sc', root).length === segs.length) $$('.sc', root).forEach((cc, j) => {
            const g0 = segs[j];
            putSegWords(cc, g0);
            cc._paintSegWords?.(); cc._paintTags?.();
          });
          const wcnt = segs.filter(g => g.words).length;
          /* Итог под волной - тот же, что уедет Сценаристу: услышано, проигрыш или «разобрать
             не удалось». Слов-заглушек нигде нет. */
          cvHint.textContent = !wcnt && heard.bad
            ? 'Слов разобрать не удалось ни в одном участке (' + heard.why + '): Сценарист получает «слов не выдумывай, описывай видеоряд», эти сцены - без слов.'
            : !wcnt
              ? 'Слов не услышано ни в одном участке (' + (heard.why || 'в треке нет пения') + '): участки идут проигрышами, Сценарист слов не выдумывает.'
              : heard.bad
                ? 'Слова услышаны в ' + wcnt + ' участках, в ' + heard.bad + ' разобрать не удалось (' + heard.why + ') - они пойдут без слов.'
                : 'Слова услышаны в ' + wcnt + ' участках из ' + segs.length + '.';
          return { segs: segs, heard: heard, wcnt: wcnt, tOff: tOff, span: span };
        };
        const runPlan = async (byCuts) => {
          if (root._scBusy) { toast('Сцены ещё считаются: дождитесь, Сценарист уже работает'); return; }
          const run = await clipPlanAndHeard(byCuts);
          if (!run) return;
          const segs = run.segs, heard = run.heard, wcnt = run.wcnt, tOff = run.tOff, span = run.span;
          /* Описания может и не быть: герой кнопки в том, что сцены рождаются из трека.
             Пустое окно заполняем основой от самого трека и идём дальше - человек успевает
             поправить текст, пока Сценарист читает. */
          if (srWin.sc && !srWin.sc.value.trim()) {
            /* Имя трека - без хвоста .wav/.mp3: после «Оставить выделенное» программа
               держит кусок как wav, а человек в ряду видит своё имя файла; спорить из-за
               расширения в тексте задания незачем. */
            const nm = String(((trackFile() || {}).name || 'трек')).replace(/\.[^.]+$/, '');
            const mm = fmt(tOff) + '-' + fmt(tOff + span);
            srWin.sc.value = 'Клип по треку «' + nm + '» (' + mm + '). Сцен ' + segs.length + ', каждая - свой участок трека. '
              + 'Пиши сцену в ритм музыки и по настроению музыки: СЛОВ ПЕСНИ в текст не переноси и реплик <d> про слова не пиши - слова программа берёт не от тебя, а из поля текста песни на карточке сцены; '
              + 'где участок без слов - только движение под музыку, без пения и речи. '
              + 'Героя и место бери из карточки «Изображения героя и места», если там что-то лежит; слов из чужих песен не выдумывай. '
              + 'ПЕРВАЯ ФРАЗА каждой сцены - герой её реальным тегом, например «<Picture 1> is the character of this scene (keep this face, hair and clothes exactly)», '
              + 'и зови героя этим тегом по всему тексту: без тега в тексте фото в модель не попадает как герой, и в сценах рисуются разные люди. '
              + 'ПОЛ, ВОЗРАСТ И ВНЕШНОСТЬ ГЕРОЯ НЕ НАЗЫВАЙ: их даёт фотография, а «the man» или «the woman» в тексте спорит с фото, и модель портит лицо - '
              + 'вместо «he», «she», «his», «her», «man», «woman» пиши «the character».';
            try { srWin.sc.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { }
            toast('Описания не было: в «Сценарии» лежит основа от трека - её можно поправить, а Сценарист уже пишет.');
          }
          /* Передача Сценаристу - не мгновенная: он пишет сцены по словам, и это минуты.
             Без этой строки человек видит пустоту и жмёт кнопку ещё раз. */
          const g0 = $('.field-btns button', srCard), was0 = g0 ? String(g0.textContent || '') : '';
          gen();
          setTimeout(() => toast((byCuts ? 'Сцены по маркерам: участков ' : 'Сцены по треку: участков ') + segs.length + ', слова услышаны в ' + wcnt
            + (heard.why ? ' (' + heard.why + ')' : '') + '. Сценарист пишет их по этим словам - это минуты; чем он занят, показывает кнопка «'
            + was0.trim() + '» в карточке «Сценарий».'), 700);
          const tRun = Date.now();
          const tick = setInterval(() => {
            const back = g0 && String(g0.textContent || '') === was0 && Date.now() - tRun > 2000;
            if (!g0 || back || Date.now() - tRun > 900000) {
              clearInterval(tick);
              root._scBusy = 0; bPlan.disabled = bCuts.disabled = false; root._wRunSay?.('');
              cvHint.textContent = 'Сцены от Сценариста должны лежать в карточке «Сцены»: у каждой в шапке - её участок трека. Чего-то нет - посмотрите чат Сценариста: его ответ там.';
            }
          }, 800);
        };
        bPlan.onclick = () => runPlan(0);
        bCuts.onclick = () => runPlan(1);
        /* Кнопки разметки встали в карточку «Сценарий» - ряд флага привязки переезжает под них. */
        queueMicrotask(() => { try { root._mountKeepRow && root._mountKeepRow(); } catch (e) { } });
        /* Слова своего куска трека слушаются не здесь: обычный «Новый сценарий» идёт своим
           чередом, а распознавание стартует, когда сцены разложены (root._autoWords в конце
           раскладки) - только тогда границы сцен настоящие. Кнопка «Сцены по треку» слушает
           участки сама, до запроса: её сцены рождаются из этих участков. */
        /* Трек на весь ролик лежит в ряду карточки «Аудио»; аудио сцены - в другом ряду,
           волне нужен именно ряд ролика. */
        root.addEventListener('change', e => {
          if (e.target && e.target.closest && e.target.closest('.mus-filmrow, .lm-snd')) clipPaint();
        });
        /* Карточка «Аудио» к этому моменту уже собрана: в ней пояснения, волна трека и
           строка «Трек: …». Кнопка «Сцены по треку» уехала в ряд кнопок карточки
           «Сценарий» (между «Правка сценария» и микрофоном); карточных флагов пения там
           больше нет. Галка держания голоса из «Аудио» убрана совсем,
           её ряд скрыт - мёртвого места не остаётся. */
        const stRow = $('.lm-start', root) && $('.lm-start', root).closest('div');
        /* Флаг держания общей длины и пояснение про линии ставятся под строкой «Начать с»:
           они про те же линии и про те же сцены, а не про границы длительности в ряду «Сцены». */
        const waveBlock = [info, cvHint].filter(Boolean);   // флаг привязки живёт в «Сценарии», под кнопками
        if (stRow) { stRow.after(...waveBlock); }
        else {
          const mc = $('.lm-snd', root) && $('.lm-snd', root).closest('.card');
          if (mc) mc.append(...waveBlock);
        }
        const vocRow = vocOf() && vocOf().closest('label');
        if (vocRow) vocRow.hidden = true;
        const micBtn = $('.sc-mic', srCard);
        const btnRow = srWin.scButtons || srWin.buttons;
        if (btnRow) { if (micBtn) { micBtn.before(bPlan); micBtn.before(bCuts); } else { btnRow.append(bPlan); btnRow.append(bCuts); } }
        /* Подсказка про слова трека живёт в карточке «Аудио» под волной - там, где человек
           ищет свой трек. Про карточные флаги она больше не говорит: флаг у слов один,
           на самой сцене, и он же решает, уйдут ли слова в модель. */
        const audioFlagsHint = document.createElement('div');
        audioFlagsHint.className = 'hint cl-flagshint';
        audioFlagsHint.style.cssText = 'margin:6px 0 0;font-size:12px';
        if (cvHint && cvHint.parentElement) cvHint.after(audioFlagsHint);
        else if (info && info.parentElement) info.after(audioFlagsHint);
        root._audioFlagsHint = () => {
          if (!audioFlagsHint) return;
          const all = $$('.sc', root), on = all.filter(c => wInfoOn(c)).length;
          audioFlagsHint.textContent = 'Кнопки «Сцены по треку» (режет трек равными кусками по вашим границам длительности) и «Сцены по маркерам» (начала сцен ровно по красным линиям, которые вы поставили на волне: клик по волне - жёлтая метка, «⚑ Маркер здесь» - линия на ней) - в карточке «Сценарий», в ряду кнопок. '
            + 'Слова своего куска трека программа слушает сама и всегда кладёт их в поле «Слова, которые поёт герой в этой сцене» на карточке сцены: поле видно всегда, его можно править руками. '
            + 'Что герой делает с этими словами, решает флаг самой сцены «Слова <Audio 1> этой сцены, только для информации»: '
            + 'включён - слова в модель не уходят, сцена поёт под аудио 1, голос трека на это время прижимается; '
            + 'выключен - слова уходят в модель репликой, и прижатие для этой сцены не ставится. '
            + (all.length ? 'Сейчас флаг включён на ' + on + ' сценах из ' + all.length + '. ' : '')
            + (aud1Live() ? '' : 'Аудио 1 сейчас в запрос не едет (файла нет или фон выключен кнопкой выше): петь не под что, прижимать нечего. ')
            + 'Прижатие голоса на одну сцену работает в режиме «По частям»; в «Весь ролик» прижатие одно на весь ролик - там его решают флаги сцен.';
        };
        root._audioFlagsHint();
      }
      /* Ряд тегов собирается заново: он всегда повторяет то, что стоит в студии сейчас. */
      root._paintSrTags = () => {
        const row = srWin.tokens;
        if (!row) return;
        row.innerHTML = '';
        const put = (b, note) => {
          const c = document.createElement('button');
          c.type = 'button';
          c.className = 'token' + (b.classList.contains('tok-aud') ? ' tok-aud' : b.classList.contains('tok-vid') ? ' tok-vid' : '') + (b.classList.contains('tok-on') ? ' tok-on' : '');
          c.textContent = b.textContent;
          c.disabled = !!b.disabled;
          c.title = (b.title || '') + (note ? ' · ' + note : '') + (b.disabled ? '' : ' - нажмите, чтобы вставить в текст сценария');
          /* Вставляем ровно тег из data-ins, а не надпись плашки: на плашке могут
             быть пометки («уже в тексте»), и раньше они вставлялись прямо в сценарий. */
          const tag = b.dataset && b.dataset.ins ? b.dataset.ins : b.textContent;
          if (!b.disabled) c.onclick = () => srInsert(tag);
          row.append(c);
        };
        $$('.rm-tokens button', root).forEach(b => { if (!b.hidden) put(b, 'студия'); });
        /* Общие места - один раз в начале ряда: <Audio 2> не принадлежит сцене,
           а повторённый под каждой сценой он выглядел как своё аудио сцены. */
        const shared = new Map(), per = [];
        $$('.sc', root).forEach((card, i) => {
          const list = $$('.sc-tokens button', card).filter(b => !b.hidden).filter(b => {
            const m = /<\s*(?:Picture|Audio)\s*(\d+)\s*>/i.exec((b.dataset && b.dataset.ins) || b.textContent || '');
            if (m && +m[1] < 10) { if (!shared.has(m[1])) shared.set(m[1], b); return false; }
            return true;
          });
          if (list.length) per.push([i, list]);
        });
        shared.forEach(b => put(b, 'общее место'));
        per.forEach(([i, list]) => {
          const cap = document.createElement('small');
          cap.className = 'sg-cap'; cap.textContent = 'Сцена ' + (i + 1);
          row.append(cap);
          list.forEach(b => put(b, 'сцена ' + (i + 1)));
        });
        row.hidden = !row.querySelector('button');
        /* Заодно следим за «Отменить» и «Вернуть»: окно «Сценарий» перестраивается
           при загрузке ленты, и кнопки должны стоять в ряду с «Очистить текст»,
           прямо перед ней. Этот рядок перерисовывается после любой перестройки;
           при самой первой отрисовке кнопок ещё нет - try бережёт от этого. */
        try {
          const u0 = $('.sc-undo', root), r0 = $('.sc-redo', root);
          const clr0 = $$('.field-btns button', root).find(x => x.textContent.trim() === 'Очистить текст');
          if (u0 && r0 && clr0 && clr0.parentElement !== u0.parentElement) {
            clr0.parentElement.insertBefore(u0, clr0); clr0.parentElement.insertBefore(r0, clr0);
          }
        } catch (e) { }
      };
      root._paintSrTags();
      /* Вся длинная инструкция карточки «Аудио» - под кат. Её читают один раз, а три экрана
         серого текста занимают место там, где человек кладёт трек и смотрит сцены. */
      const INSTR = /^(Фон \(тег|Кнопка «Фон вкл»|Аудио есть:|Кнопки «Сцены по треку»|Кнопка «Сцены по маркерам»|Сцены по треку)/;
      root._foldInstr = () => {
        if (!musCard) return;
        const hs = $$('small.hint, .hint', musCard).filter(h => INSTR.test((h.textContent || '').trim()) && !h.closest('details'));
        if (!hs.length) return;
        let det = $('.instr-fold', musCard);
        if (!det) {
          det = document.createElement('details'); det.className = 'instr-fold';
          const sm = document.createElement('summary'); sm.textContent = 'инструкция';
          det.append(sm); musCard.append(det);
        }
        hs.forEach(h => { if (h.parentElement !== det) det.append(h); });
      };
      queueMicrotask(() => { try { root._foldInstr(); } catch (e) { } });
      setTimeout(() => { try { root._foldInstr(); } catch (e) { } }, 500);
      if (!$('.mus-film', musCard)) {   // three files for the whole film, on the same terms as a scene's
        const fw = document.createElement('div');
        fw.className = 'mus-film';
        fw.style.cssText = 'margin:0 0 10px';
        fw.innerHTML = '<div class="sub-l"><span>Аудио на весь ролик</span></div>' +
          '<div class="mus-filmrow"></div>' +
          '<div class="mus-extra"></div>' +
          '<small class="hint" style="display:block;margin-top:6px"><b>Фон</b> (тег &lt;Audio 1&gt;): модель перекладывает его в видео,' +
          ' правило 15 секунд на него не действует; все флаги под ним - «Музыку в ролике оставить», уровень музыки, «Пустой фон по кругу» - про этот фон.' +
          ' <b>Образцы</b> (теги &lt;Audio 2&gt; и &lt;Audio 3&gt;): голос, ритм, атмосфера, которые можно сослать в тексте любой сцены,' +
          ' их кладут кнопкой под флагами. Обрезать и глушить лесенкой можно каждый - прибор открывается под тем рядом, к которому относится аудио.' +
          ' Всё аудио разом унесёт сценаристу кнопка «🤖 Всё к сценаристу» в заголовке карточки «Сцены».</small>';
        $('.card-h', musCard).insertAdjacentElement('afterend', fw);
        /* Плашка с именем трека - в шапку карточки: видна и когда карточка свёрнута
           (гаснет она только в раскрытом виде, чтобы не дублировать строку файла). */
        musFold = document.createElement('span');
        musFold.className = 'mus-fold'; musFold.hidden = true;
        $('.card-h', musCard).append(musFold);
        queueMicrotask(musFoldSync);
        // the old tile stays in the tree - the calculation reads its field - but it is not shown:
        // the row above is what the person sees and uses
        const media = $('.rm-media', musCard);
        if (media) { const cp = $('.sub-l', media), hn = $('.media-hint', media); if (cp) cp.hidden = true; if (hn) hn.hidden = true; }
        const audsRow = $('.rm-auds', root); if (audsRow) audsRow.hidden = true;
        /* Чипы образцов живут под своей кнопкой, а не в одной строке с фоном. */
        const srow = document.createElement('div');
        srow.className = 'mus-samplerow';
        srow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:6px';
        $('.mus-extra', fw).after(srow);
        const frow = new AudioRow({
          mount: $('.mus-filmrow', fw), base: 1, limit: 0, noAdd: true, secondMount: srow,
          whereLabel: j => (j === 0 ? 'фон всего ролика' : 'образец ролика номер ' + j) + ', аудио ' + (j + 1) + ', тег <Audio ' + (1 + j) + '>',
          onChange: j => { syncFilm(j); if (root._save) root._save(); $$('.sc', root).forEach(cc => { try { cc._paintRefs && cc._paintRefs(); } catch (e) { } });
            try { root._paintFaudWords && root._paintFaudWords(); } catch (e) { } },
          /* Слова слушает только «Сохранить» в приборе: движение меток само по себе
             ничего не распознаёт - иначе несколько процессов распознавания
             встают параллельно и вешают компьютер. */
          onHeard: j => (j > 0 && root._faudHeard) ? root._faudHeard(j) : null,
          trimAfter: srow,   // прибор образца открывается под рядом образцов, а не под фоном
          onTrim: () => { try { root._paintFaudWords(); } catch (e) { } },
        });
        root._faudRow = frow;
        /* Две кнопки вместо одной: фон и образец - разные места. Блок флагов относится
           к фону, поэтому кнопка образца стоит под флагами, а не рядом с фоном. */
        const bBg = document.createElement('button');
        bBg.type = 'button'; bBg.className = 'btn mini mus-add-bg';
        bBg.textContent = '🎵 Фон ролика (Audio 1)';
        bBg.style.margin = '0 0 6px';
        bBg.title = 'Звук всего ролика: модель перекладывает его в видео, правило 15 секунд на него не действует. Все флаги ниже - «Музыку в ролике оставить», уровень музыки, «Пустой фон по кругу» - про этот фон. Фон не нужен - не кладите его, а положите образец кнопкой под флагами';
        const bSmp = document.createElement('button');
        bSmp.type = 'button'; bSmp.className = 'btn mini mus-add-smp';
        bSmp.textContent = '🎧 Образец: голос, ритм (Audio 2, Audio 3)';
        bSmp.style.margin = '8px 0 0';
        bSmp.title = 'Образец - на него ссылаются тегом в тексте сцены; флаги про фон его не касаются. До двух образцов. Обрезка и слова - в приборе, он открывается под рядом образцов, как у сцен';
        $('.sub-l', fw).after(bBg);
        $('.mus-extra', fw).after(bSmp);   // сразу под флагами, а чипы образцов - под кнопкой
        bSmp.after(srow);
        bBg.onclick = () => frow.pickSlot(0);
        bSmp.onclick = () => frow.pickSlot(1);
        /* Слова общих образцов (<Audio 2>, <Audio 3>): по тому же принципу, что и у
           сцен - окно слов внутри прибора, который открывается под рядом образцов.
           Отдельного окна слов в карточке больше нет: текст песни человек пишет
           и в тексте сцены. */
        root._faudWords = root._faudWords || ['', '', ''];
        const escW = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
        root._paintFaudWords = () => {
          const tr = frow._tr, host = tr ? tr.q('.at-words') : null;
          if (!host) return;
          const slot = tr._slot;
          if (slot < 1 || !frow.files[slot] || frow.trim.hidden) { host.hidden = true; host.innerHTML = ''; host.dataset.fslot = ''; return; }
          host.hidden = false;
          if (host.dataset.fslot !== String(slot)) {
            host.dataset.fslot = String(slot);
            host.innerHTML = '<textarea data-fw="' + slot + '" rows="2" placeholder="Что поёт этот образец - сценарист возьмёт текст отсюда; можно поправить руками">' + escW(root._faudWords[slot] || '') + '</textarea>'
              + '<div class="sc-wordbtns"><button class="btn mini" type="button" data-again="ru">переслушать по-русски</button>'
              + '<button class="btn mini" type="button" data-again="en">переслушать по-английски</button>'
              + '<button class="btn mini" type="button" data-again="clear">стереть слова</button></div>';
            const ta0 = $('textarea', host);
            ta0.oninput = () => { root._faudWords[+ta0.dataset.fw] = ta0.value; if (root._save) root._save(); };
            $$('button[data-again]', host).forEach(b => {
              b.onclick = () => {
                const j = +host.dataset.fslot;
                if (b.dataset.again === 'clear') { root._faudWords[j] = ''; const t2 = $('textarea', host); if (t2) t2.value = ''; if (root._save) root._save(); toast('Слова стёрты: сценарист будет петь на свой слух'); return; }
                root._faudHeard(j, b.dataset.again);
              };
            });
          }
          const ta = $('textarea', host), now = root._faudWords[slot] || '';
          if (ta && document.activeElement !== ta && ta.value !== now) ta.value = now;
        };
        root._faudHeard = async (j, lang) => {
          const f = frow.files[j];
          if (!f) return;
          if (!AG.status || !AG.status.speech_ready) { try { await agStatus(); } catch (e) { } }
          if (!AG.status || !AG.status.speech_ready) { toast('Распознавание речи не готово: раздел «Сценарист», строчка «Модель сценариста»'); return; }
          const host = frow._tr ? frow._tr.q('.at-words') : null;
          const bs = host ? $$('button[data-again]', host).filter(b => b.dataset.again !== 'clear') : [];
          bs.forEach(b => { b.disabled = true; b.textContent = 'слушаю…'; });
          try {
            const j2 = await transcribeWav(f, lang || 'auto');
            const words = String(j2.text || '').trim();
            if (!words) { toast('Образец не разобрался: слов не слышно'); return; }
            root._faudWords[j] = words;
            root._paintFaudWords();
            toast('Слова образца <Audio ' + (1 + j) + '> услышаны: ' + words.slice(0, 60));
          } catch (e) { toast('Не вышло распознать образец: ' + (e && e.message ? e.message : e)); }
          finally { bs.forEach(b => { b.disabled = false; b.textContent = b.dataset.again === 'ru' ? 'переслушать по-русски' : 'переслушать по-английски'; }); }
        };
        root._paintFaudWords();
        // the calculation still reads the old field: the first file of the row is written into it,
        // so every flag above the row (start, voice, music, loop) keeps working off the same file
        const slotInp = () => { const s = $('.rm-auds .slot', root); return s && $('input', s); };
        root._fauds = [null, frow.files[1], frow.files[2]];
        const keepMirror = () => {
          root._fauds = [null, frow.files[1], frow.files[2]];
          const i2 = slotInp(), f = frow.files[0];
          if (!i2 || frow._mirrored === (f && f.name + f.size)) return;
          frow._mirrored = f ? f.name + f.size : null;
          try {
            if (f) { const dt = new DataTransfer(); dt.items.add(f); i2.files = dt.files; }
            else i2.files = new DataTransfer().files;
            i2.dispatchEvent(new Event('change', { bubbles: true }));
          } catch (e) { }
          // зеркало погасло только что: имя фона в шапке карточки читает трек оттуда,
          // поэтому перерисовывать шапку надо после зеркала, а не до него
          try { musFoldSync(); } catch (e) { }
          root._audCheck?.();
        };
        const chipRow = () => $('.rm-tokens', root);
        const syncFilm = () => {
          const f = frow.files[0];
          try { musFoldSync(); } catch (e) { }   // трек сменился - имя в шапке карточки тоже
          const s = $('.rm-auds .slot', root);
          const want = f ? 'own' : 'none';
          if (root._snd !== want) { try { setSnd(want); } catch (e) { } }
          const row = chipRow();
          if (row) {
            let ch = row.querySelector('.tok-aud');
            if (f && !ch) {
              ch = document.createElement('button'); ch.type = 'button'; ch.className = 'token tok-aud'; ch.dataset.audio = '1';
              ch.innerHTML = '&lt;Audio 1&gt;';
              ch.title = '<Audio 1> - звук ролика: модель возьмёт его как фоновый звук сцены';
              row.append(ch);
            } else if (!f && ch) ch.remove();
          }
          // the counters belong to a block built later than this one, so the refresh waits a step
          queueMicrotask(() => { try { recount(); } catch (e) { } });
          const lp = $('.at-loop', mus);
          if (lp) lp.hidden = !f;
          keepMirror();
          root._audCheck?.();   // фон ролика убрали - <Audio 1> не должен остаться в текстах сцен
        };
        const extra = $('.mus-extra', fw);
        const lp = document.createElement('label');
        lp.className = 'at-loop';
        lp.hidden = true;
        lp.style.cssText = 'display:flex;gap:8px;align-items:flex-start;font-size:12.5px;color:var(--muted);cursor:pointer;margin:8px 0 0';
        lp.innerHTML = '<input type="checkbox" class="lm-loop"><span>Пустой фон по кругу - если ваш трек короче ролика, остаток заполняется им же, без тишины</span>';
        const ab = document.createElement('button');
        ab.type = 'button'; ab.className = 'btn mini at-all agall-h';
        ab.textContent = '🎧 Всё к сценаристу';
        ab.title = 'Сложить в чат сценариста всё аудио - фон ролика, его образцы и аудио всех сцен; он допишет к тому, что уже есть, и ничего не очистит';
        // the button belongs to the card's heading, not to its body: the audio card is folded most
        // of the time, and a control hidden inside a fold is a control nobody finds
        const head = $('.card-h', musCard);
        (head || extra).append(ab);
        // the button wakes only when there is audio to take: the film's background, its samples or a
        // scene's own track - and sleeps again when the last of them is removed
        ab._agCount = () => ((root._filmFiles ? root._filmFiles() : [])[0] ? 1 : 0)
          + (root._fauds || []).filter((f, j) => f && j > 0).length
          + $$('.sc', root).reduce((z, cc) => z + ((cc._auds || []).filter(Boolean).length), 0);
        extra.append(lp);
        /* «Начать с» - про фон: ряд уезжает из карточки «Звук» в блок Audio 1,
           сразу под строку файла фона, к своим флагам. В Большого музыкального клипа за рядом
           стоят инфо о треке и пояснение про линии - едут вместе с ним. */
        const stIn = $('.lm-start', root), stRow = stIn && stIn.closest('div');
        if (stRow) {
          const wave = $$('.cl-info, .cl-wave-hint', root);
          $('.mus-filmrow', root).after(stRow);
          if (wave.length) stRow.after(...wave);
        }
        const voc = $('.lm-vocals', root), vocRow = voc && voc.closest('label');
        /* В Клипе карточного флага пения нет, и её ряд скрыт - в ряд фона его не тянем:
           пусть лежит невидимым зеркалом держания вокала там, где его собрала разметка.
           В Киностудии и «Экшн фильме» флаг уехал в карточку «Сценарий» под ряд кнопок -
           обратно в ряд фона его тоже не тянем. */
        if (vocRow && !cfg.clipScenes && !vocRow.closest('.sr-flags')) extra.append(vocRow);   // «музыка в готовом ролике целиком» - флаг остаётся на виду
        const bedRow = $('.lm-bed', root);
        if (bedRow) extra.append(bedRow);   // ползунок уровня музыки и выравнивание - рядом с остальными флагами фона
        if (bedRow && cfg.clipScenes) {
          /* Клип - музыкальное видео: сервер ведёт трек своей громкостью всегда, поэтому
             ползунок тут ничего не глушит. Молча показывать рабочую ручку, которая ничего не
             меняет, нельзя: гасим её и говорим правду прямо в подсказке. */
          const bdb = $('.lm-beddb', root);
          if (bdb) {
            bdb.disabled = true;
            const lab = bdb.closest('label');
            if (lab) lab.title = 'В Большом клипе звуком ролика всегда играет ваш трек - и в поющей сцене, и в проигрыше: сочинённый моделью звук в фильм не кладётся, он только двигает губами. Ползунок тут ни при; он работает в Киностудии и «Экшн фильме», где музыка играет под речью.';
          }
          const bh = bedRow.querySelector('.hint');
          if (bh) bh.textContent = 'В Большом клипе в фильме играет ваш трек - целиком, своей громкостью, и в поющей сцене, и в проигрыше: уровень не скачет от сцены к сцене. «Выровнять громкость трека» приводит файл к общей громкости и здесь.';
        }
        lp.querySelector('input').checked = root._loop !== false;
        lp.onchange = e => { root._loop = e.target.checked; if (root._save) root._save(); };
        Object.defineProperty(root, '_trim', { get: () => frow._tr, configurable: true });
        root._faudsSync = syncFilm;
        root._filmFiles = () => { const a = frow.files.slice(); if (a[0]) return a;
          /* фон мог остаться в общем тайле <Audio 1>: память браузера раскладывается позже
             сборки ряда, и ряд к этому моменту уже отказался ждать. Трек при этом на экране
             есть - значит читать надо отсюда, иначе клип скажет «трека нет» наяву. */
          const s = $('.rm-auds .slot', root); return s && s._file ? [s._file] : []; };
        const s0 = $('.rm-auds .slot', root);   // a restored project may already carry the film's sound
        if (s0 && s0._file) { frow.set(0, s0._file); } else { syncFilm(); }
        /* Фон, вернувшийся в старый тайл без ведома ряда (память браузера раскладывается
           позже сборки карточки), переезжает в ряд, как только появляется. */
        let adoptN = 0;
        const adoptT = setInterval(() => {
          const s = $('.rm-auds .slot', root);
          if (frow.files[0] || ++adoptN > 600) { clearInterval(adoptT); return; }
          if (s && s._file) { clearInterval(adoptT); frow.set(0, s._file); try { root.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) { } }
        }, 500);
      }
      if (!$('.mus-cap', musCard)) {   // how many pieces of audio this place allows, said once and in words
        const cap = document.createElement('div'); cap.className = 'hint mus-cap';
        cap.style.margin = '0 0 8px';
        cap.innerHTML = '<b>Общие аудио</b> - до трёх на весь ролик (теги &lt;Audio 1&gt;, &lt;Audio 2&gt;, &lt;Audio 3&gt;). Аудио отдельной сцены - <b>до трёх</b> на сцену,' +
          ' их номера идут десятками. На фон правило 15 секунд не действует: трек может быть длиннее сцены,' +
          ' а если он короче ролика - включите «пустой фон по кругу».';
        $('.card-h', musCard).insertAdjacentElement('afterend', cap);
      }
      // in the action studio there is no music at all, so the audio card must not stand empty
      // the audio card is always there now: a file in it means "play this", an empty one means
      // "let the model invent the sound", so nothing about the card itself has to be hidden
      const syncMus = () => { musCard.hidden = false; };   // the action studio has a soundtrack of its own now
      new MutationObserver(syncMus).observe($('.lm-own', root), { attributes: true, attributeFilter: ['hidden'] }); syncMus();
      /* У клипа герой - трек: ряд «Начать с», волна, «Сцены по треку» и строка «Трек: …»
         стоят в теле карточки «Аудио». Раньше эту карточку в клипе держали раскрытой
         силой (MutationObserver снимал с неё свёртку), иначе кнопки были видны только
         после щелчка. Теперь карточка складывается на общих правах: имя трека видно в её
         шапке, а кнопка «Сцены по треку», чтение длины и распознавание слов читают файл
         из ряда, а не с экрана, - свёрнутая карточка им не мешает. */
      $('h3', scCard).innerHTML = '<span class="n">4</span>Сцены';
      // under the open scene: the big buttons, the tags; the rest is folded
      const sceneBox = $('.lm-scenes', root), chain = $('.lm-chain', root), fin = $('.lm-final', root), src = $('.lm-src', root), foot = $('.ta-foot', scCard);
      // the prompt of the open scene comes first, then the ribbon of fragments, then the player
      const player = $('.tl-player', scCard), allRow = player.nextElementSibling, tlEl = $('.tl', scCard), tlHint = tlEl.nextElementSibling;
      $('.card-h', scCard).after(sceneBox, tlEl, tlHint, player, allRow);
      allRow.after(chain, fin, src, foot);
      // the note about the continued video belongs to the choice of where it comes from
      const bRow = $('.lm-base', root)?.closest('.row'), srcN = $('.lm-src', root);
      if (bRow && srcN) { srcN.classList.remove('note'); srcN.classList.add('hint'); srcN.style.cssText = 'margin:8px 0 0;font-size:12.5px;display:block'; bRow.append(srcN); }
       /* У клипа своего видео нет: ряд «Новые сцены / Продолжить видео» гасит общий выключатель
          cfg.baseVideo (он же вешает .no-base на строку), а здесь добираем то, что осталось. */
       if (cfg.clipScenes) { const bh = $('.lm-base-hint', root), srcN2 = $('.lm-src', root); if (bh) bh.hidden = true; if (srcN2) srcN2.hidden = true; }
      /* Правая панель студий сцен - постоянная, сверху вниз один порядок для обоих режимов:
         строка выбранного режима («Черновик · по частям»), главная кнопка пуска («Сделать
         все сцены» в «по частях», «Сгенерировать видеоролик» в «весь ролик»), «Сделать
         сцену N», «Остановить генерацию» - она стоит всегда, не исчезает, а без работы
         просто не активна и серая, - и «Отправить в монтаж». Кнопки, которой нет в этом
         режиме, слот той же высоты (visibility), а строка режима не переносится: поэтому
         при смене режима верхние блоки не ездят. Под блоком запуска - остальное: плашка
         «Сделать всё в хорошем качестве», прогресс, «Прошло…», «Всё идёт…». */
      const bar = $('.rm-preview', root);
      if (bar) {
        const memo = document.createElement('div');
        memo.className = 'hint lm-memo';
        const plate = document.createElement('div');
        plate.className = 'lm-plate';
        const chainB = $('.lm-chain', root), joinB = $('.tl-join', root), watchB = $('.tl-all', root);
        if (watchB) {
          watchB.textContent = 'Отправить в монтаж';
          watchB.title = 'Все готовые сцены лягут в ленту «Монтажа», и вы сразу перейдёте туда: клейте, когда будет нужно';
          watchB.onclick = () => {
            const ids = $$('.sc', root).map(c => (c._dn[root._q] || {}).id).filter(id => id && byId(id) && !byId(id).missing);
            if (!ids.length) { toast('Пока нет готовых сцен'); return; }
            /* Отправка и переход - одним шагом: «Монтаж» открывает общий переход приложения
               (goTo), тем же способом, что и другие кнопки «перейти». Не отправилось -
               остаёмся на месте и называем причину, а не уводим человека на пустую страницу. */
            try {
              if (typeof window.montageLoad !== 'function') throw new Error('страница «Монтаж» ещё не готова');
              window.montageLoad(ids);
            } catch (e) { toast('В монтаж не отправлено: ' + ((e && e.message) || e)); return; }
            goTo('montage');
            const arrived = (document.querySelector('.view.active') || {}).id === 'view-montage';
            toast(arrived ? 'Готовые сцены лежат в «Монтаже»: нажмите «Сохранить»'
              : 'Сцены лежат в «Монтаже»: откройте его и склейте, когда будет нужно');
          };
        }
        // the combined "make all scenes AND send to Montage" button is gone: it only sent what was
        // already made, so it answered "there are no finished scenes" and duplicated two honest buttons
        if (joinB) joinB.hidden = true;
        const runbox = $('.runbox', bar), goB = $('.go', bar), stopB = $('.stop', bar), finB = $('.lm-final', root);
        [chainB, finB, goB, watchB].forEach(b => { if (b && !b.classList.contains('pri')) b.classList.add('btn', 'pri'); });
        const place = (host, list) => { if (host) list.filter(Boolean).forEach(b => host.appendChild(b)); };
        const slot = (b, on) => { if (!b) return; b.style.visibility = on ? '' : 'hidden'; b.disabled = !on; };
        /* «Сделать всё в хорошем качестве» пришла из разметки схлопнутой (hidden): на display
           none её слот высоты не держит. Снимаем hidden здесь, дальше ею правит только
           refreshStates - через visibility, как остальными слотами. */
        if (finB) { finB.hidden = false; finB.style.visibility = 'hidden'; finB.disabled = true; }
        root._memo = () => {
          const parts = root._mode !== 'all';
          const q = root._q === 'draft' ? 'Черновик' : 'Хорошее качество';
          memo.textContent = parts ? `${q} · по частям` : `${q} · весь ролик одним файлом`;
          /* первый слот - главная кнопка режима, второй - кнопка одной сцены: в «весь
             ролик» кнопки «все сцены» нет, и на её месте остаётся пусто той же высоты */
          place(runbox, (parts ? [chainB, goB] : [goB, chainB]).concat([stopB, watchB]));
          place(plate, [finB]);
          slot(chainB, parts);
          slot(goB, true);
        };
        runbox.before(memo);   // строка выбранного режима - самая верхняя, над блоком запуска
        runbox.after(plate);   // плашка и остальное - под блоком запуска
        root._memo();
      }
      // the order of the section, the same as everywhere else: media, text, settings
      col.prepend(refsCard);
      refsCard.after(musCard); musCard.after(srCard, scCard);   // картинки, аудио, сценарий, сцены   // pictures, audio, scenes - audio used to fall under the scenes
      col.append(top);
      if (root._baseHost) col.prepend(root._baseHost);   // the switch, the file and the button, above card one
      /* undo: what was cleared or deleted can be brought back (button «Отменить действие» or Ctrl+Z) */
      root._undo = []; root._redo = [];
      const refsFiles = () => $$('.ref', imgsEl).map(r => r._file || null);
      const snapStep = () => ({ run: root._run, sel: root._sel, refs: refsFiles(), scenes: $$('.sc', root).map(c => ({ prompt: $('textarea', c).value, sec: +$('input[type=range]', c).value, fresh: !!$('.sc-fresh', c)?.checked, tags: [...(c._tags || [])], base: c._baseFixed || 0, files: [...c._files], dn: { ...c._dn }, old: c._old, tests: [...c._tests], var: c._var || 0 })) });
      root._pushUndo = () => {
        root._undo.push(snapStep());
        if (root._undo.length > 15) root._undo.shift();
        root._redo.length = 0;   // новое действие закрывает дорогу вперёд
        paintStep();
      };
      const restore = async u => {
        $$('.sc', root).forEach(c => c.remove()); root._run = u.run;
        u.scenes.forEach(x => { addScene(x.prompt, x.sec, x.fresh, x.base || 0); const c = $$('.sc', root).pop(); c._files = x.files; c._paint(); c._dn = x.dn; c._old = x.old; c._tests = x.tests; c._paintTests(); c._var = x.var; c._tags = new Set(x.tags || []); c._paintTags?.(); });
        const names = a => JSON.stringify(a.map(f => f && f.name));
        if (names(refsFiles()) !== names(u.refs)) { $$('.ref .x', imgsEl).forEach(x => x.click()); for (let i = 0; i < u.refs.length; i++) if (u.refs[i]) await putInto($$('.ref input', imgsEl)[i], u.refs[i]); }
        root._sel = u.sel; renumber(); sceneReconcile(root); recount(); refreshStates(); paintStep();
      };
      root._doUndo = async () => { const u = root._undo.pop(); if (!u) return; root._redo.push(snapStep()); await restore(u); toast('Действие отменено'); };
      root._doRedo = async () => { const u = root._redo.pop(); if (!u) return; root._undo.push(snapStep()); await restore(u); toast('Действие возвращено'); };
      /* «Отменить» и «Вернуть» стоят в шапке карточки «Сцены»: без кнопок про Ctrl+Z
         люди не догадываются, а откатывать надо и то, что натворил Сценарист. */
      const bUndo = document.createElement('button'), bRedo = document.createElement('button');
      bUndo.type = bRedo.type = 'button'; bUndo.className = 'btn mini sc-undo'; bRedo.className = 'btn mini sc-redo';
      bUndo.textContent = 'Отменить'; bRedo.textContent = 'Вернуть';
      bUndo.title = 'Вернуть ленту сцен к тому, что было до последнего изменения (Ctrl+Z): тексты сцен, их длина, свои фото и песни';
      bRedo.title = 'Вернуть то, что вы только что отменили (Ctrl+Shift+Z)';
      bUndo.onclick = () => root._doUndo(); bRedo.onclick = () => root._doRedo();
      const paintStep = () => { bUndo.disabled = !root._undo.length; bRedo.disabled = !root._redo.length; };
      { const clr0 = $$('.field-btns button', srCard).find(x => x.textContent.trim() === 'Очистить текст');
        const hb = clr0 ? clr0.parentElement : ((srWin && (srWin.buttons || $('.field-btns', srCard))) || null);
        if (hb) { hb.insertBefore(bUndo, clr0 || null); hb.insertBefore(bRedo, clr0 || null); } else (scCard.querySelector('.card-h') || scCard).append(bUndo, bRedo); }
      /* «Дописать пустые сцены» стоит в шапке карточки «Сцены» во всех студиях,
         включая Большой музыкальный клип: ленту чинят по одной сцене, а Сценарист умеет вернуть
         весь список сразу. */
      root._askFillEmpty = () => {
        const all = $$('.sc', root);
        const empty = all.filter(c => !(((c._win && c._win.ta) || {}).value || '').trim());
        const g = $('.field-btns button', $('.rm-scenarist', root));
        if (!all.length) { toast('Сцен пока нет: попросите Сценариста разложить сюжет или добавьте сцену'); return; }
        if (!empty.length) { toast('Пустых сцен нет - Сценарист писал по всем'); return; }
        if (!g) { toast('Окно Сценариста не найдено - обратитесь к карточке «Сценарий»'); return; }
        root._fillKeep = all.map(c => ((c._win && c._win.ta) || {}).value || '');
        root._fillOnly = empty.length;
        const n = empty.length, word = (n % 10 === 1 && n % 100 !== 11) ? 'сцену' : ([2, 3, 4].includes(n % 10) && !([12, 13, 14].includes(n % 100))) ? 'сцены' : 'сцен';
        toast('Сценарист дописывает ' + n + ' ' + word + ': тексты встанут в пустые карточки, лента и тайминги не перестроятся');
        g.click();
      };
      {
        const bFill = document.createElement('button');
        bFill.type = 'button'; bFill.className = 'btn mini sc-fill';
        bFill.textContent = 'Дописать пустые сцены';
        bFill.title = 'Сценарист пишет кадры только сценам без текста. Уже написанные он оставляет как есть.';
        bFill.onclick = () => root._askFillEmpty();
        (scCard.querySelector('.card-h') || scCard).append(bFill);
      }
      paintStep();
      document.addEventListener('keydown', e => {
        if (!(e.ctrlKey || e.metaKey) || !root.classList.contains('active')) return;
        if (e.target && e.target.closest && e.target.closest('textarea, input')) return;
        if (String(e.key).toLowerCase() !== 'z') return;
        const back = !e.shiftKey;
        if ((back ? root._undo : root._redo).length) { e.preventDefault(); (back ? root._doUndo : root._doRedo)(); }
      });
      /* One scene, then all of them: the button that empties a single scene stands first, right
         under the ribbon, in the same quiet style, so the two are read as one pair - and both ask. */
      const clrOne = document.createElement('button'); clrOne.type = 'button'; clrOne.className = 'btn mini lm-clearone';
      clrOne.textContent = 'Очистить сцену';
      clrOne.title = 'Стирает текст, фото, песни и отметку о готовом клипе только выбранной сцены';
      clrOne.onclick = () => {
        const cards = $$('.sc', root), i = Math.max(0, Math.min(cards.length - 1, root._sel || 0)), c = cards[i];
        if (!c) { toast('Сцена не выбрана'); return; }
        confirmBox('Очистить сцену ' + (i + 1) + '?',
          'Её текст, собственные фото, песни и отметка о готовом клипе будут стёрты. Общие изображения героя и места, а также клипы других сцен не трогаются; «Шаг назад» вернёт сцену целиком.',
          'Очистить сцену', () => {
            root._pushUndo?.();
            const ta = $('textarea', c); if (ta) { ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); }
            c._files = []; (c._auds || []).forEach((x, j) => { c._auds[j] = null; });
            c._dn = { draft: null, final: null }; c._old = null; c._tests = []; c._var = 0;
            const sf = $('.sc-fresh', c); if (sf) sf.checked = false;
            c._paint?.(); c._paintAuds?.(); c._paintTests?.();
            refreshStates(); recount(); renderTL(); showClip();
            if (root._save && !root._restoring) root._save();
            toast('Сцена ' + (i + 1) + ' очищена · «Шаг назад» вернёт её');
          });
      };
      const clrSc = document.createElement('button'); clrSc.type = 'button'; clrSc.className = 'btn mini lm-clearscenes';
      clrSc.textContent = 'Очистить все сцены';
      clrSc.title = 'Стирает тексты всех сцен, их собственные фото и их готовые клипы на экране. Общие изображения героя и места остаются на месте; клипы, уже сохранённые в Библиотеку, не удаляются';
      clrSc.onclick = () => confirmBox('Очистить все сцены?',
        'Тексты всех сцен, их собственные фото и их готовые видео будут убраны, останется одна пустая сцена. Общие изображения и звук не трогаются; ролики, уже сохранённые в Библиотеку, останутся в ней.', 'Очистить', () => {
          root._pushUndo?.();
          root._chainPart = null; root._chainEnd = null; root._pending = null;   // цепочка не должна догнать уже очищенную ленту
          $$('.sc', root).forEach(x => x.remove());
          root._run = Math.random().toString(36).slice(2, 12); root._sel = 0;
          addScene('', 10); recount(); refreshStates(); renderTL(); showClip();
          const pv = $('.rm-preview', root); if (pv && pv._reset) pv._reset();   // и предпросмотр сцены пустеет
          toast('Сцены очищены: тексты, фото и видео убраны, осталась одна пустая; ролики в Библиотеке целы');
        });
      /* Общий ряд картинок студий сцен больше не стоит отдельной строкой под сценами:
         он остаётся донором тегов, а видит человек один ряд - в окне «Сценарий», куда
         его копает рядок окна (там же теги каждой сцены). Две одинаковые строки в
         интерфейсе - только путаница. */
      { const donorRow = $('.rm-tokens', root) ? $('.rm-tokens', root).closest('.ta-foot') : null;
        if (donorRow) donorRow.hidden = true; }
      /* Готовое видео сцены и ленты: крутить его по кругу или остановиться на последнем кадре.
         Флаг стоит в том же ряду, что кнопки очистки, справа от них, и помнится по разделу,
         как соседние флаги. По умолчанию - цикл, чтобы привычное поведение не менялось.
         Ряд - общий flex-контейнер (.lm-clearrow): у флага есть свой зазор слева, а центры
         чекбокса, его подписи и кнопок ряда лежат на одной линии - ничего ни на какой ширине
         панели не наползает ни на строку подсказки сверху, ни на соседние кнопки. */
      const vloopRow = document.createElement('label');
      vloopRow.className = 'lm-vloop';
      vloopRow.title = 'Выключено: готовое видео сцены проигрывается один раз и останавливается. Включено - идёт по кругу, как раньше';
      const vloopIn = document.createElement('input');
      vloopIn.type = 'checkbox';
      try { vloopIn.checked = localStorage.getItem('h3-vidloop-' + cfg.mode) !== '0'; } catch (e) { vloopIn.checked = true; }
      root._vloop = () => !!vloopIn.checked;
      root._applyVLoop = () => {
        const on = !!vloopIn.checked, v = $('.tl-vid', root);
        if (v) v.loop = on;
        const pv = $('.rm-preview', root); if (pv && pv._setLoop) pv._setLoop(on);
      };
      vloopIn.onchange = () => {
        try { localStorage.setItem('h3-vidloop-' + cfg.mode, vloopIn.checked ? '1' : '0'); } catch (e) { }
        root._applyVLoop();
      };
      vloopRow.append(vloopIn, document.createTextNode('Зациклить видео'));
      /* Один ряд под лентой сцен: сначала «Очистить сцену», потом «Очистить все сцены»,
         справа флаг «Зациклить видео». Ряд - flex с общим выравниванием по центру, поэтому
         строка подсказки над ним остаётся отдельной строкой и при широкой, и при узкой
         колонке: предметы ряда переносятся целиком, а не вляются друг в друга. */
      const clrRow = document.createElement('div');
      clrRow.className = 'lm-clearrow';
      clrRow.append(clrOne, clrSc, vloopRow);
      const tlRow = ($('.tl', root) || {}).nextElementSibling || $('.tl', root);
      if (tlRow) tlRow.insertAdjacentElement('afterend', clrRow); else fin.after(clrRow);   // right under the scene chips: first this scene, then all
      queueMicrotask(() => root._applyVLoop());
      $('#lmAdd', root).hidden = true;   // the plus on the ribbon is the way to add a scene
      // the base choice and its file button were placed in the settings card above
    }));
    $('#lmAdd', root).onclick = () => {
      if ($$('.sc', root).length >= SCENES_MAX) { toast('Не больше ' + SCENES_MAX + ' сцен: это больше часа расчёта - делайте ролик частями'); return; }
      /* Клип: новая сцена не приносит своих 10 с. Время берётся у участка с волны -
         кусок делится поровну между своими сценами; если выходит меньше 3 с, добавление
         блокируется (иначе появилась бы сцена, которую модель не соберёт). */
      const last = $$('.sc', root).length - 1;
      const plan = (cfg.clipScenes && root._keepLim && root._keepLim() && root._piecePlan) ? root._piecePlan(last) : null;
      if (plan && plan.block) { toast(plan.block); return; }
      addScene('', plan && plan.len > 0 ? plan.each : 10);
      if (plan && plan.split) {
        const left = plan.split();
        if (left > .04) toast('Кусок ' + secText(plan.len) + ' целиком не лёг: ' + secText(left) + ' некуда положить - сцены упёрлись в свой предел (15 с, или 25 с с флагом «25 с»). Добавьте сцену или поставьте линию.');
      }
      // the scene you asked for is the scene you want to write: it opens right away
      root._sel = $$('.sc', root).length - 1; root._target = root._sel;
      recount(); renderTL(); showClip(); refreshStates();
    };
    queueMicrotask(() => { addScene('', 10); });   // a blank start holds ONE scene; «+» in the ribbon makes the next  // after the rest of the set-up is done
    // the «Очистить» button of the section: in this mode the scenes are the text
    root._hasText = () => $$('.sc textarea', root).some(t => t.value.trim());
    root._clearScenes = () => {
      root._chainPart = null; root._chainEnd = null; root._pending = null;   // цепочка не должна догнать уже очищенную ленту
      $$('.sc', root).forEach(c => c.remove());
      addScene('', 10);
      if (root._forgetProject) root._forgetProject(); else root._run = Math.random().toString(36).slice(2, 12);   // новый пустой проект; старый стирается везде, а не только с глаз
      // клип последней сцены жил в проигрывателе ленты: без этой пары он оставался на экране
      // и после того, как сцен уже нет, - человек читал это как «очистка не сработала»
      recount(); renderTL(); showClip(); refreshStates();
      // и правое окно обязано опустеть вместе со сценами: там тоже стоит готовый ролик
      const pv = $('.rm-preview', root); if (pv && pv._reset) pv._reset();
    };
    /* «Очистить всё» в сценных студиях должно убирать и фон ролика со всеми его полями:
       трек живёт не на плите, а в своём ряду, и обычный клик по крестику до него не
       дотягивался - файл оставался и при следующем сохранении возвращался в проект. */
    root._clearExtra = () => {
      try { if (root._faudRow) [0, 1, 2].forEach(j => root._faudRow.set(j, null)); } catch (e) { }
      try { setSnd('none'); } catch (e) { }
      const st0 = $('.lm-start', root); if (st0) st0.value = '0';
      const voc = $('.lm-vocals', root); if (voc) { try { if (root._vocDefault) root._vocDefault(); else voc.checked = false; } catch (e) { voc.checked = false; } }
      const bd = $('.lm-beddb', root); if (bd) { bd.value = '-10'; const bv = $('.lm-beddbv', root); if (bv) bv.textContent = '-10'; }
      const bn = $('.lm-bednorm', root); if (bn) bn.checked = false;
      root._loop = true; const lp = $('.lm-loop', root); if (lp) lp.checked = true;
      root._clSel = null; root._clPeaks = null; root._scTrack = 0; root._scPlan = 0;
      try { if (root._clipPaint) root._clipPaint(); } catch (e) { }
      try { if (root._musFoldSync) root._musFoldSync(); } catch (e) { }   // трека нет - и имя его из шапки карточки уходит
      try { if (root._base === 'cont') setBase('own'); } catch (e) { }
      try { if (root._paintSrTags) root._paintSrTags(); } catch (e) { }
    };
    const mus = document.createElement('div'); mus.className = 'card';
    root._snd = 'none';
    mus.innerHTML = `<div class="card-h"><h3><span class="n">3</span>Звук</h3></div>
      <div class="seg lm-snd" hidden></div>
      <div class="hint lm-snd-hint" hidden></div>
      <div class="hint lm-sndstate" style="margin:2px 0 8px"></div>
      <div class="lm-own">
        <div class="mus-slot"></div>
        <div class="note warn lm-warn" hidden style="margin:8px 0"><span></span></div>
        <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-top:8px"><label>Начать с <input class="lm-start" inputmode="numeric" value="0" style="width:60px"> секунды</label></div>
        <label style="display:flex;gap:6px;align-items:center;margin-top:10px" title="Держать ли голос из фонового аудио 1: включено - модель держит его вокал, рот персонажа открывается под песню или речь, а музыка из файла играет фоном тише; выключено - вокал не держится, звук сочиняет модель. В Киностудии и «Экшн фильме» этот флаг лежит в карточке «Сценарий» под именем «Рот открывается под &lt;Audio 1&gt;», в Большом музыкальном клипе он скрыт: там вокал решают флаги самих сцен"><input type="checkbox" class="lm-vocals"> Держать голос из &lt;Audio 1&gt;</label>
        <div class="lm-bed" style="margin-top:10px">
          <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
            <label style="display:flex;gap:8px;align-items:center" title="Насколько слышна ваша музыка под звуком ролика: 0 - играть своей громкостью, -10 - примерно втрое тише, -30 - почти не слышно"><span>Уровень музыки</span><input type="range" class="lm-beddb" min="-30" max="6" step="1" value="-10" style="width:150px"><b class="lm-beddbv">-10</b> дБ</label>
            <label style="display:flex;gap:6px;align-items:center" title="Файл приводится к одной заданной громкости, и положение ползунка перестаёт зависеть от того, насколько громким был файл"><input type="checkbox" class="lm-bednorm"> Выровнять громкость трека</label>
          </div>
          <div class="hint" style="margin-top:4px">Выравнивание приводит трек к одной заданной громкости: после него -12 дБ одинаково тихо и в громком файле, и в тихом. Без него ползунок отсчитывает громкость от вашего файла, каким он пришёл.</div>
        </div>
      </div>`;
    $('.mus-slot', mus).append($('.rm-media', root));
      /* Слова трека для Сценариста: всё, что программа разобрала, с границами участков, -
         или ничего. Раньше в чат уходили первые 15 с, подписанные «весь <Audio 1>»: агент
         читал одну строку песни и писал сценарий по ней, думая, что знает весь трек. */
      const trackWordsForAgent = f => {
        if (!cfg.clipScenes) return '';
        const parts = [];
        $$('.sc', root).forEach((c, i) => {
          const g = c._segWords || {}, w = String(g.words || '').trim();
          if (!w) return;
          parts.push('сцена ' + (i + 1) + ' (' + secText(g.a) + '–' + secText(g.b) + '): «' + w + '»');
        });
        if (parts.length) return 'слова трека по сценам: ' + parts.join(' | ');
        /* Чужие слова хуже никаких: услышанное хранится в памяти раздела «Клип» и может
           остаться от совсем другой песни. Берём их, только если это тот же файл; иначе
           Сценарист сам послушает то, что ему положили. */
        const hw = String(clHeardWords().words || '').trim();
        const strip = s => String(s || '').replace(/\.[^.]+$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
        return (hw && f && strip(CL_HEARD.name) && strip(CL_HEARD.name) === strip(f.name)) ? 'весь трек: «' + hw + '»' : '';
      };
      const sendAllToAgent = async () => {
        const items = [];
        const f0 = (root._filmFiles ? root._filmFiles() : [])[0];
        if (f0) items.push({ file: f0, name: f0.name, where: 'фон всего ролика, тег <Audio 1>', words: trackWordsForAgent(f0) });
        const ff = root._fauds || [];
        ff.forEach((f, j) => { if (f && j > 0) items.push({ file: f, name: f.name, where: 'образец ролика, тег <Audio ' + (1 + j) + '>', smp: j }); });
        $$('.sc', root).forEach((cc, i) => (cc._auds || []).forEach((f, j) => { if (f) items.push({ file: f, name: f.name, where: 'сцена ' + (i + 1) + ', тег <Audio ' + ((cc._baseFixed || cc._base || 10 * (i + 1)) + j) + '>', cc, j }); }));
        if (!items.length) { toast('Готового аудио нет: сначала загрузите файл'); return; }
        if (!AG.status || !AG.status.speech_ready) { try { await agStatus(); } catch (e) {} }
        agGo();
        const host = $('#agTarget [data-t="' + (cfg.mode || 'long') + '"]');
        if (host && !host.classList.contains('on')) host.click();   // an already chosen target is left alone
        let ok = 0;
        for (const it of items) {
          try {
            /* Слова берём из редактора, где человек их уже поправил: новое распознавание
               в чате могло вернуть другую строку, и одна песня начинала петься по-разному.
               Пусто в редакторе - слушаем один раз там же, потом переносим. */
            if (it.words === undefined) {
              it.words = it.cc ? String((it.cc._audWords || [])[it.j] || '').trim()
                : it.smp ? String((root._faudWords || [])[it.smp] || '').trim() : '';
              if (!it.words && it.cc && it.cc._autoHeard) { await it.cc._autoHeard(it.j, it.file, true); it.words = String((it.cc._audWords || [])[it.j] || '').trim(); }
              if (!it.words && it.smp && root._faudHeard) { await root._faudHeard(it.smp); it.words = String((root._faudWords || [])[it.smp] || '').trim(); }
            }
            let buf = it.buf, s = it.s || 0, e = it.e;
            if (!buf) {
              const ac = setActx();
              buf = await ac.decodeAudioData(await it.file.arrayBuffer());
              /* Аудио сцены - кусок модели (15 с); фон и образец уходят в чат целиком,
                 сколько чат слушает: огрызок, подписанный «весь трек», вводил в заблуждение. */
              const cap = it.cc ? 15 : 120;
              s = 0; e = Math.min(buf.duration, cap);
              if (buf.duration > cap) it.where += ' (в чат ушли первые ' + cap + ' с из ' + Math.round(buf.duration) + ' с)';
            }
            const piece = wavSlice(buf, s, Math.min(e, buf.duration));
            const done = await setChatAudio(piece, it.name, Math.min(e, buf.duration) - s, it.where, it.words);
            if (done) ok++;
          } catch (err) { toast('Не удалось передать «' + it.name + '»: ' + err.message); }
        }
        toast(ok ? ('В Сценарист передано аудио: ' + ok + ' из ' + items.length) : 'Сценарист не принял аудио - проверьте распознавание речи');
      };
      /* The button is created by the block above, which runs later than this code: looking it up here
         found nothing, the press found no handler and stayed silent. The click is caught where it
         bubbles instead - whoever creates the button, and whenever, the press works. */
      if (!root._atAllWire) {
        root._atAllWire = true;
        // caught on the way down, not on the way up: the same click reaches the card heading, which
        // would fold the card the person is looking at. Stopping it here runs the transfer once and
        // leaves the card exactly as it was.
        root.addEventListener('click', e => {
          const b = e.target.closest && e.target.closest('.at-all');
          if (!b) return;
          e.preventDefault(); e.stopPropagation();
          sendAllToAgent();
        }, true);
      }
    c1.after(mus);
    queueMicrotask(() => { const pc = $('.rm-params', root), hw = $('details.agvar', pc); if (hw) $('.card-h', pc).after(hw); const nt = document.createElement('div'); nt.className = 'note lm-qnote'; nt.style.margin = '10px 0'; $('.card-h', pc).after(nt); root._paintQ?.(); });   // "how it works" goes to the top of the parameters
    c1.after($('.rm-params', root));   // size and quality first: they are chosen before the scenes are written
    // что ляжет в готовый ролик, зависит от галочки про голос: без неё модель сочиняет звук сама и
    // музыка человека играет под ним фоном тише; с ней модель держит голос из файла, музыка - фоном
    const HINT = {
      none: () => 'Аудио нет: модель сочинит звук сама по описаниям сцен - что говорят герои и какая музыка за кадром, пишите в тексте сцен. На стыках придуманный звук продолжается, чтобы не было щелчка.',
      own: voc => 'Аудио есть: каждая сцена получает свой кусок по порядку (он подписан в карточке сцены). '
        + (cfg.clipScenes
          /* В клипе карточных флагов пения нет: слова своего куска слушаются сами, а что с
             ними делать - решает флаг самой сцены. Слово `voc` (зеркало галки) тут больше ни
             на что не влияет - держать вокал или нет, считают флаги сцен. */
          ? 'Слова своего куска трека программа слушает сама и кладёт их в поле «Слова, которые поёт герой в этой сцене» на карточке сцены - поле видно всегда, его можно править руками. Что делает герой, решает флаг самой сцены «Слова <Audio 1> этой сцены, только для информации»: включён (так по умолчанию) - слова в модель не уходят, сцена поёт под аудио 1, голос трека на это время прижимается; выключен - слова уходят в модель репликой, и прижатие для этой сцены не ставится.'
          : (voc
            ? 'Флаг «Рот открывается под <Audio 1>» в карточке «Сценарий» включён: модель держит вокал вашего файла, рот открывается под речь или песню, голос в ролике ваш, а музыка играет фоном тише.'
            : 'Флаг «Рот открывается под <Audio 1>» в карточке «Сценарий» выключен: модель сочиняет звук сама, а ваша музыка играет в ролике фоном тише, чтобы речь была слышна.'))
        + (cfg.clipScenes ? ' Кнопка «Сцены по треку» - в карточке «Сценарий», в ряду кнопок; она режет трек на участки и слушает их слова. ' : '')
        + ' Тег <Audio 1> в тексте сцены говорит модели, что это фоновый звук именно этой сцены.'
        + (cfg.clipScenes
          ? ' В Большом клипе в фильме играет ваш трек - целиком и в поющей сцене, и в проигрыше; сочинённый моделью звук в ролик не кладётся, он только двигает губами. «Выровнять громкость трека» работает и здесь; если трек короче фильма, музыка кончится там, где кончился файл.'
          : ' Уровень музыки задаётся ползунком, а «Выровнять громкость трека» приводит файл к общей громкости; если трек короче фильма, музыка кончится там, где кончился файл, а звук ролика продолжится.')
    };
    const setSndState = v => {
      const el = $('.lm-sndstate', root), voc = $('.lm-vocals', root);
      if (!el) return;
      /* Кнопка «Фон выключен» важнее всего остального про звук: файл на месте, но в модель
         он не идёт, и писать «аудио есть» было бы неправдой. */
      if (cfg.scenes && root._bedOn && !root._bedOn()) {
        el.textContent = 'Кнопка «Фон выкл» в шапке карточки: фоновое аудио 1 не уходит в модель - звук для ролика сочинит она сама. Трек лежит на месте, распознавание его слов работает; решение про голос и пение без фона ни на что не влияет.';
        return;
      }
      if (HINT[v]) el.textContent = HINT[v](!!(voc && voc.checked));
    };
    root._setSndState = setSndState;   // проверка запуска лежит вне этой области видимости - пусть красит подсказку через корень
    // галочка меняет не только расчёт, но и то, что написано над ней: подсказка должна говорить правду
    const vocBox = $('.lm-vocals', root);
    if (vocBox) vocBox.onchange = () => setSndState(root._snd);
    // ползунок уровня музыки: число показываем сразу же, проект запоминаем при каждом движении
    const bedDb = $('.lm-beddb', root), bedVal = $('.lm-beddbv', root), bedNorm = $('.lm-bednorm', root);
    const bedShow = () => { if (bedDb && bedVal) bedVal.textContent = bedDb.value; };
    if (bedDb) bedDb.oninput = () => { bedShow(); if (root._save) root._save(); };
    if (bedNorm) bedNorm.onchange = () => { if (root._save) root._save(); };
    bedShow();
    const setSnd = v => {
      root._snd = v; $$('.lm-snd button', root).forEach(b => b.classList.toggle('on', b.dataset.s === v));
      setSndState(v); recount();
      root._wRepaint && root._wRepaint();   // без своего аудио 1 прижатие голоса нечего обещать
    };
    $('.lm-snd', root).onclick = e => { const b = e.target.closest('button'); if (b) setSnd(b.dataset.s); };
    $('.lm-start', root).oninput = () => recount();
    const slot = $('.rm-auds .slot', root);
    new MutationObserver(() => {   // keep the real length of the chosen audio
      const f = slot._file; root._adur = f ? (slot._dur || 0) : 0; if (f && !slot._orig) { slot._orig = null; } recount();
      /* Аудио 1 пришло (или вернулось из проекта вместе со словами сцен): поля на карточках
         должны перекраситься сразу, а если сцены уже написаны - слова этого файла слушаются
         сами (в клипе - свои куски трека, в студиях - время сцены из фона). Без этого поля
         стояли пустыми до первой случайной правки. */
      if (cfg.scenes) $$('.sc', root).forEach(c => c._paintSegWords?.());
      if (cfg.scenes) root._autoWords?.();
    }).observe(slot, { attributes: true, subtree: true, childList: true, characterData: true });
    queueMicrotask(() => setSnd('none'));
  }
  const files = sel => $$(sel, root).filter(x => x._file);
  /* Убрали файл звука - номер, который под ним стоял, уходит и из текстов сцен: висящий
     <Audio 1> движок читает как указание на звук и сочиняет его там, где трека уже нет.
     Режем ровно те номера, которые были живыми и умерли: напечатанный заранее тег до
     загрузки трека не трогаем - человек ещё может его приложить. */
  root._audInv = () => Array.from(studioTagSet(root)).filter(t => t.indexOf('audio ') === 0).sort().join(',');
  root._audCheck = () => {
    const now = root._audInv(), was = root._audWas == null ? now : root._audWas, list = now.split(',');
    root._audWas = now;
    if (!was.split(',').filter(t => t && list.indexOf(t) < 0).length) return;
    const gone = stripSceneTags(root, ['audio']);
    if (!gone.length) return;
    toast('Из текстов сцен убраны ссылки на удалённый звук: ' + gone.map(g => 'сцена ' + g.n + ' - ' + g.tags.join(', ')).join('; ')
      + '. Вернёте файл - тег можно вернуть руками или плашкой из ряда «Аудио».');
  };
  function changed() {
    const slots = $$('.ref', imgsEl), imgs = slots.filter(r => r._file);
    slots.forEach((r, i) => {
      const tag = $('.tag', r), cn = $('.cnt', r);
      if (cn) cn.textContent = `${i + 1}/${slots.length}`;
      if (tag) tag.textContent = `Picture ${i + 1}`;   // the number of the place, the same always
    });
    const nv = vidsEl ? files('.rm-vids .slot').length : 0, na = files('.rm-auds .slot').length;
    const total = imgs.length + nv + na;
    $('.rm-count', root).textContent = `${total} / 12`;
    root._audCheck?.();   // ряд «Аудио» изменился: мёртвые теги звука уходят из текстов сцен
    if (cfg.scenes && root._save && !root._restoring) root._save();
    $('.rm-count', root).style.color = total > 12 ? 'var(--pink)' : '';
    // плашки только для загруженных файлов: фото нет - ряда тегов нет вовсе
    $('.rm-tokens', root).innerHTML = slots.filter(r => r._file).map(r => `<button class="token" type="button" data-slot="${slots.indexOf(r)}" title="Вставить в текст сцены">&lt;Picture ${slots.indexOf(r) + 1}&gt;</button>`).join('')
      // the audio chips belong to the same row. They used to stand AFTER the semicolon, which made the
      // second line a separate statement that threw its result away - so the audio chip never appeared
      // anywhere, in any mode, and no syntax check could see anything wrong with it.
      + $$('.rm-auds .slot', root).map((s, i) => s._file
        ? `<button class="token tok-aud" type="button" data-audio="${i + 1}" title="&lt;Audio ${i + 1}&gt; - ссылка на это аудио: вставьте тег туда, где звук должен пригодиться">&lt;Audio ${i + 1}&gt;</button>`
        : '').join('')
      + $$('.rm-vids .slot', root).map((s, i) => s._file
        ? `<button class="token tok-vid" type="button" data-video="${i + 1}" title="&lt;Video ${i + 1}&gt; - ссылка на это видео: модель возьмёт из него движение">&lt;Video ${i + 1}&gt;</button>`
        : '').join('');
    /* В студиях сцен общий ряд - только донор тегов для окна «Сценарий», он спрятан
       один раз и навсегда; здесь управляем видимостью ряда только в остальных режимах,
       иначе эта строка ожилала каждый раз, когда в донор падала новая плашка. */
    { const ft = $('.rm-tokens', root).closest('.ta-foot'); if (ft && !cfg.scenes) ft.hidden = !$('.rm-tokens', root).children.length; }
    $$('.sc', root).forEach(x => x._counter?.());   // after the row was rebuilt, or the lock it puts on the chips is wiped
    root._paintSrTags?.();   // тот же ряд тегов живёт и у окна «Сценарий»
    if (cfg.swap) { const w2 = $('.rm-who[data-i="1"]', root); if (w2) w2.hidden = imgs.length < 2; }
    if (cfg.swap && S.autoLen !== false) { const v = files('.rm-vids .slot')[0]; if (v && v._dur) { S.dur = Math.min(15, Math.max(3, Math.round(v._dur))); root._upd?.(); } }
    const tooLong = !cfg.scenes && [...files('.rm-vids .slot'), ...files('.rm-auds .slot')].some(s => s._dur > 15);
    if (tooLong) toast('Референс-видео и аудио — до 15 секунд');
  }
    // the row is rebuilt on every recount, so a listener put on the row itself dies with it:
    // we listen on its parent, which never gets rewritten, and the audio tag inserts without
    // touching the picture places
    const footEl = $('.rm-tokens', root).closest('.ta-foot') || $('.rm-tokens', root).parentNode;
    footEl.addEventListener('click', e => {
      const b = e.target.closest && (e.target.closest('[data-audio]') || e.target.closest('[data-video]'));
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      const own = (root._ta && root._ta.closest && root._ta.closest('.sc')) || $$('.sc', root)[root._sel] || $$('.sc', root).find(x => x.offsetParent !== null);
      const box = (own && $('textarea', own)) || promptEl();
      if (!box) { toast('Откройте сцену, куда вставить тег'); return; }
      const at = box.selectionStart == null ? box.value.length : box.selectionStart;
      const isVid = b.dataset.video != null;
      const an = +(isVid ? b.dataset.video : b.dataset.audio) || 1;
      const tag = '<' + (isVid ? 'Video' : 'Audio') + ' ' + an + '> ';   // the chip carries its own number
      box.value = box.value.slice(0, at) + tag + box.value.slice(box.selectionEnd || at);
      box.focus(); box.selectionStart = box.selectionEnd = at + tag.length;
      box.dispatchEvent(new Event('input'));
      if (root._save) root._save();
      toast(isVid ? 'Тег <Video ' + an + '> вставлен: модель возьмёт движение из этого видео'
        : 'Тег <Audio ' + an + '> вставлен: звук применится там, где его тег назван в тексте');
    }, true);
    $('.rm-tokens', root).onclick = e => {
    const t = e.target.closest('.token'); if (!t) return;
    if (t.disabled) { toast('В это место ещё не загружено фото'); return; }
    const sc = (root._ta && root._ta.closest && root._ta.closest('.sc')) || $$('.sc', root)[root._sel] || $$('.sc', root).find(x => x.offsetParent !== null);
    if (root._free && !root._free(+t.textContent.replace(/\D+/g, ''), sc)) return;
    const ta = cfg.scenes && root._ta && root._ta.isConnected ? root._ta : promptEl(), p = ta.selectionStart, txt = t.textContent + ' ';
    ta.value = ta.value.slice(0, p) + txt + ta.value.slice(ta.selectionEnd); ta.focus(); ta.selectionStart = ta.selectionEnd = p + txt.length;
    $$('.sc', root).forEach(x => x._counter?.());   // the common pictures count from the first click, not from the first scene photo
  };
  changed();

  /* the sharpness slider keeps its own value between sessions and paints its number */
  (function () {
    const sl = $('#usSharp', root), out = $('#usSharpV', root);
    if (!sl) return;
    const set = v => { sl.value = v; if (out) out.textContent = v; };
    const saved = localStorage.getItem('h3-usarp');
    if (saved) set(Math.max(1, Math.min(6, +saved || 2)));
    sl.addEventListener('input', () => { if (out) out.textContent = sl.value; localStorage.setItem('h3-usarp', sl.value); changed(); });
  })();

  const prev = previewPanel($('.rm-preview', root), S, {
    vidLoop: cfg.scenes ? () => !!(root._vloop && root._vloop()) : null,   // «Зациклить видео» рядом с кнопками очистки
    singleScene: () => cfg.scenes && root._mode === 'parts' && root._chainPart == null,
    chainLive: () => cfg.scenes && root._chainPart != null,   // цепочка идёт: окно про предупреждения не ставит сборку на каждую сцену
    busyBlock: () => !!(root._wBusyBlock && root._wBusyBlock()),   // слушаем слова аудио: пуск не проходит, причина - в подсказке кнопки
    goLabel: () => !cfg.scenes ? 'Сгенерировать' : root._mode === 'parts'
      ? `Сделать сцену ${root._sel + 1}` : 'Сгенерировать видеоролик',   // the number follows the scene you picked
    extraLabel: cfg.stepsUI || cfg.swap || cfg.scenes ? 'Шаги' : 'Схема',
    extra: () => cfg.scenes ? (root._paintQ?.(), root._mode === 'parts' ? (root._q === 'draft' ? '4 шага · черновик' : (cfg.graph === 'hybrid' ? '8 + 4 шага · гибрид' : '8 шагов · Pika')) : (root._q === 'draft' ? '4 шага · черновик' : '8 шагов · Pika')) : cfg.stepCount === 10 ? '10 · 1 проход' : cfg.stepCount === 'user' ? `${S.steps} · 1 проход` : (S.faithful ? 'точная копия' : '8 + 4 шага'),
    passes: () => cfg.scenes ? $$('.sc', root).map(() => root._q === 'draft' ? 4 : 8) : cfg.stepCount === 10 ? [10] : cfg.stepCount === 'user' ? [S.steps] : S.faithful ? [13] : [8, 4],
    get twoPass() { return cfg.graph === 'hybrid' && !S.faithful; },
    target: () => $('.ref img', imgsEl),
    /* Пуск принят: прошлое видео сцены уходит с экрана сразу. Одна сцена - только она;
       цепочка «Сделать все сцены» - все, которые пойдут заново (те, что до начала
       цепочки, пересчитывать не будут, и их клипы врать не должны); весь ролик одним
       файлом - вся лента. */
    onStarted: () => {
      if (!cfg.scenes || !root._clearRun) return;
      root._retryK = null;   // пуск принят: запасная цель больше не нужна
      if (root._mode !== 'parts') { root._clearRun(0, 'end'); return; }
      if (root._startTest) return;   // проба размера: клип сцены при ней остаётся на месте
      /* Цепочка «Сделать все сцены» идёт от своей сцены и до конца - с неё и чистим.
         Кнопка одной сцены, поставленная поверх чужой цепочки, убирает только свою
         сцену: остальное человек ещё не просил переделывать.
         Снимаем показ и по принятой сцене, и по той, которую человек просил: раньше эти
         два номера иногда разъезжались (повтор сборки формы после окна предупреждений), и
         прежний ролик оставался на экране. Номера не проставлены вовсе - берём выбранную сцену. */
      const sent = root._startPart != null ? root._startPart : (root._sel != null ? root._sel : null);
      const want = root._startWanted != null ? root._startWanted : sent;
      root._startWanted = null;
      if (sent == null && want == null) return;
      new Set([sent, want].filter(x => x != null)).forEach(i => {
        if (root._chainPart === i) root._clearRun(i, 'end'); else root._clearRun(i);
      });
    },
    meta: () => ({ mode: cfg.mode, prompt: promptEl().value.trim(), sub: '' }),
    onDone: item => { addToLib(item); if (cfg.scenes && item.long && root._partDone) root._partDone(item); },
    /* панель предпросмотра собирает предмет сама (режим, промпт, размер) и не знает ни id файла,
     ни метки сцены - по ней ленту заполнять нельзя, это делает рассылка о готовом задании */
    validate: () => cfg.swap ? (!files('.rm-vids .slot').length ? 'Добавьте видео, в котором нужно заменить человека' : !$$('.ref.filled', imgsEl).length ? 'Добавьте изображение нового персонажа' : '')
      : !cfg.scenes && !$$('.ref.filled', imgsEl).length && !(vidsEl && files('.rm-vids .slot').length) ? 'Добавьте хотя бы одно референс-изображение'
      : $$('.ref.filled', imgsEl).length + (vidsEl ? files('.rm-vids .slot').length : 0) + files('.rm-auds .slot').length > 12 ? 'Всего не больше 12 референсов'
      /* Показатель своего звука - сам файл: переключателя «без аудио» в интерфейсе
         больше нет. Флаг мог остаться «свой звук» после очистки файлов или возврата
         проекта, и кнопка требовала аудио, которое включить негде, - тупик. Здесь флаг
         догоняет файлы: нет файла - ролик без своего звука, модель озвучит его сама по
         описаниям сцен, и запуск проходит дальше. */
      : cfg.scenes ? ((root._snd === 'own' && !files('.rm-auds .slot').length && (root._snd = 'none', toast('Аудиофайла нет - ролик будет без своего звука: модель озвучит его сама по описаниям сцен'), root._setSndState && root._setSndState('none'))) ? '' : sceneList().some(x => !x.prompt) ? 'Заполните описание каждой сцены или уберите лишнюю' : '') : !promptEl().value.trim() ? 'Напишите промпт' : '',
    real: {
      url: '/api/generate/' + cfg.mode,
      form: (force) => {
        const fd = new FormData();
        if (force) fd.append('force', '1');   // человек уже подтвердил запуск с пустыми местами
        {
        const base = cfg.swap ? ($('.rm-who[data-i="0"]', root).value.trim() || 'замена персонажа') : promptEl().value.trim();
        fd.append('prompt', cfg.scenes ? base : wordsIntoPrompt(base, files('.rm-auds .slot').map(s => s && s._file)));
      }
        fd.append('note', ownWords(promptEl()));       // our own words: the repeat puts these back, not the composed text
        if (cfg.swap) {
          const own = promptEl().value.trim();   // the user's own prompt is used as it is, in one pass; empty: the program writes it (and swaps shot by shot)
          if (own) fd.append('raw_prompt', own);
          $$('.rm-who', root).forEach(w => fd.append('who' + w.dataset.i, w.value.trim()));
          const vd = (files('.rm-vids .slot')[0] || {})._dur || 0, nImg = $$('.ref.filled', imgsEl).length;
          const cuts = own ? [] : ($('.sw-cuts', root).value || '').split(/[;,\s]+/).map(Number).filter(x => x > 0.5 && vd && x < vd - 0.5).sort((a, b) => a - b);
          if (cuts.length && vd) {   // each plan is swapped on its own: plan k gets picture k (the last picture if there are fewer)
            let bounds = [0, ...cuts, vd], parts = [];
            for (let i = 0; i < bounds.length - 1; i++) {
              if (parts.length && bounds[i + 1] - bounds[i] < 2) parts[parts.length - 1].e = bounds[i + 1]; else parts.push({ s: bounds[i], e: bounds[i + 1] });
            }
            if (parts.length > 1) {
              const whos = $$('.rm-who', root).map(w => w.value.trim());
              const ae = S.sound === 'lock' ? parseFloat(($('.sw-aend', root).value || '').replace(',', '.')) : NaN;
              fd.append('shots', JSON.stringify(parts.map((p, k) => { const o = { s: p.s, e: p.e, pic: Math.min(k, nImg - 1), who: whos[Math.min(k, nImg - 1)] || whos[0] || '' }; if (k === 0 && ae > 0 && ae < p.e - p.s) o.a_end = ae; return o; })));
            }
          }
        }
        sizeForm(S, fd); fd.append('aspect', S.aspect); fd.append('quality', S.q); fd.append('duration', S.dur);
        fd.append('steps', S.steps); fd.append('ref_size', S.refSize); if (cfg.accel) fd.append('accel', S.accel);
        if (cfg.swap) { fd.append('sound', S.sound); fd.append('small_ref', S.smallRef ? '1' : '0'); }
        if (cfg.graph === 'hybrid') {
          const us = $('#usSharp', root);
          fd.append('usarp', String(us ? +us.value : 2));
        }
        if (cfg.scenes && root._mode === 'parts') {
          const all = $$('.sc', root);
          /* Большая кнопка сама по себе делает одну сцену, цепочку не заводит. Но повтор
             этого же запуска (после окна с предупреждениями) судить не пересуживает:
             на повторе цель уже израсходована, и цепочка гибла молча - сборка вставала
             после первой сцены со словами «цепочка не совпала». */
          if (root._target == null && !force) root._chainPart = null;
          /* Цель пуска переживает повтор сборки формы. После окна «Перед запуском» root._target
             уже израсходован, и без запаса цель пересчитывалась как «первая неготовая»: человек
             жмёт «Переделать» на сцене 1, в расчёт уходила сцена 2, и её же видео и снималось, а
             карточка сцены 1 оставалась с прежним роликом. Запас живёт до принятого пуска. */
          const wanted = root._target != null ? root._target : (force ? root._retryK : null);
          let k = root._target; root._target = null;
          if (k == null && force && root._retryK != null) k = root._retryK;
          const tst = root._test; root._test = null;
          if (k == null) k = root._ready();
          if (k >= all.length) {
            /* Кнопка названа «Сделать сцену N» - она ровно это и делает: когда всё
               уже готово, большая кнопка переделывает выбранную сцену, как
               «Переделать» в её карточке, а не отказывает. */
            if (root._sel != null && root._sel < all.length) k = root._sel;
            else throw new Error('Все сцены уже сделаны. Чтобы переделать одну, нажмите «Переделать» в её карточке.');
          }
          if (!tst && !root._canGo(k)) throw new Error(`Сначала сделайте сцену ${k}: эта продолжает её конец. Или отметьте у сцены «Сменить план здесь».`);
          root._startPart = k; root._startTest = tst || null;   // что именно сейчас пойдёт в расчёт - по этому и чистится показ
          root._startWanted = wanted != null ? wanted : k;      // какую сцену просил человек (по ней тоже снимается показ)
          root._retryK = k;                                     // та же цель на повторе после окна предупреждений
          fd.append('part', k); fd.append('run', root._run); if (root._q === 'draft' && !tst) fd.append('draft', '1'); fd.append('variant', String(all[k]._var || 0));
          if (tst) { fd.set('quality', tst.q); fd.delete('width'); fd.delete('height'); fd.append('test', '1'); }   // a size test: the scene alone, in the chosen size
          else {
            /* Запуск от первой сцены означает «начать фильм заново по исходным
               фото». Пластинка «продолжаем готовый ролик», вернувшаяся из сохранённого
               проекта или оставшаяся от прошлого фильма, при таком запуске только
               мешает: первая сцена начинает брать героя из конца прошлого клипа.
               Снимаем её здесь и говорим об этом вслух. */
            if (k === 0 && root._src && !root._srcFresh) {
              root._setSrc(null);
              noteMsg('запуск от сцены 1: продолжение прошлого ролика снято, сцена делается по исходным фото');
              toast('Первая сцена делается заново по фото: прошлый ролик не продолжаем.');
            }
            if (root._src) { fd.append('src_project', '1'); if (k === 0) { if (root._src.id) fd.append('src_item', root._src.id); else if (root._src.file) fd.append('srcvid', root._src.file); } }
            root._pending = { k, sig: root._sig(all[k]) };
            (root._sent = root._sent || {})[k] = root._pending.sig; (root._sentText = root._sentText || {})[k] = $('textarea', all[k]).value;
          }
        }
        if (cfg.scenes && root._mode !== 'parts') { fd.append('run', root._run); if (root._q === 'draft') fd.append('draft', '1'); }
        try { if (!root._restoring) agRefWarn(cfg.mode, 'Перед генерацией: '); } catch (e) { }
        if (cfg.scenes) {
          /* The server numbers a scene's media by the decade of its PLACE, so what leaves the app is
             not what stands on the card: the cards keep the scene's own numbers, the text gets the
             numbers of the places. The person sees his numbers, the model gets the right files. */
          const sCards = $$('.sc', root);
          /* Полка одной сцены - общая для ленты: текст сцены может назвать фото или песню другой
             сцены, и тогда файл копируется в отправку этой сцены (на полке он не двигается). */
          const commonFilled = $$('.ref', imgsEl).filter(r => r._file).length + (root._srcFrameFile ? 1 : 0);
          const sPlans = sCards.map((c, i) => sceneAudioPlan(c, (root._filmFiles ? root._filmFiles() : null)
            // фон ролика живёт в своём ряду: в _fauds его места нет (там null на нулевой позиции),
            // и без чтения ряда план считал бы <Audio 1> висящим даже при загруженном треке
            || (root._faudRow && root._faudRow.files) || root._fauds || [], 10 * (i + 1),
            sCards.map((cc, j) => ({ base: 10 * (j + 1), files: cc._files || [], auds: cc._auds || [], n: j + 1 })).filter((p, j) => j !== i),
            Math.max(0, 9 - commonFilled)));
          /* Фото, которое ТЕКСТ сцены не зовёт, движок не применяет как героя: картинка лежит в
             графе, а промпт о ней молчит, и модель дорисовывает своё лицо - отсюда «фото не
             принимается, персонажи другие». Сценарист обязан ставить теги сам (правила в
             app/agent.py), а здесь страховка: если ОПИСАНИЕ КАДРА не зовёт ни одного фото,
             которое реально едет в граф, программа ставит ссылку ПЕРВОЙ ФРАЗОЙ описания - теми
             номерами мест, которые сервер пересчитает под свой плотный список (общие - 1..9,
             свои - десяток позиции сцены), и называет только то, что влезает в девять мест.
             Зовётся ли герой именно в описании, а не в хвосте, решает heroZone: тег в строке
             non_diegetic_music или внутри реплики <d> лицом не работает - ровно так и терялось
             лицо, когда ссылку приклеивали в конец. */
          const picPlan = sCards.map((c, i) => {
            const pl = sPlans[i]; if (!pl) return null;
            const bs = 10 * (i + 1);                                   // сервер ждёт декад ПОЗИЦИИ сцены
            const common = [];
            $$('.ref:not(.frame):not(.own)', imgsEl).forEach((r, j) => { if (r._file) common.push({ tag: j + 1, name: r._file.name }); });
            const own = [];
            (c._files || []).forEach((f, j) => { if (f) own.push({ tag: bs + j, name: f.name }); });
            Object.keys(pl.borrow || {}).forEach(j => { const f = pl.borrow[j]; if (f) own.push({ tag: bs + (+j), name: f.name }); });
            // порядок ровно как на сервере этой ветки: общие места, потом свои слоты (кадр продолжения идёт отдельно)
            const graph = common.concat(own);
            const fit = graph.slice(0, 9), over = graph.slice(9);
            const named = ((pl.text || '').match(/<\s*Picture\s*\d+\s*>/gi) || []).map(s => +s.replace(/\D+/g, ''));
            const inDesc = ((heroZone(pl.text).match(/<\s*Picture\s*\d+\s*>/gi) || [])).map(s => +s.replace(/\D+/g, ''));
            const usable = fit.filter(p => p.tag > 0);   // кадр номера не имеет: его звать нельзя
            let addedTags = [];
            const called = inDesc.filter(t => usable.some(p => p.tag === t));
            if (usable.length && !called.length) {
              pl.text = heroFirst(pl.text, usable.map(p => p.tag));
              pl.rewritten = true;
              addedTags = usable.map(p => p.tag);
              warn('Сцена ' + (i + 1) + ': описание кадра не звало ни одного фото'
                + (named.length ? ' (теги ' + named.map(t => '<Picture ' + t + '>').join(', ') + ' стояли в хвосте - в строке звука или в реплике, движок читает их не как лицо)' : '')
                + ' - программа поставила ссылку ПЕРВОЙ ФРАЗОЙ (' + addedTags.map(t => '<Picture ' + t + '>').join(', ') + '), иначе движок рисовал бы своих героев');
            }
            return { common, own, fit, over, named, addedTags, heroWay: addedTags.length ? 'поставила program первой фразой' : (called.length ? 'в тексте сцены' : (usable.length ? 'НЕТ - фото в граф идёт, но текст его не зовёт' : 'фото в граф не едет')) };
          });
          /* Что реально уезжает в модель по этой сцене - в журнал программы: текст,
             foto сцены и откуда они взялись, общие фото, звук и то, продолжает ли
             сцена чужой клип. Без этой строчки «модель что-то придумала» проверить
             нечем: видно только результат. */
          try {
            const k0 = +(fd.get('part') || 0), pc = sCards[k0], pl = sPlans[k0], pp = picPlan[k0] || {};
            if (pc && pl) {
              const own = (pc._files || []).filter(Boolean).map(f => f.name);
              const sw0 = String((pc._segWords || {}).words || '').trim();   // слова участка трека, услышанные «Сценами по треку»
              const shm = $$('.ref:not(.frame):not(.own)', $('.rm-imgs', root) || root).filter(r => r._file).length;
              /* Что реально легло в граф, а не что лежит на полке: узел держит девять картинок,
                 и всё сверх них движок не видит. Считаем так же, как считает сервер. */
              const gCom = (pp.fit || []).filter(p => p.tag >= 1 && p.tag < 10).length;
              const gOwn = (pp.fit || []).filter(p => p.tag >= 10).length;
              noteMsg(`в модель, сцена ${k0 + 1}: ${(pl.text || '').length} симв. · фото сцены: ${own.join(', ') || 'нет'}`
                + ((pl.borrowed || []).length ? ' · переехавшие: ' + pl.borrowed.map(b => '<Picture ' + b.tag + '> из сцены ' + b.n).join(', ') : '')
                + ((pl.lostPics || []).length ? ' · ПОТЕРЯНЫ: ' + pl.lostPics.map(t => '<Picture ' + t + '>').join(', ') : '')
                + ` · в граф фото: общих ${gCom} + своих ${gOwn} = ${gCom + gOwn}`
                + ((pp.over || []).length ? ' · СВЕРХ 9 МЕСТ (не поедут): ' + pp.over.map(p => p.name).join(', ') : '')
                + ' · ссылка на фото героя: ' + (pp.heroWay || 'неизвестно')
                  + ((pp.addedTags || []).length ? ' (' + pp.addedTags.map(t => '<Picture ' + t + '>').join(', ') + ')' : '')
                + ((pp.named || []).length ? ' · теги в тексте: ' + pp.named.map(t => '<Picture ' + t + '>').join(', ') : '')
                + ` · общих фото ${shm} · звук: ${(pl.files || []).filter(Boolean).map(f => f.name).join(', ') || 'нет'}`
                + ' · ' + (k0 === 0 && !root._src ? 'первый план, ни от чего не продолжает'
                  : k0 === 0 ? 'продолжает выбранное видео'
                    : ((pc.querySelector('.sc-fresh') || {}).checked
                      ? 'новый план по моей галке, не продолжает'
                      : (root._freshAt && root._freshAt()[k0])
                        ? 'новый план автоматом (после трёх продолжений): герой с последнего кадра предыдущей сцены'
                        : 'продолжает клип сцены ' + k0))
                + ` · ${$('input[type=range]', pc).value} с`
                + ' · слова ' + (cfg.clipScenes ? 'участка:' : 'аудио 1:') + ' ' + (() => {
                    if (!sw0) return 'нет';
                    /* Слова уходят в модель из поля сцены: в клипе - когда на самой сцене
                       выключен флаг «Слова <Audio 1> этой сцены, только для информации»
                       (карточных флагов пения в клипе нет), в студиях - когда включён
                       карточный «Рот открывается под <Audio 1>» И выключен флаг сцены.
                       Тот же wPlan читает подпись под чекбоксом. */
                    const p0 = wPlan(pc);
                    if (!p0.card) return String(sw0).length + ' симв. НЕ в промпте (карточный флаг «Рот открывается под <Audio 1>» выключен - звук сцены сочиняет модель, файл остаётся фоном)';
                    if (p0.info) return String(sw0).length + ' симв. НЕ в промпте: на карточке сцены включён флаг «Слова <Audio 1> этой сцены, только для информации» - сцена поёт под аудио 1'
                      + (p0.live && p0.perScene ? ', голос трека прижимается' : !p0.live ? ' (аудио 1 в запрос не едет)' : ' (прижатие общее: режим «Весь ролик»)');
                    return String(sw0).length + ' симв. из поля сцены уходят в промпт репликой <d> (флаг «только для информации» на сцене выключен'
                      + (cfg.clipScenes ? '' : ', карточный флаг «Рот открывается под <Audio 1>» включен') + ')';
                  })());
            }
          } catch (e) { }
          /* Слова песни уходят в модель ИЗ ПОЛЯ ТЕКСТА ПЕСНИ СЦЕНЫ, когда в карточке
             «Сценарий» включён карточный флаг И на самой сцене выключен её флаг «Слова
             <Audio 1> этой сцены, только для информации» (по умолчанию он включён и в
             старых проектах - слова остаются только для информации). Не ушли - сцена
             поёт аудио 1. Ни Сценарист, ни программа слов в текст больше не дописывают:
             распознавание остаётся, но его результат живёт в поле сцены. */
          try {
            const cardSing = !!(root._scSing && root._scSing());   // карточный флаг карточки «Сценарий»
            const pk1 = fd.get('part'), only = pk1 == null ? -1 : +pk1;   // «по частям» - одна сцена
            const wlog = [];
            let silent = 0, silentInfo = 0;
            sCards.forEach((c, i) => {
              const pl = sPlans[i]; if (!pl) return;
              const p0 = wPlan(c);                     // та же правда, что стоит под чекбоксом сцены
              const add = [], tags = [];
              const bs = c._baseFixed || 10 * (i + 1);
              /* Слова СВОЕГО УЧАСТКА ТРЕКА лежат в поле сцены: их кладёт распознавание
                 трека, а человек может дописать сам. У фона ролика нет полки в сцене,
                 поэтому раньше они оставались только в чате. Своё аудио сцены решается
                 тем же, что и слова поля: в клипе - флагом самой сцены, в студиях -
                 карточным флагом «Рот открывается под <Audio 1>». */
              const ownSend = cfg.clipScenes ? p0.send : (cardSing && !p0.inst);
              const g0 = c._segWords, w0 = String((g0 || {}).words || '').trim();
              (c._auds || []).forEach((f, j) => {
                if (!f) return;
                const words = agWordsFor(c, j); if (!words) return;
                const probe = words.slice(0, 24).toLowerCase();
                const x = agWords(f, i + 1) || {};
                if (ownSend && (pl.text || '').toLowerCase().indexOf(probe) < 0) add.push('<d>[' + (x.lang || 'язык аудио') + '] ' + words + '</d>');
                if (!ownSend && (pl.text || '').toLowerCase().indexOf(probe) < 0) silent++;
                tags.push('<Audio ' + (bs + j) + '>');
              });
              if (w0 && (pl.text || '').toLowerCase().indexOf(w0.slice(0, 24).toLowerCase()) < 0) {
                if (!p0.send) { silent++; if (p0.info) silentInfo++; }
                else add.push('<d>[' + (g0.lang || 'язык аудио') + '] ' + w0 + '</d>');
              }
              /* Честная строка в журнал по сцене этого пуска: слова те же, что под
                 чекбоксом на карточке, и то же решение, что легло в FormData. */
              if (only === i || only < 0) wlog.push('сцена ' + (i + 1) + ': ' + (p0.inst
                ? '«поёт» выключена (проигрыш): слов в модели нет, модель держит тишину - рот закрыт, в ролике играет трек'
                + (!p0.live ? ' (аудио 1 в запрос не едет)'
                  : !p0.perScene ? ' (в режиме «Весь ролик» прижатие общее: рот закроет общий флаг, не метка)' : '')
                : (w0
                ? (p0.forced
                  ? 'слова уходят в модель репликой, хотя флаг «только для информации» включён: аудио 1 в запрос не едет, без слов модель спела бы своё'
                  : p0.send
                  ? 'слова уходят в модель репликой'
                    + (p0.live && p0.perScene ? ' (прижатие голоса трека для этой сцены не ставится)'
                      : !p0.live ? ' (аудио 1 в запрос не едет - прижимать нечего)'
                        : ' (прижатие голоса на одну сцену работает в режиме «По частям»)')
                  : 'слова только для информации - поёт под аудио 1'
                    + (!p0.card ? ' · поля слов нет: карточный флаг «Рот открывается под <Audio 1>» выключен'
                      : !p0.live ? ' · прижатие голоса не ставится: аудио 1 в запрос не едет'
                        : !p0.perScene ? ' · прижатие голоса на одну сцену работает в режиме «По частям», сейчас оно общее для ролика' : ''))
                : 'слов в поле нет - реплики нет' + (p0.card && p0.info ? ', сцена поёт под аудио 1' : ''))));
              if (add.length || tags.length) {
                /* Order matters, and getting it wrong destroyed the lyric: the music field reaches to
                   the end of its line, so writing the sung line onto that same line made the rewrite
                   swallow the words. Fix the field first, then put the sung line on lines of its own. */
                if (tags.length) pl.text = (pl.text || '').replace(/non_diegetic_music\s*:\s*(?:N\/A|[^\n]*)/i, 'non_diegetic_music: ' + tags.join(' ') + ' (the reference audio of this scene)');
                if (add.length) pl.text = (String(pl.text || '').trim() ? String(pl.text).trim() + '\n' : '') + add.join('\n');
                pl.text = pl.text.trim();
                if (add.length) warn('Сцена ' + (i + 1) + ': слова из поля ' + (cfg.clipScenes ? 'текста песни' : 'сцены')
                  + ' легли в промпт репликой (' + add.join(' · ').slice(0, 70) + '…)');
              }
            });
            wlog.forEach(t => noteMsg(t));
            if (silent) warn('Слова из полей сцен (' + silent + ' сцен) в промпт не положены'
              + (silent === silentInfo
                ? ': на карточках этих сцен включён флаг «Слова <Audio 1> этой сцены, только для информации» - сцены поют аудио 1'
                : ': карточный флаг «Рот открывается под <Audio 1>» выключен (в студиях звук сцены сочиняет модель, ваш файл остаётся фоном)')
              + '. Нужны свои слова - выключите флаг «Слова <Audio 1> этой сцены, только для информации» на карточке сцены');
          } catch (e) { }
          /* Прижатие голоса аудио 1 (поле vocals) - ОДНО на весь запрос, а флаг сцены
             «только для информации» живёт на карточке. В режиме «По частям» идёт одна
             сцена - прижатие берём по её флагу; в «Весь ролик» прижатие на одну сцену
             невозможно, и поле остаётся карточным (об этом же говорит подпись под
             чекбоксом и строка в журнале пуска). */
          let vocWish = null, bedWish = false;
          try {
            const pkv = fd.get('part'), cc = pkv == null ? null : $$('.sc', root)[+pkv];
            if (cc) { const p0 = wPlan(cc); if (p0.hold !== null) vocWish = p0.hold; }
            /* «Весь ролик» в клипе: сцена одна не распоряжается общим прижатием - его решают
               флаги всех сцен вместе (хоть одна просит петь под аудио 1 - держим). */
            else if (cfg.clipScenes) vocWish = !!(root._scHold && root._scHold());
            /* «поёт» выключена - это прежний проигрыш: играет аудио 1, рот закрыт, и звук
               модели здесь не нужен вовсе. Просим держать подлинник трека (поле sc_bed).
               Речевая сцена под это не попадает: там герой говорит словами из поля репликой
               <d>, и держать под речью трек значило бы её заглушить. */
            if (!vocWish && cfg.clipScenes && aud1Live()) {
              const sc0 = $$('.sc', root);
              bedWish = cc ? instOn(cc) : sc0.length > 0 && !sc0.some(c => tagOn(c, 'sing') || !wInfoOn(c));
            } else bedWish = false;
          } catch (e) { }
          /* Метку сцены модель читает здесь, а не в sceneList: в модель уходит текст
             плана (с номерами мест и словами песни), а не то, что стоит на карточке. */
          fd.append('scenes', JSON.stringify(sceneList().map((x, i) => Object.assign({}, x, { prompt: tagTxt(sCards[i], (sPlans[i] || {}).text || x.prompt) }))));
          sCards.forEach((c, i) => c._files.forEach((f, j) => { if (f) fd.append(`simg${i}_${j}`, f); }));
          sCards.forEach((c, i) => {
            const pl = sPlans[i];
            if (pl && pl.borrow) Object.keys(pl.borrow).forEach(j => fd.append(`simg${i}_${j}`, pl.borrow[j]));   // чужое фото едет в эту сцену
            const plan = pl;
            plan.files.forEach((f, j) => { if (f) fd.append(`saudio${i}_${j}`, f); });
            if (plan.rewritten && root._sentText) root._sentText[i] = plan.text;   // the model gets the numbers of the places
            if (plan.borrowed && plan.borrowed.length) warn('Сцена ' + (i + 1) + ': ' + plan.borrowed.map(b => '<Picture ' + b.tag + '> - фото сцены ' + b.n).join(', ') + ' - поедет в эту сцену, на полке оно не двигается');
            if (plan.lostPics && plan.lostPics.length) warn('Сцена ' + (i + 1) + ': под тегами ' + plan.lostPics.map(t => '<Picture ' + t + '>').join(', ')
              + ' нет фото ни в этой, ни в других сценах - они убраны из текста, чтобы модель не рисовала наугад');
            if (plan.lostAud && plan.lostAud.length) warn('Сцена ' + (i + 1) + ': под тегами ' + plan.lostAud.map(t => '<Audio ' + t + '>').join(', ')
              + ' нет ни своего аудио, ни фона ролика - теги убраны из текста, чтобы модель не сочиняла звук на их месте. Трек лежит в ряду «Аудио» (или его убрали кнопкой «Фон выкл»)');
            if (plan.dropped && plan.dropped.length) warn('Сцена ' + (i + 1) + ': модель слушает три аудио, поэтому ' + plan.dropped.map(t => '<Audio ' + t + '>').join(', ') + ' в этот раз не пойдёт - уберите лишний тег или замените его');
          }); fd.append('start', $('.lm-start', root).value || '0'); if (root._loop !== false) fd.append('music_loop', '1'); if (root._adur) fd.append('audio_dur', String(Math.round(root._adur * 1000) / 1000)); fd.append('vocals', vocWish === null ? (root._snd === 'own' && $('.lm-vocals', root).checked ? '1' : '0') : (vocWish ? '1' : '0')); if (cfg.mode === 'clipsc' && (vocWish === null ? !!(root._scHold && root._scHold()) : vocWish)) fd.append('sc_sing', '1'); else if (cfg.mode === 'clipsc' && bedWish) fd.append('sc_bed', '1'); fd.append('bed_db', $('.lm-beddb', root).value); fd.append('bed_norm', $('.lm-bednorm', root).checked ? '1' : '0'); if (cfg.mode === 'actionsc') loraForm(S, fd); }
        else loraForm(S, fd);
        seedForm(S, fd);
        /* The scene studios read the reference files BY PLACE: the server takes img0, img1, img2…
           one per slot and leaves the holes alone, exactly so that «<Picture 3>» keeps meaning the
           third slot. Sending the filled pictures as a tight row shifted every later photo onto a
           smaller number, and the model was handed another man, another woman and no fox at all.
           The other sections still count their references densely, so they keep the old way. */
        if (cfg.scenes) $$('.ref', imgsEl).forEach((r, i) => { if (r._file) fd.append('img' + i, r._file); });
        else $$('.ref', imgsEl).filter(r => r._file).forEach((r, i) => fd.append('img' + i, r._file));
        // кадры начала и конца уходят отдельными полями first и last, как в режиме «Видео»;
        // если картинка не выбрана, поля в запросе нет
        framePlates.forEach(r => { if (r._file) fd.append(r._frameKey, r._file); });
        if (cfg.scenes && root._srcFrameFile) fd.append('srcframe', root._srcFrameFile);   // the frame of the continued video: a picture of its own
        if (vidsEl) files('.rm-vids .slot').forEach((s, i) => fd.append('vid' + i, s._file));
        /* Кнопка «Фон выключен» в шапке карточки «Аудио»: фоновое аудио 1 в запрос не кладется,
           поэтому сервер считает, что своего звука нет, и модель озвучивает ролик сама. Трек при
           этом остаётся в карточке (он не удалялся), и распознавание его слов работает: оно
           читает файл страницы, а не этот запрос. Образцы 2 и 3 (aud1, aud2) отправляются как обычно. */
        const bedOff = !!(cfg.scenes && root._bedOn && !root._bedOn());
        (cfg.scenes && (root._snd !== 'own' || bedOff) ? [] : files('.rm-auds .slot')).forEach((s, i) => fd.append('aud' + i, s._file));
        if (cfg.scenes && !files('.rm-auds .slot').length && root._faudRow && root._faudRow.files[0]) {
          /* Фон живёт в своём ряду, а зеркало в старый тайл не легло: без этого
             файл ушёл бы в расчёт пустым, и сервер честно сказал бы «<Audio 1>
             нет», хотя трек лежит на месте. Отправляем прямо из ряда - и заодно
             включаем флаг своего звука, чтобы сервер не счёл фон отсутствующим. */
          if (bedOff) noteMsg('фон выключен кнопкой в шапке карточки «Аудио»: фоновое аудио 1 не ушло в модель генерации, трек на месте');
          else {
            fd.append('aud0', root._faudRow.files[0]);
            if (root._snd !== 'own') { root._snd = 'own'; root._setSndState && root._setSndState('own'); }
          }
        }
        if (bedOff && files('.rm-auds .slot').length)
          noteMsg('фон выключен кнопкой в шапке карточки «Аудио»: фоновое аудио 1 не ушло в модель генерации, трек на месте');
        return fd;
      },
    },
  });
  onScenes = () => prev();
  const STEPS_HINT = {
    4: 'Быстро, но без запаса: в речи могут теряться слова. Для простых сцен — разговор, ходьба, предмет в руках.',
    6: 'Золотая середина: разговор на камеру, ходьба, медленные движения.',
    8: 'Высокая динамика: танцы, свободные взмахи руками, толпы, дождь, листва на фоне.',
  };
  const extraRow = cfg.swap ? `<div class="row"><div class="row-l">Скорость и качество</div>
      <div class="seg rm-acc" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><button data-x="pika">Pika Flex<small>8 шагов, рекомендуется</small></button><button data-x="old">Прежнее<small>другое ускорение</small></button></div>
      <div class="hint rm-acc-hint"></div></div>
    <div class="row"><div class="row-l">Звук и губы</div>
      <div class="seg sw-snd" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr) 1fr"><button data-v="original">Звук видео<small>основной вариант</small></button><button data-v="lock">Подгонка губ<small>пробный, может сломать замену</small></button><button data-v="model">Звук модели<small>если в видео нет звука</small></button></div>
      <div class="hint sw-snd-hint"></div>
      <div class="sw-aend-row" hidden style="margin-top:8px"><label style="font-size:12.5px">Где первый герой замолкает, секунды <input class="sw-aend" inputmode="decimal" placeholder="например 1.75" style="width:110px"></label>
        <div class="hint">Только для «Подгонки губ» при смене плана: до этой секунды говорит первый герой, дальше он молчит и рот закрыт. Оставьте пустым, если не знаете.</div></div></div>
    <div class="row"><label class="cw-chk" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="sw-small" checked> Уменьшать загруженное видео до размера результата (быстрее)</label>
      <div class="hint">Быстрее, на результат почти не влияет.</div></div>
    <div class="rm-loras"></div>
    <div class="row"><label class="cw-chk" style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="sw-auto" checked> Длина как у загруженного видео</label>
      <div class="hint">Выключите, чтобы задать длину ползунком ниже.</div></div>
    <div class="note warn rm-swapneed" hidden><span>Для этого пресета нужен маленький файл (0,16 ГБ). <button class="btn mini pri" type="button" id="swapGet">Скачать</button></span></div>`
    : cfg.stepCount === 'user' ? `   <!-- ряды шагов и ускорения - у режима, где число шагов выбирает человек -->
    <div class="row"><div class="row-l">Ускорение</div>
      <div class="seg rm-acc" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><button data-x="pika">Pika Flex<small>8 шагов, лучше звук</small></button><button data-x="old">Прежнее<small>4–8 шагов</small></button></div>
      <div class="hint rm-acc-hint"></div></div>
    <div class="row"><div class="row-l">Шаги</div>
      <div class="seg rm-steps" style="grid-template-columns:repeat(3,1fr)">
        <button data-s="4">4<small>быстро</small></button><button data-s="6">6 <small>баланс</small></button><button data-s="8">8<small>динамика</small></button>
      </div><div class="hint rm-steps-hint"></div></div>
    <div class="row"><div class="row-l">Точность переноса с изображений</div>
      <div class="seg rm-rs" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"><button data-r="match">Быстро<small>изображения уменьшаются</small></button><button data-r="max">Максимум<small>лучшее сходство</small></button></div>
      <div class="hint rm-rs-hint"></div></div>
    <div class="rm-loras"></div>`
    : cfg.scenes && cfg.draftPass ? `<details class="agvar" open><summary>Как работает</summary><div class="hint" style="font-size:12.5px;line-height:1.55">
      <b>1.</b> Загрузите изображения героя и места (необязательно: можно только текстом). <b>2.</b> Выберите формат и размер. <b>3.</b> Добавьте сцены: нажмите «+» на ленте, напишите, что происходит. Длину сцены меняйте, потянув правый край блока на ленте. У каждой сцены можно загрузить свои изображения, иначе берутся общие.<br>
      <b>Черновик</b> считается быстро (4 шага, меньший размер): так видно, что получится. Когда всё нравится, нажмите «Сделать всё в хорошем качестве»: сцены пересчитаются с теми же текстами, детали станут лучше. Одну сцену можно переделать отдельно кнопкой «Переделать».<br>
      Каждая следующая сцена по умолчанию продолжает конец прошлой, но при долгой цепочке изображение портится, поэтому смену плана программа ставит сама (знак ✂ на ленте). Ориентир по времени: около минуты расчёта на секунду на RTX 4060 Ti 16 ГБ.</div></details>`
    : cfg.mode === 'actor' ? `<details class="agvar"><summary>Как работает</summary><div class="hint" style="font-size:12.5px;line-height:1.5">Один проход, 10 шагов — настройки из вашего workflow «Direct AI Actor» (ER-SDE, разреженное внимание). Первое изображение — стартовый кадр. Голос берётся из загруженного аудио только как тембр, а слова — те, что вы напишете в промпте в &lt;d&gt;[Язык] …&lt;/d&gt;.</div></details>
    <div class="rm-loras"></div>`
    : `<div class="row"><div class="row-l">Как запускается</div><div class="status-box rm-act"><span class="hint">Проверяем ComfyUI…</span></div></div>
    <div class="rm-loras"></div>`;
  const upd = paramsCard($('.rm-params', root), S, {
    n: cfg.scenes ? 2 : 3, duration: !cfg.scenes,
    extraRow: (cfg.graph === 'hybrid' ? `
      <div class="row">
        <div class="row-l">Резкость второго прохода <b id="usSharpV">2</b></div>
        <input type="range" id="usSharp" min="1" max="6" step="1" value="2">
        <div class="ticks"><span>1 точнее</span><span>3</span><span>6 детали</span></div>
        <div class="hint">Работает, пока во втором проходе стоит 2D-апскейлер (он выбран по умолчанию):
          1 — ближе к оригиналу, 6 — больше деталей, но дальше от исходной картинки.</div>
      </div>` : '') + extraRow,
    onChange: () => {
      prev();
      $$('.rm-steps button', root).forEach(b => b.classList.toggle('on', +b.dataset.s === S.steps));
      $$('.rm-rs button', root).forEach(b => b.classList.toggle('on', b.dataset.r === S.refSize));
      const h = $('.rm-steps-hint', root); if (h) h.textContent = STEPS_HINT[S.steps];
      const rh = $('.rm-rs-hint', root); if (rh) rh.textContent = REF_HINT[S.refSize];
      if (cfg.swap) { const d = $('.dur', root); if (d) { d.max = 15; d.disabled = S.autoLen !== false; } root._paintSnd && root._paintSnd(); }
      $$('.rm-acc button', root).forEach(b => b.classList.toggle('on', b.dataset.x === S.accel));
      const ah = $('.rm-acc-hint', root); if (ah) ah.textContent = S.accel === 'pika'
        ? 'Pika H3 Flex Turbo: звук получается заметно лучше. Работает на 6–8 шагах (4 шага для неё поднимутся до 6).' + (S.pikaHave === false ? ' Файла Pika нет — скачайте его в разделе «Настройки».' : '')
        : 'Прежнее ускорение (LoRA на 4 шага): быстрее, но звук проще.';
    },
  });
  root._upd = upd;
  if (cfg.swap) {
    S.sound = 'original'; S.smallRef = true;
    const SND_HINT = { lock: 'Пробный режим: модель рисует рот под звук вашего видео, голоса остаются на своих героях. Но при двух героях и смене плана вторая замена может не получиться. Нужен звук в видео.',
      original: 'Основной вариант: в результат кладётся звук вашего видео, а замена героев работает надёжнее. Губы модель рисует сама, поэтому они могут не попадать в слова.',
      model: 'Звук придумает модель. Выберите, если в вашем видео нет звука.' };
    const paintSnd = () => { $('.sw-aend-row', root).hidden = S.sound !== 'lock'; $$('.sw-snd button', root).forEach(b => b.classList.toggle('on', b.dataset.v === S.sound)); $('.sw-snd-hint', root).textContent = SND_HINT[S.sound]; };
    $('.sw-snd', root).onclick = e => { const b = e.target.closest('button'); if (b) { S.sound = b.dataset.v; paintSnd(); } };
    $('.sw-small', root).onchange = e => { S.smallRef = e.target.checked; };
    $('.sw-auto', root).onchange = e => { S.autoLen = e.target.checked; changed(); upd(); };
    paintSnd(); root._paintSnd = paintSnd;
    mountLoras($('.rm-loras', root), S, ['realism', 'motion']);
    S.loras.realism.on = false; S.loras.motion.on = false; S._paintLoras && S._paintLoras();
  }
  $('.rm-params', root).addEventListener('click', e => {
    const s = e.target.closest('.rm-steps button'); if (s) { S.steps = +s.dataset.s; upd(); }
    const r = e.target.closest('.rm-rs button'); if (r) { S.refSize = r.dataset.r; upd(); }
    const x = e.target.closest('.rm-acc button'); if (x) { S.accel = x.dataset.x; if (S.accel === 'pika' && S.steps < 6) S.steps = 8; upd(); }
  });
  upd();
  /* Лоры и выбор ускорителя - свойства режима, а не его имени: список и
     включённый по умолчанию вид объявлены в описании. */
  if (cfg.loras) {
    if (cfg.loras.def) S.loras = cfg.loras.def;
    mountLoras($('.rm-loras', root), S, cfg.loras.list);
  }
  if (cfg.accel && API) fetch('/api/status').then(r => r.json()).then(st => {  // Pika is the default when its file is there
    const m = (st.models || []).find(x => x.role === 'pika_lora'); S.pikaHave = !!(m && m.have);
    if (S.pikaHave) { S.accel = 'pika'; S.steps = 8; }
    upd();
  }).catch(() => {});

  if (cfg.graph === 'hybrid' && API) {
    const box = $('.rm-act', root);
    const check = async () => {
      try {
        const a = await (await fetch('/api/action/info')).json();
        S.faithful = a.faithful; upd();
        // only the LoRAs this ComfyUI actually has can be switched and tuned
        mountLoras($('.rm-loras', root), S, [...(a.dmad ? ['dmad'] : []), ...(a.speed ? ['speed'] : [])]);
        const row = (ok, t) => `<div class="${ok ? 'ok-t' : 'warn-t'}">${ok ? '' : '—'} ${t}</div>`;
        box.innerHTML = (a.faithful ? '<b class="ok-t">Точная копия вашего workflow</b> <span class="hint">· обычная схема: со второй сцены (нода точного режима не принимает маску продолжения) и в сценах со звуком из файла (точная схема не держит звук, под фоном персонаж пел бы отсебятину)</span>' : '<b class="warn-t">Упрощённая схема (то же 8 + 4 шага)</b>')
          + row(a.selflift, 'SelfLift сэмплер (8 шагов в низком разрешении + 4 в высоком)')
          + row(a.refiner, 'H3 Sigma Refiner (+1 финальный шаг)')
          + row(a.upscaler, 'апскейлер h3_upscaler_lms')
          + row(!!a.dmad, 'LoRA DMAD') + row(!!a.speed, 'LoRA Speed Slider')
          + (a.faithful ? '' : '<span class="hint">Чего нет — заменяется ближайшим: обычный двухпроходный сэмплинг с тем же графиком 8 + 4. Установите недостающее в ComfyUI, и приложение само переключится на точную копию.</span>');
      } catch { box.innerHTML = '<span class="hint">ComfyUI не отвечает</span>'; }
    };
    onNav(cfg.mode, check);
    check();
  }
  /* Every group of files this mode holds gets the same button in the heading above it: «Всё к сценаристу».
     One action everywhere - only the icon says what is being sent. The Agent is filled, never
     restarted: whatever a person has typed and whichever «Промт для» they chose stay as they are. */
  const agHeadBtn = (host, icon, what) => {
    if (!host) return null;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn mini agall-h';
    b.textContent = icon + ' Всё к сценаристу';
    b.title = 'Сложить в чат сценариста ' + what + ' - он допишет к тому, что уже лежит, и ничего не очистит';
    b.addEventListener('click', e => e.stopPropagation());   // a press here must not fold the card
    host.append(b);
    return b;
  };
  // a button with nothing to take is a dead button: it lies grey until a file appears
  const agCount = (btn, fn) => { btn._agCount = fn; btn.dataset.agKind = '1'; return btn; };
  const agSay = (what, added, again, tail) => {
    toast(added ? ('В чат сценариста добавлено ' + what + ': ' + added + (again ? ' · ' + again + ' уже лежало' : '') + (tail || ''))
                : ('Всё это ' + what + ' уже лежит в чате сценариста' + (tail || '')));
  };

  // ···· images: the common places, and in the studios also every scene's own places
  const imgBtn = agHeadBtn($('.card-h', $('.rm-imgs', root).closest('.card')), '🖼',
    'все изображения - и общие, и те, что лежат в отдельных сценах');
  if (imgBtn) agCount(imgBtn, () => $$('label.ref', imgsEl).filter(r => r._file).length
    + $$('.sc', root).reduce((z, cc) => z + ((cc._files || []).filter(Boolean).length), 0)
    + (cfg.videos && cfg.swap ? $$('.slot', vidsEl).filter(s => s._src || s._file).length : 0));
  if (imgBtn) imgBtn.onclick = async () => {
    const want = [];
    // the number of a tag is the place the picture stands in, not its rank among the filled ones
    $$('label.ref', imgsEl).forEach((r, j) => { if (r._file) want.push({ f: r._file, note: 'общий референс, тег <Picture ' + (j + 1) + '>' }); });
    $$('.sc', root).forEach((cc, i) => (cc._files || []).forEach((f, j) => { if (f) want.push({ f, note: 'сцена ' + (i + 1) + ', своё фото, тег <Picture ' + ((cc._baseFixed || cc._base || 10 * (i + 1)) + j) + '>' }); }));
    // in «Замена» the video stands in the same row as the pictures and has no heading of its own, so
    // this button takes it too; elsewhere the video has its own button and must not be doubled
    if (cfg.videos && cfg.swap) $$('.slot', vidsEl).forEach((s, j) => { const f = s._src || s._file; if (f) want.push({ f, vid: true, note: 'видео, в котором меняем, тег <Video ' + (j + 1) + '>' }); });
    if (!want.length) { toast('Изображений нет - сначала добавьте их'); return; }
    // whatever goes into the chat, the Agent writes for the section the person pressed the button in
    const moved = agPickTarget(cfg.mode);
    let added = 0, again = 0, own = 0;
    try {
      for (const it of want) {
        if (it.vid) { if (AG.att.some(a => a.frame && a.vname === it.f.name)) { again++; continue; } if (await agAttachFile(it.f)) added++; else again++; continue; }
        if (AG.att.some(a => a.file && a.file.name === it.f.name && a.file.size === it.f.size && (a.note || '') === (it.note || ''))) { again++; continue; }
        await agAttachFile(it.f, it.note); added++;
        if (it.note.startsWith('сцена')) own++;
      }
      agGo();
      const common = added - own;
      toast(added ? ('В чат сценариста добавлено изображений: ' + added
          + (common && own ? ' (общих ' + common + ', из сцен ' + own + ')' : own ? ' (все из сцен)' : '')
          + (again ? ' · ' + again + ' уже лежало' : '') + moved)
          : 'Все эти изображения уже лежат в чате сценариста' + moved);
    } catch { toast('Не удалось передать изображения сценаристу'); }
  };

  // ···· reference videos: the Agent receives them as frames, which is how a video reaches the model
  if (cfg.videos && !cfg.swap) {
    const vb = $('.rm-vids', root);
    const vidBtn = (vb && !vb.closest('.ra-tiles')) ? agHeadBtn($('.sub-l', vb.parentElement), '🎞',
      'референс-видео - модель получит их кадрами') : null;
    if (vidBtn) agCount(vidBtn, () => $$('.slot', vidsEl).filter(s => s._src || s._file).length);
    if (vidBtn) vidBtn.onclick = async () => {
      const list = $$('.slot', vb).map(s => s._src || s._file).filter(Boolean);
      if (!list.length) { toast('Референс-видео нет - сначала добавьте его'); return; }
      const moved = agPickTarget(cfg.mode);
      let added = 0, again = 0;
      try {
        for (const f of list) {
          if (AG.att.some(a => a.frame && a.vname === f.name)) { again++; continue; }
          if (await agAttachFile(f)) added++;
        }
        agGo();
        agSay('видео (кадрами)', added, again, moved);
      } catch (err) { toast('Не удалось передать видео сценаристу: ' + (err && err.message ? err.message : '')); }
    };
  }

  // ···· reference audio (the studios have their own audio card and its button)
  if (!cfg.scenes) {
    const ab = $('.rm-auds', root);
    const audBtn = (ab && !ab.closest('.ra-tiles')) ? agHeadBtn($('.sub-l', ab.parentElement), '🎧',
      'весь референс-аудио: Сценарист распознает слова и вставит их в промпт') : null;
    if (audBtn) agCount(audBtn, () => $$('.slot', audsEl).filter(s => s._file).length);
    if (audBtn) audBtn.onclick = async () => {
      const list = $$('.slot', ab).map(s => s._file).filter(Boolean);
      if (!list.length) { toast('Референс-аудио нет - сначала добавьте его'); return; }
      if (await speechReady()) return;
      let added = 0, again = 0;
      for (let j = 0; j < list.length; j++) {
        const f = list[j];
        try {
          const ac = setActx();
          const buf = await ac.decodeAudioData(await f.arrayBuffer());
          const e = Math.min(buf.duration, 15);
          const where = 'референс-аудио ' + (j + 1) + ', тег <Audio ' + (j + 1) + '>'
            + (buf.duration > 15 ? ' (берём первые 15 с)' : '');
          if (await setChatAudio(wavSlice(buf, 0, e), f.name, e, where)) added++; else again++;
        } catch (err) { toast('Не удалось передать «' + f.name + '»: ' + (err && err.message ? err.message : '')); }
      }
      const moved = agPickTarget(cfg.mode);
      agGo();
      agSay('аудио', added, again, moved);
    };
  }

  // ···· the prompt card: a way in that also chooses what the Agent is writing for
  {
    const pe = $('.rm-prompt', root) || $('.lm-scenes', root) || (cfg.scenes ? $('.sc textarea', root) : null);
    const pcard = pe && pe.closest('.card');
    if (pcard) {
      /* Кнопка переноса одна на окно и называется одинаково во всех окнах. Она забирает
         всё: тексты (сценарий и промт, если они разные) и все файлы режима. Помечена
         ag-draft, чтобы перенос не кликал сам себя, и ag-keep, чтобы не пряталась за
         кнопками групп файлов. */
      const go = document.createElement('button');
      go.type = 'button'; go.className = 'btn mini agall-h ag-draft ag-keep';
      if (cfg.scenes) {
        // the same one-click round trip the single field has, but for the whole sheet at once
        const gg = document.createElement('button');
        gg.className = 'btn mini agall-h ag-draft ag-keep';
        gg.textContent = '🤖 Сценарист перепишет сцены';
        gg.title = 'Отправить все сцены сценаристу одним сообщением: он перепишет их, и каждая вернётся в свою карточку. Фото и песни сцен остаются на местах.';
        gg.onclick = () => agGenerate(gg, { mode: cfg.mode, scenes: true, text: () => agScenesText(root) });
        /* кнопка «Сценарист перепишет сцены» из шапки ушла: вместо неё под каждым текстовым окном сцены стоит «Переписать сцену» */
        gg._agCount = () => $$('.sc', root).filter(c => ($('textarea', c) || {}).value.trim()).length;
      }
      go.textContent = '🤖 Всё к сценаристу';
      go.title = cfg.scenes
        ? 'Унести Сценаристу всё из этого режима: тексты всех сцен по порядку, картинки, видео и песни. Сценарист пишет для «' + cfg.title + '»; ответ вернётся в те же сцены.'
        : 'Унести Сценаристу всё из этого режима: текст сценария и промта, картинки, видео и звук. Сценарист пишет для «' + cfg.title + '»; ответ вернётся в это же поле.';
      $('.card-h', pcard).append(go);
      go.onclick = async () => {
        let carried = 0;
        try { carried = await agCarry(cfg.mode); } catch (e) { carried = 0; }
        const scf = pcard.querySelector('.sc-draft') || (root._srWin ? root._srWin.sc : null);
        const own = scf ? String(scf.value || '').trim() : '';
        const pr = pe ? String(pe.value || '').trim() : '';
        const sheet = agScenesText(root);
        const body = cfg.scenes ? (own ? 'Сценарий:\n' + own + '\n\nСцены:\n' + sheet : sheet)
          : (own && pr && own !== pr ? 'Сценарий:\n' + own + '\n\nПромт:\n' + pr : (pr || own));
        agDraftOut(body, cfg.mode, cfg.scenes ? 'тексты сцен' : 'текст окна', carried);
      };
    }
  }
  /* Раздел говорит сценаристу, где его окно сценария. В режиме с одним полем это оно, а в
     студии сцен - окно той сцены, на которой человек сейчас; если ни на какой - первой
     пустой сцены, а если все заполнены, последней. Сам сценарист про это не знает. */
  scenarioResolvers.set(cfg.mode, cfg.scenes
    ? () => {
      const list = $$('.sc', root).filter(c => c._win);
      if (!list.length) return null;
      if (root._sel != null && list[root._sel]) return list[root._sel]._win;
      return (list.find(c => !c._win.value().trim()) || list[list.length - 1])._win;
    }
    : () => scWin);
  if (cfg.scenes) scenarioSheetResolvers.set(cfg.mode, () => (root._srWin && root._srWin.sc && root._srWin.sc.isConnected ? root._srWin : null));
  return { root, S, upd, voice: () => files('.rm-auds .slot').length, prompt: () => promptEl(), imgSlots: () => $$('.ref input', imgsEl) };
}
export const RM = {
  refs: makeRefMode({
    mode: 'refs', title: 'Видеостудия', pill: 'Singularity Ref2V · 1 проход', dur: 6, maxImages: 9, videos: true, frames: true,
    stepsUI: true, stepCount: 'user', accel: true, loras: { list: ['realism', 'motion'] },
    sub: 'Видео по изображениям, видео и аудио: персонаж, локация, движение, голос',
    refHint: 'Изображения — персонажи, локация, предметы (до 9). Видео задаёт движение или камеру, аудио — голос, ритм или атмосферу (всего до 12 файлов). В промпте ссылайтесь на изображения как &lt;Picture 1&gt;, &lt;Picture 2&gt;…',
    placeholder: '<Picture 1> идёт по ночной улице к камере, дождь, неон…',
  }),
  actor: makeRefMode({
    mode: 'actor', title: 'Актёр', pill: 'Singularity Ref2V · 10 шагов', dur: 14, maxImages: 3, videos: false,
    stepsUI: true, stepCount: 10, loras: { list: ['realism'], def: { realism: { on: true, v: .7 } } },
    sub: 'Диалоги и крупные планы: актёрская игра, эмоции и голос по образцу — лучше всего для реализма',
    refHint: 'Первое изображение — стартовый кадр видео (его композиция сохранится). Аудио — образец голоса: из него берётся только тембр и манера, а слова произносятся новые, из вашего промпта. Нужны два голоса — запишите оба в одно аудио. Промпт удобно писать в разделе «Сценарист» (цель «Актёр»).',
    placeholder: '@image1 - keyframe, first frame of the target video… Лучше всего писать в «Сценаристе»: он знает формат этого режима',
  }),
  swap: makeRefMode({
    mode: 'swap', title: 'Замена', pill: 'Готовый пресет · Ref2V + LoRA замены', dur: 6, maxImages: 2, videos: true, swap: true,
    stepsUI: true, stepCount: 10, accel: true,
    sub: 'Берём ваше видео и меняем в нём человека на своего персонажа',
    refHint: '<b>Важно:</b> видео до 15 секунд. Размер результата не больше 720p (1280×736), иначе очень долго. На изображении один герой и простой фон. Используйте лица людей только с их согласия.',
    placeholder: '',
  }),
  long: makeRefMode({
    mode: 'long', title: 'Студия', pill: 'Сцены подряд · Pika', dur: 20, maxImages: 5, videos: false, scenes: true, graph: 'pika',
    sub: 'Клипы и ролики по сценам: каждая сцена до 15 секунд и продолжает прошлую. Музыка — общая на ролик или своя в каждой сцене',
    refHint: 'До 5 изображений-референсов: персонаж, локация, предмет, одежда, стиль — всё, что должно сохраняться. Они подаются в каждую сцену, поэтому лицо и место не «плывут». В тексте сцены ссылайтесь на них как &lt;Picture 1&gt;, &lt;Picture 2&gt;… Чем больше референсов, тем тяжелее и дольше считается сцена.',
    placeholder: '',
  }),
  action: makeRefMode({
    mode: 'action', title: 'Экшн-видео', pill: 'Hybrid · 8 + 4 шага', dur: 8, maxImages: 6, videos: false, graph: 'hybrid',
    sub: 'Бой, погоня, бег, стрельба — динамичные сцены с вашими персонажами',
    refHint: 'До 6 изображений: персонажи и локация. До 3 аудио: голос, ритм или атмосфера (вместе с изображениями). В промпте: &lt;Picture 1&gt; или роли вида «@image1 - character reference».',
    placeholder: '@image1 - character reference. Девушка с @image1 убегает по ночному рынку, опрокидывает корзины…',
  }),
  actionsc: makeRefMode({
    mode: 'actionsc', title: 'Экшн фильм', pill: 'Гибрид · 8 + 4 шага · сцены подряд', dur: 10, maxImages: 5, videos: false, scenes: true,
    graph: 'hybrid', draftPass: false,   // черновика нет: сцена сразу считается 8 + 4 шага
    baseVideo: false, partsOnly: true,   // готового видео не продолжает; режим «весь ролик» не нужен
    sub: 'Длинный экшн по сценам: каждая следующая продолжает прошлую, готовые клипы склеиваются в один ролик',
    refHint: 'До 5 изображений: персонажи, локация, предмет. В тексте сцены ссылайтесь на них &lt;Picture 1&gt;, &lt;Picture 2&gt; - программа сама поставит номера по местам. Звук модель делает сама, но им можно управлять: в карточке «Аудио» кладут фон на весь ролик (один файл) и до трёх аудио на каждую сцену — их номера идут десятками, и промпт решает, где какой слушать.',
    placeholder: '',
  }),
  clipsc: makeRefMode({
    mode: 'clipsc', title: 'Большой музыкальный клип', pill: 'Клип по треку · Pika', dur: 10, maxImages: 5, videos: false,
    scenes: true, graph: 'pika', clipScenes: true, baseVideo: false,   // сцены по треку; своего видео клип не продолжает - его база трек
    sub: 'Клип по вашей музыке: сцены рождаются из трека, готовые клипы склеиваются в один ролик',
    refHint: 'До 5 изображений: герой, место, предмет, стиль - они подаются в каждую сцену, поэтому лицо и место не «плывут». В тексте сцены ссылайтесь на них как &lt;Picture 1&gt;, &lt;Picture 2&gt;… В карточке «Аудио» кладите трек на весь ролик: от его длины зависят количество и длительность сцен.',
    placeholder: '',
  }),
};

export async function swapCheck() {
  const have = await presetsHave(), n = $('.rm-swapneed', $('#view-swap')); if (n) n.hidden = have.swap_lora !== false;
}
$('#swapGet').addEventListener('click', () => mdStart(['swap_lora']));
onNav('presets', async () => { PR.tab = ''; presetsPaint(); });
presetsPaint();
if (typeof window !== 'undefined') window.h3SwapCheck = swapCheck;   // нужна tabs.goTo, когда кнопки нет
/* Общий хаб не импортирует разделы (иначе он исполнялся бы позже нас, и чтение
   общего состояния в нашем теле падало). О своих значениях сообщаем сами. */
registerViews({ L, RM, V, lTrim, lUpd, loadAudio, loadPiece, refsEl, syncSel, vUpd });
