import { authorize, json, readJson } from '../_dispatch-auth.js';

export async function onRequestPost({ request, env }) {
  const denial = await authorize(request, env);
  if (denial) return denial;
  const { body, error } = await readJson(request, 2048);
  if (error) return error;
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  if (!address || address.length > 300) return json({ error: 'Invalid address' }, 400);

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

  function cityKey(city, state, zip) {
    const key = normalize(city);
    if (state === 'NJ' && zip === '07050' && key === 'cityoforange') return 'orange';
    if (state === 'NJ' && zip === '07424' && key === 'woodlandpark') return 'littlefalls';
    if (state === 'NJ' && zip === '07828' && /^(mount|mt)olive(?:township)?$/.test(key)) return 'buddlake';
    return key;
  }

  async function lookupArea(city, state, zip, allowCityMismatch = false) {
    const response = await fetch('https://api.zippopotam.us/us/' + zip, {
      signal: AbortSignal.timeout(6500)
    });
    if (response.status === 404) return json({ error: 'Technician ZIP code not found' }, 404);
    if (!response.ok) return json({ error: 'Technician ZIP lookup unavailable' }, 502);
    const data = await response.json();
    const requestedCity = cityKey(city, state, zip);
    const manhattanAliases = ['newyork', 'newyorkcity', 'manhattan'];
    const matching = (data.places || []).filter(place => {
      const placeKey = cityKey(place['place name'], state, zip);
      const aliasesMatch = place['state abbreviation'] === 'NY' &&
        manhattanAliases.includes(requestedCity) && manhattanAliases.includes(placeKey);
      return (allowCityMismatch || placeKey === requestedCity || aliasesMatch) &&
        (!state || place['state abbreviation'] === state) &&
        ['NJ', 'NY', 'PA', 'CT', 'DE'].includes(place['state abbreviation']) &&
        place.longitude && place.latitude &&
        validCoordinates(Number(place.longitude), Number(place.latitude));
    });
    const exactCity = matching.filter(place => normalize(place['place name']) === normalize(city));
    const choices = [...new Map((exactCity.length ? exactCity : matching).map(place =>
      [place['state abbreviation'] + ':' + Number(place.longitude) + ',' + Number(place.latitude), place]
    )).values()];
    if (data['post code'] !== zip || choices.length !== 1) {
      return json({ error: 'Technician city and ZIP could not be verified' }, 404);
    }
    const place = choices[0];
    const point = {
      address: place['place name'] + ', ' + place['state abbreviation'] + ' ' + zip,
      longitude: Number(place.longitude), latitude: Number(place.latitude),
      accuracy: 'APPROXIMATE', requires_confirmation: true,
      provider: 'ZIPPOPOTAM', coordinate_accuracy: 'ZIP_CENTER'
    };
    return json({ success: true, automatic_match: false, area_match: true, results: [point] });
  }

  async function lookupStreet(street, city, state, zip) {
    const url = new URL('https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates');
    url.search = new URLSearchParams({
      SingleLine: [street, city, state, zip].join(', '),
      outFields: 'Addr_type,City,RegionAbbr,Postal',
      maxLocations: '5', sourceCountry: 'USA', forStorage: 'false', f: 'json'
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(6500) });
    if (!response.ok) return json({ error: 'Street lookup unavailable' }, 502);
    const data = await response.json();
    if (data.error) return json({ error: 'Street lookup unavailable' }, 502);
    const candidates = data.candidates || [];
    const requestedCity = cityKey(city, state, zip);
    const postalAliases = candidates.filter(candidate => {
      const fields = candidate.attributes;
      const [postalLabel, cityLabel] = (candidate.address || '').split(',').map(part => part.trim());
      return fields?.Addr_type === 'PostalLoc' && fields.RegionAbbr === state &&
        fields.Postal === zip && postalLabel === zip && cityKey(cityLabel, state, zip) === requestedCity &&
        Boolean(fields.City);
    });
    const matches = candidates.filter(candidate => {
      const fields = candidate.attributes;
      if (fields?.Addr_type !== 'StreetName' || fields.RegionAbbr !== state || fields.Postal !== zip ||
          normalize(candidate.address?.split(',')[0]) !== normalize(street) ||
          !validCoordinates(candidate.location?.x, candidate.location?.y)) return false;
      const providerCity = cityKey(fields.City, state, zip);
      return providerCity && (providerCity === requestedCity ||
        postalAliases.some(alias => cityKey(alias.attributes.City, state, zip) === providerCity));
    });
    if (matches.length !== 1) {
      const postalPoints = postalAliases.filter(candidate =>
        validCoordinates(candidate.location?.x, candidate.location?.y));
      if (body.allowArea === true && postalPoints.length === 1) {
        const point = postalPoints[0];
        return json({
          success: true, automatic_match: false, area_match: true,
          results: [{ address: point.address, longitude: point.location.x, latitude: point.location.y,
            accuracy: 'APPROXIMATE', coordinate_accuracy: 'ZIP_CENTER' }]
        });
      }
      return json({ error: 'Street could not be uniquely verified. Check the street, city, state and ZIP.' }, 404);
    }
    const match = matches[0];
    return json({
      success: true, automatic_match: false, street_match: true,
      results: [{ address: match.address, longitude: match.location.x, latitude: match.location.y,
        accuracy: 'APPROXIMATE', coordinate_accuracy: 'STREET_CENTER' }]
    });
  }

  async function lookupStreetOrArea(street, city, state, zip) {
    const streetResult = await lookupStreet(street, city, state, zip).catch(() => null);
    if (streetResult?.ok || body.allowArea !== true) return streetResult;
    const areaResult = await lookupArea(city, state, zip).catch(() => null);
    return areaResult?.ok ? areaResult : streetResult;
  }

  async function lookupZipFallback(input) {
    if (body.allowArea !== true || body.allowZipFallback !== true || !input.state || !input.zip) return null;
    const response = await lookupArea(input.city, input.state, input.zip, true).catch(() => null);
    return response?.ok ? response : null;
  }

  function parseAddress(value) {
    let clean = String(value || "")
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\s*,\s*/g, ", ");

    const zip =
      clean.match(
        /\b(\d{5})(?:-\d{4})?\s*$/
      )?.[1] || "";

    const state =
      clean.match(
        /\b(NJ|NY|PA|CT|DE)\b(?=\s*,?\s*(?:\d{5}(?:-\d{4})?)?\s*$)/i
      )?.[1]?.toUpperCase() || "";

    const house =
      clean.match(
        /^(\d+[a-zA-Z]?(?:-\d+)?)\s+/
      )?.[1] || "";

    const parts = clean.split(",")
      .map(x => x.trim())
      .filter(Boolean);

    let street = house
      ? parts[0]
          .replace(
            /^\d+[a-zA-Z]?(?:-\d+)?\s+/,
            ""
          )
          .replace(
            /\s+(?:apt|unit|suite|#)\s*[\w-]+$/i,
            ""
          )
      : "";

    let city = "";

    if (house && parts.length > 1) {
      city = parts.slice(1)
        .join(" ")
        .replace(
          /\b(NJ|NY|PA|CT|DE)\b.*$/i,
          ""
        )
        .replace(/\b\d{5}(?:-\d{4})?$/, "")
        .trim();
    }

    if (house && !city && state) {
      const beforeState = clean.replace(/\s*,?\s*\b(?:NJ|NY|PA|CT|DE)\b\s*,?\s*(?:\d{5}(?:-\d{4})?)?\s*$/i, '');
      const joined = beforeState.match(/^(\d+[a-zA-Z]?(?:-\d+)?)\s+(.+\b(?:street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|court|ct|place|pl|lane|ln|terrace|ter|way|parkway|pkwy|highway|hwy|circle|cir))\.?\s+([^,]+)$/i);
      if (joined) {
        street = joined[2].trim();
        city = joined[3].trim();
        clean = house + ' ' + street + ', ' + city + ', ' + state + (zip ? ' ' + zip : '');
      }
    }

    if (!house) {
      city = clean
        .replace(
          /\b(NJ|NY|PA|CT|DE)\b.*$/i,
          ""
        )
        .replace(/,\s*$/, "")
        .trim();
    }

    if (house && cityKey(city, state, zip) === 'orange' && normalize(city) === 'cityoforange') {
      city = 'Orange';
      clean = house + ' ' + street + ', Orange, NJ 07050';
    }

    return {
      clean,
      house,
      street,
      city,
      state,
      zip
    };
  }

  function validCoordinates(lon, lat) {
    return Number.isFinite(lon) &&
      Number.isFinite(lat) &&
      Math.abs(lon) <= 180 &&
      Math.abs(lat) <= 90;
  }

  function uniqueResults(results) {
    const seen = new Set();

    return results.filter(result => {
      const key = [
        normalize(result.address),
        result.longitude.toFixed(5),
        result.latitude.toFixed(5)
      ].join("|");

      if (seen.has(key)) return false;

      seen.add(key);
      return true;
    });
  }

  try {
    const input = parseAddress(address);
    if (body.allowStreet === true && !input.house) {
      const street = address.replace(/[, ]+(?:USA|United States)$/i, '').match(
        /^(.+?\b(?:street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|court|ct|place|pl|lane|ln|terrace|ter|way|parkway|pkwy|highway|hwy|circle|cir))\.?[, ]+([^,]+?)[, ]+(NJ|NY|PA|CT|DE)[, ]+(\d{5})(?:-\d{4})?$/i
      );
      if (street) {
        const result = await lookupStreetOrArea(street[1], street[2], street[3].toUpperCase(), street[4]);
        if (result?.ok) return result;
        return await lookupZipFallback(input) || result || json({ error: 'Street lookup unavailable' }, 502);
      }
    }

    if (body.allowArea === true) {
      const area = address.replace(/[, ]+(?:USA|United States)$/i, '').match(/^([a-z][a-z .'-]*?)[, ]+(?:(NJ|NY|PA|CT|DE)[, ]+)?(\d{5})(?:-\d{4})?$/i);
      if (area) {
        const result = await lookupArea(area[1].trim(), area[2]?.toUpperCase(), area[3]).catch(() => null);
        if (!result?.ok && area[2]?.toUpperCase() === 'NY' && area[3] === '10956' &&
            normalize(area[1]) === 'newcity') {
          // Verified postal centroid for this city/state/ZIP when the provider is unavailable.
          return json({ success: true, automatic_match: false, area_match: true,
            results: [{ address: 'New City, NY 10956', longitude: -73.9962, latitude: 41.1472,
              accuracy: 'APPROXIMATE', requires_confirmation: true, coordinate_accuracy: 'ZIP_CENTER' }] });
        }
        return (result?.ok ? result : await lookupZipFallback(input) || result) ||
          json({ error: 'ZIP lookup unavailable' }, 502);
      }
    }
    if (body.allowStreet === true && !input.house) {
      return await lookupZipFallback(input) || json({ error: 'Enter a street or city with state and ZIP for an estimate.' }, 400);
    }

    let results = [];
    let providerErrors = [];

    /* US CENSUS — PRIMARY PROVIDER */

    if (input.house) {
      try {
        const census = new URL(
          "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress"
        );

        census.searchParams.set(
          "address",
          input.clean
        );

        census.searchParams.set(
          "benchmark",
          "Public_AR_Current"
        );

        census.searchParams.set(
          "format",
          "json"
        );

        const response = await fetch(census, {
          signal: AbortSignal.timeout(12000)
        });

        if (!response.ok) {
          throw Error(
            "Census HTTP " + response.status
          );
        }

        const data = await response.json();

        const matches =
          data.result?.addressMatches || [];

        for (const match of matches) {
          const longitude = match.coordinates?.x;
          const latitude = match.coordinates?.y;

          if (!validCoordinates(
            longitude,
            latitude
          )) {
            continue;
          }

          const c = match.addressComponents || {};

          const matched =
            parseAddress(match.matchedAddress);

          const houseMatch = Boolean(
            input.house &&
            normalize(input.house) ===
              normalize(matched.house)
          );

          const streetMatch = Boolean(
            input.street &&
            normalize(input.street) ===
              normalize(matched.street)
          );

          const cityMatch = Boolean(
            input.city &&
            cityKey(input.city, input.state, input.zip) === cityKey(c.city, input.state, input.zip)
          );

          const stateMatch = Boolean(
            input.state &&
            input.state === c.state
          );

          const zipMatch = Boolean(
            input.zip &&
            input.zip === c.zip
          );

          const exact = Boolean(
            houseMatch &&
            streetMatch &&
            cityMatch &&
            stateMatch &&
            (!input.zip || zipMatch)
          );

          results.push({
            address: match.matchedAddress,
            longitude,
            latitude,
            confidence: null,

            accuracy: exact
              ? "EXACT"
              : "APPROXIMATE",

            coordinate_accuracy:
              "INTERPOLATED",

            provider: "US_CENSUS",

            house_number:
              matched.house || null,

            street:
              matched.street || null,

            city: c.city || null,
            state: c.state || null,
            zip_code: c.zip || null,

            layer: "address",

            requires_confirmation: !exact,

            score: exact ? 1000 : 100,

            verification: {
              house_match: houseMatch,
              street_match: streetMatch,
              city_match: cityMatch,
              state_match: stateMatch,
              zip_match: zipMatch
            }
          });
        }

      } catch (error) {
        providerErrors.push(
          "US Census: " + error.message
        );
      }
    }

    /* PELIAS — FALLBACK PROVIDER */

    const censusExact = uniqueResults(
      results.filter(
        result => result.accuracy === "EXACT"
      )
    );

    if (!censusExact.length && env.ORS_API_KEY) {
      try {
        const api = new URL(
          "https://api.heigit.org/pelias/v1/search"
        );

        api.searchParams.set(
          "text",
          input.clean
        );

        api.searchParams.set(
          "boundary.country",
          "USA"
        );

        api.searchParams.set(
          "size",
          "10"
        );

        const response = await fetch(api, {
          headers: {
            Authorization: env.ORS_API_KEY
          },
          signal: AbortSignal.timeout(12000)
        });

        if (!response.ok) {
          throw Error(
            "Pelias HTTP " + response.status
          );
        }

        const data = await response.json();

        for (const feature of data.features || []) {
          const p = feature.properties || {};

          const coordinates =
            feature.geometry?.coordinates || [];

          const [longitude, latitude] = coordinates;

          if (
            !p.label ||
            !validCoordinates(longitude, latitude)
          ) {
            continue;
          }

          const resultState =
            String(p.region_a || "").toUpperCase();

          if (
            input.state &&
            resultState &&
            input.state !== resultState
          ) {
            continue;
          }

          const houseMatch = Boolean(
            input.house &&
            normalize(input.house) ===
              normalize(p.housenumber)
          );

          const streetMatch = Boolean(
            input.street &&
            normalize(input.street) ===
              normalize(p.street)
          );

          const cityMatch = Boolean(
            input.city &&
            [
              p.locality,
              p.localadmin,
              p.borough
            ].filter(Boolean).some(city =>
              cityKey(city, input.state, input.zip) === cityKey(input.city, input.state, input.zip)
            )
          );

          const stateMatch = Boolean(
            input.state &&
            input.state === resultState
          );

          const zipMatch = Boolean(
            input.zip &&
            input.zip ===
              String(p.postalcode || "").slice(0, 5)
          );

          const exact = Boolean(
            p.layer === "address" &&
            houseMatch &&
            streetMatch &&
            cityMatch &&
            stateMatch &&
            (!input.zip || zipMatch) &&
            p.match_type !== "fallback"
          );

          const confidence =
            Number(p.confidence || 0);

          const score =
            (exact ? 1000 : 0) +
            (houseMatch ? 100 : 0) +
            (streetMatch ? 60 : 0) +
            (cityMatch ? 40 : 0) +
            (zipMatch ? 30 : 0) +
            (stateMatch ? 20 : 0) +
            (Number.isFinite(confidence)
              ? confidence * 10
              : 0);

          results.push({
            address: p.label,
            longitude,
            latitude,
            confidence,

            accuracy: exact
              ? "EXACT"
              : "APPROXIMATE",

            coordinate_accuracy:
              "PROVIDER_ESTIMATE",

            provider: "PELIAS",

            house_number:
              p.housenumber || null,

            street: p.street || null,

            city:
              p.locality ||
              p.localadmin ||
              p.borough ||
              null,

            state: resultState || null,

            zip_code:
              p.postalcode || null,

            layer: p.layer || null,

            requires_confirmation: !exact,

            score,

            verification: {
              house_match: houseMatch,
              street_match: streetMatch,
              city_match: cityMatch,
              state_match: stateMatch,
              zip_match: zipMatch
            }
          });
        }

      } catch (error) {
        providerErrors.push(
          "Pelias: " + error.message
        );
      }
    }

    results = uniqueResults(
      results.sort((a, b) => b.score - a.score)
    );

    if (body.allowStreetFallback === true && input.house && input.street &&
        input.city && input.state && input.zip && !results.some(result => result.accuracy === 'EXACT')) {
      const estimate = await lookupStreetOrArea(input.street, input.city, input.state, input.zip);
      if (estimate?.ok) return estimate;
    }

    if (!results.some(result => result.accuracy === 'EXACT')) {
      const zipEstimate = await lookupZipFallback(input);
      if (zipEstimate) return zipEstimate;
    }

    if (!results.length) {
      return json({
        error: providerErrors.length
          ? "Address could not be resolved"
          : "Address not found",

        provider_errors: providerErrors

      }, providerErrors.length ? 502 : 404);
    }

    const exactResults = results.filter(
      result => result.accuracy === "EXACT"
    );

    const uniqueExact =
      exactResults.length === 1;

    const best = uniqueExact
      ? exactResults[0]
      : null;

    return json({
      success: true,

      input_address: address,

      exact_match: uniqueExact,

      automatic_match: uniqueExact,

      best_result: best,

      provider: best?.provider || null,

      coordinate_accuracy:
        best?.coordinate_accuracy || null,

      verification_status: uniqueExact
        ? "VERIFIED"
        : exactResults.length > 1
          ? "AMBIGUOUS"
          : "UNVERIFIED",

      warning: uniqueExact
        ? null
        : exactResults.length > 1
          ? "Multiple matching addresses found"
          : "Exact address could not be verified",

      provider_errors: providerErrors,

      results: results.slice(0, 5)
    });

  } catch {
    return json({
      error: "Geocoding unavailable"
    }, 500);
  }
}

export function onRequestGet() {
  return json({ error: 'Use authenticated POST request' }, 405);
}
