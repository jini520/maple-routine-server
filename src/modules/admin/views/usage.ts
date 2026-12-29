import { DASHBOARD_SCRIPT } from './dashboard'
import { layout } from './layout'

/**
 * 사용 로그 대시보드. 읽기만 한다. 지표 · 화면별 · 튜토리얼 셋으로 나눠 한 번에 하나만 보인다. 한 화면에 다 쌓으면 1440×900 을 넘는다.
 * 지표 위 칸을 누르면 일별 막대가 그 지표로 바뀌고, 화면별과 튜토리얼은 줄을 누르면 오른쪽에 펼친다. 화면 목록은 10줄씩 넘긴다.
 * 동작 칸은 그 기간에 나온 동작 이름으로 만든다. 앱이 동작을 더해도 서버를 고치지 않고 칸이 생긴다. 튜토리얼의 동작은 단계마다 이름이
 * 달라 칸으로 만들지 않고 튜토리얼에 따로 모은다.
 */
export const USAGE_HTML = layout(
  '/usage',
  '사용 로그',
  `<div class="top"><h1>사용 로그</h1><span id="views"></span><span class="grow"></span><div class="btns" role="group" aria-label="기간" id="presets"></div><span class="mono dim" id="range"></span></div>
<div id="message" class="msg" role="status" hidden></div>
<div id="dash" style="display: grid; gap: 16px">
  <div class="dash-top" data-view="metrics">
    <section class="card dash-main">
      <div class="tabs" role="tablist" aria-label="지표" id="tabs"></div>
      <div class="body" id="daily"></div>
      <p class="hint">앱과 웹이 묶어 보낸 사용 사건이다. 방문은 앱을 열거나 30분 넘게 비웠다 돌아온 횟수고, 웹은 이 사이트의 탭을 모두 30분 넘게 가렸다 다시 본 횟수다. 웹의 화면은 앱의 같은 화면 이름으로 센다. 튜토리얼에서 누른 것은 위의 튜토리얼에 따로 모은다. 날짜는 한국 시각으로 자르고, 오늘은 지금까지 받은 사건으로 센다.</p>
    </section>
    <aside class="card dash-rail">
      <header><h2>기간 방문자 구성</h2><p id="comp-note"></p></header>
      <div class="body"><div class="parts" id="composition"></div></div>
    </aside>
  </div>
  <section class="card" data-view="screens" hidden>
    <header><h2>화면별</h2><p>방문자가 많은 화면부터. 줄을 누르면 그 화면의 일별 방문자가 오른쪽에 뜬다. 체류는 화면을 떠날 때 잰 시간의 중앙값이다</p></header>
    <div class="split-view">
      <div class="table">
        <table class="rank"><thead><tr><th>화면</th><th>방문자</th><th class="num">본 횟수</th><th class="num">체류 중앙값</th><th class="num">지난 7일 방문자</th></tr></thead><tbody id="screens"></tbody></table>
        <div class="inline" id="pager"></div>
      </div>
      <div class="detail" id="detail"></div>
    </div>
  </section>
  <section class="card" data-view="tutorials" hidden>
    <header><h2>튜토리얼</h2><p>값은 모두 사람 수다. 한 사람이 여러 번 봐도 한 번 센다. 시작에는 더보기에서 다시 본 사람도 든다. 줄을 누르면 어느 단계에서 껐는지 오른쪽에 뜬다</p></header>
    <div class="split-view">
      <div class="table">
        <table class="rank"><thead><tr><th>튜토리얼</th><th class="num">첫 화면이 뜸</th><th class="num">건너뜀</th><th class="num">시작</th><th class="num">끝까지 봄</th><th class="num">중간 종료</th></tr></thead><tbody id="tutorials"></tbody></table>
      </div>
      <div class="detail" id="tutorial-detail"></div>
    </div>
  </section>
</div>
${DASHBOARD_SCRIPT}
<script>
  var VIEWS = [['metrics', '지표'], ['screens', '화면별'], ['tutorials', '튜토리얼']];
  var state = { days: 7, tab: 'visits', screen: null, page: 0, tutorial: null, data: null, view: VIEWS.some(function (v) { return v[0] === hashKey(); }) ? hashKey() : 'metrics' };

  function showView() {
    clear(document.getElementById('views')).appendChild(segButtons(VIEWS, state.view, function (v) { state.view = v; setHashKey(v === 'metrics' ? null : v); showView(); }));
    document.querySelectorAll('[data-view]').forEach(function (node) { node.hidden = node.getAttribute('data-view') !== state.view; });
  }
  var PLATFORM_NAMES = { ios: 'iOS', android: 'Android', web: '웹' };
  var VERSION_COLORS = ['var(--ramp-5)', 'var(--ramp-4)', 'var(--ramp-3)', 'var(--ramp-2)', 'var(--ramp-gray)'];
  var TOP_SCREENS = 10;

  function put(id, node) { clear(document.getElementById(id)).appendChild(node); }
  function seconds(ms) { return ms === null ? '-' : (ms / 1000).toFixed(1) + '초'; }
  function changeText(c) { return c === null ? '-' : c === 0 ? '0%' : (c > 0 ? '▲ ' : '▼ ') + Math.abs(c) + '%'; }

  /** 1.0.13+2 같은 버전을 큰 것부터. 새 버전일수록 진한 코발트다. 다섯째부터는 하나로 접는다. */
  function versionKey(v) { return v.split('+')[0].split('.').map(Number).concat([Number(v.split('+')[1] || 0)]); }
  function byVersionDesc(a, b) {
    var x = versionKey(a.name), y = versionKey(b.name);
    for (var i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0); }
    return 0;
  }
  function versionParts(parts) {
    var sorted = parts.slice().sort(byVersionDesc);
    if (sorted.length <= 5) return sorted;
    var rest = sorted.slice(4).reduce(function (a, p) { return a + p.value; }, 0);
    return sorted.slice(0, 4).concat([{ name: '그 밖 ' + (sorted.length - 4) + '개', value: rest }]);
  }
  /** 모바일을 쓴 적이 없는 사람은 버전 칸들 뒤의 웹 칸 하나로 센다. 플랫폼 막대의 웹과 같은 색이다. */
  function versionSplit(parts) {
    var web = parts.filter(function (p) { return p.name === 'web'; })[0];
    var versions = versionParts(parts.filter(function (p) { return p.name !== 'web'; }));
    var colors = VERSION_COLORS.slice(0, versions.length);
    if (!web) return { parts: versions, colors: colors };
    return { parts: versions.concat([{ name: PLATFORM_NAMES.web, value: web.value }]), colors: colors.concat([PARTS[2]]) };
  }

  function metricValue(key, day) {
    if (key === 'visits') return day.visits;
    if (key === 'views') return day.views;
    return day.actions[key.slice(7)] || 0;
  }

  function renderTabs(d) {
    var box = clear(document.getElementById('tabs'));
    d.metrics.forEach(function (m) {
      var on = m.key === state.tab;
      var b = button(undefined, 'tab');
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.appendChild(el('span', m.label, m.key === 'action:' + m.label ? 'label mono' : 'label'));
      var v = el('span', num(m.total), 'value');
      v.appendChild(el('small', '번'));
      b.appendChild(v);
      var delta = el('span', m.delta === null ? '' : signed(m.delta) + ' ', 'delta ' + (m.delta === null ? 'flat' : toneOf(m.delta)));
      delta.appendChild(el('small', m.delta === null ? '맞댈 앞 기간이 없다' : '그 전 ' + d.range.days + '일보다'));
      b.appendChild(delta);
      b.addEventListener('click', function () { state.tab = m.key; renderTabs(d); renderDaily(d); });
      box.appendChild(b);
    });
  }

  function renderDaily(d) {
    var metric = d.metrics.filter(function (m) { return m.key === state.tab; })[0] || d.metrics[0];
    put('daily', dailyChart({
      series: metric.label, unit: '번', height: 200, delta: true, alerts: true,
      days: d.daily.map(function (x) { return { day: x.day, value: metricValue(metric.key, x), alerts: x.alerts }; }),
    }));
  }

  /** 이름을 크게, 있으면 앱이 보낸 이름을 그 아래에 작게 적는다. */
  function nameLines(tag, cls, title, sent) {
    var box = el(tag, undefined, cls);
    box.appendChild(el('b', title));
    if (sent) box.appendChild(el('small', sent));
    return box;
  }

  function nameButton(lines, on) {
    var name = button(undefined, 'pick-btn');
    name.appendChild(lines);
    name.setAttribute('aria-pressed', on ? 'true' : 'false');
    return name;
  }

  function renderScreens(d) {
    var body = clear(document.getElementById('screens'));
    var pages = Math.max(1, Math.ceil(d.screens.length / TOP_SCREENS));
    if (state.page >= pages) state.page = pages - 1;
    var rows = d.screens.slice(state.page * TOP_SCREENS, (state.page + 1) * TOP_SCREENS);
    var max = d.screens.reduce(function (a, s) { return Math.max(a, s.visitors); }, 0) || 1;
    if (rows.length === 0) {
      var tr = el('tr');
      var td = cell(tr, '기간에 본 화면이 없다', 'empty');
      td.colSpan = 5;
      body.appendChild(tr);
    }
    rows.forEach(function (s) {
      var tr = el('tr', undefined, s.name === state.screen ? 'open' : '');
      cell(tr, nameButton(nameLines('span', 'screen', s.label || s.name, s.label && s.name), s.name === state.screen));
      var line = el('div', undefined, 'barline');
      var bar = el('i');
      bar.style.width = (s.visitors / max * 100).toFixed(1) + '%';
      var track = el('div');
      track.style.flex = '1';
      track.appendChild(bar);
      line.appendChild(track);
      line.appendChild(el('span', num(s.visitors), 'num'));
      cell(tr, line, 'bar-cell');
      cell(tr, num(s.views), 'num');
      cell(tr, seconds(s.medianMs), 'num');
      cell(tr, changeText(s.recentChange), 'num ' + (s.recentChange === null ? 'flat' : toneOf(s.recentChange)));
      tr.addEventListener('click', function () { pickScreen(s.name); });
      body.appendChild(tr);
    });
    clear(document.getElementById('pager')).appendChild(pager(pages, state.page, function (at) { state.page = at; renderScreens(d); }));
  }

  async function pickScreen(name) {
    state.screen = name;
    renderScreens(state.data);
    var s = state.data.screens.filter(function (x) { return x.name === name; })[0];
    var detail = clear(document.getElementById('detail'));
    if (!s) { detail.appendChild(el('span', '고른 화면이 없다', 'dim')); return; }
    detail.appendChild(nameLines('div', 'name', s.label || s.name, s.label && s.name));
    var facts = el('div', undefined, 'facts');
    [
      ['기간 방문자', num(s.visitors) + '명', ''],
      ['방문자 1명당 조회', (s.views / Math.max(1, s.visitors)).toFixed(1) + '번', ''],
      ['체류 중앙값', seconds(s.medianMs), ''],
      ['지난 7일 방문자', changeText(s.recentChange), s.recentChange === null ? 'flat' : toneOf(s.recentChange)],
    ].forEach(function (f) {
      var box = el('div');
      box.appendChild(el('span', f[0]));
      box.appendChild(el('b', f[1], f[2]));
      facts.appendChild(box);
    });
    detail.appendChild(facts);
    var well = el('div', undefined, 'well');
    detail.appendChild(well);
    var r = await call('GET', '/usage/screen?days=' + state.days + '&name=' + encodeURIComponent(name));
    if (state.screen !== name) return;
    if (!r.ok) { well.appendChild(el('span', fail('못 읽었다', r), 'dim')); return; }
    well.appendChild(dailyChart({
      series: '방문자', unit: '명', height: 110, compact: true,
      days: r.json.daily.map(function (x) { return { day: x.day, value: x.visitors }; }),
    }));
  }

  function renderTutorials(d) {
    var body = clear(document.getElementById('tutorials'));
    d.tutorials.forEach(function (t) {
      var on = t.name === state.tutorial;
      var tr = el('tr', undefined, on ? 'open' : '');
      cell(tr, nameButton(nameLines('span', 'screen', t.label), on));
      [t.shown, t.declined, t.started, t.done, t.exited].forEach(function (n) { cell(tr, num(n), 'num'); });
      tr.addEventListener('click', function () { state.tutorial = t.name; renderTutorials(d); });
      body.appendChild(tr);
      if (on) renderTutorialDetail(t);
    });
  }

  function renderTutorialDetail(t) {
    var detail = clear(document.getElementById('tutorial-detail'));
    detail.appendChild(nameLines('div', 'name', t.label));
    if (t.places.length === 0) { detail.appendChild(el('span', '기간에 도중에 끄거나 건너뛴 사람이 없다', 'dim')); return; }
    var rows = el('tbody');
    t.places.forEach(function (p) {
      var tr = el('tr');
      cell(tr, p.place.replace('-', '단계 ') + '번째');
      [p.skipped, p.exited, p.lost].forEach(function (n) { cell(tr, num(n), 'num'); });
      rows.appendChild(tr);
    });
    var table = mini(['누른 곳', '다음 단계로', '종료', '오류로 닫힘'], rows);
    // 단계가 스무 곳을 넘는 튜토리얼이 있다. 페이지를 늘리지 않고 이 칸 안에서 스크롤한다.
    table.classList.add('fill');
    table.style.maxHeight = 'max(320px, calc(100vh - 260px))';
    detail.appendChild(table);
  }

  function render(d) {
    state.data = d;
    document.getElementById('range').textContent = d.range.first + ' ~ ' + d.range.last;
    if (!d.metrics.some(function (m) { return m.key === state.tab; })) state.tab = 'visits';
    renderTabs(d);
    renderDaily(d);
    var visitors = d.composition.platform.reduce(function (a, p) { return a + p.value; }, 0);
    document.getElementById('comp-note').textContent = num(visitors) + '명. 한 사람을 한 번씩 센다. 앱 버전과 플랫폼은 마지막으로 쓴 모바일의 것이고, 모바일을 쓴 적이 없으면 웹이다';
    var comp = clear(document.getElementById('composition'));
    var versions = versionSplit(d.composition.version);
    comp.appendChild(splitPart('앱 버전', versions.parts, versions.colors, '명'));
    comp.appendChild(splitPart('플랫폼', inOrder(d.composition.platform, ['ios', 'android', 'web'], PLATFORM_NAMES), PARTS, '명'));
    if (!d.screens.some(function (s) { return s.name === state.screen; })) state.screen = d.screens.length ? d.screens[0].name : null;
    renderScreens(d);
    if (!d.tutorials.some(function (t) { return t.name === state.tutorial; })) state.tutorial = d.tutorials[0].name;
    renderTutorials(d);
    if (state.screen) pickScreen(state.screen);
    else clear(document.getElementById('detail')).appendChild(el('span', '기간에 본 화면이 없다', 'dim'));
  }

  async function load() {
    presetButtons(document.getElementById('presets'), state.days, function (days) { state.days = days; load(); });
    var dash = document.getElementById('dash');
    dash.classList.add('loading');
    var r = await call('GET', '/usage/stats?days=' + state.days);
    dash.classList.remove('loading');
    if (!r.ok) { show(fail('못 읽었다', r), true); return; }
    show('', false);
    render(r.json);
  }

  showView();
  load();
</script>`,
)
