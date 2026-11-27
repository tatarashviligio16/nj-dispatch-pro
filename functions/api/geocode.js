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

  const authorization =
    request.headers.get("Authorization");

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

    const address =
      url.searchParams.get("address")?.trim();

    if (!address || address.length > 300) {
      return json({ error: "Invalid address" }, 400);
    }

    if (!env.ORS_API_KEY) {
      return json({ error: "ORS API key missing" }, 500);
    }

    const cleanAddress = address
      .replace(/\s+/g, " ")
      .replace(/\s*,\s*/g, ", ")
      .trim();

    const houseNumber =
      cleanAddress.match(
        /^(\d+[a-zA-Z]?(?:-\d+)?)\s+/
      )?.[1] || "";

    const zipCode =
      cleanAddress.match(
        /\b(\d{5})(?:-\d{4})?\s*$/
      )?.[1] || "";

    const state =
      cleanAddress.match(
        /\b(NJ|NY|PA|CT|DE)\b(?=\s*(?:\d{5}(?:-\d{4})?)?\s*$)/i
      )?.[1]?.toUpperCase() || "";

    const parts = cleanAddress
      .split(",")
      .map(x => x.trim())
      .filter(Boolean);

    const streetInput = parts[0]
      .replace(
        /^\d+[a-zA-Z]?(?:-\d+)?\s+/,
        ""
      )
      .replace(
        /\s+(?:apt|suite|unit|#)\s*[\w-]+$/i,
        ""
      );

    const cityInput = parts.length >= 3
      ? parts[parts.length - 2]
      : parts.length === 2
        ? parts[1]
          .replace(
            /\b(NJ|NY|PA|CT|DE)\b.*$/i,
            ""
          )
          .trim()
        : "";

    const normalize = value =>
      String(value || "")
        .toLowerCase()
        .replace(
          /\b(street|avenue|road|drive|boulevard|court|place|lane|terrace|parkway|highway|north|south|east|west)\b/g,
          word => ({
            street: "st",
            avenue: "ave",
            road: "rd",
            drive: "dr",
            boulevard: "blvd",
            court: "ct",
            place: "pl",
            lane: "ln",
            terrace: "ter",
            parkway: "pkwy",
            highway: "hwy",
            north: "n",
            south: "s",
            east: "e",
            west: "w"
          })[word]
        )
        .replace(/[^a-z0-9]/g, "");

    async function search(text, layers = "") {
      const api = new URL(
        "https://api.heigit.org/pelias/v1/search"
      );

      api.searchParams.set("text", text);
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
        features: Array.isArray(data.features)
          ? data.features
          : []
      };
    }

    function evaluate(feature) {
      const p = feature.properties || {};
      const coordinates =
        feature.geometry?.coordinates;

      if (
        !Array.isArray(coordinates) ||
        coordinates.length !== 2 ||
        !coordinates.every(Number.isFinite) ||
        Math.abs(coordinates[0]) > 180 ||
        Math.abs(coordinates[1]) > 90 ||
        !p.label
      ) {
        return null;
      }

      const resultState =
        String(p.region_a || "").toUpperCase();

      if (
        state &&
        resultState &&
        resultState !== state
      ) {
        return null;
      }

      const houseMatch = Boolean(
        houseNumber &&
        String(p.housenumber || "").toLowerCase() ===
          houseNumber.toLowerCase()
      );

      const streetMatch = Boolean(
        streetInput &&
        p.street &&
        normalize(p.street) ===
          normalize(streetInput)
      );

      const cityMatch = Boolean(
        cityInput &&
        [p.locality, p.localadmin, p.borough]
          .filter(Boolean)
          .some(city =>
            normalize(city) === normalize(cityInput)
          )
      );

      const zipMatch = Boolean(
        zipCode &&
        String(p.postalcode || "").slice(0, 5) === zipCode
      );

      const stateMatch = Boolean(
        state && resultState === state
      );

      const exact = Boolean(
        p.layer === "address" &&
        houseMatch &&
        streetMatch &&
        cityMatch &&
        stateMatch &&
        (!zipCode || zipMatch) &&
        p.match_type !== "fallback"
      );

      const confidenceValue =
        Number(p.confidence || 0);

      const confidence =
        Number.isFinite(confidenceValue)
          ? confidenceValue
          : 0;

      const score =
        (exact ? 1000 : 0) +
        (houseMatch ? 100 : 0) +
        (streetMatch ? 60 : 0) +
        (cityMatch ? 40 : 0) +
        (zipMatch ? 30 : 0) +
        (stateMatch ? 20 : 0) +
        confidence * 10;

      return {
        address: p.label,
        longitude: coordinates[0],
        latitude: coordinates[1],
        confidence,
        accuracy: exact
          ? "EXACT"
          : "APPROXIMATE",
        house_number: p.housenumber || null,
        street: p.street || null,
        city: p.locality || p.localadmin || null,
        state: resultState || null,
        zip_code: p.postalcode || null,
        layer: p.layer || null,
        requires_confirmation: !exact,
        score,
        verification: {
          house_match: houseMatch,
          street_match: streetMatch,
          city_match: cityMatch,
          zip_match: zipMatch,
          state_match: stateMatch
        }
      };
    }

    const primary = await search(
      cleanAddress,
      "address"
    );

    let features = [...primary.features];

    const hasExact = () =>
      features.some(feature =>
        evaluate(feature)?.accuracy === "EXACT"
      );

    if (!hasExact() && houseNumber && cityInput && state) {
      const alternateAddress = [
        houseNumber + " " + streetInput,
        cityInput,
        state
      ].join(", ");

      const alternate = await search(
        alternateAddress,
        "address"
      );

      features.push(...alternate.features);
    }

    if (!hasExact()) {
      const fallback = await search(cleanAddress);

      if (fallback.error && !features.length) {
        return json({
          error: "Geocoding request failed",
          status: fallback.error
        }, 502);
      }

      features.push(...fallback.features);
    }

    const seen = new Set();

    const results = features
      .map(evaluate)
      .filter(Boolean)
      .sort((a, b) => b.score - a.score)
      .filter(result => {
        const key = [
          normalize(result.address),
          result.longitude.toFixed(5),
          result.latitude.toFixed(5)
        ].join("|");

        if (seen.has(key)) {
          return false;
        }

        seen.add(key);
        return true;
      })
      .slice(0, 5);

    if (!results.length) {
      return json({
        error: "Address not found"
      }, 404);
    }

    const exactResults = results.filter(
      result => result.accuracy === "EXACT"
    );

    const uniqueExact = exactResults.length === 1;

    const best = uniqueExact
      ? exactResults[0]
      : null;

    return json({
      success: true,
      input_address: address,
      exact_match: uniqueExact,
      automatic_match: uniqueExact,
      best_result: best,
      verification_status: uniqueExact
        ? "VERIFIED"
        : exactResults.length > 1
          ? "AMBIGUOUS"
          : "UNVERIFIED",
      warning: uniqueExact
        ? null
        : exactResults.length > 1
          ? "Multiple matching addresses found"
          : "Exact building address could not be verified",
      results
    });

  } catch {
    return json({
      error: "Geocoding unavailable"
    }, 500);
  }
}
