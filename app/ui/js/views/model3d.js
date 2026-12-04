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
          how: 'Картинка -> короткий цикл на несколько кадров (значок Telegram, живая картинка). Готовые значки кладутся в Библиотеку, там же, где видео.' }
};

const state = {};   // kind -> {последний ответ /api/maker/state}
const TDF = {};     // kind -> выбранная картинка (окно ниже показывает по ней миниатюру)
let lastCheck = 0;  // когда готовность проверяли в последний раз
const gb = n => (n / 1e9).toFixed(2).replace('.', ',') + ' ГБ';

/* Одна строка готовности. Текст экранируем всегда: раньше сюда же попадали теги ссылки, и
   человек видел разметку вместо кнопки. Рядом пишем, ОТКУДА узел: «нет · узел RMBG» без
   источника - это тупик (так и сказали прямо). */
const row = (ok, text, src) => `<div class="hint" style="margin:2px 0">${ok === true ? 'есть' : ok === false ? 'нет' : 'не известно'} · ${esc(text)}`
  + (ok === true || !src ? '' : ` — ${src}`) + `</div>`;
const nodeSrc = n => n.own ? 'узел самой программы, ставится кнопкой ниже'
  : (n.src ? `ставится пакетом <a href="${esc(n.src.url)}" target="_blank" rel="noreferrer">${esc(n.src.title)}</a>` : 'неизвестно откуда');

const MK = {};    // kind -> что сейчас ставится (строка под списком)
let MK_KIND = null;

function paintState(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-need');
  if (!box) return;
  if (!s || s.error) { box.innerHTML = `<div class="hint">${esc((s && s.error) || 'сервер не ответил')}</div>`; return; }
  const missModels = (s.models || []).filter(m => !m.have), missNodes = (s.nodes || []).filter(n => !n.have);
  const missPacks = (s.packs || []).filter(x => !x.classes.length || (s.nodes || []).some(n => x.classes.includes(n.cls) && !n.have));
  const packs = missPacks.map(x => `<a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.title)}</a>`
    + (x.gb ? ` (${x.gb} ГБ файлов)` : '')).join(', ');
  const busy = MK_KIND === kind;
  box.innerHTML = (s.note ? `<div class="hint" style="margin-bottom:6px">${esc(s.note)}</div>` : '')
    + (missNodes.length && packs ? `<div class="hint">нужны пакеты узлов: ${packs}</div>` : '')
    + (s.nodes || []).map(n => row(n.have, `узел ${n.cls}`, nodeSrc(n))).join('')
    + (s.models || []).map(m => row(m.have, `${m.file} · ${gb(m.size)} · папка ${m.folder}`,
        `<a href="${esc(m.url)}" target="_blank" rel="noreferrer">страница файла</a>`)).join('')
    + `<div class="hint" style="margin-top:6px">${s.nodes_ready && s.models_ready
        ? 'Всё на месте - можно делать модель.'
        : 'Не хватает:' + (missNodes.length ? ' узлов (' + missNodes.length + ')' : '')
          + (missModels.length ? (missNodes.length ? ' и' : '') + ' файлов моделей на ' + s.gb + ' ГБ' : '')
          + (s.unknown ? ' · ComfyUI не ответил, проверьте, что он запущен' : '')}</div>`
    + `<div class="hint" id="${p.view}-mkline" style="margin-top:6px${busy ? '' : ';display:none'}">${busy ? 'Ставим узлы: ' + esc(MK[kind] || '') + '…' : ''}</div>`
    + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">`
    + (missModels.length ? `<button class="btn mini pri" id="${p.view}-tomod" type="button"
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
      const r = await postJSON('/api/maker/nodes?kind=' + kind, {});
      toast('Ставим: ' + (r.steps || []).join(', ') + '. ComfyUI на минуту закроется и поднимется сам');
    } catch (e) {
      MK_KIND = null; MK[kind] = ''; toast('Не вышло: ' + e.message); paintState(kind, s);
    }
  };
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
  try { s = await (await fetch(`/api/maker/state?kind=${kind}`, { cache: 'no-store' })).json(); }
  catch (e) { s = { error: 'Сервер не ответил: ' + e.message }; }
  state[kind] = s;
  lastCheck = Date.now();
  paintState(kind, s);
  const go = $('#' + PAGE[kind].view + '-go');
  /* одной готовности файлов мало: без картинки считать нечего ни в 3D, ни в значках */
  if (go) go.disabled = !s.can_make || !TDF[kind];
}

function wire(kind) {
  const p = PAGE[kind];
  const file = $('#' + p.view + '-file'), fmt = $('#' + p.view + '-fmt'), go = $('#' + p.view + '-go'),
        out = $('#' + p.view + '-out'), again = $('#' + p.view + '-need-refresh');
  if (again) again.onclick = () => { state[kind] = null; refresh(kind); };
  /* окно картинки = предпросмотр: по выбранному файлу показываем миниатюру (раньше выбора
     из окна не было видно вообще ничего), сюда же картинку можно бросить мышью; сам выбор
     лежит кнопкой под окном */
  const drop = $('#' + p.view + '-drop'), pick = $('#' + p.view + '-pick'), clear = $('#' + p.view + '-clear'),
        thumb = $('#' + p.view + '-thumb'), txt = $('#' + p.view + '-drop-txt'), name = $('#' + p.view + '-name');
  const setGo = () => { if (go) go.disabled = !(state[kind] && state[kind].can_make) || !TDF[kind]; };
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
  if (!go) return;
  go.onclick = async () => {
    const f = TDF[kind] || (file && file.files && file.files[0]);
    if (!f) { toast('Выберите картинку'); return; }
    go.disabled = true;
    const body = new FormData();
    body.append('file', f, f.name || 'kadr-3d.png');
    try {
      const r = await fetch(`/api/maker/make?kind=${kind}&format=${encodeURIComponent((fmt && fmt.value) || 'glb')}&name=${encodeURIComponent((f.name || 'model').replace(/\.[^.]+$/, ''))}`,
        { method: 'POST', body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) { out.textContent = j.error || ('сервер ответил ' + r.status); go.disabled = false; return; }
      qAdd(j.prompt_id, 'td', kind === 'td' ? '3D-модель из картинки' : 'Живой значок из картинки');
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
              + '. Окна просмотра сетки в программе ещё нет - открывайте файл в Blender.';
            show('Открыть папку, куда программа кладёт готовые модели');
          } else {
            out.textContent = 'Значок готов' + (files.length ? ': ' + files.join(', ') : '')
              + ' - он в Библиотеке, а прозрачный webm для Telegram лежит в папке значков.';
            show('Открыть папку со значками: прозрачный webm, который можно загрузить в Telegram');
          }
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

const card = kind => {
  const p = PAGE[kind], v = '#' + p.view;
  return `<div class="card"><div class="card-h"><h3>${p.title}</h3>
    <button class="btn mini" id="${p.view}-need-refresh" type="button">Проверить заново</button></div>
    <div class="hint">${p.how}</div>
    <div id="${p.view}-need" style="margin:8px 0"></div>
    ${tdDropBox(p.view)}
    ${kind === 'td' ? `<label style="display:block;margin:8px 0">Формат файла:
      <select id="${p.view}-fmt"><option value="glb">glb (обычный)</option><option value="obj">obj</option><option value="fbx">fbx</option></select></label>` : ''}
    <button class="btn pri mini" id="${p.view}-go" type="button" disabled>${kind === 'td' ? 'Сделать модель' : 'Сделать значок'}</button>
    <div class="hint" id="${p.view}-out" style="margin-top:8px"></div></div>`;
};

for (const kind of Object.keys(PAGE)) {
  const host = $('#' + PAGE[kind].view);
  if (host && !host.dataset.wired) { host.dataset.wired = '1'; host.innerHTML = card(kind); }
}
for (const kind of Object.keys(PAGE)) { wire(kind); refresh(kind); }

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
