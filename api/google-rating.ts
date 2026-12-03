import type { VercelRequest, VercelResponse } from '@vercel/node';

const FALLBACK = { rating: 4.8, total: 113 };

export default async function handler(_req: VercelRequest, res: VercelResponse) {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  const placeId = process.env.GOOGLE_PLACE_ID;
  if (!apiKey || !placeId || !/^[A-Za-z0-9_-]{8,128}$/.test(placeId)) {
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=3600');
    return res.status(200).json(FALLBACK);
  }

  try {
    const response = await fetch(
      `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`,
      {
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'rating,userRatingCount',
        },
      },
    );

    const data = await response.json();
    if (!data?.rating) return res.status(200).json(FALLBACK);

    res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=3600');
    return res.status(200).json({
      rating: data.rating,
      total: data.userRatingCount,
    });
  } catch {
    return res.status(200).json(FALLBACK);
  }
}
