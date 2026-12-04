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

/* Одна строка готовности. Текст экранируем всегда: раньше сюда же попадали теги ссылки, и
   человек видел разметку вместо кнопки. Рядом пишем, ОТКУДА узел: «нет · узел RMBG» без
   источника - это тупик (так и сказали прямо). */
const row = (ok, text, src) => `<div class="hint" style="margin:2px 0">${ok === true ? 'есть' : ok === false ? 'нет' : 'не известно'} · ${esc(text)}`
  + (ok === true || !src ? '' : ` — ${src}`) + `</div>`;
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
  box.innerHTML = (s.note ? `<div class="hint" style="margin-bottom:6px">${esc(s.note)}</div>` : '')
    + (missNodes.length && packs ? `<div class="hint">нужны пакеты узлов: ${packs}</div>` : '')
    + (s.nodes || []).map(n => row(n.have, `узел ${n.cls}`, nodeSrc(n))).join('')
    + (s.models || []).map(m => row(m.have, `${m.file} · ${gb(m.size)} · папка ${m.folder}`,
        `<a href="${esc(m.url)}" target="_blank" rel="noreferrer">страница файла</a>`)).join('')
    + (s.mode_files || []).map(f => row(f.have, `файл режима · ${f.title}${f.file ? ' · ' + f.file : ''} · ${f.gb} ГБ`,
        'те же файлы, что у раздела «Референсы»: качаются в «Настройках» → «Модели»')).join('')
    + `<div class="hint" style="margin-top:6px">${s.nodes_ready && s.models_ready
        ? 'Всё на месте - можно делать модель.'
        : 'Не хватает:' + (missNodes.length ? ' узлов (' + missNodes.length + ')' : '')
          + (missModels.length ? (missNodes.length ? ' и' : '') + ' файлов моделей' : '')
          + (missExtra.length ? (missNodes.length || missModels.length ? ' и' : '') + ' файлов этого режима ('
              + missExtra.length + ')' : '')
          + (missModels.length || missExtra.length ? ' всего на ' + s.gb + ' ГБ' : '')
          + (s.unknown ? ' · ComfyUI не ответил, проверьте, что он запущен' : '')}</div>`
    + `<div class="hint" id="${p.view}-mkline" style="margin-top:6px${busy ? '' : ';display:none'}">${busy ? 'Ставим узлы: ' + esc(MK[kind] || '') + '…' : ''}</div>`
    + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">`
    + (missModels.length || missExtra.length ? `<button class="btn mini pri" id="${p.view}-tomod" type="button"
        title="Файлы лежат в общем списке моделей: там же, где у остальных моделей, с полосой прогресса и докачкой">Скачать модели в «Настройках»</button>` : '')
    + (missNodes.length && ((s.packs || []).length || (s.own || []).length)
        ? `<button class="btn mini" id="${p.view}-pack" type="button" ${busy ? 'disabled' : ''}
            title="Программа сама кладёт свои узлы в custom_nodes, скачивает закреплённые версии пакетов с проверкой контрольной суммы, добирает нужные библиотеки Python и перезапускает ComfyUI">Установить узлы</button>` : '')
    + `</div>`;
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
   нужно только описание словами, другому — ролик с движением. Подпись под кнопками говорит,
   чем хорош именно выбранный режим и когда он не годится, а не «умолчание, которое лучше». */
function paintModes(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-modes');
  if (!box) return;
  const modes = s.modes || [];
  box.innerHTML = modes.map(m => `<button class="btn mini${m.key === s.mode ? ' pri' : ''}" type="button"
      data-mode="${esc(m.key)}" title="плюс: ${esc(m.pros)} · минус: ${esc(m.cons)}">${esc(m.title)}</button>`).join('');
  box.querySelectorAll('[data-mode]').forEach(b => { b.onclick = () => setMode(kind, b.dataset.mode); });
  const cur = modes.find(m => m.key === s.mode);
  const note = $('#' + p.view + '-mode-note');
  if (note) {
    note.innerHTML = cur ? `<b>${esc(cur.title)}</b> · ${esc(cur.what)}
      <div class="hint">плюс: ${esc(cur.pros)}<br>минус: ${esc(cur.cons)}</div>` : '';
  }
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
        + `&format=${encodeURIComponent((fmt && fmt.value) || 'glb')}`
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
const tdDropBox = kind => `<div class="hint" style="margin-top:8px">Картинка героя или предмета</div>
    <div id="${kind}-drop" style="display:grid;place-items:center;gap:6px;min-height:190px;border:2px dashed var(--line-2);border-radius:16px;text-align:center;padding:16px;margin:6px 0 8px">
      <img id="${kind}-thumb" alt="" hidden style="max-width:100%;max-height:340px;border-radius:12px">
      <div id="${kind}-drop-txt"><div style="font-size:19px;font-weight:700">Окно для картинки</div>
        <div class="hint">перетащите картинку сюда - или нажмите «Выбрать файл» под окном</div></div>
    </div>
    <input type="file" id="${kind}-file" accept="image/*" hidden>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
      <button class="btn mini" id="${kind}-pick" type="button" title="Открыть обычный выбор файла: PNG, JPG или WEBP">Выбрать файл…</button>
      <button class="btn mini" id="${kind}-clear" type="button" hidden title="Убрать картинку и выбрать другую">Убрать</button>
      <span class="hint" id="${kind}-name"></span>
    </div>`;

/* Окно ролика для второго режима. Просит его не «на всякий случай»: из видео берётся только
   движение, поэтому к картинке героя ролик добавляется, а не заменяет её. Требования написаны
   прямо в окне - человек узнаёт их до выбора файла, а не из ошибки расчёта. */
const motionBox = kind => `<div id="${kind}-motion" hidden>
    <div class="hint" style="margin-top:8px">Ролик с движениями — откуда взять движение</div>
    <div id="${kind}-mdrop" style="display:grid;place-items:center;gap:6px;min-height:150px;border:2px dashed var(--line-2);border-radius:16px;text-align:center;padding:14px;margin:6px 0 8px">
      <video id="${kind}-mthumb" controls muted loop playsinline hidden style="max-width:100%;max-height:280px;border-radius:12px"></video>
      <div id="${kind}-mdrop-txt"><div style="font-size:18px;font-weight:700">Окно для ролика</div>
        <div class="hint">3–10 секунд · один герой виден целиком · камера не двигается · фон однотонный</div></div>
    </div>
    <input type="file" id="${kind}-mfile" accept="video/*" hidden>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:8px 0">
      <button class="btn mini" id="${kind}-mpick" type="button" title="mp4, mov, webm или mkv">Выбрать ролик…</button>
      <button class="btn mini" id="${kind}-mclear" type="button" hidden>Убрать</button>
      <span class="hint" id="${kind}-mname"></span>
    </div>
    <div class="hint">Из ролика берётся только движение: герой, цвета и фон остаются с картинки.
      Поставьте героя в позу, похожую на начало ролика.</div>
  </div>`;

/* Настройки раздела приходят с сервера (areas/model3d.py FIELDS): подпись, узел графа и
   текущее значение - из одного места. Страница их только рисует и собирает обратно, поэтому
   новое поле появляется сразу в обоих режимах, а не «в UI одно, в графе другое» (так и было,
   пока интерфейс показывал 3 секунды, а граф считал 5). */
const fieldHtml = f => {
  const id = 'mk-' + f.k, hint = f.hint ? ` <span class="hint">${esc(f.hint)}</span>` : '';
  const v = f.value;
  if (f.t === 'bool' || f.t === 'rand') {
    return `<label style="display:block;margin:4px 0"><input type="checkbox" id="${id}" data-k="${f.k}" data-t="${f.t}"
      ${v ? 'checked' : ''}> ${esc(f.label)}</label>${f.hint ? `<div class="hint" style="margin:0 0 4px 22px">${esc(f.hint)}</div>` : ''}`;
  }
  if (f.t === 'sel') {
    const o = (f.opts || []).map(x => `<option value="${esc(String(x.v))}"${String(x.v) === String(v) ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
    return `<label style="display:block;margin:6px 0">${esc(f.label)}:<select id="${id}" data-k="${f.k}" data-t="sel"
      style="margin-left:6px">${o}</select></label>${hint ? `<div class="hint" style="margin:0 0 0 2px">${hint}</div>` : ''}`;
  }
  if (f.t === 'preset') {
    const o = (f.opts || []).map(x => `<option value="${esc(x.v)}"${x.v === v ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
    return `<label style="display:block;margin:6px 0">${esc(f.label)}:<select id="${id}" data-k="${f.k}" data-t="preset"
      style="margin-left:6px">${o}</select></label>${hint}`;
  }
  if (f.t === 'subject') {
    return `<label style="display:block;margin:6px 0">${esc(f.label)}:
      <textarea id="${id}" data-k="${f.k}" data-t="subject" rows="4" style="width:100%;margin-top:4px"
        placeholder="например: рыжая лисица сидит, поворачивает голову и возвращается в исходную позу">${esc(v || '')}</textarea></label>
      <div class="hint">${esc(f.hint || '')}</div>`;
  }
  if (f.t === 'text') {
    return `<label style="display:block;margin:6px 0">${esc(f.label)}:
      <input id="${id}" data-k="${f.k}" data-t="text" value="${esc(v || '')}" style="margin-left:6px;max-width:220px"></label>
      ${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}`;
  }
  return `<label style="display:block;margin:6px 0">${esc(f.label)}:
    <input type="number" id="${id}" data-k="${f.k}" data-t="int" value="${v === null || v === undefined ? '' : v}"
      min="${f.min === null ? '' : f.min}" max="${f.max === null ? '' : f.max}" step="${f.step || 1}"
      style="margin-left:6px;max-width:140px"></label>${hint}`;
};

const paintFields = (kind, s) => {
  const box = $('#' + PAGE[kind].view + '-fields');
  if (!box) return;
  const fs = (s && s.fields) || [];
  if (!fs.length) { box.innerHTML = 'Настроек для этого раздела программа не знает.'; return; }
  box.innerHTML = fs.map(fieldHtml).join('');
  // «новый вариант каждый раз» делает номер варианта бессмысленным - гасим его сразу
  const rand = box.querySelector('[data-t="rand"]'), seed = box.querySelector('[data-k="seed"]');
  if (rand && seed) {
    const sync = () => { seed.disabled = rand.checked; };
    rand.onchange = sync; sync();
  }
};

/* что человек выбрал - одним объектом, сервер сам решит, в какой узел что положить */
const collect = kind => {
  const box = $('#' + PAGE[kind].view + '-fields'), out = {};
  if (!box) return out;
  box.querySelectorAll('[data-k]').forEach(el => {
    const k = el.dataset.k, t = el.dataset.t;
    if (t === 'bool' || t === 'rand') out[k] = el.checked;
    else if (el.value !== '') out[k] = el.value;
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
  let j;
  try { j = await (await fetch('/api/maker/files?kind=' + kind)).json(); } catch (e) { return; }
  const files = j.files || [];
  if (!files.length) { sel.style.display = 'none'; cv.style.display = 'none'; pic.style.display = 'none'; return; }
  sel.innerHTML = files.map(f => `<option value="${esc(f.name)}">${esc(f.name)} · ${(f.size / 1e6).toFixed(1)} МБ</option>`).join('');
  sel.style.display = '';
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

const card = kind => {
  const p = PAGE[kind], v = '#' + p.view;
  return `<div class="card"><div class="card-h"><h3>${p.title}</h3>
    <button class="btn mini" id="${p.view}-need-refresh" type="button">Проверить заново</button></div>
    <div class="hint">${p.how}</div>
    ${kind === 'icon' ? `<div id="${p.view}-modes" style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 4px"></div>
       <div class="hint" id="${p.view}-mode-note" style="margin:0 0 6px"></div>` : ''}
    <div id="${p.view}-need" style="margin:8px 0"></div>
    ${tdDropBox(p.view)}
    ${kind === 'icon' ? motionBox(p.view) : ''}
    ${kind === 'td' ? `<label style="display:block;margin:8px 0">Формат файла:
      <select id="${p.view}-fmt"><option value="glb">glb (обычный)</option><option value="obj">obj</option><option value="fbx">fbx</option></select></label>` : ''}
    <div class="hint" style="margin-top:10px">Размер и что сохранять</div>
    <div id="${p.view}-fields" class="hint" style="margin:4px 0 10px">Настройки появятся, когда программа прочитает граф.</div>
    <button class="btn pri mini" id="${p.view}-go" type="button" disabled>${kind === 'td' ? 'Сделать модель' : 'Сделать значок'}</button>
    <div class="hint" id="${p.view}-out" style="margin-top:8px"></div>
    <div class="hint" style="margin-top:12px">Готовые ${kind === 'td' ? 'модели' : 'значки'} здесь же, в программе:
      <button class="btn mini" id="${p.view}-gal-ref" type="button">Обновить список</button></div>
    <select id="${p.view}-gal-sel" style="display:none;margin:6px 0;max-width:340px"></select>
    <canvas id="${p.view}-canvas" style="display:none;width:100%;height:340px;background:#0e0e14;border-radius:12px"
      title="Крутите мышью, колесо - ближе и дальше"></canvas>
    <div id="${p.view}-pic" style="display:none;margin-top:6px"></div></div>`;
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
