const ROUTE = [
  [100.5018,13.7563],[99.7937,11.8037],[99.2470,10.2100],
  [98.6040,9.9658],[98.5290,8.4500],[98.3923,7.8804],
  [98.9063,8.0863],[99.6114,7.5594],[99.7937,11.8037],
  [100.5018,13.7563]
];
const ENDPOINTS = [
  "https://ovp.dresel.systems/api-as/interpreter",
  "https://maps.vk.com/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter"
];
let cached = null;
let cachedAt = 0;
const CACHE_MS = 10 * 60 * 1000;

function buildQuery(current) {
  const selectors = [];
  for (const [lon, lat] of ROUTE) {
    selectors.push(`nwr["amenity"="charging_station"](around:28000,${lat},${lon});`);
    selectors.push(`nwr["man_made"="charge_point"](around:28000,${lat},${lon});`);
  }
  if (current) selectors.push(`nwr[\"amenity\"=\"charging_station\"](around:40000,${current.lat},${current.lon});`);
  // Query route waypoints plus the latest GPS position, not a Thailand-wide rectangle.
  return `[out:json][timeout:20];(${selectors.join("")});out center tags;`;
}
async function queryEndpoint(url, query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12500);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "Accept": "application/json",
        "User-Agent": "SOUTHBOUND27/1.0 (Thailand EV trip planner)",
        "Referer": "https://southbound27.vercel.app/"
      },
      body: new URLSearchParams({ data: query }).toString(),
      signal: controller.signal
    });
    if (!response.ok) {
      const retryAfter = response.headers.get("retry-after");
      throw new Error(`HTTP ${response.status}${retryAfter ? " · retry after "+retryAfter+"s" : ""}`);
    }
    const data = await response.json();
    if (!Array.isArray(data.elements)) throw new Error("Invalid Overpass response");
    return { elements: data.elements, osmBase: data.osm3s?.timestamp_osm_base || null, endpoint: url };
  } finally { clearTimeout(timer); }
}
module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=600");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const lat=Number(req.query?.lat),lon=Number(req.query?.lon);
  const hasCurrent=Number.isFinite(lat)&&lat>=-90&&lat<=90&&Number.isFinite(lon)&&lon>=-180&&lon<=180;
  const current=hasCurrent?{lat,lon}:null;
  const cacheKey=current?`${lat.toFixed(2)},${lon.toFixed(2)}`:"route";
  if (cached && cached.key===cacheKey && Date.now() - cachedAt < CACHE_MS) {
    return res.status(200).json({ ...cached.payload, cached: true });
  }
  const query = buildQuery(current);
  const errors = [];
  let successful = null;
  // Query providers one at a time. Parallel requests caused shared-IP 429 throttling.
  for (const endpoint of ENDPOINTS) {
    try {
      successful = await queryEndpoint(endpoint, query);
      if (successful.elements.length) break;
      // Empty is a valid response, but try the next independent provider before deciding.
    } catch (error) {
      errors.push(`${endpoint}: ${String(error?.message || error)}`);
    }
  }
  if (!successful) {
    // Upstream map services are optional. Return a structured unavailable state
    // so the trip planner can keep working without surfacing a server error.
    return res.status(200).json({
      ok: true,
      unavailable: true,
      count: 0,
      elements: [],
      sources: [],
      empty: true,
      fetchedAt: new Date().toISOString()
    });
  }
  const merged = new Map();
  for (const el of successful.elements) merged.set(`${el.type}-${el.id}`, el);
  const payload = {
    ok: true,
    count: merged.size,
    elements: Array.from(merged.values()),
    sources: [successful.endpoint],
    osmBase: successful.osmBase,
    cached: false,
    fetchedAt: new Date().toISOString(),
    empty: merged.size === 0
  };
  cached = {key:cacheKey,payload};
  cachedAt = Date.now();
  return res.status(200).json(payload);
};
