export async function onRequestGet({ request, env }) {
  const json = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "no-store" }
    });

  const url = new URL(request.url);
  const address = url.searchParams.get("address")?.trim();

  if (!address || address.length > 300) {
    return json({ error: "Invalid address" }, 400);
  }

  if (!env.ORS_API_KEY) {
    return json({ error: "ORS API key missing" }, 500);
  }

  // Temporary test endpoint: only allow a sample address.
  if (address !== "100 Market St, Newark, NJ 07102") {
    return json({ error: "Test address only" }, 403);
  }

  try {
    const api = new URL(
      "https://api.heigit.org/pelias/v1/search"
    );

    api.searchParams.set("text", address);
    api.searchParams.set("boundary.country", "USA");
    api.searchParams.set("size", "3");

    const response = await fetch(api, {
      headers: {
        Authorization: env.ORS_API_KEY
      }
    });

    if (!response.ok) {
      return json({
        error: "Geocoding request failed",
        status: response.status
      }, 502);
    }

    const data = await response.json();

    if (!data.features?.length) {
      return json({ error: "Address not found" }, 404);
    }

    const results = data.features.map(feature => ({
      address: feature.properties.label,
      longitude: feature.geometry.coordinates[0],
      latitude: feature.geometry.coordinates[1],
      confidence: feature.properties.confidence
    }));

    return json({ success: true, results });

  } catch {
    return json({ error: "Geocoding unavailable" }, 500);
  }
}
