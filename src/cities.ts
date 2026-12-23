import { readFileSync } from "node:fs";

type Place = { city: string; lat: number; lng: number };
const restaurants: Place[] = JSON.parse(
  readFileSync(new URL("../data/restaurants.json", import.meta.url), "utf8"),
);

export const CITIES = [...new Set(restaurants.map((r) => r.city))] as [string, ...string[]];

/** Middle of a city's restaurants: used when a user has no exact location. */
export function cityCentre(city: string) {
  const here = restaurants.filter((r) => r.city === city);
  const mean = (key: "lat" | "lng") => here.reduce((sum, r) => sum + r[key], 0) / here.length;
  return { lat: mean("lat"), lng: mean("lng") };
}
