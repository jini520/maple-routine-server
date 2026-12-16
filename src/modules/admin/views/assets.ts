import { subNav } from './edit-kit'
import { layout } from './layout'

const NAV = [
  ['/images', '그림'],
  ['/images/crops', '크롭'],
] as const

/** 두 화면이 함께 쓰는 읽기. 그림은 nginx 가 `/assets/<해시>.<확장자>` 로 내므로 미리보기도 그 주소를 쓴다. */
const COMMON_JS = `
  var D = null;
  var batch = editing(function () { load(); });
  function urlOf(f) { return '/assets/' + f.file; }
  function keyText(r) { return r.category + '/' + r.fileName + '.' + r.extension; }
  // 연출 프레임은 숫자 이름이라 글자 차례면 10 이 2 앞에 선다. 앱이 숫자 차례로 재생하므로 같은 차례로 보인다.
  function byFile(a, b) {
    if (a.category !== b.category) return a.category < b.category ? -1 : 1;
    var na = Number(a.fileName), nb = Number(b.fileName);
    if (!isNaN(na) && !isNaN(nb)) return na - nb;
    return keyText(a) < keyText(b) ? -1 : 1;
  }
  async function load() {
    var r = await call('GET', '/images/list');
    if (!r.ok) { show('못 읽었다 ' + r.status, true); return; }
    D = r.json;
    document.getElementById('updated').textContent = D.updatedAt ? '마지막 갱신 ' + when(D.updatedAt) : '';
    render();
  }
`

function page(current: string, top: string, body: string, script: string): string {
  return layout(
    '/images',
    '그림',
    `<div class="top"><h1>그림</h1>${subNav(NAV, current)}${top}<span class="grow"></span><span class="updated" id="updated"></span></div>
<div id="message" class="msg" role="status" hidden></div>
${body}
<script>
${COMMON_JS}
${script}
  load();
</script>`,
  )
}

/**
 * 앱이 받는 그림. 왼쪽 분류는 아이템이 쓰는 그림을 그 아이템의 묶음으로, 나머지를 그림 분류(폴더)로 묶는다. 오른쪽은 고른 분류의
 * 그림이 18장씩 선다. 보이는 이름은 칸에서 바로 고치고, 비우면 그 그림을 쓰는 곳의 이름을 보인다.
 *
 * 같은 경로에 올리면 그림이 바뀐다. 표가 쓰지 않는 그림만 지울 수 있다.
 */
export const ASSETS_HTML = page(
  '/images',
  '<input id="q" type="search" class="on-bg" placeholder="이름 · 경로로 찾는다"><button type="button" class="btn danger sm" id="unused" hidden></button>',
  `<div class="split"><nav class="picklist tree" id="tree" aria-label="그림 분류"></nav><section class="panel">
  <div class="panel-head" id="head"></div>
  <table class="sheet tight"><thead><tr><th>그림</th><th>보이는 이름 · 경로</th><th>쓰는 곳</th><th class="num">크기</th><th></th></tr></thead><tbody id="rows"></tbody></table>
  <div class="panel-head" style="margin-top:8px"><p id="summary"></p><span class="grow"></span><span id="pages"></span></div>
</section></div>
<style>
  .tree .k { font-size: 11.5px; font-weight: 700; color: var(--text-3); letter-spacing: .04em; padding: 8px 10px 2px }
  .tree button.child { padding-left: 22px }
  .thumb { width: 28px; height: 28px; object-fit: contain; background: var(--surface-2); border-radius: 6px; display: block; image-rendering: pixelated }
  .tag.bad { background: var(--danger-tint); color: var(--danger-ink) }
  button.tag { border: 0; cursor: pointer }
</style>`,
  `
  /**
   * 그림 분류. 잎이 그림 분류(category) 하나다. 부모를 고르면 자식 분류 전부를 보인다. 아이템이 쓰는 그림은 여기에
   * 안 들고 아이템 묶음에 든다. 분류 목록은 서버 asset-paths.ts 의 ASSET_CATEGORIES 와 같다.
   */
  var FOLDERS = [
    { key: 'f:boss', label: '보스 초상', category: 'boss' },
    { key: 'f:item', label: '아이템 폴더', children: [{ key: 'f:item:item', label: '일반', category: 'item' }, { key: 'f:item:ring', label: '반지', category: 'item_ring' }] },
    { key: 'f:map', label: '지도', children: [{ key: 'f:map:bg', label: '배경', category: 'map' }, { key: 'f:map:icon', label: '아이콘', category: 'map_icon' }] },
    { key: 'f:world', label: '월드 엠블럼', category: 'world' },
    { key: 'f:mvp', label: 'MVP 명패', category: 'mvp' },
    { key: 'f:force', label: '포스', category: 'force' },
    { key: 'f:skill', label: '스킬', category: 'skill' },
    { key: 'f:character', label: '캐릭터', category: 'character' },
    { key: 'f:effect', label: '고가 드롭 연출', children: [
      { key: 'f:effect:screen', label: '화면', category: 'drop_effect_screen' }, { key: 'f:effect:pre', label: '시작', category: 'drop_effect_pre' },
      { key: 'f:effect:loop', label: '반복', category: 'drop_effect_loop' }, { key: 'f:effect:end', label: '끝', category: 'drop_effect_end' },
    ] },
  ];
  var EXT = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' };
  var PAGE = 18, nodeKey = 'all', pageAt = 0;
  function kb(n) { return (n / 1024).toFixed(1) + 'KB'; }
  function usedByItem(r) { return r.uses.some(function (u) { return u.kind === '아이템'; }); }
  function nodes() {
    var l = [{ key: 'all', label: '전체', test: function () { return true; } }, { key: 'unused', label: '표가 안 쓰는 그림', test: function (r) { return r.uses.length === 0; } }];
    D.categories.forEach(function (k) {
      l.push({ head: '아이템 · ' + k.name });
      k.groups.forEach(function (g) { l.push({ key: 'i:' + g.key, label: g.name, test: function (r) { return usedByItem(r) && r.itemCategory === g.key; } }); });
    });
    l.push({ key: 'i:', label: '아이템 · 분류 없음', test: function (r) { return usedByItem(r) && r.itemCategory === null; } });
    l.push({ head: '그 밖' });
    FOLDERS.forEach(function (f) {
      var cats = f.children ? f.children.map(function (c) { return c.category; }) : [f.category];
      l.push({ key: f.key, label: f.label, category: f.category, test: function (r) { return !usedByItem(r) && cats.indexOf(r.category) >= 0; } });
      (f.children || []).forEach(function (c) { l.push({ key: c.key, label: c.label, category: c.category, child: true, test: function (r) { return !usedByItem(r) && r.category === c.category; } }); });
    });
    return l;
  }
  function nodeOf(key) { return nodes().filter(function (n) { return n.key === key; })[0] || nodes()[0]; }

  /** 그림 하나를 올린다. 확장자가 없으면(새 그림) 파일 형식에서 정한다. 있으면(바꾸기) 파일 형식이 같아야 한다. */
  async function upload(target, file) {
    if (!file) { show('파일을 고른다', true); return false; }
    var key = { category: target.category, fileName: target.fileName, extension: target.extension || EXT[file.type] || '' };
    var res = await fetch('/images/file?' + new URLSearchParams(key), { method: 'PUT', headers: { 'content-type': file.type }, body: file });
    var text = await res.text();
    if (!res.ok) { show('못 올렸다 ' + res.status + '\\n' + text, true); return false; }
    var json = JSON.parse(text);
    show(keyText(key) + (json.result === 'same' ? ' 는 내용이 같아 그대로다' : json.result === 'created' ? ' 를 더했다' : ' 를 바꿨다'), false);
    load(); return true;
  }
  function filePicker(onPick) {
    var f = input('file'); f.accept = 'image/png,image/webp,image/jpeg'; f.hidden = true;
    f.addEventListener('change', function () { if (f.files && f.files[0]) onPick(f.files[0]); f.value = ''; });
    return f;
  }
  function uploadForm(category) {
    var form = el('div', undefined, 'form-body'); var name = input('text', 'mono'); name.placeholder = category.indexOf('drop_effect') === 0 ? '24' : 'newName'; var file = input('file'); file.accept = 'image/png,image/webp,image/jpeg';
    form.appendChild(field('파일 이름', category + ' 분류. 확장자는 파일 형식에서 정한다', name)); form.appendChild(field('파일', 'png · webp · jpg, 1MB 까지', file));
    var go = button('올리기', 'btn'); form.appendChild(go); var d = openForm('새 그림 올리기', form);
    go.addEventListener('click', async function () { if (await upload({ category: category, fileName: name.value.trim() }, file.files && file.files[0])) d.close(); });
  }
  function usesDialog(r) {
    var form = el('div', undefined, 'form-body'); var list = el('div', undefined, 'tags');
    r.uses.forEach(function (u) { list.appendChild(span(u.kind + ' · ' + u.name, 'tag')); }); form.appendChild(list); openForm(keyText(r) + ' 를 쓰는 곳', form);
  }

  function render() {
    batch.clear();
    var all = nodes(), node = nodeOf(nodeKey);
    var tree = document.getElementById('tree'); tree.innerHTML = '';
    all.forEach(function (n) {
      if (n.head) { tree.appendChild(el('div', n.head, 'k')); return; }
      var c = D.rows.filter(n.test).length; if (c === 0 && n.key.indexOf('i:') === 0) return;
      var b = button('', n.child ? 'child' : ''); b.setAttribute('aria-current', n.key === node.key ? 'true' : 'false'); b.appendChild(el('b', n.label)); b.appendChild(span(String(c), 'pl-meta'));
      b.addEventListener('click', function () { if (n.key === nodeKey || !discardOk(batch)) return; nodeKey = n.key; pageAt = 0; setHashKey(n.key); render(); });
      tree.appendChild(b);
    });
    var head = document.getElementById('head'); head.innerHTML = ''; head.appendChild(el('b', node.label)); head.appendChild(span('', 'grow'));
    if (node.category && !node.children) { var up = button('새 그림 올리기', 'btn ghost sm'); up.addEventListener('click', function () { uploadForm(node.category); }); head.appendChild(up); }
    else if (node.key.indexOf('i:') === 0) head.appendChild(el('p', '아이템 그림은 아이템 화면의 그림 칸에서 고르거나 올린다'));
    var q = document.getElementById('q').value.trim().toLowerCase();
    var shown = D.rows.filter(function (r) { return node.test(r) && (!q || r.label.toLowerCase().indexOf(q) >= 0 || keyText(r).toLowerCase().indexOf(q) >= 0); }).sort(byFile);
    var pages = Math.max(1, Math.ceil(shown.length / PAGE)); if (pageAt >= pages) pageAt = pages - 1;
    var tb = document.getElementById('rows'); tb.innerHTML = '';
    shown.slice(pageAt * PAGE, pageAt * PAGE + PAGE).forEach(function (r) {
      var tr = el('tr'); var img = el('img', undefined, 'thumb'); img.src = urlOf(r); img.alt = ''; img.loading = 'lazy'; cell(tr, img);
      var name = textCell(batch, keyText(r), r.name || '', function () { return call('PUT', '/images/' + r.id + '/name', { name: name.value() }); }, 'w-mid');
      name.input.placeholder = r.autoLabel;
      var box = el('div', undefined, 'pair'); box.appendChild(name.input); box.appendChild(el('small', keyText(r))); cell(tr, box);
      var uses = r.uses.length === 0 ? span('표가 안 씀', 'tag bad') : button(r.uses.length + '곳', 'tag accent');
      if (r.uses.length > 0) uses.addEventListener('click', function () { usesDialog(r); });
      cell(tr, uses); cell(tr, r.width + '×' + r.height + ' · ' + kb(r.sizeBytes), 'num mono');
      var pick = filePicker(function (file) { upload(r, file); }); var replace = button('바꾸기', 'btn ghost sm'); replace.addEventListener('click', function () { pick.click(); });
      var act = inline(replace, pick);
      if (r.uses.length === 0) {
        var del = button('지우기', 'btn danger sm');
        del.addEventListener('click', async function () { if (!window.confirm(keyText(r) + ' 를 지운다. 이 그림의 크롭도 함께 지운다. 되돌릴 수 없다')) return; var res = await call('DELETE', '/images/' + r.id); show(res.ok ? keyText(r) + ' 를 지웠다' : fail('못 지웠다', res), !res.ok); if (res.ok) load(); });
        act.appendChild(del);
      }
      act.classList.add('row-act'); cell(tr, act, 'act'); tb.appendChild(tr);
    });
    if (shown.length === 0) { var e = el('tr'); var td = cell(e, '맞는 그림이 없다', 'empty'); td.colSpan = 5; tb.appendChild(e); }
    document.getElementById('summary').textContent = shown.length + '장 · 전체 ' + D.rows.length + '장 · ' + kb(D.rows.reduce(function (n, f) { return n + f.sizeBytes; }, 0)) + ' · 이름을 비우면 쓰는 곳의 이름을 보인다';
    var pg = document.getElementById('pages'); pg.innerHTML = '';
    pg.appendChild(pager(pages, pageAt, function (v) { if (!discardOk(batch)) return; pageAt = v; render(); }));
    var unused = D.rows.filter(function (x) { return x.uses.length === 0; }).length; var ub = document.getElementById('unused');
    ub.hidden = unused === 0; ub.textContent = '표가 안 쓰는 그림 ' + unused + '장';
  }
  if (hashKey()) nodeKey = hashKey();
  document.getElementById('q').addEventListener('input', function () { pageAt = 0; render(); });
  document.getElementById('unused').addEventListener('click', function () { if (!discardOk(batch)) return; nodeKey = 'unused'; pageAt = 0; setHashKey('unused'); render(); });
`,
)

/**
 * 보스 초상 · 컨텐츠 지도의 크롭. 위에서 분류를 고르고 왼쪽에서 그림을 고르면, 오른쪽에 그 그림이 쓰이는 카드 모양(크롭 종류)마다 편집
 * 상자 · 숫자 셋(폭 · 가로 · 세로 %) · 카드 미리보기가 선다. 편집 상자는 서버가 그 종류를 자르는 기준 상자(`image-cuts.ts`)를 키운
 * 것이고, 그림을 끌면 위치가, 휠을 굴리면 폭이 바뀐다. 미리보기는 앱 · 웹이 자른 그림을 그리는 그대로다. 폭을 비우면 크롭이 없고
 * 상자를 덮어 가운데다.
 */
export const ASSET_CROPS_HTML = page(
  '/images/crops',
  '<span id="cats"></span>',
  `<div class="split"><nav class="picklist" id="list" aria-label="그림"></nav><section class="panel crop-panel" id="editor"></section></div>
<style>
  .crop-panel { display: grid; gap: 14px; align-content: start; overflow: auto; max-height: calc(100vh - 120px) }
  .crop-kind { display: grid; gap: 8px; padding: 10px 12px; border-radius: 10px; background: var(--surface-2) }
  .crop-head { display: flex; align-items: center; gap: 8px }
  .crop-head h3 { margin: 0; font-size: 13px; min-width: 76px }
  .crop-head .num-in { width: 64px }
  .crop-head .lb { font-size: 11.5px; color: var(--muted); margin-left: 4px }
  .crop-head .hint { font-size: 11.5px; color: var(--muted) }
  .crop-body { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start }
  .crop-edit { position: relative; background-color: #16161a; background-repeat: no-repeat; border-radius: 8px; cursor: grab; touch-action: none; outline: 1px dashed rgba(255,255,255,.35); outline-offset: 0 }
  .crop-edit.round { border-radius: 50% }
  .crop-edit:active { cursor: grabbing }
  .previews { display: grid; gap: 8px; align-content: start }
  .preview-row { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end }
  .pv { display: grid; gap: 3px; font-size: 11px; color: var(--muted) }
  .card { position: relative; overflow: hidden; background: #16161a; color: #fff }
  .card .art { position: absolute; inset: 0; background-repeat: no-repeat }
  .card.app .art { opacity: .65; -webkit-mask-image: linear-gradient(to right, #000 0%, #000 38%, transparent 76%); mask-image: linear-gradient(to right, #000 0%, #000 38%, transparent 76%) }
  .card.web .art { opacity: .5; -webkit-mask-image: linear-gradient(to right, #000 0%, #000 38%, transparent 76%); mask-image: linear-gradient(to right, #000 0%, #000 38%, transparent 76%) }
  .card.tile .art { opacity: .5; -webkit-mask-image: linear-gradient(to bottom, #000 22%, transparent 80%); mask-image: linear-gradient(to bottom, #000 22%, transparent 80%) }
  .card.row { height: 56px; border-radius: 12px }
  .card.row .nm { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); font: 700 13px/1.2 system-ui, sans-serif; text-shadow: 0 1px 3px rgba(0,0,0,.9) }
  .card.tile { border-radius: 12px }
  .card.tile .nm { position: absolute; left: 7px; bottom: 6px; font: 600 12px/1.2 system-ui, sans-serif; text-shadow: 0 1px 3px rgba(0,0,0,.9) }
  .card.round { border-radius: 50% }
</style>`,
  `
  var CATS = [['boss', '보스 초상'], ['map', '컨텐츠 지도']];
  // 분류마다 크롭 종류. 셋째 칸은 모양이다
  var KINDS = {
    boss: [['boss_portrait', '카드 줄', 'strip'], ['boss_portrait_tile', '웹 타일', 'tile'], ['boss_portrait_icon', '원형 아이콘', 'icon']],
    map: [['daily_quest_region', '카드 줄', 'strip'], ['daily_quest_region_tile', '웹 타일', 'tile']],
  };
  // 서버가 자르는 기준 상자(image-cuts.ts 의 CUT_BOXES)와 편집 상자의 배율
  var BOX = { strip: { w: 280, h: 56, zoom: 2 }, tile: { w: 136, h: 74, zoom: 3 }, icon: { w: 144, h: 144, zoom: 1 } };
  var SHORT = { strip: '줄', tile: '타일', icon: '원' };
  var cat = 'boss', picked = null;

  function cropOf(type, id) { return D.crops.filter(function (c) { return c.type === type && c.assetId === id; })[0] || null; }
  // 크롭 숫자로 상자에 원본을 놓은 자리(px). 서버 cutRegion 과 같은 셈이고, 폭이 비면 상자를 덮고 가운데다
  function place(f, bw, bh, v) {
    var aspect = f.width / f.height;
    var iw = v.w === null ? Math.max(bw, bh * aspect) : (bw * v.w) / 100;
    var ih = iw / aspect;
    return { w: iw, h: ih, left: ((bw - iw) * (v.x === null ? 50 : v.x)) / 100, top: ((bh - ih) * (v.y === null ? 50 : v.y)) / 100 };
  }
  function paint(node, f, p) {
    node.style.backgroundImage = 'url(' + urlOf(f) + ')';
    node.style.backgroundSize = p.w + 'px ' + p.h + 'px';
    node.style.backgroundPosition = p.left + 'px ' + p.top + 'px';
  }
  // 카드 줄의 미리보기. 앱 · 웹은 280 × 56 에서 보이던 곳을 자른 그림을 카드 폭에 맞추고 세로는 크롭의 세로 위치에 놓는다
  function stripPlace(f, width, v) {
    var p = place(f, 280, 56, v), s = width / 280, cutH = 56 * s;
    return { w: p.w * s, h: p.h * s, left: p.left * s, top: p.top * s + ((56 - cutH) * (v.y === null ? 50 : v.y)) / 100 };
  }
  function card(cls, width, height, name) {
    var c = el('div', undefined, 'card ' + cls); c.style.width = width + 'px'; c.style.height = height + 'px';
    var art = el('div', undefined, 'art'); c.appendChild(art);
    if (name) c.appendChild(el('span', name, 'nm'));
    return { node: c, art: art };
  }
  function labeled(text, node) { var w = el('div', undefined, 'pv'); w.appendChild(node); w.appendChild(span(text)); return w; }

  function kindSection(f, kind) {
    var type = kind[0], label = kind[1], shape = kind[2], box = BOX[shape];
    var saved = cropOf(type, f.id);
    var key = f.label + ' ' + label;
    var send = function () {
      var path = '/image-crops/' + type + '/' + f.id;
      if (w.value() === null) return call('DELETE', path);
      return call('PUT', path, { widthPercent: w.value(), positionXPercent: x.value() === null ? 50 : x.value(), positionYPercent: y.value() === null ? 50 : y.value() });
    };
    var w = numCell(batch, key, saved ? saved.widthPercent : null, send);
    var x = numCell(batch, key, saved ? saved.positionXPercent : null, send);
    var y = numCell(batch, key, saved ? saved.positionYPercent : null, send);
    w.input.placeholder = 'cover'; x.input.placeholder = '50'; y.input.placeholder = '50';
    w.input.title = '폭 %'; x.input.title = '가로 위치 %'; y.input.title = '세로 위치 %';
    function values() { return { w: w.value(), x: x.value(), y: y.value() }; }
    function set(v) {
      [[w, v.w], [x, v.x], [y, v.y]].forEach(function (pair) {
        pair[0].input.value = pair[1] === null ? '' : numText(Math.round(pair[1] * 10) / 10);
        pair[0].input.classList.toggle('changed', pair[0].changed());
      });
      batch.changed(); update();
    }

    var sec = el('section', undefined, 'crop-kind');
    var head = el('div', undefined, 'crop-head');
    head.appendChild(el('h3', label));
    [['폭', w], ['가로', x], ['세로', y]].forEach(function (pair) { head.appendChild(span(pair[0], 'lb')); head.appendChild(pair[1].input); });
    var clear = button('지우기', 'btn ghost sm'); clear.title = '크롭을 지우면 상자를 덮고 가운데다';
    clear.addEventListener('click', function () { set({ w: null, x: null, y: null }); });
    head.appendChild(clear);
    head.appendChild(span('끌면 위치, 휠은 폭', 'hint'));
    sec.appendChild(head);

    var body = el('div', undefined, 'crop-body');
    var edit = el('div', undefined, 'crop-edit' + (shape === 'icon' ? ' round' : ''));
    var ew = box.w * box.zoom, eh = box.h * box.zoom;
    edit.style.width = ew + 'px'; edit.style.height = eh + 'px';
    body.appendChild(edit);
    var previews = el('div', undefined, 'previews'), cards = [];
    if (shape === 'strip') {
      [['앱 카드 · 가장 좁은 288', 288, 'app'], ['웹 보스 관리 창 줄 330', 330, 'web'], ['넓은 카드 560', 560, 'app']].forEach(function (c) {
        var k = card(c[2] + ' row', c[1], 56, f.label); cards.push({ art: k.art, width: c[1], kind: 'strip' }); previews.appendChild(labeled(c[0], k.node));
      });
    } else if (shape === 'tile') {
      var rowBox = el('div', undefined, 'preview-row');
      [[1, '웹 타일 136 × 74'], [2, '2배']].forEach(function (c) {
        var k = card('tile', 136 * c[0], 74 * c[0], c[0] === 1 ? f.label : ''); cards.push({ art: k.art, width: 136 * c[0], height: 74 * c[0], kind: 'box' }); rowBox.appendChild(labeled(c[1], k.node));
      });
      previews.appendChild(rowBox);
    } else {
      var icons = el('div', undefined, 'preview-row');
      [20, 32, 48].forEach(function (d) {
        var k = card('round', d, d, ''); cards.push({ art: k.art, width: d, height: d, kind: 'box' }); icons.appendChild(labeled(String(d), k.node));
      });
      previews.appendChild(icons);
    }
    body.appendChild(previews);
    sec.appendChild(body);

    function update() {
      var v = values();
      paint(edit, f, place(f, ew, eh, v));
      cards.forEach(function (c) { paint(c.art, f, c.kind === 'strip' ? stripPlace(f, c.width, v) : place(f, c.width, c.height, v)); });
    }
    // 폭이 비어 있으면 상자를 덮은 모습을 숫자로 바꿔 시작한다
    function started() {
      var v = values();
      if (v.w !== null) return { w: v.w, x: v.x === null ? 50 : v.x, y: v.y === null ? 50 : v.y };
      var p = place(f, ew, eh, v);
      return { w: (p.w / ew) * 100, x: 50, y: 50 };
    }
    var drag = null;
    edit.addEventListener('pointerdown', function (e) { edit.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, v: started() }; });
    edit.addEventListener('pointermove', function (e) {
      if (drag === null) return;
      var p = place(f, ew, eh, drag.v), dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      set({
        w: drag.v.w,
        x: Math.abs(ew - p.w) < 0.5 ? drag.v.x : drag.v.x + (dx * 100) / (ew - p.w),
        y: Math.abs(eh - p.h) < 0.5 ? drag.v.y : drag.v.y + (dy * 100) / (eh - p.h),
      });
    });
    edit.addEventListener('pointerup', function () { drag = null; });
    edit.addEventListener('wheel', function (e) {
      e.preventDefault();
      var v = started();
      set({ w: Math.max(10, v.w * Math.exp(-e.deltaY * 0.001)), x: v.x, y: v.y });
    }, { passive: false });
    [w, x, y].forEach(function (c) { c.input.addEventListener('input', update); c.input.addEventListener('blur', update); });
    update();
    return sec;
  }

  function render() {
    batch.clear();
    var head = document.getElementById('cats'); head.innerHTML = '';
    head.appendChild(segButtons(CATS, cat, function (v) { if (!discardOk(batch)) return; cat = v; picked = null; setHashKey(cat); render(); }));
    var rows = D.rows.filter(function (f) { return f.category === cat; }).sort(byFile);
    if (picked === null || !rows.some(function (r) { return r.id === picked; })) picked = rows.length > 0 ? rows[0].id : null;
    pickList(document.getElementById('list'), rows.map(function (r) {
      var marks = KINDS[cat].filter(function (k) { return cropOf(k[0], r.id) !== null; }).map(function (k) { return SHORT[k[2]]; });
      return { key: r.id, title: r.label, meta: marks.length > 0 ? marks.join(' · ') : '크롭 없음' };
    }), picked, function (k) { if (!discardOk(batch)) return; picked = k; setHashKey(cat + '/' + k); render(); });
    var editor = document.getElementById('editor'); editor.innerHTML = '';
    var f = rows.filter(function (r) { return r.id === picked; })[0];
    if (!f) { editor.appendChild(el('p', '그림이 없다')); return; }
    KINDS[cat].forEach(function (k) { editor.appendChild(kindSection(f, k)); });
  }
  (function () {
    var h = hashKey();
    if (h === null) return;
    var parts = h.split('/');
    if (KINDS[parts[0]]) cat = parts[0];
    if (parts[1]) picked = parts[1];
  })();
`,
)
