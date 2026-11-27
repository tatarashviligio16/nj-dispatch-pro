export async function onRequestGet({ env }) {
  const json = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "no-store" }
    });

  if (!env.ORS_API_KEY) {
    return json({ error: "ORS API key missing" }, 500);
  }

  try {
    const response = await fetch(
      "https://api.heigit.org/openrouteservice/v2/matrix/driving-car",
      {
        method: "POST",
        headers: {
          Authorization: env.ORS_API_KEY,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          locations: [
            [-74.1724, 40.7357],
            [-74.2107, 40.7282],
            [-74.177251, 40.737119]
          ],
          sources: [0, 1],
          destinations: [2],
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
    const technicians = ["Amir", "Antony"];

    const results = technicians.map((name, i) => ({
      technician: name,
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
      test: true,
      results
    });

  } catch (error) {
    return json({
      error: "Matrix service unavailable"
    }, 500);
  }
}
