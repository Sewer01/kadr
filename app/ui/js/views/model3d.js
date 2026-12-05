/* Разделы «3D» и «2D анимация» на верхней панели после «Озвучки».

   3D: картинка -> Trellis 2 -> файл модели. Программа не считает сетку сама: она подставляет
   картинку в готовый граф (app/graphs3d/trellis.json) и запускает его, а готовый файл приносит
   jobs.finish_job и пишет путь в строке ниже.

   Здесь только честная готовность: каких узлов и файлов не хватает и где их взять. САМИ файлы
   качаются НЕ отсюда - они стоят строками в «Настройках» → «Модели», рядом с остальными
   моделями, с той же полосой прогресса и докачкой; отсюда до них одна кнопка. */

import { $, copyText, esc, newSeed, toast } from '../core/util.js';
import { postJSON } from '../core/net.js';
import { goTo, onNav } from '../core/tabs.js';
import { promptHandlers, scenarioWindow } from '../ui/scenario.js';
import { qAdd } from './queue.js';

const PAGE = {
  td: { view: 'view-td', kind: 'td', title: '3D-модель из картинки',
        how: 'Картинка -> Trellis 2 -> сетка. Считает ComfyUI, модель остаётся файлом, который можно открыть в Blender или другом просмотрщике 3D.' },
  icon: { view: 'view-icon', kind: 'icon', title: 'Анимированные значки',
          how: 'Короткий цикл на несколько кадров (значок Telegram, живая картинка). Героя можно '
             + 'придумать по картинке, вырезать прямо из своего ролика или повторить движение из '
             + 'ролика. Готовые значки кладутся в Библиотеку, там же, где видео.' }
};

const state = {};   // kind -> {последний ответ /api/maker/state}
const TDF = {};     // kind -> выбранная картинка (окно ниже показывает по ней миниатюру)
const VDF = {};     // kind -> ролик с движениями (нужен второму режиму «2D анимации»)
/* Режим «2D анимации», на котором человек сейчас стоит. Сервер по нему и готовность считает,
   и список настроек отдаёт: у режимов разные узлы, разные файлы и разные поля. */
const MODE = {td: 'clean', icon: 'image'};
let lastCheck = 0;  // когда готовность проверяли в последний раз
const BOOT = {};  // kind -> таймер перепроверки, пока ядро поднимается
const gb = n => (n / 1e9).toFixed(2).replace('.', ',') + ' ГБ';
/* Окно «Сценарий» + «Промт» значков ставит общий модуль (js/ui/scenario.js), как во всех
   режимах: свои слова - в сценарий, в модель уходит промт. SCEN_GRAPH помнит, какой текст в
   промт положили мы из графа, чтобы не затереть то, что человек написал сам. */
const SCEN = {};
const SCEN_GRAPH = {};

/* Чем заканчивается «2D анимация»: значки (кадры PNG, WEBP и стикер) или только стикер
   Telegram, как два выхода у автора графов. У «3D» такого выбора нет - там режим держит MODE. */
const OUTK = {td: 'icons', icon: 'icons'};

/* Одна строка готовности: кружок состояния, что это, и откуда это берётся. Рядом пишем,
   ОТКУДА узел: «нет · узел RMBG» без источника - это тупик (так и сказали прямо). */
const MARK = { true: ['ok', 'есть'], false: ['no', 'нет'], null: ['?', 'не известно'] };
/* «4 узлов» читается как ошибка: русские числа согласуются с формой слова */
const plu = (n, forms) => forms[n % 10 === 1 && n % 100 !== 11 ? 0
  : (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20)) ? 1 : 2];
const row = (ok, text, src) => {
  const m = MARK[String(ok)] || MARK.null;
  return `<div class="mk-li"><i class="${m[0]}">${esc(m[1])}</i><span>${esc(text)}</span>`
    + (m[0] === 'ok' || !src ? '' : `<em>${src}</em>`) + `</div>`;
};
const nodeSrc = n => n.own ? 'узел самой программы, ставится кнопкой ниже'
  : (n.src ? `ставится пакетом <a href="${esc(n.src.url)}" target="_blank" rel="noreferrer">${esc(n.src.title)}</a>`
    : (n.core ? 'есть в ядре ComfyUI - нужна свежая версия ядра' : 'неизвестно откуда'));
/* Разметку пишем, только когда она правда изменилась. Фоновая перепроверка готовности
   приходит через полсекунды после того, как человек вернулся в окно, и успевала выбросить
   кнопку из-под курсора до mouseup - нажатие терялось («кнопки не реагируют»). */
const setHtml = (box, html) => {
  if (!box || box.innerHTML === html) return false;
  box.innerHTML = html;
  return true;
};

const MK = {};    // kind -> что сейчас ставится (строка под списком)
let MK_KIND = null;

function paintState(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-need');
  if (!box) return;
  if (!s || s.error) { setHtml(box, `<div class="hint">${esc((s && s.error) || 'сервер не ответил')}</div>`); return; }
  paintModes(kind, s);
  const missModels = (s.models || []).filter(m => !m.have), missNodes = (s.nodes || []).filter(n => !n.have);
  /* файлы второго режима (те же, что у «Референсов») - тоже часть готовности: сказать
     «всё на месте» и упасть на отсутствии модели - значит соврать человеку дважды */
  const missExtra = (s.mode_files || []).filter(f => !f.have);
  const missPacks = (s.packs || []).filter(x => !x.classes.length || (s.nodes || []).some(n => x.classes.includes(n.cls) && !n.have));
  const packs = missPacks.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.title)}</a>`
    + (x.gb ? ` (${x.gb} ГБ файлов)` : '')).join(', ');
  const busy = MK_KIND === kind;
  /* Список того, что проверили, под замечанием: в открытом виде он был длиннее самих
     настроек, и человек не находил главного - можно делать или нет и что нажать. */
  const list = (s.nodes || []).map(n => row(n.have, `узел ${n.cls}`, nodeSrc(n))).join('')
    + (s.models || []).map(m => row(m.have, `${m.file} · ${gb(m.size)} · папка ${m.folder}`,
        `<a href="${esc(m.url)}" target="_blank" rel="noreferrer">страница файла</a>`)).join('')
    + (s.mode_files || []).map(f => row(f.have, `${f.title}${f.file ? ' · ' + f.file : ''} · ${f.gb} ГБ`,
        'те же файлы, что у раздела «Референсы»: качаются в «Настройках» → «Модели»')).join('');
  const ready = s.nodes_ready && s.models_ready;
  const nodesNum = (s.nodes || []).length;
  const filesNum = (s.models || []).length + (s.mode_files || []).length;
  const lack = [];
  if (missNodes.length) lack.push(missNodes.length + ' ' + plu(missNodes.length, ['узла', 'узла', 'узлов']));
  if (missModels.length) lack.push(missModels.length + ' ' + plu(missModels.length, ['файла модели', 'файла моделей', 'файлов моделей']));
  if (missExtra.length) lack.push(missExtra.length + ' ' + plu(missExtra.length, ['файла', 'файла', 'файлов']) + ' этого режима');
  const miss = 'Не хватает: ' + (lack.join(' и ') || 'ничего')
    + (Number(s.gb) > 0 ? ' - всего на ' + s.gb + ' ГБ' : '')
    + (s.unknown ? ' · ComfyUI не ответил, проверьте, что он запущен' : '');
  /* Отдельной карточки «что нужно программе» в программе нет ни в одном режиме: есть небольшое
     не убираемое окно с информацией - одно замечание, что можно делать или чего не хватает,
     кнопки, откуда это взять, и полный список проверки под своей строкой. */
  if (s.booting && !s.nodes_ready) {
    /* Ядро ещё поднимается: узлы проверить нельзя, а сказать «не хватает узлов» - значит
       соврать. Проверка пройдёт сама, как только ComfyUI ответит (см. BOOT и coreOnEvent). */
    box.className = 'note mk-need';
    return setHtml(box, `<div class="mk-need-in">
        <b>Ядро ещё поднимается.</b>
        <div class="hint">ComfyUI запускается - обычно около минуты. Узлы проверим сами, как только
          он ответит; нажимать ничего не нужно.${s.models_ready ? '' : ' Файлы моделей видимы и сейчас: они на диске.'}</div>
        <details><summary>Что именно проверяли: ${nodesNum} ${plu(nodesNum, ['узел', 'узла', 'узлов'])}, `
          + `${filesNum} ${plu(filesNum, ['файл', 'файла', 'файлов'])}</summary><div class="mk-list">${list}</div></details>
      </div>`);
  }
  box.className = 'note mk-need' + (ready ? '' : ' warn');
  setHtml(box, `<div class="mk-need-in">
      <b>${ready ? `Всё на месте - можно делать ${kind === 'td' ? 'модель' : goWord(s.out || 'icons')}.` : esc(miss)}</b>
      ${s.note ? `<div class="hint">${esc(s.note)}</div>` : ''}
      ${missNodes.length && packs ? `<div class="hint">нужны пакеты узлов: ${packs}</div>` : ''}
      <div class="mk-need-acts">
        ${missModels.length || missExtra.length ? `<button class="btn mini pri" id="${p.view}-tomod" type="button"
            title="Файлы лежат в общем списке моделей: там же, где у остальных моделей, с полосой прогресса и докачкой">Скачать модели в «Настройках»</button>` : ''}
        ${missNodes.length && ((s.packs || []).length || (s.own || []).length)
            ? `<button class="btn mini" id="${p.view}-pack" type="button" ${busy ? 'disabled' : ''}
                title="Программа сама кладёт свои узлы в custom_nodes, скачивает закреплённые версии пакетов с проверкой контрольной суммы, добирает нужные библиотеки Python и перезапускает ComfyUI">Установить узлы</button>` : ''}
        <button class="btn mini" id="${p.view}-need-refresh" type="button">Проверить заново</button>
      </div>
      <div class="hint" id="${p.view}-mkline" hidden${busy ? '' : ' style="display:none"'}>${busy ? 'Ставим узлы: ' + esc(MK[kind] || '') + '…' : ''}</div>
      <details><summary>Что именно проверяли: ${nodesNum} ${plu(nodesNum, ['узел', 'узла', 'узлов'])}, `
        + `${filesNum} ${plu(filesNum, ['файл', 'файла', 'файлов'])}</summary><div class="mk-list">${list}</div></details>
    </div>`);
  const tomod = $('#' + p.view + '-tomod');
  if (tomod) tomod.onclick = () => goTo('models');
  const again = $('#' + p.view + '-need-refresh');
  if (again) again.onclick = () => { state[kind] = null; refresh(kind); };
  const pack = $('#' + p.view + '-pack');
  if (pack) pack.onclick = async () => {
    pack.disabled = true;
    MK_KIND = kind; MK[kind] = 'ждём ответа'; paintState(kind, s);
    try {
      const r = await postJSON('/api/maker/nodes?kind=' + kind + '&mode='
        + encodeURIComponent(s.mode || MODE[kind] || 'image'), {});
      toast('Ставим: ' + (r.steps || []).join(', ') + '. ComfyUI на минуту закроется и поднимется сам');
    } catch (e) {
      MK_KIND = null; MK[kind] = ''; toast('Не вышло: ' + e.message); paintState(kind, s);
    }
  };
}

/* Режимы - рядом кнопок с подписью внутри, как выбор формата или качества в остальных
   разделах. У «2D анимации» их два: одному нужно только описание словами, другому - ролик с
   движением. У «3D» тоже два, как у автора графов: «Чисто» (Trellis 2) и «Точно» (TripoSplat) -
   они строят сетку разными моделями и по-разному смотрят на картинку. Под кнопками - чем хорош
   выбранный режим и когда он не годится, а не «умолчание, которое лучше». */
function paintModes(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-modes');
  if (!box) return;
  const modes = s.modes || [];
  setHtml(box, modes.map(m => `<button type="button"${m.key === s.mode ? ' class="on"' : ''}
      data-mode="${esc(m.key)}" title="${esc(m.what)} · плюс: ${esc(m.pros)} · минус: ${esc(m.cons)}">${esc(m.title)}</button>`).join(''));
  const cur = modes.find(m => m.key === s.mode);
  const note = $('#' + p.view + '-mode-note');
  if (note) {
    note.innerHTML = cur ? `плюс: ${esc(cur.pros)}<br>минус: ${esc(cur.cons)}` : '';
    note.hidden = !cur;
  }
  const pill = $('#' + p.view + '-pill');
  if (pill) pill.textContent = cur ? cur.title : '';
  const go = $('#' + p.view + '-go');
  if (go) go.textContent = goLabel(kind, s.out || 'icons', s.mode);
  const vid = $('#' + p.view + '-motion');
  if (vid) vid.hidden = !(kind === 'icon' && s.mode === 'motion');
}

/* Перешёл на другой режим — готовность и настройки другие: сервер считает их по режиму,
   поэтому блок перечитывается целиком, а не перекрашивается на глаз. */
function setMode(kind, mode) {
  if (MODE[kind] === mode) return;
  MODE[kind] = mode;
  state[kind] = null;
  refresh(kind);
}

/* Название пуска по выбранному результату: набор файлов, стикер или модель - кнопка
   должна называть то, что человек получит, а не всё подряд «значком». Слово «иконка»
   здесь путало: человек ждал одну картинку, а получается анимация из кадров. */
const goLabel = (kind, out, mode) => kind === 'td' ? 'Сделать модель'
  : out === 'tg' ? 'Сделать стикер'
  : (mode === 'motion' ? 'Сделать анимацию из движения'
    : mode === 'video' ? 'Сделать анимацию из видео' : 'Сделать анимацию');

/* То же слово в короткой строке готовности: «можно делать анимацию». */
const goWord = (out) => out === 'tg' ? 'стикер' : 'анимацию';

/* Второй выбор значков - чем заканчивается работа: «Иконки и персонажи» (всё, что сохраняет
   граф: кадры PNG, WEBP и стикер) или «Стикеры для Telegram» (только WebM: прозрачный фон,
   512 px, до 256 КБ, до 3 секунд). Во втором режиме программа вырезает из графа лишние выходы,
   поэтому ждёт не столько же, а меньше - и лишних файлов в папке не появляется. */
function paintOuts(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-outs');
  if (!box) return;
  const outs = s.outs || [];
  box.hidden = !outs.length;
  setHtml(box, outs.map(o => `<button type="button"${o.key === (s.out || 'icons') ? ' class="on"' : ''}
      data-out="${esc(o.key)}" title="${esc(o.what)}">${esc(o.title)}</button>`).join(''));
  const cur = outs.find(o => o.key === (s.out || 'icons'));
  const note = $('#' + p.view + '-out-note');
  if (note) { note.textContent = cur ? cur.what : ''; note.hidden = !cur; }
  const go = $('#' + p.view + '-go');
  if (go && cur) go.textContent = goLabel(kind, cur.key, MODE[kind]);
}

/* Сменили выход - настройки другие: в режиме стикера сервер не отдаёт то, что стикер держит
   жёстко, поэтому блок перечитывается целиком. */
function setOut(kind, out) {
  if (OUTK[kind] === out) return;
  OUTK[kind] = out;
  state[kind] = null;
  refresh(kind);
}

/* Установка узлов идёт долгим заданием, и страница не должна притворяться, что всё кончилось:
   события «mkn» приходят с тем, что ставится сейчас (app.js их сюда и приносит). */
window.mkOnEvent = m => {
  const kind = MK_KIND;
  if (!kind) return;
  if (m.state === 'done' || m.state === 'error') {
    MK_KIND = null; MK[kind] = '';
    if (m.state === 'done') toast('Узлы установлены'); else toast('Установка не вышла: ' + m.label);
    state[kind] = null; refresh(kind);
    return;
  }
  MK[kind] = m.label || 'установка узлов';
  const el = $('#' + PAGE[kind].view + '-mkline');
  if (el) { el.hidden = false; el.style.display = ''; el.textContent = 'Ставим узлы: ' + MK[kind] + '…'; }
};

async function refresh(kind, quiet) {
  const box = $('#' + PAGE[kind].view + '-need');
  if (box && !state[kind] && !quiet) setHtml(box, '<div class="hint">Проверяю, что установлено…</div>');
  let s = {};
  const q = '/api/maker/state?kind=' + kind + (MODE[kind] ? '&mode=' + encodeURIComponent(MODE[kind]) : '')
    + (kind === 'icon' ? '&out=' + encodeURIComponent(OUTK[kind]) : '');
  try { s = await (await fetch(q, { cache: 'no-store' })).json(); }
  catch (e) { s = { error: 'Сервер не ответил: ' + e.message }; }
  /* перепроверка в фоне: ничего не изменилось - ничего не переклеиваем (см. setHtml) */
  if (quiet && state[kind] && JSON.stringify(state[kind]) === JSON.stringify(s)) { lastCheck = Date.now(); return; }
  state[kind] = s;
  lastCheck = Date.now();
  /* ядро поднимается - перепроверяемся сами каждые 4 с, пока оно не ответит */
  clearTimeout(BOOT[kind]);
  if (s.booting) BOOT[kind] = setTimeout(() => refresh(kind, true), 4000);
  paintState(kind, s);
  paintOuts(kind, s);
  paintFields(kind, s);
  const go = $('#' + PAGE[kind].view + '-go');
  /* одной готовности файлов мало: без картинки считать нечего ни в 3D, ни в значках,
     а второму режиму значков нужен ещё и ролик с движениями */
  if (go) go.disabled = !s.can_make || !TDF[kind]
    || (kind === 'icon' && MODE[kind] === 'motion' && !VDF[kind]);
}

function wire(kind) {
  const p = PAGE[kind];
  const file = $('#' + p.view + '-file'), fmt = $('#' + p.view + '-fmt'), go = $('#' + p.view + '-go'),
        out = $('#' + p.view + '-out'), stop = $('#' + p.view + '-stop'), bar = $('#' + p.view + '-bar');
  /* расчёт идёт в ComfyUI, и полоса у нас своя: сервер Says, сколько это обычно минут, - по
     этому времени полоса ползёт почти до конца и ждёт ответа. Кнопка «Остановить» стоит всё
     время, пока идёт расчёт: без неё человек остаётся с неактивной кнопкой и без выхода. */
  const RUN = {id: null, eta: 0, t0: 0, timer: 0};
  const setBar = pc => { if (bar) bar.style.width = Math.max(0, Math.min(99, pc)) + '%'; };
  const startBar = () => {
    RUN.t0 = Date.now();
    clearInterval(RUN.timer);
    RUN.timer = setInterval(() => setBar(RUN.eta ? (Date.now() - RUN.t0) / (RUN.eta * 1000) * 100 : 8), 900);
    setBar(4);
    if (stop) stop.hidden = false;
  };
  const endBar = full => {
    clearInterval(RUN.timer); RUN.timer = 0; RUN.id = null;
    setBar(full ? 100 : 0);
    if (full) setTimeout(() => setBar(0), 1200);
    if (stop) stop.hidden = true;
    if (go) go.disabled = !(state[kind] && state[kind].can_make) || !TDF[kind];
  };
  if (stop) stop.onclick = async () => {
    try { await postJSON('/api/interrupt', { prompt_id: RUN.id || '' }); } catch (e) { toast('Не вышло: ' + e.message); }
    out.textContent = 'Остановлено. Можно поменять настройки и посчитать заново.';
    endBar(false);
  };
  const galref = $('#' + p.view + '-gal-ref');
  if (galref) galref.onclick = () => loadGallery(kind);
  /* окно картинки = предпросмотр: по выбранному файлу показываем миниатюру (раньше выбора
     из окна не было видно вообще ничего), сюда же картинку можно бросить мышью; сам выбор
     лежит кнопкой под окном */
  const drop = $('#' + p.view + '-drop'), pick = $('#' + p.view + '-pick'), clear = $('#' + p.view + '-clear'),
        thumb = $('#' + p.view + '-thumb'), txt = $('#' + p.view + '-drop-txt'), name = $('#' + p.view + '-name');
  const isMotion = () => kind === 'icon' && MODE[kind] === 'motion';
  /* «из видео» - картинка не нужна: герой берётся из кадров ролика */
  const isVideo = () => kind === 'icon' && MODE[kind] === 'video';
  /* формат файла - ряд кнопок, как все остальные выборы; значение держим на контейнере */
  const fmtVal = () => (fmt && fmt.dataset.v) || 'glb';
  if (fmt) fmt.onclick = e => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    fmt.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    fmt.dataset.v = b.dataset.v;
  };
  const setGo = () => {
    if (!go) return;
    /* в режиме «повтор движений» одного героя мало: без ролика считать нечего, и кнопка,
       которая пошла бы считать движение из воздуха, обещала бы результат впустую */
    go.disabled = !(state[kind] && state[kind].can_make) || (!isVideo() && !TDF[kind])
      || ((isMotion() || isVideo()) && !VDF[kind]);
  };
  const show = f => {
    if (!f) return;
    if (!(f.type || '').startsWith('image/')) { toast('Нужна картинка: PNG, JPG или WEBP'); return; }
    TDF[kind] = f;
    URL.revokeObjectURL(thumb.dataset.url || '');
    thumb.dataset.url = thumb.src = URL.createObjectURL(f);
    thumb.hidden = false; if (txt) txt.hidden = true; if (clear) clear.hidden = false;
    if (name) name.textContent = `${f.name} · ${Math.round(f.size / 1024)} КБ`;
    if (out) out.textContent = '';
    setGo();
  };
  if (pick) pick.onclick = () => file.click();
  if (file) file.onchange = e => { const f = e.target.files[0]; file.value = ''; show(f); };
  if (clear) clear.onclick = () => {
    TDF[kind] = null;
    URL.revokeObjectURL(thumb.dataset.url || '');
    thumb.removeAttribute('src'); thumb.dataset.url = '';
    thumb.hidden = true; if (txt) txt.hidden = false; clear.hidden = true;
    if (name) name.textContent = '';
    if (out) out.textContent = '';
    setGo();
  };
  if (drop) {
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
    drop.addEventListener('dragleave', () => { drop.style.borderColor = ''; });
    drop.addEventListener('drop', e => { e.preventDefault(); drop.style.borderColor = ''; show(e.dataTransfer.files[0]); });
  }
  /* окно ролика с движениями: второму режиму нужна ещё и она. Ролик показывается тут же -
     человек должен видеть, что именно он дал программе (с картинкой это уже работает) */
  const mfile = $('#' + p.view + '-mfile'), mpick = $('#' + p.view + '-mpick'), mclear = $('#' + p.view + '-mclear'),
        mthumb = $('#' + p.view + '-mthumb'), mtxt = $('#' + p.view + '-mdrop-txt'), mname = $('#' + p.view + '-mname'),
        mdrop = $('#' + p.view + '-mdrop');
  const showVid = f => {
    if (!f) return;
    if (!(f.type || '').startsWith('video/')) { toast('Нужен ролик с движениями: mp4, mov, webm или mkv'); return; }
    VDF[kind] = f;
    URL.revokeObjectURL(mthumb.dataset.url || '');
    mthumb.dataset.url = mthumb.src = URL.createObjectURL(f);
    mthumb.hidden = false; if (mtxt) mtxt.hidden = true; if (mclear) mclear.hidden = false;
    if (mname) mname.textContent = `${f.name} · ${Math.round(f.size / 1024)} КБ`;
    setGo();
  };
  if (mpick) mpick.onclick = () => mfile.click();
  if (mfile) mfile.onchange = e => { const f = e.target.files[0]; mfile.value = ''; showVid(f); };
  if (mclear) mclear.onclick = () => {
    VDF[kind] = null;
    URL.revokeObjectURL(mthumb.dataset.url || '');
    mthumb.removeAttribute('src'); mthumb.dataset.url = '';
    mthumb.hidden = true; if (mtxt) mtxt.hidden = false; mclear.hidden = true;
    if (mname) mname.textContent = '';
    setGo();
  };
  if (mdrop) {
    mdrop.addEventListener('dragover', e => { e.preventDefault(); mdrop.style.borderColor = 'var(--accent)'; });
    mdrop.addEventListener('dragleave', () => { mdrop.style.borderColor = ''; });
    mdrop.addEventListener('drop', e => { e.preventDefault(); mdrop.style.borderColor = ''; showVid(e.dataTransfer.files[0]); });
  }
  if (!go) return;
  go.onclick = async () => {
    const f = TDF[kind] || (file && file.files && file.files[0]);
    if (!f && !isVideo()) { toast('Выберите картинку'); return; }
    const vf = VDF[kind];
    if (isVideo() && !vf) { toast('Выберите ролик, из которого берём героя'); return; }
    if (isMotion() && !vf) { toast('Выберите ролик с движениями'); return; }
    go.disabled = true;
    const body = new FormData();
    if (f) body.append('file', f, f.name || 'kadr-3d.png');
    if (isMotion() || isVideo()) body.append('ref', vf, vf.name || 'dvizhenie.mp4');
    try {
      const r = await fetch(`/api/maker/make?kind=${kind}&mode=${encodeURIComponent(MODE[kind] || (kind === 'td' ? 'clean' : 'image'))}`
        + (kind === 'icon' ? `&out=${encodeURIComponent(OUTK[kind])}` : '')
        + `&format=${encodeURIComponent(fmtVal())}`
        + `&name=${encodeURIComponent(((f && f.name) || (vf && vf.name) || 'model').replace(/\.[^.]+$/, ''))}`
        + `&s=${encodeURIComponent(JSON.stringify(collect(kind)))}`,
        { method: 'POST', body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) { out.textContent = j.error || ('сервер ответил ' + r.status); go.disabled = false; return; }
      qAdd(j.prompt_id, 'td', kind === 'td' ? '3D-модель из картинки'
        : (OUTK[kind] === 'tg' ? 'Стикер Telegram'
          : (isMotion() ? 'Живой значок: движение из видео'
            : (isVideo() ? 'Живой значок из ролика' : 'Живой значок из картинки'))));
      out.textContent = 'Считается: ' + (j.eta ? 'обычно около ' + Math.max(1, Math.round(j.eta / 60)) + ' мин' : 'первый раз дольше всего')
        + '. Файл появится здесь, когда ComfyUI закончит.';
      RUN.id = j.prompt_id || null; RUN.eta = Number(j.eta) || 0;
      startBar();
      if (j.prompt_id) promptHandlers.set(j.prompt_id, m => {
        if (m.type === 'done') {
          const files = m.files || [];
          /* путь руками не переписать: даём одну кнопку до папки с результатом */
          const show = (tip) => {
            const b = document.createElement('button');
            b.className = 'btn mini'; b.type = 'button'; b.textContent = 'Показать файл';
            b.title = tip;
            b.style.marginLeft = '8px';
            b.onclick = async () => {
              try { await postJSON('/api/maker/open?kind=' + kind, {}); } catch (e) { toast('Не вышло: ' + e.message); }
            };
            out.appendChild(b);
          };
          if (kind === 'td') {
            out.textContent = 'Модель готова: ' + (files.join(', ') || 'файл в папке данных, в подпапке 3d')
              + '. Ниже она же - крутится мышью.';
            show('Открыть папку, куда программа кладёт готовые модели');
          } else {
            out.textContent = 'Значок готов' + (files.length ? ': ' + files.join(', ') : '')
              + '. Ниже он играет сам; прозрачный webm для Telegram лежит в папке значков.';
            show('Открыть папку со значками: прозрачный webm, который можно загрузить в Telegram');
          }
          loadGallery(kind);          // свежий результат должен появиться в окне сразу
          endBar(true);
        } else if (m.type === 'error') { out.textContent = 'Не вышло: ' + (m.message || 'ComfyUI остановился'); endBar(false); }
      });
    } catch (e) { out.textContent = 'Не вышло: ' + e.message; go.disabled = false; }
  };
}

/* страницы живут в index.html пустыми блоками: здесь только разметка карточки, чтобы не
   мноить одинаковую вёрстку для двух режимов */
/* Окно картинки - это окно предпросмотра: в нём миниатюра выбранного файла, и на него можно
   бросить картинку мышью. Системный выбор файла из окна убран (там стояла серая кнопка
   «Обзор», а после выбора не было видно ничего), он лежит кнопкой под окном - как во всех
   остальных разделах. */
const tdDropBox = kind => `<div id="${kind}-drop" class="mk-drop">
      <img id="${kind}-thumb" alt="" hidden>
      <div id="${kind}-drop-txt"><div class="mk-drop-t">Окно для картинки</div>
        <div class="hint">перетащите картинку сюда - или нажмите «Выбрать файл» под окном</div></div>
    </div>
    <input type="file" id="${kind}-file" accept="image/*" hidden>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn mini" id="${kind}-pick" type="button" title="Открыть обычный выбор файла: PNG, JPG или WEBP">Выбрать файл…</button>
      <button class="btn mini" id="${kind}-clear" type="button" hidden title="Убрать картинку и выбрать другую">Убрать</button>
      <span class="hint" id="${kind}-name"></span>
    </div>`;

/* Окно ролика для второго режима. Просит его не «на всякий случай»: из видео берётся только
   движение, поэтому к картинке героя ролик добавляется, а не заменяет её. Требования написаны
   прямо в окне - человек узнаёт их до выбора файла, а не из ошибки расчёта. */
const motionBox = kind => `<div id="${kind}-motion" hidden>
    <div class="row-l" style="margin-top:14px">Ролик с движениями<span>откуда взять движение</span></div>
    <div id="${kind}-mdrop" class="mk-drop">
      <video id="${kind}-mthumb" controls muted loop playsinline hidden></video>
      <div id="${kind}-mdrop-txt"><div class="mk-drop-t">Окно для ролика</div>
        <div class="hint">3–10 секунд · один герой виден целиком · камера не двигается · фон однотонный</div></div>
    </div>
    <input type="file" id="${kind}-mfile" accept="video/*" hidden>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <button class="btn mini" id="${kind}-mpick" type="button" title="mp4, mov, webm или mkv">Выбрать ролик…</button>
      <button class="btn mini" id="${kind}-mclear" type="button" hidden>Убрать</button>
      <span class="hint" id="${kind}-mname"></span>
    </div>
    <div class="hint" style="margin-top:8px">Из ролика берётся только движение: герой, цвета и фон
      остаются с картинки. Поставьте героя в позу, похожую на начало ролика.</div>
  </div>`;

/* Настройки приходят с сервера (areas/model3d.py FIELDS): подпись, узел графа и текущее
   значение из одного места, поэтому новое поле сразу появляется в обоих режимах. */
/* Кнопка выбора показывает главное слово варианта («384 px - быстрее» -> «384 px»,
   «Быстрее: 15 / 10 / 3 шага» -> «Быстрее»): кнопка с пояснением внутри растягивала ряд
   вдвое. Пояснение варианта остаётся подписью под кнопкой, как в «Качестве» других режимов. */
const headOf = label => {
  const s = String(label || '');
  const m = [/^(.{2,26}?)\s*\(([^)]{2,})\)$/, /^(.{2,26}?)\s+[-–—]\s+(.{2,40})$/, /^(.{2,30}?):\s*(.{2,44})$/];
  for (const re of m) { const g = re.exec(s); if (g) return g[1].trim(); }
  return s;
};
const tailOf = label => {
  const s = String(label || '');
  const m = [/^(.{2,26}?)\s*\(([^)]{2,})\)$/, /^(.{2,26}?)\s+[-–—]\s+(.{2,40})$/, /^(.{2,30}?):\s*(.{2,44})$/];
  for (const re of m) { const g = re.exec(s); if (g) return g[2].trim(); }
  return '';
};

/* Варианты выбора: короткие - плашками в один ряд; с пояснением - общий «сегмент» с подписью
   внизу, как «Качество», «Ускорение» и «Seed» во всех режимах. flat = плашки принудительно
   (для строки, где подпись стоит рядом с кнопками). */
const pickHtml = (f, opts, cur, flat) => {
  const parts = opts.map(o => [headOf(o.label), tailOf(o.label)]);
  const chips = flat || (opts.length <= 6 && parts.every(p => !p[1] && p[0].length <= 14));
  const btn = (o, i) => {
    const t = parts[i][0], s = parts[i][1], on = String(o.v) === String(cur);
    const cls = chips ? ('chip' + (on ? ' on' : '')) : (on ? 'on' : '');
    return `<button type="button"${cls ? ` class="${cls}"` : ''} data-v="${esc(String(o.v))}"
      data-lab="${esc(t)}" title="${esc(o.label)}">${esc(t)}${s && !chips ? `<small>${esc(s)}</small>` : ''}</button>`;
  };
  return chips ? `<div class="chips" data-k="${f.k}" data-t="${f.t}">${opts.map(btn).join('')}</div>`
    : `<div class="seg" data-k="${f.k}" data-t="${f.t}" style="grid-template-columns:repeat(auto-fit,minmax(126px,1fr))">${opts.map(btn).join('')}</div>`;
};

/* Как выглядит настройка. Общий стиль программы: подпись, выбор, пояснение под ним. В одну
   строку встаёт только выбор из двух кнопок, который ничего не объясняет, - «В этой сцене:
   поёт / танцует». В прошлый раз в одну строку ушли все настройки разом, и раздел перестал
   быть похож на остальные; pair - два числа можно ставить в один ряд. */
const fieldHtml = f => {
  const v = f.value, hint = f.hint || '';
  /* Подпись поля - только подпись: выбранное уже горит на кнопке, повторять его справа
    у заголовка - дублирование. Число ползунка остаётся: больше его нигде не видно. */
  const lab = at => `<div class="row-l">${esc(f.label)}<span data-for="${f.k}">${esc(at || '')}</span></div>`;
  const block = (inner, at, note, pair) => {
    const h = note === undefined ? hint : note;
    return {pair: !!pair, html: `<div class="mk-cell" data-row="${f.k}">${lab(at)}${inner}`
      + (h ? `<div class="hint">${esc(h)}</div>` : '') + '</div>'};
  };
  const inline = (inner, note) => ({pair: false,
    html: `<div class="mk-cell mk-in" data-row="${f.k}"><span class="mk-l">${esc(f.label)}</span>${inner}`
      + (note ? `<div class="hint mk-note">${esc(note)}</div>` : '') + '</div>'});
  /* Подпись и кнопки в одну строку - как «В этой сцене: поёт / танцует»: короткое значение
     не нуждается в поясе на всю ширину, а пояснение встаёт под строку. Сейчас так живут
     «Да/Нет» и короткие выборы в три кнопки («формат файла», «какой цвет с края»). */
  const short = opts => opts.length <= 4 && opts.every(o => !tailOf(o.label) && headOf(o.label).length <= 12);
  const pair2 = (opts, cur) => inline(pickHtml(f, opts, cur, true), hint);

  if (f.t === 'rand') {
    /* как Seed во всех режимах: две кнопки с пояснением внутри, а пояснение под ними
       меняется вместе с выбором - оно объясняет и случайный, и фиксированный номер.
       Номера в графе человеку не показываются как выбор: узел всегда хранит какое-то число,
       и «есть число» не значит «человек просил тот же вариант» - поэтому пустое значение
       (а сервер для этого поля его и не присылает) значит «Случайный», как везде. */
    const o = [{v: '1', label: 'Случайный - каждый раз новое видео'},
               {v: '0', label: 'Фиксированный - тот же вариант снова'}];
    const fixed = v === 0 || v === '0' || v === false || v === 'false';
    return {pair: false, html: `<div class="mk-cell" data-row="${f.k}">
        ${lab('')}${pickHtml(f, o, fixed ? '0' : '1')}</div>`};
  }
  if (f.t === 'bool') return pair2([{v: '1', label: 'Да'}, {v: '0', label: 'Нет'}], v ? '1' : '0');
  if (f.t === 'sel' || f.t === 'preset') {
    const opts = f.opts || [];
    const at = headOf((opts.find(o => String(o.v) === String(v)) || {}).label);
    return short(opts) ? pair2(opts, v) : block(pickHtml(f, opts, v), '');
  }
  /* «кто в кадре и что делает» обычно живёт в общем окне «Сценарий»; это поле остаётся запасным
     на случай, если то окно не построилось, - текст и тогда должен редактироваться */
  if (f.t === 'subject') return block(`<textarea id="mk-${f.k}" data-k="${f.k}" data-t="subject" rows="3"
      placeholder="кто в кадре и что делает, чем заканчивается движение">${esc(v || '')}</textarea>`, '');
  /* папку человек берёт кнопкой: в Windows это обычное окно выбора папки. Пустое поле - обычная
     папка программы; кнопка «Обычная» появляется, как только выбрали свою */
  if (f.t === 'folder') {
    const path = String(f.path || '');
    /* значки пишет ядро, а оно понимает только имя подпапки вывода: человеку показываем
       путь целиком, как в 3D, а программа сведёт его обратно к этому имени */
    const shown = x => (!x || !path || /^[a-z]:/i.test(x) ? x : path);
    const cur = shown(String(v || '')), def = shown(String(f.def || ''));
    /* путь по умолчанию показан прямо в поле: человеку важно видеть, КУДА ляжет файл,
       а не гадать по слову «обычная». Пустое поле значит то же самое - программа подставит
       этот путь, поэтому вводить его не нужно. */
    return {pair: false, html: `<div class="mk-cell mk-folder" data-row="${f.k}">
        <div class="row-l">${esc(f.label)}</div>
        <div class="mk-folder-row"><input id="mk-${f.k}" data-k="${f.k}" data-t="text"
            value="${esc(cur)}" spellcheck="false" title="${esc(path)}"
            placeholder="${esc(path || 'обычная папка программы')}">
          <button type="button" class="btn mini" data-pick="mk-${f.k}" data-start="${esc(f.start || '')}"
            data-under="${esc(f.under || '')}"
            title="${esc(f.under ? 'папка внутри папки вывода ComfyUI' : 'любая папка на вашем диске')}">Выбрать…</button>
          <button type="button" class="btn mini" data-reset="mk-${f.k}" data-def="${esc(def)}"
            ${cur === def ? 'hidden' : ''}>Обычная</button></div>
        ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`};
  }
  if (f.t === 'text') return block(`<div class="path on"><input id="mk-${f.k}" data-k="${f.k}" data-t="text"
      value="${esc(v || '')}" spellcheck="false"></div>`, '');
  const lo = f.min, hi = f.max;
  if (lo !== null && lo !== undefined && hi !== null && hi !== undefined && hi - lo <= 60) {
    /* число с известными границами - ползунок: справа от него окошко с текущим значением
       (то же окно по размеру, что кнопка «Да/Нет»), границы и смысл - в пояснении ниже */
    const n = Number(v) || 0;
    return block(`<div class="mk-c mk-slide"><input type="range" id="mk-${f.k}" data-k="${f.k}" data-t="int"
        min="${lo}" max="${hi}" step="${f.step || 1}" value="${n}"
        title="${esc(f.label)}"><output class="mk-num" for="mk-${f.k}">${n}</output></div>`, '', hint);
  }
  /* номер варианта - тем же блоком, что и во всех режимах: поле плюс «Новый» и «Копировать» */
  if (f.k === 'seed') return {pair: false, html: `<div class="mk-cell mk-seed" data-row="${f.k}">
      <div class="path on"><input type="number" id="mk-${f.k}" data-k="${f.k}" data-t="int"
        inputmode="numeric" value="${v === null || v === undefined ? '' : v}"
        min="${lo === null || lo === undefined ? '' : lo}" max="${hi === null || hi === undefined ? '' : hi}"
        step="${f.step || 1}">
        <button type="button" class="btn" data-seed-new title="Случайный номер варианта">🎲 Новый</button>
        <button type="button" class="btn" data-seed-copy title="Скопировать номер варианта">Копировать</button></div>
      <div class="hint" data-seedhint></div></div>`};
  return block(`<div class="path on"><input type="number" id="mk-${f.k}" data-k="${f.k}" data-t="int"
      inputmode="numeric" value="${v === null || v === undefined ? '' : v}"
      min="${lo === null || lo === undefined ? '' : lo}" max="${hi === null || hi === undefined ? '' : hi}"
      step="${f.step || 1}"></div>`, '', hint, true);
};

/* Текст узла из графа в окно больше не льём: там служебная заготовка (ровный фон и «движение
   возвращается в исходную позу»), на которую опирается сборка промта на сервере. Человек видел
   её так, будто написал сам, не понимал, что стирать, и править было нечего - отсюда и
   «в промте только заготовка». Нужный хвост сервер дописывает к его словам сам. */

/* Папку человек берёт стандартным окном Windows - тем же, что в «Настройках» и в «Монтаже».
   Значки пишет ядро, а оно понимает только свою папку вывода: если выбрали путь снаружи,
   говорим об этом прямо, а не пишем путь, в который файл не упадёт. */
async function pickFolder(btn) {
  const inp = $('#' + btn.dataset.pick);
  if (!inp) return;
  if (!window.pywebview || !window.pywebview.api || !window.pywebview.api.pick_folder) {
    toast('Папку можно вписать руками'); inp.focus(); return;
  }
  let p = '';
  try { p = await window.pywebview.api.pick_folder(btn.dataset.start || ''); }
  catch (e) { toast('Окно выбора папки не открылось'); return; }
  if (!p) return;
  const under = String(btn.dataset.under || '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const got = String(p).replace(/\\/g, '/');
  if (under) {
    if (got.slice(0, under.length + 1).toLowerCase() !== under.toLowerCase() + '/') {
      toast('Значки пишет ядро: нужна папка внутри ' + under);
      return;
    }
    inp.value = got.slice(under.length + 1);
  } else {
    inp.value = String(p);
  }
  inp.dispatchEvent(new Event('input', {bubbles: true}));
}

const fieldsBox = (kind, group) => $('#' + PAGE[kind].view + '-fields' + (group === 'out' ? '-out' : ''));

/* Колонка настроек: каждая настройка - одна строка, два числа подряд встают в один ряд.
   Карточек две: «Настройки расчёта» (чем считает модель или как вырезается герой) и «Параметры вывода» (каким
   получается файл) - человек просил разделить их логически. */
const fillFields = (kind, box, fs) => {
  if (!box) return;
  if (!fs.length) { setHtml(box, '<div class="hint">Эти настройки программа берёт из графа сама.</div>'); return; }
  const cells = fs.map(fieldHtml), rows = [];
  for (let i = 0; i < cells.length; i++) {
    if (cells[i].pair && cells[i + 1] && cells[i + 1].pair) {
      rows.push(`<div class="mk-pair">${cells[i].html}${cells[i + 1].html}</div>`); i++;
    } else rows.push(cells[i].html);
  }
  function shown() {
    /* «новый вариант каждый раз» делает номер варианта бессмысленным - убираем его вовсе,
       а не глушим: серое поле посреди списка выглядит как сломанное */
    const rand = box.querySelector('[data-k="rand"]'), seed = box.querySelector('[data-row="seed"]');
    const on = rand && (rand.querySelector('.on') || {}).dataset?.v === '1';
    if (rand && seed) { const row = seed.querySelector('.path'); if (row) row.hidden = !!on; }
    /* пояснение под кнопками одно и то же во всех разделах и меняется вместе с выбором */
    const h = box.querySelector('[data-seedhint]');
    if (h) h.textContent = on
      ? 'Каждый раз получается новый вариант. Понравившийся seed сохраняется в Библиотеке — потом его можно зафиксировать.'
      : 'Одинаковый seed + одинаковые настройки = тот же результат. Удобно менять что-то одно и сравнивать. Понравившийся seed можно взять из Библиотеки или сразу после расчёта.';
  }
  /* Разметка та же - значит кнопки те же: только прячем номер варианта и выходим. Переклейка
    посреди нажатия выбивает кнопку из-под курсора, и нажатие теряется. */
  if (!setHtml(box, rows.join(''))) { shown(); return; }
  box.onclick = e => {
    const inp = () => box.querySelector('input[data-k="seed"]');
    if (e.target.closest('[data-seed-new]')) {
      const i = inp();
      if (i) { i.value = newSeed(); i.dispatchEvent(new Event('input', {bubbles: true})); }
      return;
    }
    if (e.target.closest('[data-seed-copy]')) {
      const i = inp();
      copyText(String((i && i.value) || ''), 'Seed скопирован');
      return;
    }
    const b = e.target.closest('[data-k] button[data-v]');
    if (b) {
      const seg = b.parentElement;
      seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
      shown();
      return;
    }
    const pick = e.target.closest('[data-pick]');
    if (pick) { pickFolder(pick); return; }
    const rst = e.target.closest('[data-reset]');
    if (rst) {
      const inp = $('#' + rst.dataset.reset);
      if (inp) { inp.value = rst.dataset.def; inp.dispatchEvent(new Event('input', {bubbles: true})); }
    }
  };
  box.oninput = e => {
    if (e.target.type === 'range') {
      /* значение живёт в окошке рядом с ползунком: к нему глаз идёт с самого ползунка,
         а не в конец строки заголовка */
      const cell = e.target.closest('.mk-cell');
      const num = cell && cell.querySelector('.mk-num');
      if (num) num.textContent = e.target.value;
    }
    const cell = e.target.closest('[data-def]');      // выбрали свою папку - нужна кнопка «Обычная»
    if (cell) {
      const rb = cell.querySelector('[data-reset]');
      if (rb) rb.hidden = e.target.value === rb.dataset.def;
    }
  };
  shown();
};

const paintFields = (kind, s) => {
  /* «Кто в кадре и что делает» - не строка в параметрах, а окно «Сценарий» и «Промт», как во
     всех режимах: свои слова человек пишет в сценарий, в модель уходит промт. */
  const sc = kind === 'icon' ? SCEN[kind] : null;
  let subj = null;
  const fs = [];
  ((s && s.fields) || []).forEach(f => {
    if (f.t === 'subject' && sc) { subj = f; return; }
    fs.push(f);
  });
  if (subj && sc) { /* окно «Промт» стартует пустым: текст узла из графа в него не льём */ }
  fillFields(kind, fieldsBox(kind, 'gen'), fs.filter(f => f.g !== 'out'));
  fillFields(kind, fieldsBox(kind, 'out'), fs.filter(f => f.g === 'out'));
};

/* что человек выбрал - одним объектом, сервер сам решит, в какой узел что положить.
   Кнопки отдают выбранное значение строкой, как раньше выпадающий список: сервер приводит
   её к числу сам. Сюда же ложится текст из «Промта» значков - поле то же самое, просто
   окно с ним теперь общее, как у всех режимов. */
const collect = kind => {
  const out = {};
  for (const g of ['gen', 'out']) {
    const box = fieldsBox(kind, g);
    if (!box) continue;
    box.querySelectorAll('[data-k][data-t]').forEach(seg => {
      if (seg.closest('[data-row][hidden]') || seg.tagName === 'INPUT' || seg.tagName === 'TEXTAREA') return;
      const on = seg.querySelector('.on');
      if (!on) return;
      out[seg.dataset.k] = (seg.dataset.t === 'bool' || seg.dataset.t === 'rand') ? on.dataset.v === '1' : on.dataset.v;
    });
    box.querySelectorAll('input[data-k], textarea[data-k]').forEach(el => {
      if (el.closest('[data-row][hidden]')) return;
      /* пустая папка - не «не трогать», а «обычная папка»: её и отправляем, иначе граф молча
         остался бы в папке, от которой человек только что отказался */
      if (el.value !== '' || el.closest('[data-def]')) out[el.dataset.k] = el.value;
    });
  }
  const sc = SCEN[kind];
  if (sc) {
    const t = String((sc.value && sc.value()) || '').trim() || String(sc.sc ? sc.sc.value : '').trim();
    if (t) out.subject = t;
  }
  return out;
};

/* ---- окно просмотра результата: сетка внутри программы, значок - сразу анимацией ---- */
let threeWanted = null;
const loadThree = () => new Promise((ok, no) => {
  if (window.H3Three) return ok(window.H3Three);
  if (!threeWanted) threeWanted = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = '/ui/vendor/three-viewer.js';
    s.onload = res;
    s.onerror = () => rej(new Error('библиотека просмотра не загрузилась'));
    document.head.appendChild(s);
  });
  threeWanted.then(() => ok(window.H3Three), no);
});

async function showMesh(canvas, url) {
  let H;
  try { H = await loadThree(); } catch (e) { toast('Просмотр сети недоступен: ' + e.message); return; }
  const {THREE, GLTFLoader, OrbitControls} = H;
  let st = canvas.__v;
  if (!st) {
    st = canvas.__v = {scene: new THREE.Scene(), renderer: new THREE.WebGLRenderer({canvas, antialias: true}),
                       cam: new THREE.PerspectiveCamera(35, 1, 0.01, 100)};
    st.renderer.setClearColor(0x0e0e14, 1);
    st.cam.position.set(1.7, 1.3, 1.7);
    st.ctrl = new OrbitControls(st.cam, canvas);
    st.ctrl.enableDamping = true;
    st.scene.add(new THREE.HemisphereLight(0xffffff, 0x394050, 2.0));
    const dl = new THREE.DirectionalLight(0xffffff, 1.6);
    dl.position.set(3, 4, 2);
    st.scene.add(dl);
    st.loader = new GLTFLoader();
    const tick = () => {
      requestAnimationFrame(tick);
      if (!canvas.offsetParent) return;                     // страница закрыта - не крутим сцену
      const w = canvas.clientWidth, h = canvas.clientHeight;
      if (w && h && (st.w !== w || st.h !== h)) {
        st.w = w; st.h = h;
        st.renderer.setSize(w, h, false);
        st.cam.aspect = w / h;
        st.cam.updateProjectionMatrix();
      }
      st.ctrl.update();
      st.renderer.render(st.scene, st.cam);
    };
    tick();
  }
  if (st.mesh) {
    st.scene.remove(st.mesh);
    st.mesh.traverse(o => o.geometry && o.geometry.dispose());
    st.mesh = null;
  }
  st.loader.load(url, g => {
    st.mesh = g.scene;
    const b = new THREE.Box3().setFromObject(st.mesh), sz = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
    const k = 1.7 / Math.max(sz.x, sz.y, sz.z, 1e-6);
    st.mesh.scale.setScalar(k);
    st.mesh.position.set(-c.x * k, -c.y * k, -c.z * k);
    st.scene.add(st.mesh);
    st.ctrl.target.set(0, 0, 0);
    st.cam.position.set(1.7, 1.3, 1.7);
    st.ctrl.update();
  }, undefined, e => toast('Файл не читается как модель: ' + ((e && e.message) || e)));
}

/* список готового: сервер знает папку раздела, страница не лезет в диск */
async function loadGallery(kind, pick) {
  const v = PAGE[kind].view, sel = $('#' + v + '-gal-sel'), cv = $('#' + v + '-canvas'),
        pic = $('#' + v + '-pic'), wrap = $('#' + v + '-gal-wrap'), empty = $('#' + v + '-empty');
  if (!sel) return;
  let j;
  try { j = await (await fetch('/api/maker/files?kind=' + kind)).json(); } catch (e) { return; }
  const files = j.files || [];
  const hide = () => { wrap.hidden = true; cv.hidden = true; pic.hidden = true; if (empty) empty.hidden = false; };
  if (!files.length) { hide(); return; }
  sel.innerHTML = files.map(f => `<option value="${esc(f.name)}">${esc(f.name)} · ${(f.size / 1e6).toFixed(1)} МБ</option>`).join('');
  wrap.hidden = false;
  const show = name => {
    const url = '/api/maker/file?kind=' + kind + '&name=' + encodeURIComponent(name);
    pic.innerHTML = '';
    if (empty) empty.hidden = true;
    if (kind === 'td') {
      pic.hidden = true;
      cv.hidden = false;
      showMesh(cv, url);
    } else {
      cv.hidden = true;
      pic.hidden = false;
      pic.innerHTML = /\.(webm|mp4)$/i.test(name)
        ? `<video src="${esc(url)}" controls autoplay loop muted playsinline></video>`
        : `<img src="${esc(url)}" alt="">`;
    }
  };
  sel.onchange = () => show(sel.value);
  show(pick && files.some(f => f.name === pick) ? pick : files[0].name);
}

/* Правая панель - как во всех режимах: окно результата, под ним полоса расчёта, слово о
   статусе, список готовых файлов этой папки и кнопки пуска. Раньше окно и кнопка «Сделать
   значок» стояли в левой колонке под настройками, и раздел выглядел чужим. */
const panel = kind => {
  const p = PAGE[kind];
  return `<div class="card ip">
      <div class="ip-frame mk-frame" style="aspect-ratio:1/1">
        <canvas id="${p.view}-canvas" hidden title="Крутите мышью, колесо - ближе и дальше"></canvas>
        <div id="${p.view}-pic" hidden></div>
        <div class="ip-empty" id="${p.view}-empty">${kind === 'td' ? 'Здесь появится модель - её можно крутить мышью' : 'Здесь появится значок'}</div>
      </div>
      <div class="bar"><i id="${p.view}-bar" style="width:0"></i></div>
      <div class="status" id="${p.view}-out"></div>
      <div class="mk-files" id="${p.view}-gal-wrap" hidden>
        <label class="field">Файл из папки программы<select id="${p.view}-gal-sel"></select></label>
        <button class="btn mini" id="${p.view}-gal-ref" type="button" title="Показать, что уже лежит в папке раздела">Обновить список</button>
      </div>
      <button class="go" id="${p.view}-go" type="button" disabled>${kind === 'td' ? 'Сделать модель' : 'Сделать значок'}</button>
      <button class="stop" id="${p.view}-stop" type="button" hidden><i></i>Остановить генерацию</button>
    </div>`;
};

/* Раздел собран как остальные: шапка, не убираемое окно готовности, слева нумерованные
   карточки (они складываются под кат, как везде), справа - окно результата с кнопками пуска. */
const card = kind => {
  const p = PAGE[kind], icon = kind === 'icon';
  return `<div class="head"><div><h1>${p.title}</h1><p>${p.how}</p></div></div>
    ${icon ? `<div class="seg mk-out" id="${p.view}-outs"></div>
      <div class="hint" id="${p.view}-out-note" hidden></div>` : ''}
    <div class="note mk-need" id="${p.view}-need"><div class="hint">Проверяю, что установлено…</div></div>
    <div class="grid">
      <div class="col">
        <div class="card"><div class="card-h"><h3><span class="n">1</span>Режим</h3>
          <span class="hint">${icon ? 'откуда движение и что сохраняем' : 'какая модель строит сетку'} · <b id="${p.view}-pill">…</b></span></div>
          <div class="row"><div class="row-l">${icon ? 'Откуда движение' : 'Какая модель'}</div>
            <div class="seg" id="${p.view}-modes" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))"></div></div>
          <div class="hint" id="${p.view}-mode-note" hidden></div></div>
        <div class="card"><div class="card-h"><h3><span class="n">2</span>Картинка героя${icon ? ' и ролик' : ''}</h3>
          <span class="hint">миниатюра появляется сразу</span></div>
          ${tdDropBox(p.view)}
          ${icon ? motionBox(p.view) : ''}</div>
        ${icon ? `<div class="card" id="${p.view}-scenaro"></div>` : ''}
        <div class="card"><div class="card-h"><h3><span class="n">${icon ? 4 : 3}</span>Настройки расчёта</h3>
          <span class="hint">значения взяты из графа: чем считает модель или как вырезается герой</span></div>
          <div id="${p.view}-fields"><div class="hint">Настройки появятся, когда программа прочитает граф.</div></div></div>
        <div class="card"><div class="card-h"><h3><span class="n">${icon ? 5 : 4}</span>Параметры вывода</h3>
          <span class="hint">каким получается файл</span></div>
          ${kind === 'td' ? `<div class="mk-cell mk-in" data-row="fmt"><span class="mk-l" title="в каком файле отдать сетку в Blender или печатнику">Формат файла</span>
              <div class="chips" id="${p.view}-fmt" data-v="glb">
                <button type="button" class="chip on" data-v="glb">glb</button>
                <button type="button" class="chip" data-v="obj">obj</button>
                <button type="button" class="chip" data-v="fbx">fbx</button></div></div>` : ''}
          <div id="${p.view}-fields-out"><div class="hint">Настройки появятся, когда программа прочитает граф.</div></div></div>
      </div>
      ${panel(kind)}
    </div>`;
};

/* «Ручку» между колонками вешает views/agent.js, а он исполняется позже нас - пробуем сейчас
   и повторяем на следующем шаге цикла событий (так же делают разделы картинок). */
const mkGrid = root => {
  const g = $('.grid', root);
  if (!g) return;
  if (window.gridResize) window.gridResize(g);
  else setTimeout(() => { if (window.gridResize) window.gridResize(g); }, 0);
};

for (const kind of Object.keys(PAGE)) {
  const host = $('#' + PAGE[kind].view);
  if (host && !host.dataset.wired) { host.dataset.wired = '1'; host.innerHTML = card(kind); }
  if (host) mkGrid(host);
}

/* «Кто в кадре и что делает» - не поле в параметрах, а общее окно «Сценарий» + «Промт»:
   свои слова человек пишет в сценарий, в модель уходит промт, «Генерация промта» и правка
   работают тем же Сценаристом, что и во всех режимах. */
const scHost = $('#' + PAGE.icon.view + '-scenaro');
if (scHost && !scHost.dataset.scenario) {
  SCEN.icon = scenarioWindow(scHost, {
    kind: 'icon', register: 'icon', num: 3,
    placeholder: 'Что уходит в модель: движение, стиль, фон - одним абзацем',
    scPlaceholder: 'Своими словами: что герой делает и чем заканчивается движение',
    footNote: 'В расчёт идёт «Промт». Написали только сценарий - пойдёт он, как во всех режимах.',
    generate: { mode: () => 'icon',
                text: () => { const w = SCEN.icon || {}; return String((w.sc ? w.sc.value : (w.value && w.value()) || '')).trim(); },
                /* Сценарист обязан видеть героя: без картинки он писал про выдуманного
                   персонажа, и в поле возвращался чужой текст. */
                files: () => [{ f: TDF.icon, note: 'картинка героя из «2D анимации»' },
                              { f: VDF.icon, note: 'ролик с движениями из «2D анимации»' }].filter(x => x.f),
                instruction: 'Черновик из раздела «2D анимация»: короткий зацикленный значок из ОДНОЙ картинки '
                  + 'героя. К сообщению приложены файлы раздела - смотри на картинку героя и описывай именно её, '
                  + 'не выдумывай персонажа. Это режим «2D-значок»: не видео по сценарию и не клип. Верни '
                  + 'готовый промпт этого режима одним блоком, без тегов <Picture N>, без SCENE и без пояснений.\n\n',
                againInstruction: 'Это правка промпта значка из твоего последнего ответа в этом разговоре '
                  + '(режим «2D-значок»: не видео, не клип, не сцены). Возьми свой последний ответ, внеси ровно то, '
                  + 'о чём просят ниже, и верни ВЕСЬ промпт одним блоком. Героя бери с приложенной картинки: '
                  + 'внешность не выдумывай, новых предметов и персонажей не добавляй, движение закончи в исходной '
                  + 'позе. Без тегов <Picture N>, без SCENE, без пояснений.\n\n' },
  });
}

for (const kind of Object.keys(PAGE)) {
  const host = $('#' + PAGE[kind].view);
  if (host && !host.dataset.mkpick) {
    host.dataset.mkpick = '1';
    host.addEventListener('click', e => {
      const m = e.target.closest('[data-mode]');
      if (m) { setMode(kind, m.dataset.mode); return; }
      const o = e.target.closest('[data-out]');
      if (o) setOut(kind, o.dataset.out);
    });
  }
  wire(kind); refresh(kind); loadGallery(kind);
}

/* Готовность протухает: файлы качаются в «Настройках», человек возвращается на «3D» - а блок
   всё ещё краснеет файлами, которые лежат на диске уже полчаса (так и случилось на самом
   деле). Заново проверяем: когда что-то докачалось, когда вернулись в окно программы и когда
   открыли страницу. Зовёт это models.js по window.tdReadyCheck по конце скачивания. */
window.tdReadyCheck = () => { for (const k of Object.keys(PAGE)) refresh(k, true); };
/* Ядро ответило: снимаем «ядро поднимается» и проверяем по-настоящему, без участия человека. */
document.addEventListener('kadr:core-up', () => { for (const k of Object.keys(PAGE)) { state[k] = null; refresh(k); } });
const recheck = () => { if (Date.now() - lastCheck > 15000) window.tdReadyCheck(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck(); });
window.addEventListener('focus', recheck);
onNav('td', () => { if (state.td && !state.td.can_make) { state.td = null; refresh('td'); } });
onNav('icon', () => { if (state.icon && !state.icon.can_make) { state.icon = null; refresh('icon'); } });
