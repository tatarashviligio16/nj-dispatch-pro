export async function onRequestPost({ request, env }) {
  const json = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "no-store" }
    });

  const token = request.headers.get("Authorization");

  if (!token || !token.startsWith("Bearer ")) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const auth = await fetch(
      "https://svrlzdfzrymtnsgkldod.supabase.co/auth/v1/user",
      {
        headers: {
          Authorization: token,
          apikey: "sb_publishable_cYo-qNLSrduSYsHrXNGKew_LtEf9N5S"
        }
      }
    );

    if (!auth.ok) {
      return json({ error: "Unauthorized" }, 401);
    }

    if (!env.ORS_API_KEY) {
      return json({ error: "ORS API key missing" }, 500);
    }

    const body = await request.json();
    const { technicians, destination } = body;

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
        typeof t.id === "string" &&
        validPoint(t.coordinates)
      )
    ) {
      return json({ error: "Invalid locations" }, 400);
    }

    const locations = [
      ...technicians.map(t => t.coordinates),
      destination
    ];

    const response = await fetch(
      "https://api.heigit.org/openrouteservice/v2/matrix/driving-car",
      {
        method: "POST",
        headers: {
          Authorization: env.ORS_API_KEY,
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
      return json({
        error: "Matrix request failed",
        status: response.status
      }, 502);
    }

    const data = await response.json();

    const results = technicians.map((t, i) => ({
      id: t.id,
      miles: data.distances[i][0],
      eta_minutes: data.durations[i][0] === null
        ? null
        : Math.ceil(data.durations[i][0] / 60)
    }));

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
    }, 500);
  }
}

export function onRequestGet() {
  return Response.json(
    { error: "Use authenticated POST request" },
    { status: 405 }
  );
}
