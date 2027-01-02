(function () {
  'use strict';

  window.__mapErrors = [];
  window.addEventListener('error', function (e) { window.__mapErrors.push(String((e && e.message) || e)); });
  window.addEventListener('unhandledrejection', function (e) { window.__mapErrors.push('rejection: ' + (e && e.reason && (e.reason.message || e.reason))); });

  var CAFE_URL = 'https://cafe.naver.com/beniahome';
  var COACH_URL = 'https://contents.premium.naver.com/benia/beniatv/contents/261224183651439rh';
  var CHIP_LABEL = { all: '전체', geupmae: '급매', jupjup: '미분양·줍줍', shop: '상가', rental: '임대' };
  var DEFAULT_CENTER = [36.35, 127.8];

  var state = { chip: 'all', band: 'all', q: '', selected: null, items: [], byId: {}, visible: [], meta: null };
  var map, cluster, markers = new Map(), withMarker = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }

  // ───────────── 데이터 로드 ─────────────
  fetch('data.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(init)
    .catch(function (err) {
      $('list').innerHTML = '<div class="list-empty"><b>데이터를 불러오지 못했습니다</b>' + esc(err.message) + '</div>';
    });

  function init(data) {
    state.meta = data;
    state.items = data.items || [];
    state.items.forEach(function (it) { state.byId[it.id] = it; });
    initMap();
    initChips();
    initEvents();
    applyFilters({ fit: true });
  }

  // ───────────── 지도 ─────────────
  function initMap() {
    map = L.map('map', {
      center: DEFAULT_CENTER, zoom: 7, minZoom: 5, maxZoom: 19,
      zoomControl: true, preferCanvas: false, worldCopyJump: false
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
    }).addTo(map);

    cluster = L.markerClusterGroup({
      showCoverageOnHover: false, spiderfyOnMaxZoom: true, zoomToBoundsOnClick: true,
      maxClusterRadius: 54, removeOutsideVisibleBounds: true, animate: true, animateAddingMarkers: false,
      disableClusteringAtZoom: 16, spiderfyDistanceMultiplier: 1.6,
      iconCreateFunction: clusterIcon
    });
    map.addLayer(cluster);

    state.items.forEach(function (it) {
      if (it.lat == null || it.lon == null) return;
      var m = L.marker([it.lat, it.lon], {
        icon: pinIcon(it, false), riseOnHover: true, keyboard: false, title: it.name
      });
      m.options.pinColor = it.color;
      m.options.itemId = it.id;
      m.on('click', function (e) {
        if (e && e.originalEvent) L.DomEvent.stopPropagation(e.originalEvent);
        selectItem(it.id, { from: 'map' });
      });
      markers.set(it.id, m);
      withMarker.push(it);
    });

    map.on('moveend', updateMapCount);
    map.on('zoomend', updateMapCount);
    map.on('click', function () { closeDetail(); });
  }

  function pinIcon(item, active) {
    var cls = 'pin' + (active ? ' active' : '') + (item.geoPrec === 'multi' ? ' multi' : '');
    return L.divIcon({
      className: 'pin-host',
      html: '<div class="' + cls + '" style="--c:' + item.color + '">' + esc(item.pinText || '보기') + '</div>',
      iconSize: [0, 0], iconAnchor: [0, 0]
    });
  }

  function clusterIcon(cl) {
    var children = cl.getAllChildMarkers();
    var counts = {};
    children.forEach(function (m) { var c = m.options.pinColor || '#14213D'; counts[c] = (counts[c] || 0) + 1; });
    var best = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0] || '#14213D';
    var n = cl.getChildCount();
    return L.divIcon({
      className: 'cluster-host',
      html: '<div class="cluster" style="--c:' + best + '"><span>' + n + '</span></div>',
      iconSize: L.point(44, 44), iconAnchor: [22, 22]
    });
  }

  // ───────────── 필터 ─────────────
  function haystack(it) {
    var parts = [it.name, it.sub, it.subtype, it.group, it.priceText, it.sched, it.dlabel, it.note];
    (it.badges || []).forEach(function (b) { parts.push(b); });
    (it.highlights || []).forEach(function (h) { parts.push(h); });
    (it.facts || []).forEach(function (f) { parts.push(f[0] + ' ' + f[1]); });
    return parts.join(' ').toLowerCase();
  }

  function bandMatch(priceMan, band) {
    if (band === 'all') return true;
    if (priceMan == null) return false;
    if (band === '~5') return priceMan < 50000;
    if (band === '5-9') return priceMan >= 50000 && priceMan < 90000;
    if (band === '9-12') return priceMan >= 90000 && priceMan < 120000;
    if (band === '12+') return priceMan >= 120000;
    return true;
  }

  function filteredItems() {
    var q = state.q.trim().toLowerCase();
    var tops = q ? q.split(/\s+/) : [];
    return state.items.filter(function (it) {
      if (state.chip !== 'all' && it.chip !== state.chip) return false;
      if (!bandMatch(it.priceMan, state.band)) return false;
      if (tops.length) {
        var hs = haystack(it);
        for (var i = 0; i < tops.length; i++) { if (hs.indexOf(tops[i]) === -1) return false; }
      }
      return true;
    });
  }

  function applyFilters(opts) {
    opts = opts || {};
    var vis = filteredItems();
    state.visible = vis;
    var visSet = {};
    vis.forEach(function (it) { visSet[it.id] = true; });

    // 지도 핀 반영
    var toAdd = [];
    withMarker.forEach(function (it) {
      var m = markers.get(it.id);
      var inCluster = cluster.hasLayer(m);
      if (visSet[it.id]) { if (!inCluster) toAdd.push(m); }
      else if (inCluster) cluster.removeLayer(m);
    });
    if (toAdd.length) cluster.addLayers(toAdd);

    // 선택 해제(필터 밖으로 나가면)
    if (state.selected && !visSet[state.selected]) closeDetail();

    renderList(vis);
    updateStats(vis);

    if (opts.fit) fitToVisible(vis);
    updateMapCount();
  }

  function fitToVisible(vis) {
    var pts = vis.filter(function (it) { return it.lat != null; }).map(function (it) { return [it.lat, it.lon]; });
    if (!pts.length) return;
    var b = L.latLngBounds(pts);
    var maxZ = state.chip === 'geupmae' ? 12 : 12;
    map.fitBounds(b, { padding: [46, 46], maxZoom: maxZ, animate: false });
    setTimeout(updateMapCount, 60);
  }

  function updateStats(vis) {
    var pinned = vis.filter(function (it) { return it.lat != null; }).length;
    $('statVisible').textContent = String(vis.length);
    var extra = vis.length - pinned;
    $('statPin').innerHTML = '지도 ' + pinned + '건' + (extra > 0 ? '<span class="stat-extra"> · 목록 전용 ' + extra + '건</span>' : '');
    $('listTitle').textContent = CHIP_LABEL[state.chip] || state.chip;
    $('listCount').textContent = state.band === 'all' ? '전체 ' + state.items.length + '건 중 ' + vis.length + '건' : '검색 결과 ' + vis.length + '건';
    $('listCount').textContent = (state.band === 'all' ? '' : '가격대 ' + bandLabel(state.band) + ' · ') + vis.length + '건';
    // 칩 카운트(전체 기준)
    document.querySelectorAll('#typeChips .chip').forEach(function (btn) {
      var c = btn.getAttribute('data-chip');
      var n = c === 'all' ? state.items.length : state.items.filter(function (it) { return it.chip === c; }).length;
      var em = btn.querySelector('em'); if (em) em.textContent = n;
    });
  }

  function bandLabel(b) {
    return { '~5': '~5억', '5-9': '5~9억', '9-12': '9~12억', '12+': '12억+' }[b] || b;
  }

  function updateMapCount() {
    if (!map) return;
    var b = map.getBounds(); var n = 0;
    state.visible.forEach(function (it) { if (it.lat != null && b.contains([it.lat, it.lon])) n++; });
    $('mapBadge').innerHTML = '현재 지도 안 <strong>' + n + '</strong>건';
  }

  // ───────────── 목록 ─────────────
  function cardState(it) {
    if (it.dlabel) return it.dlabel;
    if (it.chip === 'geupmae') return it.sched || '급매';
    if (it.chip === 'rental') return (it.sched || '').split(' · ')[0];
    return '';
  }

  function renderList(vis) {
    var el = $('list');
    if (!vis.length) {
      el.innerHTML = '<div class="list-empty"><b>조건에 맞는 물건이 없습니다</b>검색어나 유형·가격대 필터를 바꿔 보세요.</div>';
      return;
    }
    var html = vis.map(function (it) {
      var closed = it.state === 'closed';
      var st = cardState(it);
      var flag = it.lat != null
        ? '<span class="card-flag">지도</span>'
        : '<span class="card-flag nopin">목록 전용</span>';
      return '<div class="card' + (closed ? ' closed' : '') + (state.selected === it.id ? ' selected' : '') + '" data-id="' + esc(it.id) + '" role="button" tabindex="0">' +
        '<div class="card-top"><span class="tag" style="--c:' + it.color + '">' + esc(it.subtype) + '</span>' +
        (st ? '<span class="card-state">' + esc(st) + '</span>' : '') + '</div>' +
        '<div class="card-name">' + esc(it.name) + '</div>' +
        '<div class="card-sub">' + esc(it.sub) + '</div>' +
        '<div class="card-bottom"><span class="card-price">' + esc(it.priceText) + '</span>' + flag + '</div>' +
        '</div>';
    }).join('');
    el.innerHTML = html;
  }

  // ───────────── 상세 ─────────────
  function renderDetail(it) {
    var d = $('detail');
    var hl = (it.highlights || []).map(function (h) { return '<li>' + esc(h) + '</li>'; }).join('');
    var facts = (it.facts || []).map(function (f) {
      return '<dt>' + esc(f[0]) + '</dt><dd>' + esc(f[1]) + '</dd>';
    }).join('');
    var badges = (it.badges || []).map(function (b) { return '<span class="badge">' + esc(b) + '</span>'; }).join('');
    var links = (it.links || []).map(function (a) {
      return '<a class="btn ' + (a.primary ? 'btn-navy' : 'btn-line') + '" href="' + esc(a.url) + '" target="_blank" rel="noopener">' + esc(a.label) + ' <span aria-hidden="true">→</span></a>';
    }).join('');
    var geoLine;
    if (it.lat != null) {
      geoLine = '<p class="d-geo">📍 위치 기준: ' + esc(it.geoNote || '좌표') + (it.geoHit ? ' · ' + esc(it.geoHit) : '') + '</p>';
    } else {
      geoLine = '<p class="d-geo warn">📍 여러 지역에 걸친 공고라 지도에는 한 점으로 표시하지 않았습니다. 아래 공식 공고에서 지역을 확인하세요.</p>';
    }
    d.innerHTML =
      '<div class="d-head"><span class="d-type" style="--c:' + it.color + '">' + esc(it.subtype) + '</span>' +
      '<button class="d-close" type="button" aria-label="상세 닫기">×</button></div>' +
      '<div class="d-body" style="--c:' + it.color + '">' +
      '<h2>' + esc(it.name) + '</h2>' +
      '<p class="d-sub">' + esc(it.sub) + '</p>' +
      '<div class="d-price">' + esc(it.priceText) + '</div>' +
      (badges ? '<div class="d-badges">' + badges + '</div>' : '') +
      (hl ? '<div class="d-sec"><h3>핵심 포인트</h3><ul>' + hl + '</ul></div>' : '') +
      (facts ? '<div class="d-sec"><h3>상세 정보</h3><dl class="d-facts">' + facts + '</dl></div>' : '') +
      (it.note ? '<p class="d-note">' + esc(it.note) + '</p>' : '') +
      geoLine +
      '<div class="d-links">' + links + '</div>' +
      '<div class="d-cta"><a class="c1" href="' + CAFE_URL + '" target="_blank" rel="noopener">청약전략연구소 카페</a>' +
      '<a class="c2" href="' + COACH_URL + '" target="_blank" rel="noopener">1:1 청약 코칭 안내</a></div>' +
      '</div>';
    d.querySelector('.d-close').addEventListener('click', closeDetail);
    d.scrollTop = 0;
  }

  function selectItem(id, opts) {
    opts = opts || {};
    var it = state.byId[id]; if (!it) return;
    var prev = state.selected;
    if (prev && markers.has(prev)) markers.get(prev).setIcon(pinIcon(state.byId[prev], false));
    state.selected = id;
    if (markers.has(id)) markers.get(id).setIcon(pinIcon(it, true));

    renderDetail(it);
    var d = $('detail'); d.classList.add('open'); d.setAttribute('aria-hidden', 'false');
    document.querySelectorAll('.card.selected').forEach(function (el) { el.classList.remove('selected'); });
    var card = document.querySelector('.card[data-id="' + id + '"]');
    if (card) { card.classList.add('selected'); card.scrollIntoView({ block: 'nearest' }); }

    if (it.lat != null) {
      var z = Math.max(map.getZoom(), 15);
      var shiftPx = window.innerWidth > 820 ? 200 : 0;
      var pt = map.project([it.lat, it.lon], z).add(L.point(shiftPx, 0));
      var ll = map.unproject(pt, z);
      map.flyTo(ll, z, { duration: 0.55 });
    }
    if (window.innerWidth <= 820 && document.body.classList.contains('view-list') && opts.from !== 'list') {
      // 지도에서 열면 상세 시트가 위에 뜬다
    }
  }

  function closeDetail() {
    if (!state.selected) return;
    var prev = state.selected;
    if (markers.has(prev)) markers.get(prev).setIcon(pinIcon(state.byId[prev], false));
    state.selected = null;
    var d = $('detail'); d.classList.remove('open'); d.setAttribute('aria-hidden', 'true');
    document.querySelectorAll('.card.selected').forEach(function (el) { el.classList.remove('selected'); });
  }

  // ───────────── 이벤트 ─────────────
  function initChips() {
    document.querySelectorAll('#typeChips .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.chip = btn.getAttribute('data-chip');
        document.querySelectorAll('#typeChips .chip').forEach(function (b) { b.classList.toggle('active', b === btn); });
        applyFilters({ fit: true });
      });
    });
    document.querySelectorAll('#priceChips .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.band = btn.getAttribute('data-band');
        document.querySelectorAll('#priceChips .chip').forEach(function (b) { b.classList.toggle('active', b === btn); });
        applyFilters({ fit: true });
      });
    });
  }

  var qTimer = null;
  function initEvents() {
    var input = $('q');
    input.addEventListener('input', function () {
      state.q = input.value;
      $('qClear').hidden = !input.value;
      clearTimeout(qTimer);
      qTimer = setTimeout(function () { applyFilters({ fit: true }); }, 220);
    });
    $('qClear').addEventListener('click', function () {
      input.value = ''; state.q = ''; $('qClear').hidden = true; applyFilters({ fit: true }); input.focus();
    });

    $('list').addEventListener('click', function (e) {
      var card = e.target.closest('.card');
      if (!card) return;
      var id = card.getAttribute('data-id');
      if (state.selected === id) { closeDetail(); return; }
      selectItem(id, { from: 'list' });
    });
    $('list').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var card = e.target.closest('.card'); if (!card) return;
      e.preventDefault(); selectItem(card.getAttribute('data-id'), { from: 'list' });
    });

    document.querySelectorAll('.view-tabs button').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        document.querySelectorAll('.view-tabs button').forEach(function (b) { b.classList.toggle('active', b === btn); });
        document.body.classList.toggle('view-list', v === 'list');
        if (v === 'map') setTimeout(function () { map.invalidateSize(); updateMapCount(); }, 40);
      });
    });

    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });
    window.addEventListener('resize', function () { if (map) map.invalidateSize(); });
  }
})();
