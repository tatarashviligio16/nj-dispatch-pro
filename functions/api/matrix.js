import { authorize, json, readJson } from '../_dispatch-auth.js';

export async function onRequestPost({ request, env }) {
  const denial = await authorize(request, env);
  if (denial) return denial;
  const { body, error } = await readJson(request, 8192);
  if (error) return error;
  const { technicians, destination } = body;

  try {
    const validPoint = p =>
      Array.isArray(p) &&
      p.length === 2 &&
      p.every(Number.isFinite) &&
      Math.abs(p[0]) <= 180 &&
      Math.abs(p[1]) <= 90;

    if (
      !Array.isArray(technicians) ||
      technicians.length === 0 ||
      technicians.length > 30 ||
      !validPoint(destination) ||
      !technicians.every(t =>
        t &&
        typeof t.id === "string" && t.id.length > 0 && t.id.length <= 100 &&
        validPoint(t.coordinates)
      )
    ) {
      return json({ error: "Invalid locations" }, 400);
    }

    if (new Set(technicians.map(t => t.id)).size !== technicians.length) {
      return json({ error: "Repeated technician ID" }, 400);
    }
    const routingKey = env.ORS_API_KEY?.trim();
    if (!routingKey) {
      return json({ error: "Free routing API key missing" }, 503);
    }

    const locations = [
      ...technicians.map(t => t.coordinates),
      destination
    ];

    const response = await fetch(
      "https://api.heigit.org/openrouteservice/v2/matrix/driving-car",
      {
        method: "POST",
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: routingKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          locations,
          sources: technicians.map((_, i) => i),
          destinations: [technicians.length],
          metrics: ["distance", "duration"],
          units: "mi"
        })
      }
    );

    if (!response.ok) {
      const status = response.status;
      const reason = {
        400: "HeiGIT rejected the route request",
        401: "HeiGIT rejected the routing API key",
        403: "The routing API key cannot access HeiGIT Matrix",
        404: "HeiGIT could not find a route or endpoint",
        429: "HeiGIT routing quota reached"
      }[status] || "HeiGIT Matrix service returned an error";
      return json({ error: `${reason} (HTTP ${status})`, status }, 502);
    }

    const data = await response.json();

    const results = technicians.map((t, i) => {
      const miles = data.distances?.[i]?.[0];
      const seconds = data.durations?.[i]?.[0];
      if (!Number.isFinite(miles) || miles < 0 || !Number.isFinite(seconds) || seconds < 0) {
        return { id: t.id, miles: null, eta_minutes: null };
      }
      return { id: t.id, miles, eta_minutes: Math.ceil(seconds / 60) };
    });

    results.sort((a, b) =>
      (a.eta_minutes ?? Infinity) -
      (b.eta_minutes ?? Infinity)
    );

    return json({
      success: true,
      results
    });

  } catch {
    return json({
      error: "Matrix service unavailable"
    }, 502);
  }
}

export function onRequestGet() {
  return Response.json(
    { error: "Use authenticated POST request" },
    { status: 405 }
  );
}
