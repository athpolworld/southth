const ROUTE = [
  [100.5018,13.7563],[99.7937,11.8037],[99.2470,10.2100],
  [98.6040,9.9658],[98.5290,8.4500],[98.3923,7.8804],
  [98.9063,8.0863],[99.6114,7.5594],[99.7937,11.8037],
  [100.5018,13.7563]
];
const ENDPOINTS = [
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter"
];
let cached = null;
let cachedAt = 0;
const CACHE_MS = 10 * 60 * 1000;

function buildQuery() {
  const boxes = [];
  for (let i = 0; i < ROUTE.length - 1; i++) {
    const a = ROUTE[i], b = ROUTE[i + 1];
    const south = Math.max(-90, Math.min(a[1], b[1]) - 0.22);
    const north = Math.min(90, Math.max(a[1], b[1]) + 0.22);
    const west = Math.max(-180, Math.min(a[0], b[0]) - 0.22);
    const east = Math.min(180, Math.max(a[0], b[0]) + 0.22);
    boxes.push(`nwr["amenity"="charging_station"](${south.toFixed(4)},${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)});`);
    boxes.push(`nwr["man_made"="charge_point"](${south.toFixed(4)},${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)});`);
  }
  return `[out:json][timeout:25];(${boxes.join("")});out center tags;`;
}

async function queryEndpoint(url, query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18000);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "Accept": "application/json" },
      body: new URLSearchParams({ data: query }).toString(),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error("Invalid Overpass response");
    return { elements: data.elements, osmBase: data.osm3s?.timestamp_osm_base || null, endpoint: url };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  if (cached && Date.now() - cachedAt < CACHE_MS) {
    return res.status(200).json({ ...cached, cached: true });
  }
  const query = buildQuery();
  const attempts = await Promise.allSettled(ENDPOINTS.map(url => queryEndpoint(url, query)));
  const successful = attempts
    .filter(x => x.status === "fulfilled")
    .map(x => x.value)
    .sort((a, b) => b.elements.length - a.elements.length);
  if (!successful.length) {
    const errors = attempts.map((x, i) => x.status === "rejected" ? `${ENDPOINTS[i]}: ${String(x.reason?.message || x.reason)}` : null).filter(Boolean);
    return res.status(502).json({ ok: false, error: "All map data providers failed", details: errors });
  }
  const merged = new Map();
  for (const result of successful) {
    for (const el of result.elements) merged.set(`${el.type}-${el.id}`, el);
  }
  const payload = {
    ok: true,
    count: merged.size,
    elements: Array.from(merged.values()),
    sources: successful.map(x => x.endpoint),
    osmBase: successful.find(x => x.osmBase)?.osmBase || null,
    cached: false,
    fetchedAt: new Date().toISOString()
  };
  cached = payload;
  cachedAt = Date.now();
  return res.status(200).json(payload);
};
