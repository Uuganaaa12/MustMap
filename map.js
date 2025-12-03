'use strict';
function setViewportHeightUnit() {
  const vh = window.innerHeight * 0.01;
  document.documentElement.style.setProperty('--vh', `${vh}px`);
}
setViewportHeightUnit();
window.addEventListener('resize', setViewportHeightUnit, { passive: true });
window.addEventListener('orientationchange', setViewportHeightUnit, {
  passive: true,
});
document.addEventListener('fullscreenchange', setViewportHeightUnit);
const BRANCHES = [
  {
    id: 'b1',
    name: 'Хичээлийн 1-р байр',
    lat: 47.922033,
    lng: 106.923543,
    branchSchools: ['ХШУС, ГУУС, ГХС'],
  },
  {
    id: 'b2',
    name: 'Хичээлийн 2-р байр',
    lat: 47.922166,
    lng: 106.924734,
    branchSchools: ['БАС, ГУУС, ГХС, ХШУС, ЭХС'],
  },
  {
    id: 'bt',
    name: 'Хичээлийн Т байр',
    lat: 47.921918,
    lng: 106.925586,
    branchSchools: ['БАС, ГУУС, МТС, ХШУС, ЭХС, ҮТС'],
  },
  {
    id: 'b4',
    name: 'Хичээлийн 4-р байр',
    lat: 47.925,
    lng: 106.9225,
    branchSchools: ['ҮТС'],
  },
  {
    id: 'b5',
    name: 'Хичээлийн 5-р байр',
    lat: 47.927368,
    lng: 106.943337,
    branchSchools: ['БУХС'],
  },
  {
    id: 'b6',
    name: 'Хичээлийн 6-р байр',
    lat: 47.920698,
    lng: 106.96593,
    branchSchools: ['МХТС'],
  },
  {
    id: 'b7',
    name: 'Хичээлийн 7-р байр',
    lat: 47.901114,
    lng: 106.894151,
    branchSchools: ['МТС'],
  },
  {
    id: 'b8',
    name: 'Хичээлийн 8-р байр',
    lat: 47.921537,
    lng: 106.925012,
    branchSchools: ['БАС, ГУУС, МТС, ХШУС, ЭХС, ҮТС'],
  },
];

let nearestBoardStops = [];
let nearestAlightStops = [];
let lastRoute = null;

let map;
let routingControl;
let osrmRouter;
let originLatLng = null;
let originMarker = null;
let selectedBranch = null;
let currentMode = 'car';
const statusEl = document.getElementById('status');
const summaryEl = document.getElementById('summary');

let myLocationLatLng = null;
let myLocationMarker = null;

let busInfoEl = null;

let boardMarkers = [];
let alightingMarkers = [];
let walkingLayer = null;
let busUpdateInProgress = false;
let lastWalkingKey = null;

let loadingEl = null;
let loadingTextEl = null;
const loadingKeys = new Set();
const loadingTimers = new Map();

function showLoading(message = 'Ачааллаж байна…', key = 'global') {
  if (!loadingEl) return;
  loadingKeys.add(key);
  if (loadingTextEl) loadingTextEl.textContent = message;
  loadingEl.hidden = false;
  loadingEl.classList.add('show');

  // Auto-fallback: hide this key after 25s to avoid sticking
  if (loadingTimers.has(key)) {
    clearTimeout(loadingTimers.get(key));
  }
  const t = setTimeout(() => {
    hideLoading(key);
  }, 25000);
  loadingTimers.set(key, t);
}

function hideLoading(key = 'global') {
  if (!loadingEl) return;
  loadingKeys.delete(key);
  if (loadingTimers.has(key)) {
    clearTimeout(loadingTimers.get(key));
    loadingTimers.delete(key);
  }
  if (loadingKeys.size === 0) {
    loadingEl.classList.remove('show');
    loadingEl.hidden = true;
  }
}

const DEFAULT_CENTER = L.latLng(47.9185, 106.9176);
const DEFAULT_ZOOM = 11.5;

const OSRM_DEFAULT_BASE = 'https://routing.openstreetmap.de';
function getOsrmUrlsFromQuery() {
  try {
    const p = new URLSearchParams(location.search);
    const single = p.get('osrm');
    const carQ = p.get('osrm_car') || single;
    const footQ = p.get('osrm_foot') || single;
    const normalize = (u, mode) => {
      if (!u) return null;
      if (/routing\.openstreetmap\.de\/?$/.test(u)) {
        return `${u.replace(/\/$/, '')}/routed-${mode}/route/v1`;
      }
      return u;
    };
    const carUrl =
      normalize(carQ, 'car') || normalize(OSRM_DEFAULT_BASE, 'car');
    const footUrl =
      normalize(footQ, 'foot') || normalize(OSRM_DEFAULT_BASE, 'foot');
    return { carUrl, footUrl };
  } catch (_) {
    return {
      carUrl: `${OSRM_DEFAULT_BASE}/routed-car/route/v1`,
      footUrl: `${OSRM_DEFAULT_BASE}/routed-foot/route/v1`,
    };
  }
}
const { carUrl: OSRM_SERVICE_URL_CAR, footUrl: OSRM_SERVICE_URL_FOOT } =
  getOsrmUrlsFromQuery();

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.osm.ch/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://overpass.osm.jp/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

async function overpassFetch(query, timeoutMs = 6000) {
  // 8s → 6s
  const body = 'data=' + encodeURIComponent(query);
  const eps = OVERPASS_ENDPOINTS.slice();
  eps.sort(() => Math.random() - 0.5);

  const candidates = eps.slice(0, Math.min(3, eps.length));
  const controllers = [];

  const makeReq = ep =>
    new Promise(async (resolve, reject) => {
      const ctrl = new AbortController();
      controllers.push(ctrl);
      const timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error('Timeout: ' + ep));
      }, timeoutMs);

      try {
        const res = await fetch(ep, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body,
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        if (!res.ok) {
          return reject(new Error('HTTP ' + res.status + ' @ ' + ep));
        }
        const data = await res.json();
        return resolve({ data, ep });
      } catch (e) {
        clearTimeout(timer);
        return reject(e);
      }
    });

  try {
    const { data } = await Promise.any(candidates.map(makeReq));
    controllers.forEach(c => {
      try {
        c.abort();
      } catch (e) {}
    });
    return data;
  } catch (raceErr) {
    // Fallback бүх endpoint дээр
    let lastErr = raceErr;
    const remaining = eps.slice(candidates.length);
    for (const ep of remaining) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        const res = await fetch(ep, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
          body,
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (!res.ok) throw new Error('HTTP ' + res.status + ' @ ' + ep);
        const data = await res.json();
        return data;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('Overpass unknown error');
  }
}

function init() {
  map = L.map('map', {
    preferCanvas: true,
    zoomControl: true,
    fullscreenControl: true,
    minZoom: 5,
    maxZoom: 18,
  }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  const osm = L.tileLayer(
    'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    {
      maxZoom: 20,
      attribution: '&copy; OpenStreetMap contributors',
    }
  );
  const satellite = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri contributors',
    }
  );

  osm.addTo(map);
  const layersControl = L.control
    .layers(
      {
        OpenStreetMap: osm,
        Satellite: satellite,
      },
      null,
      { collapsed: true }
    )
    .addTo(map);

  map.on('baselayerchange overlayadd overlayremove', () => {
    if (layersControl && typeof layersControl.collapse === 'function') {
      layersControl.collapse();
    } else {
      const container = document.querySelector('.leaflet-control-layers');
      if (container)
        container.classList.remove('leaflet-control-layers-expanded');
    }
  });
  L.control.scale({ imperial: false, maxWidth: 160 }).addTo(map);
  if (L.control && L.control.fullscreen) {
    const has = document.querySelector('.leaflet-control-fullscreen-button');
    if (!has) L.control.fullscreen({ position: 'topright' }).addTo(map);
  }

  const LocateControl = L.Control.extend({
    options: { position: 'bottomright' },
    onAdd: function () {
      const container = L.DomUtil.create(
        'div',
        'leaflet-control locate-control'
      );
      const btn = L.DomUtil.create('button', 'locate-btn', container);
      btn.type = 'button';
      btn.title = 'Миний байршил';
      btn.setAttribute('aria-label', 'Миний байршил');
      btn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        statusEl.textContent = 'Байршлыг тогтоож байна… зөвшөөрөл олгоно уу.';
        if (!navigator.geolocation) {
          statusEl.textContent =
            'Таны төхөөрөмж байршил тогтоохыг дэмжихгүй байна.';
          return;
        }
        navigator.geolocation.getCurrentPosition(
          pos => {
            const { latitude, longitude } = pos.coords;
            const ll = L.latLng(latitude, longitude);
            setMyLocation(ll);
            setOrigin(ll);
            map.setView([latitude, longitude], 14);
            statusEl.textContent = '';
            if (selectedBranch) updateRoute();
          },
          err => {
            console.warn('Geolocation error:', err);
            let msg = 'Байршил авахад алдаа гарлаа. ';
            if (err.code === 1) {
              msg += 'Зөвшөөрөл олгоно уу.';
            } else if (err.code === 2) {
              msg +=
                'Wi-Fi эсвэл GPS идэвхжүүлнэ үү. Эсвэл газрын зураг дээрээс эхлэх цэг сонгоно уу.';
            } else if (err.code === 3) {
              msg += 'Хэт удаан. Дахин оролдоно уу.';
            } else {
              msg += 'Газрын зураг дээрээс эхлэх цэг сонгоно уу.';
            }
            statusEl.textContent = msg;
          },
          { enableHighAccuracy: false, timeout: 15000, maximumAge: 30000 }
        );
      });
      L.DomEvent.disableClickPropagation(container);
      L.DomEvent.disableScrollPropagation(container);
      return container;
    },
  });
  new LocateControl().addTo(map);

  walkingLayer = L.layerGroup().addTo(map);

  osrmRouter = new L.Routing.OSRMv1({
    serviceUrl: OSRM_SERVICE_URL_CAR,
    profile: 'car', // car | foot | bike
    timeout: 15000,
  });

  // Routing Control
  const isMobile = window.innerWidth <= 820;
  routingControl = L.Routing.control({
    waypoints: [],
    router: osrmRouter,
    routeWhileDragging: false,
    autoRoute: true,
    showAlternatives: false, // disable alternatives to avoid extra long routes
    altLineOptions: {
      styles: [{ color: '#3b82f6', opacity: 0.4, weight: 5, dashArray: '6 8' }],
    },
    lineOptions: { styles: [{ color: '#3b82f6', weight: 6 }] },
    addWaypoints: false,
    draggableWaypoints: false,
    collapsible: false,
    show: false,
    collapseBtnHTML: '',
    fitSelectedRoutes: false,
    createMarker: (i, wp) => {
      if (currentMode === 'bus') {
        return null;
      }

      if (i === 0) {
        return L.marker(wp.latLng, {
          icon: L.divIcon({
            className: 'origin-marker',
            html: '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#FFC30B" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.4 7-12A7 7 0 0 0 5 10c0 5.6 7 12 7 12Z"/><circle cx="12" cy="10" r="3" fill="#FFC30B"/></svg>',
            iconSize: [28, 28],
            iconAnchor: [14, 28],
          }),
        });
      }
      return L.marker(wp.latLng, {
        icon: L.divIcon({
          className: 'dest-marker',
          html: '<div style="position:relative;width:32px;height:32px;display:flex;align-items:center;justify-content:center;"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" fill="#FFC30B" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/></svg></div>',
          iconSize: [32, 32],
          iconAnchor: [16, 16],
        }),
      });
    },
  }).addTo(map);

  const busInfoContainer = L.DomUtil.create(
    'div',
    'leaflet-routing-container leaflet-bar leaflet-control bus-info-control'
  );
  busInfoContainer.style.display = 'none';
  busInfoContainer.style.maxWidth = '360px';
  busInfoContainer.style.maxHeight = '60vh';
  busInfoContainer.style.overflowY = 'auto';

  const mapContainer = map.getContainer();
  const topRightCorner = mapContainer.querySelector(
    '.leaflet-top.leaflet-right'
  );
  if (topRightCorner) {
    topRightCorner.appendChild(busInfoContainer);
    busInfoEl = busInfoContainer;
  }

  moveLayersUnderRouting();

  loadingEl = document.getElementById('loadingOverlay');
  loadingTextEl = document.getElementById('loadingText');

  routingControl.on('routingstart', () => {
    // Замчлалын loader-ыг зөвхөн waypoint өөрчлөгдөх үед харуулна
    if (window.__routeLoadingByUser) {
      showLoading('Замчлал тооцоолж байна…', 'route');
      if (summaryEl) summaryEl.hidden = true;
      if (busInfoEl) busInfoEl.style.display = 'none';
      const rc = document.querySelector(
        '.leaflet-routing-container:not(.bus-info-control)'
      );
      if (rc) rc.style.display = 'none';
    }
  });
  routingControl.on('routeselected', () => {
    hideLoading('route');
    if (!busUpdateInProgress) hideLoading('bus');
  });
  routingControl.on('routesfound', e => {
    hideLoading('route');
    if (!busUpdateInProgress) hideLoading('bus');
    const r = e.routes[0];
    lastRoute = r;
    const meters = r.summary.totalDistance;
    const seconds = r.summary.totalTime;
    const km = (meters / 1000).toFixed(1);
    const mode = currentMode;
    const adjustedSeconds = mode === 'bus' ? seconds * 1.4 : seconds;
    const mins = Math.round(adjustedSeconds / 60);
    summaryEl.hidden = false;
    summaryEl.innerHTML = `• Нийт зам: <strong>${km} км</strong><br>
    • Хугацаа: <strong>${mins} мин</strong>${
      mode === 'bus' ? ' (автобус)' : ''
    }`;

    statusEl.textContent = '';

    const routingContainer = document.querySelector(
      '.leaflet-routing-container:not(.bus-info-control)'
    );
    if (routingContainer) {
      routingContainer.classList.add('show-routing');
      // Hide for car/foot modes per requirement
      if (currentMode !== 'bus') routingContainer.style.display = 'none';
    }

    if (currentMode === 'bus') {
    }
  });

  routingControl.on('routingerror', () => {
    hideLoading('route');
    if (!busUpdateInProgress) hideLoading('bus');
    summaryEl.hidden = true;
    statusEl.textContent = 'Өөр горим сонгох эсвэл цэгүүдээ шалгана уу.';
    busInfoEl.style.display = '';
    busInfoEl.textContent = 'Замчлалгүй тул автобусны буудал харуулахгүй.';
    clearBusStopMarkers();
    clearWalkingLayer();
  });

  populateBranches();
  // Эхний салбарыг автоматаар сонгох
  if (BRANCHES.length) {
    selectBranch(BRANCHES[0].id);
    const btnText = document.getElementById('branchSelectText');
    if (btnText) btnText.textContent = BRANCHES[0].name;
  }
  attachUIEvents();

  // Note: Do NOT automatically request location on page load.
  // Location will be requested only when the user clicks "Миний байршил".
}

function populateBranches() {
  const select = document.getElementById('branchSelect');
  const branchList = document.getElementById('branchList');

  BRANCHES.forEach(b => {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.name;
    select.appendChild(opt);

    const item = document.createElement('div');
    item.className = 'branch-item';
    item.dataset.branchId = b.id;

    const schoolsHtml =
      b.branchSchools && b.branchSchools.length
        ? `<ul class="branch-subschools">${b.branchSchools
            .map(s => `<li>${s}</li>`)
            .join('')}</ul>`
        : '';

    item.innerHTML = `
      <div class="branch-item-name">${b.name}</div>
      ${schoolsHtml}
    `;
    item.addEventListener('click', () => {
      selectBranch(b.id);
      closeBranchModal();
    });
    branchList.appendChild(item);

    // Restore original MUST gradient pin icon
    const branchIcon = L.divIcon({
      className: 'custom-branch-marker',
      html: `
        <div style="position: relative;">
          <div style="
            width: 40px;
            height: 40px;
            background: linear-gradient(135deg, #FFC30B 0%, #ff9500 100%);
            border-radius: 50% 50% 50% 0;
            transform: rotate(-45deg);
            border: 3px solid white;
            box-shadow: 0 3px 12px rgba(255, 195, 11, 0.5);
            display: flex;
            align-items: center;
            justify-content: center;
          ">
            <img src="./MUST.png" width="24" height="24" style="transform: rotate(45deg); object-fit: contain;" alt="MUST">
          </div>
        </div>
      `,
      iconSize: [40, 40],
      iconAnchor: [20, 40],
      popupAnchor: [0, -40],
    });

    const m = L.marker([b.lat, b.lng], { icon: branchIcon }).addTo(map);
    const popupSchools =
      b.branchSchools && b.branchSchools.length
        ? `<ul style="margin:4px 0 0;padding-left:18px;">${b.branchSchools
            .map(s => `<li>${s}</li>`)
            .join('')}</ul>`
        : '';
    m.bindPopup(`<strong>${b.name}</strong>${popupSchools}`);
    m.on('click', () => {
      selectBranch(b.id);
    });
  });
}

function attachUIEvents() {
  const branchSelect = document.getElementById('branchSelect');
  const branchSelectBtn = document.getElementById('branchSelectBtn');
  const branchModal = document.getElementById('branchModal');
  const startPointInput = document.getElementById('startPointInput');
  startPointInput.classList.add('coord-pin');

  const modeCarBtn = document.getElementById('modeCarBtn');
  const modeBusBtn = document.getElementById('modeBusBtn');
  const modeFootBtn = document.getElementById('modeFootBtn');

  const modeBtns = [modeCarBtn, modeBusBtn, modeFootBtn];

  branchSelect.addEventListener('change', handleBranchChange);

  branchSelectBtn.addEventListener('click', () => {
    openBranchModal();
  });

  // Modal controls
  const modalOverlay = branchModal.querySelector('.branch-modal-overlay');
  const modalClose = branchModal.querySelector('.branch-modal-close');

  modalOverlay.addEventListener('click', () => {
    closeBranchModal();
  });

  modalClose.addEventListener('click', () => {
    closeBranchModal();
  });

  startPointInput.addEventListener('click', e => {
    e.preventDefault();
    statusEl.textContent = 'Байршлыг тогтоож байна… зөвшөөрөл олгоно уу.';
    if (!navigator.geolocation) {
      statusEl.textContent =
        'Таны төхөөрөмж байршил тогтоохыг дэмжихгүй байна.';
      return;
    }
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude, longitude } = pos.coords;
        const ll = L.latLng(latitude, longitude);
        setMyLocation(ll);
        setOrigin(ll);
        map.setView([latitude, longitude], 14);
        // Removed emoji, show clean coordinates
        startPointInput.value = `${latitude.toFixed(4)}, ${longitude.toFixed(
          4
        )}`;
        statusEl.textContent = '';
        if (selectedBranch) updateRoute();
        updateBusUI();
      },
      err => {
        console.warn('Geolocation error:', err);
        let msg = 'Байршил авахад алдаа: ';
        if (err.code === 1) {
          msg += 'Зөвшөөрөл олгоно уу (Browser settings).';
        } else if (err.code === 2) {
          msg += 'Байршил тогтоох боломжгүй. Wi-Fi эсвэл GPS идэвхжүүлнэ үү.';
        } else if (err.code === 3) {
          msg += 'Хэт удаан. Дахин оролдоно уу.';
        }
        msg += ' Эсвэл газрын зураг дээрээс эхлэх цэг сонгоно уу.';
        statusEl.textContent = msg;
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 30000 }
    );
  });

  map.on('click', e => {
    const t = e.originalEvent && e.originalEvent.target;
    // Marker болон popup дээр дарахад эхлэх цэг тавихгүй
    const isMarker =
      t &&
      typeof t.closest === 'function' &&
      (t.closest('.leaflet-marker-icon') ||
        t.closest('.leaflet-marker-pane') ||
        t.closest('.custom-branch-marker') ||
        t.closest('.custom-origin') ||
        t.closest('.board-marker') ||
        t.closest('.alight-marker') ||
        t.closest('.dest-marker'));
    const isInteractive =
      t && t.classList && t.classList.contains('leaflet-interactive');
    const inRoutingPanel =
      t &&
      typeof t.closest === 'function' &&
      t.closest('.leaflet-routing-container');
    const inBusInfo =
      t && typeof t.closest === 'function' && t.closest('.bus-info-control');
    const inPopup =
      t && typeof t.closest === 'function' && t.closest('.leaflet-popup');
    const inControl =
      t && typeof t.closest === 'function' && t.closest('.leaflet-control');
    if (
      isMarker ||
      isInteractive ||
      inRoutingPanel ||
      inBusInfo ||
      inPopup ||
      inControl
    )
      return;

    setOrigin(e.latlng);
    startPointInput.value = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(
      6
    )}`;
    statusEl.textContent = '';
    if (selectedBranch) {
      window.__routeLoadingByUser = true;
      updateRoute();
      setTimeout(() => {
        window.__routeLoadingByUser = false;
      }, 2000);
    }
    updateBusUI();
  });

  modeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;

      setTransportMode(mode);
    });
  });
}

function setTransportMode(mode) {
  const modeCarBtn = document.getElementById('modeCarBtn');
  const modeBusBtn = document.getElementById('modeBusBtn');
  const modeFootBtn = document.getElementById('modeFootBtn');

  currentMode = mode;
  const nextServiceUrl =
    mode === 'foot' ? OSRM_SERVICE_URL_FOOT : OSRM_SERVICE_URL_CAR;
  if (osrmRouter && osrmRouter.options) {
    osrmRouter.options.serviceUrl = nextServiceUrl;
    osrmRouter.options.profile = mode === 'bus' ? 'car' : mode;
  }

  [modeCarBtn, modeBusBtn, modeFootBtn].forEach(btn => {
    if (!btn) return;
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });

  // Горим тус бүрт шугамын өнгө өөр байхаар тохируулав
  const colorByMode = {
    car: '#3b82f6',
    bus: '#22c55e',
    foot: '#7e22ce', // явган үед тод шар
  };
  const chosen = colorByMode[mode] || '#22c55e';
  if (
    routingControl &&
    routingControl.options &&
    routingControl.options.lineOptions &&
    routingControl.options.lineOptions.styles &&
    routingControl.options.lineOptions.styles[0]
  ) {
    routingControl.options.lineOptions.styles[0].color = chosen;
    routingControl.options.lineOptions.styles[0].opacity = 0.95;
  }

  // Clear any stale loaders when switching modes
  if (mode !== 'bus') hideLoading('bus');
  hideLoading('route');

  if (originLatLng && selectedBranch) updateRoute();
  updateBusUI();
}

function setOrigin(latlng) {
  originLatLng = L.latLng(latlng);

  if (originMarker) {
    try {
      if (map.hasLayer(originMarker)) {
        originMarker.off(); // Event-үүд цэвэрлэх
        map.removeLayer(originMarker);
      }
    } catch (e) {
      console.warn('Origin marker removal error:', e);
    }
    originMarker = null;
  }

  const startPointInput = document.getElementById('startPointInput');
  if (startPointInput) startPointInput.classList.add('origin-set');
}

function setMyLocation(latlng) {
  myLocationLatLng = L.latLng(latlng);
  if (myLocationMarker) {
    myLocationMarker.setLatLng(myLocationLatLng);
  } else {
    myLocationMarker = L.marker(myLocationLatLng, {
      interactive: false,
      icon: L.divIcon({
        className: 'custom-my-location',
        html: '<span style="display:inline-block;width:16px;height:16px;border-radius:999px;background:#3b82f6;border:2px solid white;box-shadow:0 0 0 1px #0003"></span>',
      }),
    }).addTo(map);
  }
}

function handleBranchChange() {
  const val = document.getElementById('branchSelect').value;
  selectedBranch = BRANCHES.find(b => b.id === val) || null;
  if (selectedBranch) {
    const dest = L.latLng(selectedBranch.lat, selectedBranch.lng);
    map.panTo(dest);
    if (originLatLng) updateRoute();
    updateBusUI();
  }
}

function openBranchModal() {
  const modal = document.getElementById('branchModal');
  const btn = document.getElementById('branchSelectBtn');
  modal.hidden = false;
  btn.setAttribute('aria-expanded', 'true');
  document.body.style.overflow = 'hidden';
}

function closeBranchModal() {
  const modal = document.getElementById('branchModal');
  const btn = document.getElementById('branchSelectBtn');
  modal.hidden = true;
  btn.setAttribute('aria-expanded', 'false');
  document.body.style.overflow = '';
}

function selectBranch(branchId) {
  const select = document.getElementById('branchSelect');
  const btn = document.getElementById('branchSelectBtn');
  const btnText = document.getElementById('branchSelectText');

  select.value = branchId;
  selectedBranch = BRANCHES.find(b => b.id === branchId) || null;

  if (selectedBranch) {
    btnText.textContent = selectedBranch.name;
    document.querySelectorAll('.branch-item').forEach(item => {
      item.classList.toggle('selected', item.dataset.branchId === branchId);
    });

    const dest = L.latLng(selectedBranch.lat, selectedBranch.lng);
    map.panTo(dest);
    if (originLatLng) updateRoute();
    updateBusUI();
  }
}

function updateRoute() {
  if (!originLatLng || !selectedBranch) return;
  // Throttle rapid consecutive calls
  const now = Date.now();
  if (window.__lastRouteTs && now - window.__lastRouteTs < 400) return;
  window.__lastRouteTs = now;
  const dest = L.latLng(selectedBranch.lat, selectedBranch.lng);
  if (currentMode === 'bus') {
    if (nearestBoardStops.length && nearestAlightStops.length) {
      const boardStop = nearestBoardStops[0];
      const alightStop = nearestAlightStops[0];
      routingControl.setWaypoints([
        L.latLng(boardStop.lat, boardStop.lng),
        L.latLng(alightStop.lat, alightStop.lng),
      ]);
      routingControl.show();
    } else {
      routingControl.setWaypoints([]);
      // No route to compute right now; ensure loaders don't linger
      hideLoading('route');
      if (!busUpdateInProgress) hideLoading('bus');
    }
    return;
  }
  routingControl.setWaypoints([originLatLng, dest]);
  routingControl.show();
  // Hide routing panel for car & foot modes (compact summary only)
  if (currentMode !== 'bus') {
    const rc = document.querySelector(
      '.leaflet-routing-container:not(.bus-info-control)'
    );
    if (rc) rc.style.display = 'none';
  }
}

function updateBusUI() {
  const isBus = currentMode === 'bus';
  const routingContainer = document.querySelector(
    '.leaflet-routing-container:not(.bus-info-control)'
  );
  if (!busInfoEl) {
    console.warn('busInfoEl is null!');
    return;
  }

  if (!isBus) {
    busInfoEl.style.display = 'none';
    const busInfoContainer = document.querySelector(
      '.leaflet-routing-container.leaflet-bar.leaflet-control.bus-info-control'
    );
    if (busInfoContainer) busInfoContainer.style.display = 'none';
    if (routingContainer) routingContainer.style.display = 'none';
    clearBusStopMarkers();
    clearWalkingLayer();
    lastWalkingKey = null;
    return;
  }

  if (routingContainer) routingContainer.style.display = 'none';
  if (!originLatLng) {
    busInfoEl.style.display = 'none';
    statusEl.textContent =
      'Эхлэх цэгээ сонгоод дараа нь автобус горимыг ашиглана уу.';
    clearBusStopMarkers();
    clearWalkingLayer();
    return;
  }
  if (!selectedBranch) {
    busInfoEl.style.display = 'none';
    statusEl.textContent = 'Салбараа сонгоогүй байна.';
    clearBusStopMarkers();
    clearWalkingLayer();
    return;
  }
  busInfoEl.style.display = 'block';
  const busInfoContainer = document.querySelector(
    '.leaflet-routing-container.leaflet-bar.leaflet-control.bus-info-control'
  );
  if (busInfoContainer) busInfoContainer.style.display = 'block';
  updateBusStopsForRoute(lastRoute).catch(err => {
    console.warn('Bus stops update failed:', err);
    busInfoEl.style.display = 'none';
    if (busInfoContainer) busInfoContainer.style.display = 'none';
    statusEl.textContent = 'Автобусны буудлын мэдээлэл татахад алдаа.';
  });
}

function haversine(a, b) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function _toXY(p, refLat) {
  const R = 6371000;
  const toRad = d => (d * Math.PI) / 180;
  const x = toRad(p.lng) * Math.cos(toRad(refLat)) * R;
  const y = toRad(p.lat) * R;
  return { x, y };
}

function sortAlightStopsByOvershoot(boardStop, alightStops, dest) {
  if (!boardStop || !alightStops || !alightStops.length)
    return alightStops || [];
  const refLat = boardStop.lat;

  const p0 = _toXY({ lat: boardStop.lat, lng: boardStop.lng }, refLat);
  const p1 = _toXY({ lat: dest.lat, lng: dest.lng }, refLat);
  const vx = p1.x - p0.x;
  const vy = p1.y - p0.y;
  const v2 = vx * vx + vy * vy || 1;

  const scored = alightStops.map(s => {
    const ps = _toXY({ lat: s.lat, lng: s.lng }, refLat);
    const wx = ps.x - p0.x;
    const wy = ps.y - p0.y;
    const t = (wx * vx + wy * vy) / v2;
    const overshoot = t > 1.02;
    const walkDist =
      s.distance != null
        ? s.distance
        : haversine({ lat: s.lat, lng: s.lng }, dest);
    const tScore = t <= 1 ? -t : t;
    return { stop: s, overshoot, walkDist, t, tScore };
  });

  scored.sort((a, b) => {
    if (a.overshoot !== b.overshoot) return a.overshoot ? 1 : -1;
    if (Math.abs(a.walkDist - b.walkDist) > 5) return a.walkDist - b.walkDist;
    return a.tScore - b.tScore;
  });

  return scored.map(x => x.stop);
}

async function updateBusRoute() {
  if (
    !originLatLng ||
    !selectedBranch ||
    nearestBoardStops.length === 0 ||
    nearestAlightStops.length === 0
  ) {
    return;
  }

  const boardStop = nearestBoardStops[0];
  const alightStop = nearestAlightStops[0];
  const dest = L.latLng(selectedBranch.lat, selectedBranch.lng);
  routingControl.setWaypoints([
    L.latLng(boardStop.lat, boardStop.lng),
    L.latLng(alightStop.lat, alightStop.lng),
  ]);
  const key = `${boardStop.id}|${alightStop.id}`;
  if (lastWalkingKey !== key) {
    drawWalkingPolylines(boardStop, alightStop, dest);
    lastWalkingKey = key;
  }
}

async function updateBusStopsForRoute(route) {
  if (busUpdateInProgress) return;
  busUpdateInProgress = true;
  if (!busInfoEl) {
    console.warn('busInfoEl is null in updateBusStopsForRoute!');
    busUpdateInProgress = false;
    return;
  }

  busInfoEl.style.display = 'none';
  showLoading('Автобусны буудлын мэдээлэл татаж байна…', 'bus');
  try {
    if (!originLatLng || !selectedBranch) {
      busInfoEl.textContent = 'Эхлэх цэг болон салбараа сонгоно уу.';
      clearBusStopMarkers();
      clearWalkingLayer();
      return;
    }

    const dest = { lat: selectedBranch.lat, lng: selectedBranch.lng };
    const board = await getNearestStopsSmart(originLatLng, 2);
    const alightList = await getNearestStopsSmart(dest, 2);

    nearestBoardStops = board;
    nearestAlightStops = sortAlightStopsByOvershoot(board[0], alightList, dest);

    try {
      const directDist = haversine(
        { lat: originLatLng.lat, lng: originLatLng.lng },
        dest
      );
      const nearestBoardDist =
        board && board.length ? board[0].distance : Infinity;
      if (directDist <= nearestBoardDist || !board.length) {
        statusEl.textContent = '';
        setTransportMode('foot');
        return;
      }
    } catch (e) {}

    await updateBusRoute();
    renderBusInfo();
    renderBusMarkers();
    busInfoEl.style.display = 'block';
  } finally {
    // Ensure both loaders are cleared even if routing events misfire on mobile
    hideLoading('route');
    hideLoading('bus');
    busUpdateInProgress = false;
  }
}

function renderBusInfo() {
  const fmtM = m =>
    m < 1000 ? `${Math.round(m)} м` : `${(m / 1000).toFixed(2)} км`;

  if (nearestBoardStops.length === 0 || nearestAlightStops.length === 0) {
    // Аюулгүй текст оруулах
    busInfoEl.textContent = 'Автобусны буудал олдсонгүй.';
    return;
  }

  const boardStop = nearestBoardStops[0];
  const alightStop = nearestAlightStops[0];

  // DOM элемент шууд үүсгэх (innerHTML биш)
  busInfoEl.innerHTML = ''; // Цэвэрлэх

  const title = document.createElement('strong');
  title.style.color = 'var(--accent)';
  title.style.fontSize = '14px';
  title.textContent = 'Автобусны замчлал:';
  busInfoEl.appendChild(title);
  busInfoEl.appendChild(document.createElement('br'));
  busInfoEl.appendChild(document.createElement('br'));

  // 1. Явган алхах (эхлэх)
  const step1 = document.createElement('div');
  step1.style.cssText =
    'margin-bottom: 10px; padding: 8px; background: rgba(255, 212, 0, 0.12); border-radius: 6px;';
  const step1Title = document.createElement('strong');
  step1Title.style.color = '#7e22ce';
  step1Title.textContent = '1. Явган алхах';
  step1.appendChild(step1Title);
  step1.appendChild(document.createElement('br'));

  const step1Text = document.createTextNode(`Байгаа газраас → `);
  step1.appendChild(step1Text);
  const boardName = document.createElement('strong');
  boardName.textContent = boardStop.name; // Escape хийгдсэн
  step1.appendChild(boardName);
  step1.appendChild(document.createElement('br'));

  const step1Dist = document.createElement('span');
  step1Dist.style.cssText = 'font-size: 12px; color: var(--muted);';
  step1Dist.textContent = fmtM(boardStop.distance);
  step1.appendChild(step1Dist);
  busInfoEl.appendChild(step1);

  // 2. Автобус
  const step2 = document.createElement('div');
  step2.style.cssText =
    'margin-bottom: 10px; padding: 8px; background: rgba(34, 197, 94, 0.12); border-radius: 6px;';
  const step2Title = document.createElement('strong');
  step2Title.style.color = '#22c55e';
  step2Title.textContent = '2. Автобус';
  step2.appendChild(step2Title);
  step2.appendChild(document.createElement('br'));

  const boardName2 = document.createElement('strong');
  boardName2.textContent = boardStop.name;
  step2.appendChild(boardName2);
  step2.appendChild(document.createTextNode(' → '));
  const alightName = document.createElement('strong');
  alightName.textContent = alightStop.name;
  step2.appendChild(alightName);
  busInfoEl.appendChild(step2);

  // 3. Явган алхах (төгсгөл)
  const step3 = document.createElement('div');
  step3.style.cssText =
    'padding: 8px; background: rgba(255, 212, 0, 0.12); border-radius: 6px;';
  const step3Title = document.createElement('strong');
  step3Title.style.color = '#7e22ce';
  step3Title.textContent = '3. Явган алхах';
  step3.appendChild(step3Title);
  step3.appendChild(document.createElement('br'));

  const alightName2 = document.createElement('strong');
  alightName2.textContent = alightStop.name;
  step3.appendChild(alightName2);
  step3.appendChild(document.createTextNode(' → Очих газар'));
  step3.appendChild(document.createElement('br'));

  const step3Dist = document.createElement('span');
  step3Dist.style.cssText = 'font-size: 12px; color: var(--muted);';
  step3Dist.textContent = fmtM(alightStop.distance);
  step3.appendChild(step3Dist);
  busInfoEl.appendChild(step3);

  // Бусад буух буудлууд
  const otherAlights = nearestAlightStops
    .slice(1)
    .map(s => s.name)
    .join(', ');
  if (otherAlights) {
    const otherDiv = document.createElement('div');
    otherDiv.style.cssText =
      'margin-top:8px;font-size:12px;color:var(--muted);';
    otherDiv.textContent = `Бусад буух боломж: ${otherAlights}`;
    busInfoEl.appendChild(otherDiv);
  }
}

function clearBusStopMarkers() {
  boardMarkers.forEach(m => map.removeLayer(m));
  boardMarkers = [];
  alightingMarkers.forEach(m => map.removeLayer(m));
  alightingMarkers = [];
}

function renderBusMarkers() {
  clearBusStopMarkers();
  const createBusIcon = type => {
    const bg = type === 'alight' ? '#dc2626' : '#2563eb';
    const cls = type === 'alight' ? 'alight-marker' : 'board-marker';
    const svgPath =
      'M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z';
    const html = `
      <div class="${cls}" style="display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:999px;background:${bg};border:2px solid #fff;box-shadow:0 1px 3px rgba(0,0,0,0.25)">
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" role="img">
          <path d="${svgPath}" fill="#ffffff"></path>
        </svg>
      </div>`;
    return L.divIcon({
      className: '',
      html,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  };
  nearestBoardStops.forEach((s, idx) => {
    const marker = L.marker([s.lat, s.lng], {
      icon: createBusIcon('board'),
    }).bindPopup(`<strong>${s.name}</strong>`);
    marker.addTo(map);
    boardMarkers.push(marker);
  });

  nearestAlightStops.forEach((s, idx) => {
    const marker = L.marker([s.lat, s.lng], {
      icon: createBusIcon('alight'),
    }).bindPopup(`<strong>${s.name}</strong>`);
    marker.addTo(map);
    alightingMarkers.push(marker);
  });
}

function clearWalkingLayer() {
  if (walkingLayer) {
    try {
      walkingLayer.eachLayer(layer => {
        if (layer.off) layer.off();
      });
      walkingLayer.clearLayers();
    } catch (e) {
      console.warn('Walking layer clear error:', e);
    }
  }
}

function drawWalkingPolylines(boardStop, alightStop, destLatLng) {
  clearWalkingLayer();
  if (!boardStop) return;
  if (
    !boardStop ||
    originLatLng.lat !== boardStop.lat ||
    originLatLng.lng !== boardStop.lng
  ) {
    const originIcon = L.divIcon({
      className: 'origin-marker',
      html: '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#FFC30B" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s7-6.4 7-12A7 7 0 0 0 5 10c0 5.6 7 12 7 12Z"/><circle cx="12" cy="10" r="3" fill="#FFC30B"/></svg>',
      iconSize: [28, 28],
      iconAnchor: [14, 28],
    });
    L.marker(originLatLng, { icon: originIcon }).addTo(walkingLayer);
  }

  // Add destination marker (star) only if it's not overlapping with the last bus stop
  if (
    destLatLng &&
    alightStop &&
    (destLatLng.lat !== alightStop.lat || destLatLng.lng !== alightStop.lng)
  ) {
    const destIcon = L.divIcon({
      className: 'dest-marker',
      html: '<div style="position:relative;width:32px;height:32px;display:flex;align-items:center;justify-content:center;"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" fill="#FFC30B" stroke="#ffffff" stroke-width="1.5" stroke-linejoin="round"/></svg></div>',
      iconSize: [32, 32],
      iconAnchor: [16, 16],
    });
    L.marker(destLatLng, { icon: destIcon }).addTo(walkingLayer);
  }

  const footRouter = new L.Routing.OSRMv1({
    serviceUrl: OSRM_SERVICE_URL_FOOT,
    profile: 'foot',
    timeout: 15000,
  });

  footRouter.route(
    [
      { latLng: originLatLng },
      { latLng: L.latLng(boardStop.lat, boardStop.lng) },
    ],
    (err, routes) => {
      if (!err && routes && routes[0]) {
        const coords = routes[0].coordinates.map(c => [c.lat, c.lng]);
        L.polyline(coords, {
          color: '#7e22ce',
          weight: 6,
          opacity: 0.95,
          dashArray: '6 8',
        }).addTo(walkingLayer);
      }
    }
  );

  if (alightStop && destLatLng) {
    footRouter.route(
      [
        { latLng: L.latLng(alightStop.lat, alightStop.lng) },
        { latLng: destLatLng },
      ],
      (err, routes) => {
        if (!err && routes && routes[0]) {
          const coords = routes[0].coordinates.map(c => [c.lat, c.lng]);
          L.polyline(coords, {
            color: '#9333ea',
            weight: 6,
            opacity: 0.95,
            dashArray: '6 8',
          }).addTo(walkingLayer);
        }
      }
    );
  }
}

async function fetchNearestBusStops(center, count = 2, radius = 1000) {
  const query = `
    [out:json][timeout:15];
    node["highway"="bus_stop"](around:${radius},${center.lat},${center.lng});
    out body;
  `;
  const data = await overpassFetch(query);
  const nodes = (data.elements || []).filter(el => el.type === 'node');
  const mapped = nodes.map(el => ({
    id: 'stop_' + el.id,
    name:
      el.tags && (el.tags.name || el.tags.ref)
        ? el.tags.name || el.tags.ref
        : 'Автобусны буудал',
    lat: el.lat,
    lng: el.lon,
    distance: haversine(
      { lat: center.lat, lng: center.lng },
      { lat: el.lat, lng: el.lon }
    ),
  }));
  mapped.sort((a, b) => a.distance - b.distance);
  return mapped.slice(0, count);
}

async function getNearestStopsSmart(center, count = 2) {
  const cached = await getNearestStopsCached(center, count, 400);
  if (cached && cached.length) return cached;

  const radii = [300, 250, 200];
  for (const r of radii) {
    try {
      const res = await getNearestStopsCached(center, count, r);
      if (res && res.length) return res;
    } catch (_) {}
  }
  try {
    const res = await getNearestStopsCached(center, count, 1000);
    if (res && res.length) return res;
  } catch (_) {}
  return [];
}

const _nearestStopsCache = new Map();
const MAX_CACHE_SIZE = 50;

async function getNearestStopsCached(center, count = 2, radius = 1000) {
  const key = `${center.lat.toFixed(4)},${center.lng.toFixed(
    4
  )}:${count}:${radius}`;

  if (_nearestStopsCache.has(key)) {
    const value = _nearestStopsCache.get(key);
    _nearestStopsCache.delete(key);
    _nearestStopsCache.set(key, value);
    return value;
  }

  const res = await fetchNearestBusStops(center, count, radius);

  if (_nearestStopsCache.size >= MAX_CACHE_SIZE) {
    const firstKey = _nearestStopsCache.keys().next().value;
    _nearestStopsCache.delete(firstKey);
  }

  _nearestStopsCache.set(key, res);
  return res;
}

window.addEventListener('DOMContentLoaded', init);

function moveLayersUnderRouting() {
  if (!map) return;
  const container = map.getContainer();
  const corner = container.querySelector('.leaflet-top.leaflet-right');
  if (!corner) return;
  const routing = corner.querySelector(
    '.leaflet-routing-container:not(.bus-info-control)'
  );
  const layersCtrl = corner.querySelector('.leaflet-control-layers');
  if (routing && layersCtrl && layersCtrl !== routing.nextSibling) {
    corner.insertBefore(layersCtrl, routing.nextSibling);
  }
}
