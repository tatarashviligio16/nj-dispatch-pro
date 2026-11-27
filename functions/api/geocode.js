export async function onRequestGet({ request, env }) {
  const json = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "no-store" }
    });

  const SUPABASE_URL =
    "https://svrlzdfzrymtnsgkldod.supabase.co";

  const SUPABASE_KEY =
    "sb_publishable_cYo-qNLSrduSYsHrXNGKew_LtEf9N5S";

  const authorization = request.headers.get("Authorization");

  if (!authorization?.startsWith("Bearer ")) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const auth = await fetch(
      `${SUPABASE_URL}/auth/v1/user`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: authorization
        }
      }
    );

    if (!auth.ok) {
      return json({ error: "Invalid session" }, 401);
    }

    const user = await auth.json();

    if (!user.id) {
      return json({ error: "Unauthorized" }, 401);
    }

    const url = new URL(request.url);
    const address = url.searchParams.get("address")?.trim();

    if (!address || address.length > 300) {
      return json({ error: "Invalid address" }, 400);
    }

    if (!env.ORS_API_KEY) {
      return json({ error: "ORS API key missing" }, 500);
    }

    const houseNumber =
      address.match(/^\s*(\d+[a-zA-Z]?(?:-\d+)?)/)?.[1] || "";

    const zipCode =
      address.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1] || "";

    const state =
      address.match(/\b(NJ|NY|PA|CT|DE)\b/i)?.[1]?.toUpperCase() || "";

    const normalize = value =>
      String(value || "")
        .toLowerCase()
        .replace(/\b(street|avenue|road|drive|boulevard|court)\b/g,
          word => ({
            street: "st",
            avenue: "ave",
            road: "rd",
            drive: "dr",
            boulevard: "blvd",
            court: "ct"
          })[word])
        .replace(/[^a-z0-9]/g, "");

    const streetInput = address
      .split(",")[0]
      .replace(/^\s*\d+[a-zA-Z]?(?:-\d+)?\s*/, "");

    async function search(layers) {
      const api = new URL(
        "https://api.heigit.org/pelias/v1/search"
      );

      api.searchParams.set("text", address);
      api.searchParams.set("boundary.country", "USA");
      api.searchParams.set("size", "10");

      if (layers) {
        api.searchParams.set("layers", layers);
      }

      const response = await fetch(api, {
        headers: {
          Authorization: env.ORS_API_KEY
        }
      });

      if (!response.ok) {
        return {
          error: response.status,
          features: []
        };
      }

      const data = await response.json();

      return {
        features: data.features || []
      };
    }

    const primary = await search("address");

    let features = primary.features;

    const exactCandidate = features.some(feature => {
      const p = feature.properties || {};

      return houseNumber &&
        String(p.housenumber || "").toLowerCase() ===
          houseNumber.toLowerCase() &&
        normalize(p.street) === normalize(streetInput) &&
        (!zipCode || p.postalcode === zipCode) &&
        (!state || p.region_a === state);
    });

    if (!exactCandidate) {
      const fallback = await search("");

      if (fallback.error && !features.length) {
        return json({
          error: "Geocoding request failed",
          status: fallback.error
        }, 502);
      }

      features = [...features, ...fallback.features];
    }

    const seen = new Set();

    const results = features
      .filter(feature => {
        const p = feature.properties || {};
        const coordinates = feature.geometry?.coordinates;

        if (
          !Array.isArray(coordinates) ||
          coordinates.length !== 2 ||
          !coordinates.every(Number.isFinite)
        ) {
          return false;
        }

        if (state && p.region_a && p.region_a !== state) {
          return false;
        }

        const key = p.label + "|" + coordinates.join(",");

        if (seen.has(key)) return false;

        seen.add(key);
        return true;
      })
      .map(feature => {
        const p = feature.properties || {};

        const houseMatch = Boolean(
          houseNumber &&
          String(p.housenumber || "").toLowerCase() ===
            houseNumber.toLowerCase()
        );

        const streetMatch = Boolean(
          p.street &&
          normalize(p.street) === normalize(streetInput)
        );

        const zipMatch = Boolean(
          zipCode && p.postalcode === zipCode
        );

        const stateMatch = Boolean(
          state && p.region_a === state
        );

        const exact =
          p.layer === "address" &&
          houseMatch &&
          streetMatch &&
          (!zipCode || zipMatch) &&
          (!state || stateMatch);

        const confidence = Number(p.confidence || 0);

        const score =
          (exact ? 100 : 0) +
          (houseMatch ? 40 : 0) +
          (streetMatch ? 25 : 0) +
          (zipMatch ? 20 : 0) +
          (stateMatch ? 10 : 0) +
          confidence * 10;

        return {
          address: p.label,
          longitude: feature.geometry.coordinates[0],
          latitude: feature.geometry.coordinates[1],
          confidence,
          accuracy: exact ? "EXACT" : "APPROXIMATE",
          house_number: p.housenumber || null,
          street: p.street || null,
          city: p.locality || null,
          state: p.region_a || null,
          zip_code: p.postalcode || null,
          layer: p.layer || null,
          requires_confirmation: !exact,
          score
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    if (!results.length) {
      return json({ error: "Address not found" }, 404);
    }

    return json({
      success: true,
      input_address: address,
      exact_match: results[0].accuracy === "EXACT",
      warning: results[0].accuracy !== "EXACT"
        ? "Exact building address could not be verified"
        : null,
      results
    });

  } catch {
    return json({ error: "Geocoding unavailable" }, 500);
  }
}
