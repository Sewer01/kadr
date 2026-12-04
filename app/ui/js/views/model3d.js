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
          how: 'Картинка -> короткий цикл на несколько кадров (значок Telegram, живая картинка). Режим в работе: сервер пока показывает только готовность.' }
};

const state = {};   // kind -> {последний ответ /api/maker/state}
let lastCheck = 0;  // когда готовность проверяли в последний раз
const gb = n => (n / 1e9).toFixed(2).replace('.', ',') + ' ГБ';

/* Одна строка готовности. Текст экранируем всегда: раньше сюда же попадали теги ссылки, и
   человек видел разметку вместо кнопки. */
const row = (ok, text) => `<div class="hint" style="margin:2px 0">${ok === true ? 'есть' : ok === false ? 'нет' : 'не известно'} · ${esc(text)}</div>`;

function paintState(kind, s) {
  const p = PAGE[kind], box = $('#' + p.view + '-need');
  if (!box) return;
  if (!s || s.error) { box.innerHTML = `<div class="hint">${esc((s && s.error) || 'сервер не ответил')}</div>`; return; }
  const packs = (s.packs || []).map(x => `<a href="${esc(x.url)}" target="_blank" rel="noreferrer">${esc(x.name)}</a>`).join(', ');
  const missModels = (s.models || []).filter(m => !m.have), missNodes = (s.nodes || []).filter(n => !n.have);
  box.innerHTML = (s.note ? `<div class="hint" style="margin-bottom:6px">${esc(s.note)}</div>` : '')
    + (packs ? `<div class="hint">нужен пакет узлов: ${packs}</div>` : '')
    + (s.nodes || []).map(n => row(n.have, `узел ${n.cls}`)).join('')
    + (s.models || []).map(m => row(m.have, `${m.file} · ${gb(m.size)} · папка ${m.folder}`)).join('')
    + `<div class="hint" style="margin-top:6px">${s.nodes_ready && s.models_ready
        ? 'Всё на месте - можно делать модель.'
        : 'Не хватает:' + (missNodes.length ? ' узлов (' + missNodes.length + ')' : '')
          + (missModels.length ? (missNodes.length ? ' и' : '') + ' файлов моделей на ' + s.gb + ' ГБ' : '')
          + (s.unknown ? ' · ComfyUI не ответил, проверьте, что он запущен' : '')}</div>`
    + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">`
    + (missModels.length ? `<button class="btn mini pri" id="${p.view}-tomod" type="button"
        title="Файлы лежат в общем списке моделей: там же, где у остальных моделей, с полосой прогресса и докачкой">Скачать модели в «Настройках»</button>` : '')
    + (missNodes.length && (s.packs || []).length ? `<button class="btn mini" id="${p.view}-pack" type="button"
        title="Скачать архив закреплённой версии пакета узлов и положить его в custom_nodes; ComfyUI перезапустится">Установить узлы</button>` : '')
    + `</div>`;
  const tomod = $('#' + p.view + '-tomod');
  if (tomod) tomod.onclick = () => goTo('models');
  const pack = $('#' + p.view + '-pack');
  if (pack) pack.onclick = async () => {
    pack.disabled = true;
    toast('Ставим узлы 3D: ComfyUI на минуту закроется и поднимется сам');
    try {
      const r = await postJSON('/api/updates/pack', { name: (s.packs[0] || {}).name });
      toast(r.already ? 'Эти узлы уже стоят' : 'Узлы поставлены · ' + ((r.commit || '').slice(0, 8)));
    } catch (e) { toast('Не вышло: ' + e.message); }
    state[kind] = null; pack.disabled = false; refresh(kind);
  };
}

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
  if (go) go.disabled = !s.can_make;
}

function wire(kind) {
  const p = PAGE[kind];
  const file = $('#' + p.view + '-file'), fmt = $('#' + p.view + '-fmt'), go = $('#' + p.view + '-go'),
        out = $('#' + p.view + '-out'), again = $('#' + p.view + '-need-refresh');
  if (again) again.onclick = () => { state[kind] = null; refresh(kind); };
  if (!go) return;
  go.onclick = async () => {
    const f = file && file.files && file.files[0];
    if (!f) { toast('Выберите картинку'); return; }
    go.disabled = true;
    const body = new FormData();
    body.append('file', f, f.name || 'kadr-3d.png');
    try {
      const r = await fetch(`/api/maker/make?kind=${kind}&format=${encodeURIComponent((fmt && fmt.value) || 'glb')}&name=${encodeURIComponent((f.name || 'model').replace(/\.[^.]+$/, ''))}`,
        { method: 'POST', body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) { out.textContent = j.error || ('сервер ответил ' + r.status); go.disabled = false; return; }
      qAdd(j.prompt_id, 'td', '3D-модель из картинки');
      out.textContent = 'Считается: ' + (j.eta ? 'обычно около ' + Math.max(1, Math.round(j.eta / 60)) + ' мин' : 'первый раз дольше всего')
        + '. Файл модели появится здесь, когда ComfyUI закончит.';
      if (j.prompt_id) promptHandlers.set(j.prompt_id, m => {
        if (m.type === 'done') { out.textContent = 'Модель готова: ' + ((m.files || []).join(', ') || 'файл в папке данных, в подпапке 3D') + '. Окна просмотра в программе ещё нет - открывайте файл в Blender.'; go.disabled = false; }
        else if (m.type === 'error') { out.textContent = 'Не вышло: ' + (m.message || 'ComfyUI остановился'); go.disabled = false; }
      });
    } catch (e) { out.textContent = 'Не вышло: ' + e.message; go.disabled = false; }
  };
}

/* страницы живут в index.html пустыми блоками: здесь только разметка карточки, чтобы не
   мноить одинаковую вёрстку для двух режимов */
const card = kind => {
  const p = PAGE[kind];
  return `<div class="card"><div class="card-h"><h3>${p.title}</h3>
    <button class="btn mini" id="${p.view}-need-refresh" type="button">Проверить заново</button></div>
    <div class="hint">${p.how}</div>
    <div id="${p.view}-need" style="margin:8px 0"></div>
    ${kind === 'td' ? `<label class="drop" style="display:block;margin:8px 0">Картинка героя или предмета
      <input type="file" id="${p.view}-file" accept="image/*" style="display:block;width:100%"></label>
      <label style="display:block;margin:8px 0">Формат файла:
      <select id="${p.view}-fmt"><option value="glb">glb (обычный)</option><option value="obj">obj</option><option value="fbx">fbx</option></select></label>` : ''}
    <button class="btn pri" id="${p.view}-go" type="button" disabled>Сделать модель</button>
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
