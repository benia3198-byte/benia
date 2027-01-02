(function () {
  'use strict';

  window.__mapErrors = [];
  window.addEventListener('error', function (e) { window.__mapErrors.push(String((e && e.message) || e)); });
  window.addEventListener('unhandledrejection', function (e) { window.__mapErrors.push('rejection: ' + (e && e.reason && (e.reason.message || e.reason))); });

  var CAFE_URL = 'https://cafe.naver.com/beniahome';
  var COACH_URL = 'https://contents.premium.naver.com/benia/beniatv/contents/261224183651439rh';
  var CHIP_LABEL = { all: '전체', geupmae: '급매', jupjup: '미분양·줍줍', shop: '상가', rental: '임대' };

  // 호갱노노풍 5색 팔레트
  var C = { geupmae: '#1E293B', jupjup: '#0D9488', sale: '#2563EB', shop: '#7C3AED', rental: '#D97706' };

  // 첫 화면: 서울·수도권 핵심 (한강 + 강남·서초·송파·마용성)
  var HOME_CENTER = [37.53, 126.99];

  // 베이스맵: OpenFreeMap 벡터 타일 (무료·무인증, 한국어 지명)
  var OFM_STYLE = { minimal: 'https://tiles.openfreemap.org/styles/positron', detailed: 'https://tiles.openfreemap.org/styles/bright' };
  var OFM_ATTR = '&copy; <a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> &middot; &copy; <a href="https://openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> &middot; &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
  var OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

  var state = { chip: 'all', band: 'all', q: '', selected: null, items: [], byId: {}, visible: [], meta: null, viewMode: 'home', basemap: 'minimal' };
  var map, cluster, markers = new Map(), withMarker = [];
  var glLayer = null, rasterLayer = null, glLoaded = false, glFailed = false, glTimer = null, styleCache = {};

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(id) { return document.getElementById(id); }
  function isMobile() { return window.innerWidth <= 820; }
  function homeZoom() { return isMobile() ? 10.5 : 11.5; }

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
    state.items.forEach(function (it) {
      state.byId[it.id] = it;
      it._c = colorFor(it);
      it._pin = pinMeta(it);
    });
    initMap();
    initChips();
    initEvents();
    applyFilters({ fit: true, first: true });
    window.__mapReady = true;
  }

  // ───────────── 핀 문구 (호갱노노식 2줄 말풍선) ─────────────
  function colorFor(it) {
    switch (it.subtype) {
      case '급매': return C.geupmae;
      case '줍줍·청약': return C.jupjup;
      case '상가': return C.shop;
      case 'LH 임대': case 'SH 임대': case '민간임대 임대': return C.rental;
      default: return C.sale; // 선착순·미분양 / 할인분양·미분양
    }
  }

  function floorArea(it) {
    var facts = it.facts || [], i, m;
    for (i = 0; i < facts.length; i++) {
      if (facts[i][0] === '면적' || facts[i][0] === '타입') {
        m = String(facts[i][1] || '').match(/(\d+(?:\.\d+)?)\s*㎡/);
        if (m) { var n = parseFloat(m[1]); if (n > 0 && n < 2000) return Math.floor(n + 0.001) + '㎡'; }
      }
    }
    for (i = 0; i < facts.length; i++) {
      if (facts[i][0] === '규모') {
        m = String(facts[i][1] || '').match(/전용\s*(\d+(?:\.\d+)?)\s*㎡/);
        if (m) return Math.floor(parseFloat(m[1]) + 0.001) + '㎡';
      }
    }
    return '';
  }

  function pinMeta(it) {
    var chip = it.chip, sub = it.subtype || '', pin = it.pinText || '';
    var numeric = /[0-9]/.test(pin);
    var area = floorArea(it);
    var color = it._c || colorFor(it);
    var top = '', bottom = '';
    if (chip === 'geupmae') {
      top = '급매' + (area ? ' · ' + area : '');
      bottom = numeric ? pin : '급매';
    } else if (chip === 'shop') {
      top = '상가' + (area ? ' · ' + area : '');
      bottom = numeric ? pin : '공고확인';
    } else if (chip === 'rental') {
      var who = sub.indexOf('LH') >= 0 ? 'LH' : sub.indexOf('SH') >= 0 ? 'SH' : '민간';
      if (numeric) { top = who + ' · 보증금'; bottom = pin; }
      else { top = who + '임대'; bottom = '모집중'; }
    } else if (sub.indexOf('줍줍') >= 0) {
      top = '줍줍' + (area ? ' · ' + area : '');
      bottom = numeric ? pin : '공고확인';
    } else if (sub.indexOf('할인') >= 0) {
      top = '할인분양' + (area ? ' · ' + area : '');
      bottom = numeric ? pin : '분양중';
    } else {
      top = '선착순' + (area ? ' · ' + area : '');
      bottom = numeric ? pin : '분양중';
    }
    return { top: top, bottom: bottom, color: color };
  }

  // ───────────── 지도 ─────────────
  function initMap() {
    map = L.map('map', {
      center: HOME_CENTER, zoom: homeZoom(), zoomSnap: 0.5, zoomDelta: 1, minZoom: 5, maxZoom: 19,
      zoomControl: true, preferCanvas: false, worldCopyJump: false
    });
    map.attributionControl.setPrefix('');
    initBase();

    cluster = L.markerClusterGroup({
      showCoverageOnHover: false, spiderfyOnMaxZoom: true, zoomToBoundsOnClick: true,
      maxClusterRadius: isMobile() ? 50 : 34, removeOutsideVisibleBounds: true, animate: true, animateAddingMarkers: false,
      disableClusteringAtZoom: 14, spiderfyDistanceMultiplier: 1.6,
      iconCreateFunction: clusterIcon
    });
    map.addLayer(cluster);

    state.items.forEach(function (it) {
      if (it.lat == null || it.lon == null) return;
      var m = L.marker([it.lat, it.lon], {
        icon: pinIcon(it, false), riseOnHover: true, keyboard: false, title: it.name
      });
      m.options.pinColor = it._pin.color;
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
    map.on('zoomend', updateZoomClass);
    map.on('click', function () { closeDetail(); });
    updateZoomClass();
    window.__map = map; window.__cluster = cluster;
  }

  function updateZoomClass() {
    if (!map) return;
    var mc = map.getContainer(); if (!mc) return;
    mc.classList.toggle('zoom-far', map.getZoom() < 9);
  }

  function pinIcon(item, active) {
    var p = item._pin || pinMeta(item);
    var cls = 'pin' + (active ? ' active' : '') + (item.geoPrec === 'multi' ? ' multi' : '');
    return L.divIcon({
      className: 'pin-host',
      html: '<div class="' + cls + '" style="--c:' + p.color + '"><span class="p-top">' + esc(p.top) + '</span><span class="p-price">' + esc(p.bottom) + '</span></div>',
      iconSize: [0, 0], iconAnchor: [0, 0]
    });
  }

  function clusterIcon(cl) {
    var children = cl.getAllChildMarkers();
    var counts = {};
    children.forEach(function (m) { var c = m.options.pinColor || C.geupmae; counts[c] = (counts[c] || 0) + 1; });
    var best = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0] || C.geupmae;
    var n = cl.getChildCount();
    var k = isMobile() ? 0.84 : 1;
    var size = Math.round((n < 5 ? 40 : n < 20 ? 46 : n < 100 ? 52 : 58) * k);
    return L.divIcon({
      className: 'cluster-host',
      html: '<div class="cluster" style="--c:' + best + ';--s:' + size + 'px"><span>' + n + '</span></div>',
      iconSize: L.point(size, size), iconAnchor: [size / 2, size / 2]
    });
  }

  // ───────────── 베이스맵 (OpenFreeMap 벡터 + 폴백 래스터) ─────────────
  function hasWebGL() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  function initBase() {
    if (window.maplibregl && L.maplibreGL && hasWebGL()) {
      glTimer = setTimeout(function () { if (!glLoaded) fallbackRaster(); }, 10000);
      switchStyle('minimal');
    } else {
      fallbackRaster();
    }
  }

  function patchStyle(style, mode) {
    (style.layers || []).forEach(function (l) {
      if (l.type === 'symbol' && l.layout && l.layout['text-field'] != null) {
        var tf = JSON.stringify(l.layout['text-field']);
        if (tf.indexOf('name') !== -1) {
          // 한국어 지명 우선
          l.layout['text-field'] = ['coalesce', ['get', 'name:ko'], ['get', 'name']];
        }
      }
    });
    if (mode === 'minimal') tintMinimal(style);
    return style;
  }

  // Positron(회색조)을 호갱노노풍으로: 흰 땅 · 연한 초록 공원 · 연한 파랑 한강
  var MINIMAL_TINT = {
    'background': { 'background-color': '#F4F6F6' },
    'park': { 'fill-color': '#DBEAD3' },
    'landcover_wood': { 'fill-color': '#D2E3CB' },
    'landuse_residential': { 'fill-color': '#ECEFEA' },
    'water': { 'fill-color': '#BFD9EE' },
    'waterway': { 'line-color': '#ACCBE4' },
    'building': { 'fill-color': '#E8EBE6', 'fill-outline-color': '#DCE0DA' },
    'highway_major_casing': { 'line-color': '#D8DEE4' },
    'highway_motorway_casing': { 'line-color': '#D2D9E0' },
    'highway_motorway_bridge_casing': { 'line-color': '#D2D9E0' },
    'highway_minor': { 'line-color': '#E3E8ED' },
    'highway_path': { 'line-color': '#E4E9E4' },
    'boundary_3': { 'line-color': '#D7DDE5' },
    'boundary_2': { 'line-color': '#CBD3DE' },
    'waterway_line_label': { 'text-color': '#5E8CB5', 'text-halo-color': 'rgba(255,255,255,0.8)' },
    'water_name_line_label': { 'text-color': '#4E78A8', 'text-halo-color': 'rgba(255,255,255,0.8)' },
    'water_name_point_label': { 'text-color': '#4E78A8', 'text-halo-color': 'rgba(255,255,255,0.8)' },
    'label_city': { 'text-color': '#1F2937', 'text-halo-color': '#FFFFFF' },
    'label_city_capital': { 'text-color': '#111827', 'text-halo-color': '#FFFFFF' },
    'label_town': { 'text-color': '#1F2937', 'text-halo-color': '#FFFFFF' },
    'label_village': { 'text-color': '#374151', 'text-halo-color': '#FFFFFF' },
    'label_other': { 'text-color': '#4B5563', 'text-halo-color': '#FFFFFF' },
    'label_state': { 'text-color': '#4B5563', 'text-halo-color': '#FFFFFF' },
    'highway-name-major': { 'text-color': '#6B7280' },
    'highway-name-minor': { 'text-color': '#6B7280' }
  };

  function tintMinimal(style) {
    (style.layers || []).forEach(function (l) {
      var t = MINIMAL_TINT[l.id];
      if (!t) return;
      l.paint = l.paint || {};
      Object.keys(t).forEach(function (k) { l.paint[k] = t[k]; });
    });
  }

  function getStyle(mode) {
    if (styleCache[mode]) return Promise.resolve(styleCache[mode]);
    return fetch(OFM_STYLE[mode]).then(function (r) {
      if (!r.ok) throw new Error('style HTTP ' + r.status);
      return r.json();
    }).then(function (style) {
      styleCache[mode] = patchStyle(style, mode);
      return styleCache[mode];
    });
  }

  function switchStyle(mode) {
    state.basemap = mode;
    updateTileToggle();
    if (glFailed) return;
    getStyle(mode).then(function (style) {
      if (glFailed) return;
      if (glLayer) { try { map.removeLayer(glLayer); } catch (e) {} glLayer = null; }
      try {
        glLayer = L.maplibreGL({ style: style, pane: 'tilePane' }).addTo(map);
        var gm = glLayer.getMaplibreMap();
        gm.on('load', function () { glLoaded = true; });
      } catch (err) {
        fallbackRaster();
      }
    }).catch(function () { fallbackRaster(); });
  }

  function fallbackRaster() {
    if (rasterLayer) return;
    glFailed = true;
    clearTimeout(glTimer);
    if (glLayer) { try { map.removeLayer(glLayer); } catch (e) {} glLayer = null; }
    rasterLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR }).addTo(map);
    var mc = map.getContainer(); if (mc) mc.classList.add('raster-fallback');
    var tt = $('tileToggle'); if (tt) tt.hidden = true;
  }

  function updateTileToggle() {
    var txt = $('tileToggleTxt');
    if (txt) txt.textContent = state.basemap === 'detailed' ? '지도 배경 · 상세' : '지도 배경 · 미니멀';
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

    var toAdd = [];
    withMarker.forEach(function (it) {
      var m = markers.get(it.id);
      var inCluster = cluster.hasLayer(m);
      if (visSet[it.id]) { if (!inCluster) toAdd.push(m); }
      else if (inCluster) cluster.removeLayer(m);
    });
    if (toAdd.length) cluster.addLayers(toAdd);

    if (state.selected && !visSet[state.selected]) closeDetail();

    renderList(vis);
    updateStats(vis);

    if (opts.fit) fitToVisible(vis, opts);
    updateMapCount();
  }

  function fitToVisible(vis, opts) {
    opts = opts || {};
    var isDefault = state.chip === 'all' && state.band === 'all' && !state.q.trim();
    if (isDefault) { goHome(!opts.first); return; }
    var pts = vis.filter(function (it) { return it.lat != null; }).map(function (it) { return [it.lat, it.lon]; });
    if (!pts.length) return;
    state.viewMode = 'filter';
    updateHomeBtn();
    var b = L.latLngBounds(pts);
    map.fitBounds(b, { padding: [56, 56], maxZoom: 12, animate: !opts.first });
    setTimeout(updateMapCount, 480);
  }

  function goHome(animate) {
    state.viewMode = 'home';
    map.setView(HOME_CENTER, homeZoom(), { animate: animate !== false });
    updateHomeBtn();
    setTimeout(updateMapCount, animate === false ? 0 : 480);
  }

  function goNational() {
    state.viewMode = 'nation';
    var b = L.latLngBounds(withMarker.map(function (it) { return [it.lat, it.lon]; }));
    map.fitBounds(b, { padding: [20, 20], animate: true });
    updateHomeBtn();
    setTimeout(updateMapCount, 520);
  }

  function updateHomeBtn() {
    var btn = $('homeBtn');
    if (btn) btn.textContent = state.viewMode === 'nation' ? '수도권 보기' : '전국 보기';
  }

  function updateStats(vis) {
    var pinned = vis.filter(function (it) { return it.lat != null; }).length;
    $('statVisible').textContent = String(vis.length);
    var extra = vis.length - pinned;
    $('statPin').innerHTML = '지도 ' + pinned + '건' + (extra > 0 ? '<span class="stat-extra"> · 목록 전용 ' + extra + '건</span>' : '');
    $('listTitle').textContent = CHIP_LABEL[state.chip] || state.chip;
    $('listCount').textContent = (state.band === 'all' ? '' : '가격대 ' + bandLabel(state.band) + ' · ') + vis.length + '건';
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
        '<div class="card-top"><span class="tag" style="--c:' + it._c + '">' + esc(it.subtype) + '</span>' +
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
      '<div class="d-head"><span class="d-type" style="--c:' + it._c + '">' + esc(it.subtype) + '</span>' +
      '<button class="d-close" type="button" aria-label="상세 닫기">×</button></div>' +
      '<div class="d-body" style="--c:' + it._c + '">' +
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
    if (prev && markers.has(prev)) { var pm = markers.get(prev); pm.setIcon(pinIcon(state.byId[prev], false)); pm.setZIndexOffset(0); }
    state.selected = id;
    if (markers.has(id)) { var cm = markers.get(id); cm.setIcon(pinIcon(it, true)); cm.setZIndexOffset(2000); }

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
  }

  function closeDetail() {
    if (!state.selected) return;
    var prev = state.selected;
    if (markers.has(prev)) { var pm = markers.get(prev); pm.setIcon(pinIcon(state.byId[prev], false)); pm.setZIndexOffset(0); }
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

    $('homeBtn').addEventListener('click', function () {
      if (state.viewMode === 'nation') goHome(true); else goNational();
    });

    $('tileToggle').addEventListener('click', function () {
      if (glFailed || rasterLayer) return;
      switchStyle(state.basemap === 'minimal' ? 'detailed' : 'minimal');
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

  // 검증용 상태 훅
  window.__mapState = function () {
    return {
      gl: !!glLayer, glLoaded: glLoaded, glFailed: glFailed, raster: !!rasterLayer, basemap: state.basemap,
      zoom: map ? map.getZoom() : null, center: map ? [map.getCenter().lat, map.getCenter().lng] : null,
      viewMode: state.viewMode, pins: withMarker.length, visible: state.visible.length, selected: state.selected
    };
  };
})();
