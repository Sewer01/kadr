/* Разделы «3D» и «2D анимация» на верхней панели после «Озвучки».

   3D: картинка -> Trellis 2 -> файл модели. Программа не считает сетку сама: она подставляет
   картинку в готовый граф (app/graphs3d/trellis.json) и запускает его, а готовый файл приносит
   jobs.finish_job и пишет путь в строке ниже.

   Здесь только честная готовность: каких узлов и файлов не хватает и где их взять. САМИ файлы
   качаются НЕ отсюда - они стоят строками в «Настройках» → «Модели», рядом с остальными
   моделями, с той же полосой прогресса и докачкой; отсюда до них одна кнопка. */

import { $, esc, toast } from '../core/util.js';
import { postJSON } from '../core/net.js';
import { goTo, onNav } from '../core/tabs.js';
import { promptHandlers } from '../ui/scenario.js';
import { qAdd } from './queue.js';

const PAGE = {
  td: { view: 'view-td', kind: 'td', title: '3D-модель из картинки',
        how: 'Картинка -> Trellis 2 -> сетка. Считает ComfyUI, модель остаётся файлом, который можно открыть в Blender или другом просмотрщике 3D.' },
  icon: { view: 'view-icon', kind: 'icon', title: 'Анимированные значки',
          how: 'Короткий цикл на несколько кадров (значок Telegram, живая картинка). Два режима: '
             + 'движение по описанию словами или повтор движений из вашего ролика. Готовые значки '
             + 'кладутся в Библиотеку, там же, где видео.' }
};

const state = {};   // kind -> {последний ответ /api/maker/state}
const TDF = {};     // kind -> выбранная картинка (окно ниже показывает по ней миниатюру)
const VDF = {};     // kind -> ролик с движениями (нужен второму режиму «2D анимации»)
/* Режим «2D анимации», на котором человек сейчас стоит. Сервер по нему и готовность считает,
   и список настроек отдаёт: у режимов разные узлы, разные файлы и разные поля. */
const MODE = {icon: 'image'};
let lastCheck = 0;  // когда готовность проверяли в последний раз
const gb = n => (n / 1e9).toFixed(2).replace('.', ',') + ' ГБ';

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

const MK = {};    // kind -> что сейчас ставится (строка под списком)
let MK_KIND = null;

function paintState(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-need');
  if (!box) return;
  if (!s || s.error) { box.innerHTML = `<div class="hint">${esc((s && s.error) || 'сервер не ответил')}</div>`; return; }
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
  const filesNum = (s.models || []).length + (s.mode_files || []).length;
  const lack = [];
  if (missNodes.length) lack.push(missNodes.length + ' ' + plu(missNodes.length, ['узла', 'узла', 'узлов']));
  if (missModels.length) lack.push(missModels.length + ' ' + plu(missModels.length, ['файла модели', 'файла моделей', 'файлов моделей']));
  if (missExtra.length) lack.push(missExtra.length + ' ' + plu(missExtra.length, ['файла', 'файла', 'файлов']) + ' этого режима');
  const miss = 'Не хватает: ' + (lack.join(' и ') || 'ничего')
    + (Number(s.gb) > 0 ? ' - всего на ' + s.gb + ' ГБ' : '')
    + (s.unknown ? ' · ComfyUI не ответил, проверьте, что он запущен' : '');
  box.innerHTML = (s.note ? `<div class="note" style="margin-bottom:10px"><span>${esc(s.note)}</span></div>` : '')
    + `<div class="note${ready ? '' : ' warn'}"><span>${ready
        ? `Всё на месте - можно делать ${kind === 'td' ? 'модель' : 'значок'}.` : esc(miss)}</span></div>`
    + (missNodes.length && packs ? `<div class="hint" style="margin-top:8px">нужны пакеты узлов: ${packs}</div>` : '')
    + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">`
    + (missModels.length || missExtra.length ? `<button class="btn mini pri" id="${p.view}-tomod" type="button"
        title="Файлы лежат в общем списке моделей: там же, где у остальных моделей, с полосой прогресса и докачкой">Скачать модели в «Настройках»</button>` : '')
    + (missNodes.length && ((s.packs || []).length || (s.own || []).length)
        ? `<button class="btn mini" id="${p.view}-pack" type="button" ${busy ? 'disabled' : ''}
            title="Программа сама кладёт свои узлы в custom_nodes, скачивает закреплённые версии пакетов с проверкой контрольной суммы, добирает нужные библиотеки Python и перезапускает ComfyUI">Установить узлы</button>` : '')
    + `</div>`
    + `<div class="hint" id="${p.view}-mkline" style="margin-top:8px${busy ? '' : ';display:none'}">${busy ? 'Ставим узлы: ' + esc(MK[kind] || '') + '…' : ''}</div>`
    + `<details style="margin-top:10px"><summary>Что именно проверяли: `
      + `${(s.nodes || []).length} ${plu((s.nodes || []).length, ['узел', 'узла', 'узлов'])}, `
      + `${filesNum} ${plu(filesNum, ['файл', 'файла', 'файлов'])}</summary><div class="mk-list">${list}</div></details>`;
  const tomod = $('#' + p.view + '-tomod');
  if (tomod) tomod.onclick = () => goTo('models');
  const pack = $('#' + p.view + '-pack');
  if (pack) pack.onclick = async () => {
    pack.disabled = true;
    MK_KIND = kind; MK[kind] = 'ждём ответа'; paintState(kind, s);
    try {
      const r = await postJSON('/api/maker/nodes?kind=' + kind + '&mode=' + encodeURIComponent(s.mode || 'image'), {});
      toast('Ставим: ' + (r.steps || []).join(', ') + '. ComfyUI на минуту закроется и поднимется сам');
    } catch (e) {
      MK_KIND = null; MK[kind] = ''; toast('Не вышло: ' + e.message); paintState(kind, s);
    }
  };
}

/* Два режима «2D анимации» — как в исходном разделе. Они не заменяют друг друга: одному
   нужно только описание словами, другому — ролик с движением. Кнопки те же, что во всех
   режимах (ряд кнопок с подписью внутри), а под ними - чем хорош выбранный режим и когда
   он не годится, а не «умолчание, которое лучше». */
function paintModes(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-modes');
  if (!box) return;
  const modes = s.modes || [];
  box.innerHTML = modes.map(m => `<button type="button"${m.key === s.mode ? ' class="on"' : ''}
      data-mode="${esc(m.key)}" title="плюс: ${esc(m.pros)} · минус: ${esc(m.cons)}">${esc(m.title)}
      <small>${esc(m.what)}</small></button>`).join('');
  box.querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => setMode(kind, b.dataset.mode); });
  const cur = modes.find(m => m.key === s.mode);
  const note = $('#' + p.view + '-mode-note');
  if (note) {
    note.innerHTML = cur ? `плюс: ${esc(cur.pros)}<br>минус: ${esc(cur.cons)}` : '';
    note.hidden = !cur;
  }
  const pill = $('#' + p.view + '-pill');
  if (pill) pill.textContent = cur ? cur.title : '';
  const go = $('#' + p.view + '-go');
  if (go) go.textContent = (kind === 'icon' && s.mode === 'motion') ? 'Сделать значок из движения'
    : (kind === 'td' ? 'Сделать модель' : 'Сделать значок');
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

async function refresh(kind) {
  const box = $('#' + PAGE[kind].view + '-need');
  if (box && !state[kind]) box.innerHTML = '<div class="hint">Проверяю, что установлено…</div>';
  let s = {};
  const q = '/api/maker/state?kind=' + kind + (MODE[kind] ? '&mode=' + encodeURIComponent(MODE[kind]) : '');
  try { s = await (await fetch(q, { cache: 'no-store' })).json(); }
  catch (e) { s = { error: 'Сервер не ответил: ' + e.message }; }
  state[kind] = s;
  lastCheck = Date.now();
  paintState(kind, s);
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
        out = $('#' + p.view + '-out'), again = $('#' + p.view + '-need-refresh');
  if (again) again.onclick = () => { state[kind] = null; refresh(kind); };
  const galref = $('#' + p.view + '-gal-ref');
  if (galref) galref.onclick = () => loadGallery(kind);
  /* окно картинки = предпросмотр: по выбранному файлу показываем миниатюру (раньше выбора
     из окна не было видно вообще ничего), сюда же картинку можно бросить мышью; сам выбор
     лежит кнопкой под окном */
  const drop = $('#' + p.view + '-drop'), pick = $('#' + p.view + '-pick'), clear = $('#' + p.view + '-clear'),
        thumb = $('#' + p.view + '-thumb'), txt = $('#' + p.view + '-drop-txt'), name = $('#' + p.view + '-name');
  const isMotion = () => kind === 'icon' && MODE[kind] === 'motion';
  /* формат файла - ряд кнопок, как все остальные выборы; значение держим на контейнере */
  const fmtVal = () => (fmt && fmt.dataset.v) || 'glb';
  if (fmt) fmt.onclick = e => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    fmt.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    fmt.dataset.v = b.dataset.v;
    const lab = fmt.closest('.row') && fmt.closest('.row').querySelector('.row-l span');
    if (lab) lab.textContent = b.dataset.v;
  };
  const setGo = () => {
    if (!go) return;
    /* в режиме «повтор движений» одного героя мало: без ролика считать нечего, и кнопка,
       которая пошла бы считать движение из воздуха, обещала бы результат впустую */
    go.disabled = !(state[kind] && state[kind].can_make) || !TDF[kind] || (isMotion() && !VDF[kind]);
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
    if (!f) { toast('Выберите картинку'); return; }
    const vf = VDF[kind];
    if (isMotion() && !vf) { toast('Выберите ролик с движениями'); return; }
    go.disabled = true;
    const body = new FormData();
    body.append('file', f, f.name || 'kadr-3d.png');
    if (isMotion()) body.append('ref', vf, vf.name || 'dvizhenie.mp4');
    try {
      const r = await fetch(`/api/maker/make?kind=${kind}&mode=${encodeURIComponent(MODE[kind] || 'image')}`
        + `&format=${encodeURIComponent(fmtVal())}`
        + `&name=${encodeURIComponent((f.name || 'model').replace(/\.[^.]+$/, ''))}`
        + `&s=${encodeURIComponent(JSON.stringify(collect(kind)))}`,
        { method: 'POST', body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) { out.textContent = j.error || ('сервер ответил ' + r.status); go.disabled = false; return; }
      qAdd(j.prompt_id, 'td', kind === 'td' ? '3D-модель из картинки'
        : (isMotion() ? 'Живой значок: движение из видео' : 'Живой значок из картинки'));
      out.textContent = 'Считается: ' + (j.eta ? 'обычно около ' + Math.max(1, Math.round(j.eta / 60)) + ' мин' : 'первый раз дольше всего')
        + '. Файл появится здесь, когда ComfyUI закончит.';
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
          go.disabled = false;
        } else if (m.type === 'error') { out.textContent = 'Не вышло: ' + (m.message || 'ComfyUI остановился'); go.disabled = false; }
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

/* Настройка - рядом, как во всех режимах: подпись, выбор кнопками, пояснение под выбором.
   Раньше это был список выпадающих полей один под другим: не видно, что выбрано, подписи
   сливались в простыню, и человек спросил «что за список параметров кучей».
   Значения по-прежнему приходят с сервера (areas/model3d.py FIELDS): подпись, узел графа и
   текущее значение из одного места, поэтому новое поле появляется сразу в обоих режимах. */
const shortOf = label => {
  const s = String(label || '');
  let m = /^(.+?)\s*\(([^)]{2,})\)$/.exec(s);              // «Как у картинки (до 768 px)»
  if (m) return [m[1].trim(), m[2].trim()];
  m = /^(.{2,24}?)\s+[-–—]\s+(.{2,40})$/.exec(s);          // «384 px - быстрее»
  if (m) return [m[1].trim(), m[2].trim()];
  m = /^(.{2,28}?):\s*(.{2,40})$/.exec(s);                 // «Лучше качеством: MatAnyone2»
  if (m) return [m[2].trim(), m[1].trim()];                // главное - название, оно крупнее
  return [s, ''];
};

const segRow = (f, opts, cur, hint) => {
  const at = opts.find(o => String(o.v) === String(cur)) || {};
  return `<div class="row" data-row="${f.k}">
    <div class="row-l">${esc(f.label)}<span data-for="${f.k}">${esc(shortOf(at.label)[0])}</span></div>
    <div class="seg" data-k="${f.k}" data-t="${f.t}" style="grid-template-columns:repeat(${Math.min(opts.length || 1, 4)},minmax(0,1fr))">
      ${opts.map(o => { const [t, sub] = shortOf(o.label);
        return `<button type="button"${String(o.v) === String(cur) ? ' class="on"' : ''} data-v="${esc(String(o.v))}" data-lab="${esc(t)}"
          title="${esc(o.label)}">${esc(t)}${sub ? `<small>${esc(sub)}</small>` : ''}</button>`; }).join('')}
    </div>
    ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
};

const fieldHtml = f => {
  const v = f.value, hint = f.hint || '';
  if (f.t === 'rand') return segRow(f, [{ v: '1', label: 'Новый каждый раз' }, { v: '0', label: 'Тот же номер' }],
                                    v ? '1' : '0', hint || 'тогда номер варианта не используется');
  if (f.t === 'bool') return segRow(f, [{ v: '1', label: 'Да' }, { v: '0', label: 'Нет' }], v ? '1' : '0', hint);
  if (f.t === 'sel' || f.t === 'preset') return segRow(f, f.opts || [], v, hint);
  if (f.t === 'subject') return `<div class="row" data-row="${f.k}">
      <div class="row-l">${esc(f.label)}</div>
      <textarea id="mk-${f.k}" data-k="${f.k}" data-t="subject" rows="4"
        placeholder="например: рыжая лисица сидит, поворачивает голову и возвращается в исходную позу">${esc(v || '')}</textarea>
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  if (f.t === 'text') return `<div class="row" data-row="${f.k}">
      <div class="row-l">${esc(f.label)}</div>
      <div class="path on"><input id="mk-${f.k}" data-k="${f.k}" data-t="text" value="${esc(v || '')}" spellcheck="false"></div>
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  const lo = f.min, hi = f.max;
  if (lo !== null && lo !== undefined && hi !== null && hi !== undefined && hi - lo <= 60) {
    /* число с известными границами - ползунок с делениями, как «Длительность» в остальных
       режимах: поле с клавиатуры люди заполняют вслепую, а здесь важна середина (ноль) */
    const n = Number(v) || 0;
    const cnt = Math.max(2, Math.min(5, hi - lo + 1)), marks = [];
    for (let i = 0; i < cnt; i++) marks.push(Math.round(lo + (hi - lo) * i / (cnt - 1)));
    return `<div class="row" data-row="${f.k}">
      <div class="row-l">${esc(f.label)}<span data-for="${f.k}">${n}</span></div>
      <input type="range" id="mk-${f.k}" data-k="${f.k}" data-t="int" min="${lo}" max="${hi}" step="${f.step || 1}" value="${n}">
      <div class="ticks">${marks.map(m => `<span>${m}</span>`).join('')}</div>
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
  }
  return `<div class="row" data-row="${f.k}">
      <div class="row-l">${esc(f.label)}</div>
      <div class="path on" style="max-width:280px"><input type="number" id="mk-${f.k}" data-k="${f.k}" data-t="int" inputmode="numeric"
        value="${v === null || v === undefined ? '' : v}" min="${lo === null || lo === undefined ? '' : lo}"
        max="${hi === null || hi === undefined ? '' : hi}" step="${f.step || 1}"></div>
      ${hint ? `<div class="hint">${esc(hint)}</div>` : ''}</div>`;
};

const paintFields = (kind, s) => {
  const box = $('#' + PAGE[kind].view + '-fields');
  if (!box) return;
  const fs = (s && s.fields) || [];
  if (!fs.length) { box.innerHTML = '<div class="hint">Настроек для этого раздела программа не знает.</div>'; return; }
  box.innerHTML = fs.map(fieldHtml).join('');
  const shown = () => {
    /* «новый вариант каждый раз» делает номер варианта бессмысленным - убираем его вовсе,
       а не глушим: серое поле посреди списка выглядит как сломанное */
    const rand = box.querySelector('.seg[data-k="rand"]'), seed = box.querySelector('[data-row="seed"]');
    if (rand && seed) seed.hidden = (rand.querySelector('.on') || {}).dataset?.v === '1';
  };
  box.onclick = e => {
    const b = e.target.closest('.seg[data-k] button');
    if (!b) return;
    const seg = b.parentElement;
    seg.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    const lab = box.querySelector(`[data-for="${seg.dataset.k}"]`);
    if (lab) lab.textContent = b.dataset.lab || b.dataset.v;
    shown();
  };
  box.oninput = e => {
    const r = e.target;
    if (r.type === 'range') {
      const lab = box.querySelector(`[data-for="${r.dataset.k}"]`);
      if (lab) lab.textContent = r.value;
    }
  };
  shown();
};

/* что человек выбрал - одним объектом, сервер сам решит, в какой узел что положить.
   Ряд кнопок отдаёт выбранное значение так же, как раньше выпадающий список: строкой,
   потому что сервер приводит её к числу сам. */
const collect = kind => {
  const box = $('#' + PAGE[kind].view + '-fields'), out = {};
  if (!box) return out;
  box.querySelectorAll('.seg[data-k]').forEach(seg => {
    if (seg.closest('[data-row][hidden]')) return;
    const on = seg.querySelector('.on');
    if (!on) return;
    const t = seg.dataset.t;
    out[seg.dataset.k] = (t === 'bool' || t === 'rand') ? on.dataset.v === '1' : on.dataset.v;
  });
  box.querySelectorAll('input[data-k], textarea[data-k]').forEach(el => {
    if (el.closest('[data-row][hidden]')) return;
    if (el.value !== '') out[el.dataset.k] = el.value;
  });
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
  const v = PAGE[kind].view, sel = $('#' + v + '-gal-sel'), cv = $('#' + v + '-canvas'), pic = $('#' + v + '-pic');
  if (!sel) return;
  const wrap = sel.closest('.field') || sel;
  let j;
  try { j = await (await fetch('/api/maker/files?kind=' + kind)).json(); } catch (e) { return; }
  const files = j.files || [];
  if (!files.length) { wrap.style.display = 'none'; cv.style.display = 'none'; pic.style.display = 'none'; return; }
  sel.innerHTML = files.map(f => `<option value="${esc(f.name)}">${esc(f.name)} · ${(f.size / 1e6).toFixed(1)} МБ</option>`).join('');
  wrap.style.display = '';
  const show = name => {
    const url = '/api/maker/file?kind=' + kind + '&name=' + encodeURIComponent(name);
    pic.innerHTML = '';
    if (kind === 'td') {
      cv.style.display = '';
      pic.style.display = 'none';
      showMesh(cv, url);
    } else {
      cv.style.display = 'none';
      pic.style.display = '';
      pic.innerHTML = /\.(webm|mp4)$/i.test(name)
        ? `<video src="${esc(url)}" controls autoplay loop muted style="max-width:100%;max-height:340px;border-radius:12px"></video>`
        : `<img src="${esc(url)}" alt="" style="max-width:100%;max-height:340px;border-radius:12px">`;
    }
  };
  sel.onchange = () => show(sel.value);
  show(pick && files.some(f => f.name === pick) ? pick : files[0].name);
}

/* Разметка раздела - та же, что во всех режимах: шапка с заголовком и пояснением, потом
   нумерованные карточки («1 Кадры», «2 Сценарий», «3 Параметры» - так и здесь), а внутри
   карточки - ряды с подписью и рядом кнопок. Нумерованная карточка в программе складывается
   сама (js/views/presets.js), поэтому длинный список настроек больше не стена. */
const card = kind => {
  const p = PAGE[kind], v = kind === 'icon';
  const modes = v ? `<div class="card fold"><div class="card-h"><h3><span class="n">1</span>Режим</h3>
        <span class="hint">откуда берётся движение</span></div>
      <div class="row" style="margin-bottom:0">
        <div class="seg" id="${p.view}-modes" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)"></div>
        <div class="hint" id="${p.view}-mode-note" hidden></div></div></div>` : '';
  const n = k => String(k + (v ? 1 : 0));
  return `<div class="head"><div><h1>${p.title}</h1><p>${p.how}</p></div>
      ${v ? `<div class="mode-pill"><i></i><span id="${p.view}-pill">…</span></div>` : ''}</div>
    <div class="col">
      ${modes}
      <div class="card fold"><div class="card-h"><h3><span class="n">${n(1)}</span>Что нужно программе</h3>
        <button class="btn mini" id="${p.view}-need-refresh" type="button">Проверить заново</button></div>
        <div id="${p.view}-need"></div></div>
      <div class="card fold"><div class="card-h"><h3><span class="n">${n(2)}</span>Картинка героя${v ? ' и ролик' : ''}</h3>
        <span class="hint">миниатюра появляется сразу</span></div>
        ${tdDropBox(p.view)}
        ${v ? motionBox(p.view) : ''}</div>
      <div class="card fold"><div class="card-h"><h3><span class="n">${n(3)}</span>Параметры</h3>
        <span class="hint">значения берутся из графа${kind === 'td' ? ', файл можно выбрать ниже' : ''}</span></div>
        ${kind === 'td' ? `<div class="row"><div class="row-l">Формат файла<span>glb</span></div>
            <div class="seg" id="${p.view}-fmt" data-v="glb" style="grid-template-columns:repeat(3,minmax(0,1fr))">
              <button type="button" class="on" data-v="glb">glb<small>обычный</small></button>
              <button type="button" data-v="obj">obj</button>
              <button type="button" data-v="fbx">fbx</button></div></div>` : ''}
        <div id="${p.view}-fields"><div class="hint">Настройки появятся, когда программа прочитает граф.</div></div>
        <button class="go" id="${p.view}-go" type="button" disabled>${kind === 'td' ? 'Сделать модель' : 'Сделать значок'}</button>
        <div class="hint" id="${p.view}-out" style="margin-top:8px"></div></div>
      <div class="card fold"><div class="card-h"><h3><span class="n">${n(4)}</span>Готовое</h3>
        <button class="btn mini" id="${p.view}-gal-ref" type="button">Обновить список</button></div>
        <label class="field" id="${p.view}-gal-wrap" style="display:none;max-width:430px;margin-bottom:10px">Файл из папки программы
          <select id="${p.view}-gal-sel"></select></label>
        <canvas id="${p.view}-canvas" style="display:none;width:100%;height:340px;background:#0e0e14;border-radius:12px"
          title="Крутите мышью, колесо - ближе и дальше"></canvas>
        <div id="${p.view}-pic" style="display:none;margin-top:6px"></div></div>
    </div>`;
};

for (const kind of Object.keys(PAGE)) {
  const host = $('#' + PAGE[kind].view);
  if (host && !host.dataset.wired) { host.dataset.wired = '1'; host.innerHTML = card(kind); }
}
for (const kind of Object.keys(PAGE)) { wire(kind); refresh(kind); loadGallery(kind); }

/* Готовность протухает: файлы качаются в «Настройках», человек возвращается на «3D» - а блок
   всё ещё краснеет файлами, которые лежат на диске уже полчаса (так и случилось на самом
   деле). Заново проверяем: когда что-то докачалось, когда вернулись в окно программы и когда
   открыли страницу. Зовёт это models.js по window.tdReadyCheck по конце скачивания. */
window.tdReadyCheck = () => { for (const k of Object.keys(PAGE)) { state[k] = null; refresh(k); } };
const recheck = () => { if (Date.now() - lastCheck > 15000) window.tdReadyCheck(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck(); });
window.addEventListener('focus', recheck);
onNav('td', () => { if (state.td && !state.td.can_make) { state.td = null; refresh('td'); } });
onNav('icon', () => { if (state.icon && !state.icon.can_make) { state.icon = null; refresh('icon'); } });
