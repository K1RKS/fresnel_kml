"use strict";

const API = "api/fresnel.cgi";
const FEET = 0.3048;
const PIN_COLORS = ["#d6336c", "#1971c2", "#2f9e44", "#f08c00", "#7048e8", "#0c8599", "#e8590c", "#5c940d"];
const DEFAULT_CENTER = [45.31005, -122.88422];
const DEFAULT_ZOOM = 12;

const $ = (sel, root = document) => root.querySelector(sel);

let map = null;
let nextPinId = 1;
const pins = new Map(); // id -> { id, name, color, lat, lon, marker, row, abort }

function fmtCoord(n) {
  return Number(n).toFixed(7);
}

function fmtBoth(m) {
  if (m == null || Number.isNaN(m)) return "—";
  const ft = m / FEET;
  return `${ft.toFixed(1)} ft (${m.toFixed(2)} m)`;
}

async function loadMapConfig() {
  try {
    const resp = await fetch(`${API}?map`);
    if (resp.ok) return await resp.json();
  } catch (err) {
    /* fall through to OSM default */
  }
  return null;
}

function initMap(mapConfig) {
  map = L.map("map", { scrollWheelZoom: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  const bases = {};
  for (const s of (mapConfig && mapConfig.tile_servers) || []) {
    const opts = { maxZoom: s.max_zoom || 19, attribution: s.attribution || "" };
    if (s.subdomains) opts.subdomains = s.subdomains;
    if (s.max_native_zoom) opts.maxNativeZoom = s.max_native_zoom;
    bases[s.name] = L.tileLayer(s.url, opts);
  }
  if (!Object.keys(bases).length) {
    bases.OpenStreetMap = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    });
  }
  const first = bases[mapConfig && mapConfig.default] || Object.values(bases)[0];
  first.addTo(map);
  if (Object.keys(bases).length > 1) {
    L.control.layers(bases, null, { collapsed: true }).addTo(map);
  }
  L.control.scale({ metric: true, imperial: true }).addTo(map);

  const cursorEl = $("#cursor-gps");
  map.on("mousemove", (ev) => {
    cursorEl.textContent = `Cursor: ${fmtCoord(ev.latlng.lat)}, ${fmtCoord(ev.latlng.lng)}`;
  });
  map.on("mouseout", () => {
    cursorEl.textContent = "Cursor: —";
  });
  map.on("click", (ev) => placePin(ev.latlng.lat, ev.latlng.lng));
}

function pinIcon(name, color) {
  return L.divIcon({
    className: "pin-marker",
    html: `<span style="background:${color}">${name}</span>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function placePin(lat, lon, { pan = false } = {}) {
  const id = nextPinId++;
  const name = `P${id}`;
  const color = PIN_COLORS[(id - 1) % PIN_COLORS.length];
  const marker = L.marker([lat, lon], { icon: pinIcon(name, color), title: name }).addTo(map);
  const row = document.createElement("li");
  row.className = "pin-row";
  row.dataset.pinId = String(id);
  row.innerHTML = `
    <div class="pin-label"><span class="pin-swatch" style="background:${color}"></span>${name}</div>
    <div class="pin-body">
      <div class="pin-coords">${fmtCoord(lat)}, ${fmtCoord(lon)}</div>
      <div class="pin-stats">Looking up elevation and lidar…</div>
    </div>
    <button type="button" class="pin-delete" title="Remove ${name}" aria-label="Remove ${name}">×</button>`;
  $("#pin-list").appendChild(row);
  row.querySelector(".pin-delete").addEventListener("click", () => removePin(id));

  const pin = { id, name, color, lat, lon, marker, row, abort: null };
  pins.set(id, pin);
  if (pan) map.panTo([lat, lon]);
  fetchPinData(pin);
}

function parseCoord(text, axis) {
  const n = Number(String(text).trim());
  if (!Number.isFinite(n)) return null;
  if (axis === "lat" && (n < -90 || n > 90)) return null;
  if (axis === "lon" && (n < -180 || n > 180)) return null;
  return n;
}

function setupAddPinForm() {
  const form = $("#add-pin-form");
  const err = $("#add-pin-error");
  const latInput = form.elements.lat;
  const lonInput = form.elements.lon;

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    err.hidden = true;
    err.textContent = "";
    latInput.classList.remove("invalid");
    lonInput.classList.remove("invalid");

    const lat = parseCoord(latInput.value, "lat");
    const lon = parseCoord(lonInput.value, "lon");
    if (lat == null) latInput.classList.add("invalid");
    if (lon == null) lonInput.classList.add("invalid");
    if (lat == null || lon == null) {
      err.textContent = "Enter valid latitude (−90…90) and longitude (−180…180).";
      err.hidden = false;
      return;
    }
    placePin(lat, lon, { pan: true });
    form.reset();
    latInput.focus();
  });
}

function removePin(id) {
  const pin = pins.get(id);
  if (!pin) return;
  if (pin.abort) pin.abort.abort();
  map.removeLayer(pin.marker);
  pin.row.remove();
  pins.delete(id);
}

async function fetchPinData(pin) {
  const stats = pin.row.querySelector(".pin-stats");
  const ctrl = new AbortController();
  pin.abort = ctrl;
  try {
    const q = new URLSearchParams({ lidar: "", lat: String(pin.lat), lon: String(pin.lon) });
    const resp = await fetch(`${API}?${q}`, { signal: ctrl.signal });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      stats.innerHTML = `<span class="err">${data.error || `Lookup failed (${resp.status})`}</span>`;
      return;
    }
    const lines = [
      `Elevation: ${fmtBoth(data.ground_m)}` +
        (data.ground_source ? ` · ${data.ground_source}` : "") +
        (data.assumed_zero ? " (assumed 0)" : ""),
    ];
    if (data.surface_m != null && data.height_m != null) {
      let lidar = `Lidar height AGL: ${fmtBoth(data.height_m)}`;
      lidar += ` · surface ASL ${fmtBoth(data.surface_m)}`;
      if (data.surface_source) lidar += ` · ${data.surface_source}`;
      if (data.dataset && data.dataset.name) {
        const y = data.dataset.year ? ` (${data.dataset.year})` : "";
        lidar += ` · ${data.dataset.name}${y}`;
      }
      lines.push(lidar);
    } else {
      lines.push("Lidar height AGL: no lidar coverage");
    }
    stats.innerHTML = lines.map((t) => `<div>${t}</div>`).join("");
  } catch (err) {
    if (err.name === "AbortError") return;
    stats.innerHTML = `<span class="err">Lookup failed: ${err.message || err}</span>`;
  } finally {
    if (pin.abort === ctrl) pin.abort = null;
  }
}

(async function main() {
  const mapConfig = await loadMapConfig();
  initMap(mapConfig);
  setupAddPinForm();
})();
